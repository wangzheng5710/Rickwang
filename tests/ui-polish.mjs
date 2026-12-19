/*
 * Browser checks for 1.6 refinements:
 * - project picker sorts by recent use and supports searching/filtering
 * - completed projects are collapsed on the projects page
 * - calendar days on weekends with hours are red; weekdays > 8h are orange
 * - calendar list view shows vertical dates with project/type > subitem > hours
 * - date inputs and quick-hour chips are compact and stay inside their fields
 *
 * Requires the preview server and headless Edge with remote debugging.
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREEN_DIR = path.join(__dirname, 'screenshots');
fs.mkdirSync(SCREEN_DIR, { recursive: true });

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8765/';
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9333';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function pad2(n) { return String(n).padStart(2, '0'); }
function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const TODAY = localDate(0);
const MONTH_DATES = (() => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const count = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: count }, (_, index) => `${year}-${pad2(month + 1)}-${pad2(index + 1)}`);
})();
function isWeekendDate(dateString) {
  const [year, month, day] = dateString.split('-').map(Number);
  const dayOfWeek = new Date(year, month - 1, day).getDay();
  return dayOfWeek === 0 || dayOfWeek === 6;
}
const WEEKEND_DATE = MONTH_DATES.find(date => isWeekendDate(date));
const WEEKDAYS = MONTH_DATES.filter(date => !isWeekendDate(date));
const WEEKDAY_OVER_DATE = WEEKDAYS[0];
const WEEKDAY_8_DATE = WEEKDAYS[1];
const P1_DATE = WEEKEND_DATE > WEEKDAY_OVER_DATE ? WEEKEND_DATE : WEEKDAY_OVER_DATE;
const P2_DATE = P1_DATE === WEEKEND_DATE ? WEEKDAY_OVER_DATE : WEEKEND_DATE;
const P1_NAME = '最近项目';
const P2_NAME = '较早项目';
const P3_NAME = '未使用项目';
const P4_NAME = '已完成项目';

const SEED_STATE = {
  app: 'worklog',
  version: 4,
  projects: [
    {
      id: 'p1', name: P1_NAME, plannedHours: 20, startDate: TODAY, dueDate: '', completedDate: '', completed: false,
      note: '', color: '#2F6BFF',
      subitems: [{ id: 's1', kind: 'Custom', name: '需求分析', plannedHours: 5, startDate: '', dueDate: '', completedDate: '', completed: false, note: '' }]
    },
    { id: 'p2', name: P2_NAME, plannedHours: 15, startDate: TODAY, dueDate: '', completedDate: '', completed: false, note: '', color: '#7C5CFF', subitems: [] },
    { id: 'p3', name: P3_NAME, plannedHours: 10, startDate: TODAY, dueDate: '', completedDate: '', completed: false, note: '', color: '#12A594', subitems: [] },
    { id: 'p4', name: P4_NAME, plannedHours: 8, startDate: '', dueDate: '', completedDate: TODAY, completed: true, note: '', color: '#E08A1E', subitems: [] }
  ],
  entries: [
    { id: 'n1', date: WEEKEND_DATE, type: 'nonproject', projectId: '', subitemId: '', category: '会议', hours: 9, note: '周末会议', createdAt: 1 },
    { id: 'n2', date: WEEKDAY_OVER_DATE, type: 'nonproject', projectId: '', subitemId: '', category: '培训', hours: 8, note: '培训', createdAt: 2 },
    { id: 'n3', date: WEEKDAY_8_DATE, type: 'nonproject', projectId: '', subitemId: '', category: '休假', hours: 8, note: '休假', createdAt: 3 },
    { id: 'e1', date: P1_DATE, type: 'project', projectId: 'p1', subitemId: 's1', hours: 1, note: '需求整理', createdAt: 4 },
    { id: 'e2', date: P2_DATE, type: 'project', projectId: 'p2', subitemId: '', hours: 1, note: '直接工时', createdAt: 5 }
  ],
  dayNotes: {},
  subitemTemplates: [{ id: 'DB', name: 'DB' }, { id: 'Program', name: 'Program' }, { id: 'Document', name: 'Document' }]
};

async function connect() {
  const list = await (await fetch(`${CDP}/json/list`)).json();
  const page = list.find(target => target.type === 'page');
  if (!page) throw new Error('没有可用的浏览器页面');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  const problems = [];
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params.exceptionDetails;
      problems.push(`exception: ${details.exception?.description || details.text}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      problems.push(`log error: ${msg.params.entry.text} ${msg.params.entry.url || ''}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      problems.push(`console error: ${msg.params.args.map(arg => arg.value || arg.description || '').join(' ')}`);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) {
      throw new Error(`页面脚本异常: ${response.exceptionDetails.exception?.description || response.exceptionDetails.text}`);
    }
    return response.result.value;
  }
  async function waitFor(expression, description, timeout = 7000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await sleep(60);
    }
    throw new Error(`等待超时: ${description}`);
  }
  async function shot(name) {
    await sleep(200);
    const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const file = path.join(SCREEN_DIR, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  screenshot ${path.relative(process.cwd(), file)}`);
  }
  return { ws, send, evaluate, waitFor, shot, problems };
}

const browser = await connect();
const { send, evaluate, waitFor, shot, problems } = browser;

async function cssVarColor(varName) {
  return evaluate(`(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(${varName})';
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  })()`);
}

async function normalizedLine(date, name) {
  return evaluate(`(() => {
    const row = document.querySelector('.calendar-list-day[data-date="${date}"]');
    if (!row) return '';
    const line = Array.from(row.querySelectorAll('.calendar-list-line')).find(el => el.textContent.includes(${JSON.stringify(name)}));
    return line ? line.textContent.replace(/\\s+/g, ' ').replace(/\\s*›\\s*/g, ' › ').trim() : '';
  })()`);
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone', acceptLanguage: 'zh-CN,zh;q=0.9' });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  console.log('1. load controlled data');
  await send('Page.navigate', { url: BASE });
  await waitFor(`document.querySelector('#view .page-head')`, '页面加载');
  await evaluate(`(async () => {
    localStorage.clear();
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map(item => item.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.map(key => caches.delete(key)));
    return true;
  })()`);
  await evaluate(`localStorage.setItem('worklog.v1', ${JSON.stringify(JSON.stringify(SEED_STATE))}); true`);
  await send('Page.reload', { ignoreCache: true });
  await waitFor(`document.querySelector('.page-head')`, '数据加载完成');
  if (await evaluate(`Boolean(document.querySelector('.install-tip'))`)) {
    await evaluate(`document.querySelector('.install-tip [data-action="dismiss-install-tip"]').click(); true`);
    await waitFor(`!document.querySelector('.install-tip')`, '关闭安装提示');
  }

  console.log('2. project picker: recent order, search, compact controls');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '项目工时表单');

  const metrics = await evaluate(`(() => {
    const date = document.getElementById('entry-date').getBoundingClientRect();
    const hours = document.getElementById('entry-hours').getBoundingClientRect();
    const trigger = document.getElementById('entry-project-trigger').getBoundingClientRect();
    const body = document.querySelector('#entry-form .sheet-body').getBoundingClientRect();
    const dateStyle = getComputedStyle(document.getElementById('entry-date'));
    return {
      date: { left: date.left, right: date.right, height: date.height },
      hours: { right: hours.right, height: hours.height },
      trigger: { right: trigger.right, height: trigger.height },
      body: { left: body.left, right: body.right },
      appearance: dateStyle.appearance,
      backgroundImage: dateStyle.backgroundImage,
      chips: Array.from(document.querySelectorAll('.quick-hours .chip-btn')).map(el => {
        const rect = el.getBoundingClientRect();
        return { right: rect.right, height: rect.height };
      })
    };
  })()`);
  assert.ok(metrics.date.height <= 46, '日期输入框不应过高');
  assert.ok(Math.abs(metrics.date.right - metrics.hours.right) <= 1.5, '日期输入框右边缘应与工时输入框对齐');
  assert.ok(Math.abs(metrics.trigger.right - metrics.hours.right) <= 1.5, '项目选择按钮右边缘应与工时输入框对齐');
  assert.ok(metrics.date.left >= metrics.body.left && metrics.date.right <= metrics.body.right + 0.5, '日期输入框不应超出表单内容区');
  assert.equal(metrics.appearance, 'none');
  assert.notEqual(metrics.backgroundImage, 'none');
  assert.equal(metrics.chips.every(chip => chip.height <= 32), true, '快捷工时按钮应更紧凑');
  assert.equal(metrics.chips.every(chip => chip.right <= metrics.hours.right + 1.5), true, '快捷工时按钮不应超出输入框右边缘');
  assert.equal(metrics.chips.length, 6);
  await shot('p01-entry-form-compact.png');

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile: true, screenWidth: 320, screenHeight: 568 });
  await sleep(250);
  const smallMetrics = await evaluate(`(() => {
    const date = document.getElementById('entry-date').getBoundingClientRect();
    const hours = document.getElementById('entry-hours').getBoundingClientRect();
    const trigger = document.getElementById('entry-project-trigger').getBoundingClientRect();
    const body = document.querySelector('#entry-form .sheet-body');
    return {
      dateRight: date.right,
      dateHeight: date.height,
      hoursRight: hours.right,
      triggerRight: trigger.right,
      bodyScrollWidth: body.scrollWidth,
      bodyClientWidth: body.clientWidth
    };
  })()`);
  assert.ok(smallMetrics.dateHeight <= 46, '320px 下日期输入框仍应保持紧凑');
  assert.ok(Math.abs(smallMetrics.dateRight - smallMetrics.hoursRight) <= 1.5, '320px 下日期框右边缘仍应对齐');
  assert.ok(Math.abs(smallMetrics.triggerRight - smallMetrics.hoursRight) <= 1.5, '320px 下项目选择按钮右边缘仍应对齐');
  assert.ok(smallMetrics.bodyScrollWidth <= smallMetrics.bodyClientWidth + 1, '320px 下工时表单内容不应横向溢出');
  await shot('p01b-entry-form-320.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await sleep(250);

  assert.equal(await evaluate(`document.getElementById('entry-project-panel').hidden`), true);
  assert.equal(await evaluate(`document.getElementById('entry-project-current').textContent`), P1_NAME, '默认应选择最近使用的项目');
  await evaluate(`document.getElementById('entry-project-trigger').click(); true`);
  await waitFor(`!document.getElementById('entry-project-panel').hidden`, '项目选择面板打开');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.project-picker-option')).map(el => el.querySelector('.project-picker-option-name').textContent)`),
    [P1_NAME, P2_NAME, P3_NAME, P4_NAME],
    '项目选择应把最近记录过的项目排在前面'
  );
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.project-picker-option-meta'))[0].textContent.includes('最近')`), true);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.project-picker-option-meta'))[2].textContent.includes('尚未记工时')`), true);
  await shot('p02-project-picker.png');

  await evaluate(`(() => {
    const input = document.getElementById('entry-project-search');
    input.value = '不存在的项目';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(`document.getElementById('entry-project-empty').hidden === false`, '搜索无结果提示');
  assert.equal(await evaluate(`document.querySelectorAll('.project-picker-option:not([hidden])').length`), 0);
  await evaluate(`(() => {
    const input = document.getElementById('entry-project-search');
    input.value = '未使用';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(`document.querySelectorAll('.project-picker-option:not([hidden])').length === 1`, '搜索结果过滤');
  assert.equal(await evaluate(`document.querySelector('.project-picker-option:not([hidden]) .project-picker-option-name').textContent`), P3_NAME);
  await evaluate(`document.querySelector('.project-picker-option:not([hidden])').click(); true`);
  await waitFor(`document.getElementById('entry-project-current').textContent === ${JSON.stringify(P3_NAME)}`, '选择搜索结果中的项目');
  assert.equal(await evaluate(`document.getElementById('entry-project').value`), 'p3');
  assert.equal(await evaluate(`document.getElementById('entry-subitem').options.length`), 1, '切换到无子条目的项目时工时归属应重置');
  await evaluate(`document.querySelector('.sheet-close').click(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '关闭项目工时表单');

  console.log('3. completed projects collapse');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.completed-projects')`, '已完成项目折叠区');
  assert.equal(await evaluate(`document.querySelector('.completed-projects').open`), false, '已完成项目默认应折叠');
  assert.equal(await evaluate(`document.querySelectorAll('.project-list:not(.completed-projects-list) .project-card').length`), 3);
  assert.equal(await evaluate(`document.querySelectorAll('.completed-projects-list .project-card').length`), 1);
  await evaluate(`document.querySelector('.completed-projects').scrollIntoView({ block: 'center' }); true`);
  await shot('p03-projects-completed-collapsed.png');
  await evaluate(`document.querySelector('.completed-projects-summary').click(); true`);
  await waitFor(`document.querySelector('.completed-projects').open === true`, '展开已完成项目');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.completed-projects-list .project-card-name')).map(el => el.textContent).includes(${JSON.stringify(P4_NAME)})`), true);
  await evaluate(`document.querySelector('.completed-projects').scrollIntoView({ block: 'center' }); true`);
  await shot('p03b-projects-completed-open.png');

  console.log('4. the new-project date fields also stay inside their fields');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '新建项目表单（日期尺寸检查）');
  assert.equal(await evaluate(`document.getElementById('project-name').value`), 'T584xxxyyyy', '新建项目的默认名称');
  await shot('p07-project-form-default.png');
  const projectMetrics = await evaluate(`(() => {
    const name = document.getElementById('project-name').getBoundingClientRect();
    const start = document.getElementById('project-start').getBoundingClientRect();
    const due = document.getElementById('project-due').getBoundingClientRect();
    return {
      name: { right: name.right },
      start: { right: start.right, height: start.height },
      due: { right: due.right, height: due.height }
    };
  })()`);
  assert.ok(projectMetrics.start.height <= 46 && projectMetrics.due.height <= 46, '项目表单日期框应更紧凑');
  assert.ok(projectMetrics.due.right <= projectMetrics.name.right + 1.5, '项目计划完成日期框不应超出其他字段右边缘');
  assert.ok(projectMetrics.start.right < projectMetrics.due.right);
  await evaluate(`document.querySelector('.sheet-close').click(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '关闭新建项目表单');

  console.log('5. calendar weekend red and weekday overtime orange');
  const redColor = await cssVarColor('--red');
  const orangeColor = await cssVarColor('--orange');
  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card') && document.querySelector('.calendar-grid')`, '日历网格视图');
  assert.equal(await evaluate(`localStorage.getItem('worklog.ui.calendarView')`), null, '默认应为日历视图');
  assert.equal(await evaluate(`document.querySelector('.view-switch-btn[data-view="grid"]').classList.contains('is-active')`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('.view-switch-btn[data-view="list"]'))`), true);

  const colors = await evaluate(`(() => {
    const info = date => {
      const cell = document.querySelector('.calendar-day[data-date="' + date + '"]');
      const hours = cell.querySelector('.calendar-day-hours');
      return {
        classes: cell.className,
        hours: hours.textContent,
        color: getComputedStyle(hours).color
      };
    };
    return {
      weekend: info(${JSON.stringify(WEEKEND_DATE)}),
      over: info(${JSON.stringify(WEEKDAY_OVER_DATE)}),
      eight: info(${JSON.stringify(WEEKDAY_8_DATE)})
    };
  })()`);
  assert.equal(colors.weekend.hours, '10h');
  assert.equal(colors.weekend.classes.includes('is-weekend'), true, '周末日期应带上 is-weekend');
  assert.equal(colors.weekend.classes.includes('has-hours'), true);
  assert.equal(colors.weekend.color, redColor, '周末有工时的小时数应为红色');
  assert.equal(colors.over.hours, '9h');
  assert.equal(colors.over.classes.includes('is-over'), true);
  assert.equal(colors.over.classes.includes('is-weekend'), false);
  assert.equal(colors.over.color, orangeColor, '工作日超过 8 小时的小时数应为橙色');
  assert.equal(colors.eight.hours, '8h');
  assert.equal(colors.eight.classes.includes('is-over'), false, '正好 8 小时不应标为超过 8 小时');
  assert.equal(colors.eight.classes.includes('is-weekend'), false);
  await shot('p04-calendar-weekend-overtime.png');

  console.log('6. calendar list view');
  await evaluate(`document.querySelector('.view-switch-btn[data-view="list"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-list-card') && !document.querySelector('.calendar-grid')`, '日历列表视图');
  assert.equal(await evaluate(`localStorage.getItem('worklog.ui.calendarView')`), 'list');
  assert.equal(await evaluate(`document.querySelector('.view-switch-btn[data-view="list"]').classList.contains('is-active')`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.calendar-list-day').length`), 3, '列表应显示本期有记录的日期');
  assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-list-day[data-date="${WEEKEND_DATE}"].is-weekend'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-list-day[data-date="${WEEKDAY_OVER_DATE}"].is-over'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-list-day[data-date="${WEEKDAY_8_DATE}"].is-over'))`), false);
  assert.equal(await normalizedLine(P1_DATE, P1_NAME), `${P1_NAME} › 需求分析 › 1h`, '项目 + 子条目 + 工时格式');
  assert.equal(await normalizedLine(P2_DATE, P2_NAME), `${P2_NAME} › 1h`, '没有子条目时只显示项目 + 工时');
  assert.equal(await normalizedLine(WEEKDAY_8_DATE, '休假'), '休假 › 8h', '非项目时间显示其他类型 + 工时');
  const alignment = await evaluate(`(() => {
    const lines = Array.from(document.querySelectorAll('.calendar-list-line'));
    const rects = selector => lines.map(line => line.querySelector(selector).getBoundingClientRect());
    return {
      hoursRight: rects('.calendar-list-hours').map(rect => rect.right),
      nameLeft: rects('.calendar-list-name').map(rect => rect.left)
    };
  })()`);
  assert.ok(Math.max(...alignment.hoursRight) - Math.min(...alignment.hoursRight) <= 1.5, '列表中的工时应当右对齐');
  assert.ok(Math.max(...alignment.nameLeft) - Math.min(...alignment.nameLeft) <= 1.5, '列表中的项目/类型名称应当左对齐');
  await shot('p05-calendar-list.png');

  await send('Page.reload', {});
  await waitFor(`document.querySelector('.calendar-list-card')`, '刷新后保持列表视图');
  assert.equal(await evaluate(`localStorage.getItem('worklog.ui.calendarView')`), 'list');
  assert.equal(await evaluate(`document.querySelectorAll('.calendar-list-day').length`), 3);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 2, mobile: true, screenWidth: 320, screenHeight: 568 });
  await sleep(300);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '320px 下日历列表视图不应横向溢出');
  await shot('p06-calendar-list-320.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });

  console.log('browser problems:', problems.length ? problems : 'none');
  if (problems.length) throw new Error('浏览器中出现脚本错误');
  console.log('\nUI polish test passed.');
} catch (error) {
  console.error('\nUI POLISH TEST FAILED:', error.message);
  try {
    console.error('page state:', await evaluate(`JSON.stringify({ hash: location.hash, title: document.title, sheet: document.querySelector('.sheet-title')?.textContent || '', error: document.querySelector('.form-error.is-visible')?.textContent || '', body: document.body.innerText.slice(0, 800) })`));
    await shot('p99-failure.png');
  } catch (_) { /* ignore */ }
  console.error('browser problems:', problems);
  process.exitCode = 1;
} finally {
  browser.ws.close();
}
