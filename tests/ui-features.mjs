/*
 * Browser checks for the 1.1 features:
 * - future / empty completion dates and manual completion
 * - future-dated work entries
 * - 7-day (week) / 30-day (month) period switching and project preview
 * - DB labelled "Design Basis"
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
function addDaysString(value, offset) {
  const [year, month, day] = value.split('-').map(Number);
  const d = new Date(year, month - 1, day + offset);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function parse(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}
function formatShort(value) {
  const [, month, day] = value.split('-').map(Number);
  return `${month}/${day}`;
}
function dateShortSmart(value, today) {
  return value.slice(0, 4) === today.slice(0, 4) ? formatShort(value) : `${value.slice(0, 4)}/${formatShort(value)}`;
}
function weekRange(value) {
  const d = parse(value);
  const offset = d.getDay() === 0 ? -6 : 1 - d.getDay();
  const start = addDaysString(value, offset);
  return { start, end: addDaysString(start, 6) };
}
function monthRange(value) {
  const d = parse(value);
  const y = d.getFullYear();
  const m = d.getMonth();
  const start = `${y}-${pad2(m + 1)}-01`;
  const last = new Date(y, m + 1, 0).getDate();
  return { start, end: `${y}-${pad2(m + 1)}-${pad2(last)}` };
}
function monthTitle(value) {
  const d = parse(value);
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}
function compactDate(value, today) {
  const [, month, day] = value.split('-').map(Number);
  return value.slice(0, 4) === today.slice(0, 4)
    ? `${month}月${day}日`
    : `${value.slice(0, 4)}年${month}月${day}日`;
}
function metaDate(value, today) {
  if (value.slice(0, 4) === today.slice(0, 4)) return compactDate(value, today);
  return `${value.slice(0, 4)}/${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`;
}
function dayNumber(value) { return value.slice(8, 10).replace(/^0/, ''); }

const TODAY = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
})();
const FUTURE3 = addDaysString(TODAY, 3);
const DUE = addDaysString(TODAY, 14);
const FAR = addDaysString(TODAY, 40);
const WEEK = weekRange(TODAY);
const SAME_MONTH = FUTURE3.slice(0, 7) === TODAY.slice(0, 7);
const F3_IN_WEEK = FUTURE3 >= WEEK.start && FUTURE3 <= WEEK.end;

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

const setInput = async (id, value, eventName = 'input') => {
  await evaluate(`(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true }));
    return true;
  })()`);
};

const checkTemplate = async (id, checked) => {
  await evaluate(`(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    el.checked = ${checked ? 'true' : 'false'};
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
};

async function submitForm(formId, description) {
  await evaluate(`document.getElementById(${JSON.stringify(formId)}).requestSubmit(); true`);
  await sleep(180);
  const error = await evaluate(`(document.querySelector('#${formId} .form-error.is-visible') || {}).textContent || ''`);
  if (error) throw new Error(`${description}: ${error}`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, `${description} 表单关闭`);
}

async function chooseSubitem(selectId, includesText) {
  await evaluate(`(() => {
    const select = document.getElementById(${JSON.stringify(selectId)});
    const option = Array.from(select.options).find(item => item.textContent.includes(${JSON.stringify(includesText)}));
    if (!option) throw new Error('找不到选项: ' + ${JSON.stringify(includesText)});
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844
  });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone', acceptLanguage: 'zh-CN,zh;q=0.9' });

  console.log('1. reset and create a project with a future completion date');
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
  await send('Page.reload', { ignoreCache: true });
  await waitFor(`document.querySelector('#view .empty-state')`, '初始空状态');

  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '新建项目表单');
  assert.equal(await evaluate(`!document.getElementById('project-completed').hasAttribute('max')`), true, '完成日期不应有最大日期限制');
  await setInput('project-name', '周期测试项目');
  await setInput('project-planned', '20');
  await setInput('project-start', TODAY);
  await setInput('project-due', DUE);
  await setInput('project-completed', FAR);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-check')).every(el => !el.checked)`), true, '子条目模板默认不勾选');
  await checkTemplate('template-DB', true);
  await checkTemplate('template-Program', true);
  await checkTemplate('template-Document', true);
  await setInput('template-hours-DB', '5');
  await setInput('template-hours-Program', '10');
  await setInput('template-hours-Document', '5');
  await shot('f01-project-form-future-date.png');
  await submitForm('project-form', '创建第一个项目');
  await waitFor(`document.querySelector('.detail-hero')`, '项目详情');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].completed`), false);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].completedDate`), FAR);
  assert.equal(await evaluate(`document.querySelector('.detail-title-main .status-chip').textContent.trim()`), '进行中', '只填写未来完成日期不应自动完成项目');
  assert.equal(await evaluate(`document.querySelectorAll('.detail-meta strong')[2].textContent.trim()`), metaDate(FAR, TODAY));
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-name')).map(el => el.textContent)[0]`), 'Design Basis');
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-name')[0].textContent`), 'Design Basis');
  await shot('f02-detail-future-date.png');

  console.log('2. empty and future completion dates are independent from manual completion');
  await evaluate(`document.querySelector('.detail-topbar [data-action="edit-project"]').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '编辑项目表单');
  assert.equal(await evaluate(`document.getElementById('project-completed').value`), FAR);
  await setInput('project-completed', '', 'input');
  await submitForm('project-form', '清空完成日期');
  await waitFor(`document.querySelectorAll('.detail-meta strong')[2].textContent.trim() === '未设置'`, '完成日期清空');
  assert.equal(await evaluate(`document.querySelector('.detail-title-main .status-chip').textContent.trim()`), '进行中', '清空完成日期不应改变完成状态');

  await evaluate(`document.querySelector('.detail-actions [data-action="toggle-project-done"]').click(); true`);
  await waitFor(`document.querySelector('.detail-title-main .status-chip').textContent.trim() === '已完成'`, '手动标记项目完成');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].completed`), true);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].completedDate`), '', '手动完成不应自动填写完成日期');
  assert.equal(await evaluate(`document.querySelectorAll('.detail-meta strong')[2].textContent.trim()`), '未设置');

  await evaluate(`document.querySelector('.detail-actions [data-action="toggle-project-done"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '重新开启确认框');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card')`, '确认框关闭');
  await waitFor(`document.querySelector('.detail-title-main .status-chip').textContent.trim() === '进行中'`, '项目重新开启');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].completed`), false);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].completedDate`), '');

  await evaluate(`document.querySelector('.detail-topbar [data-action="edit-project"]').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '再次编辑项目');
  await setInput('project-completed', FAR);
  await submitForm('project-form', '重新填写未来完成日期');
  assert.equal(await evaluate(`document.querySelector('.detail-title-main .status-chip').textContent.trim()`), '进行中', '填写未来完成日期仍不应自动完成项目');
  assert.equal(await evaluate(`document.querySelectorAll('.detail-meta strong')[2].textContent.trim()`), metaDate(FAR, TODAY));

  console.log('3. log a future-dated entry and add a second project');
  await evaluate(`document.querySelector('.detail-actions [data-action="open-entry"]').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '未来工时表单');
  assert.equal(await evaluate(`!document.getElementById('entry-date').hasAttribute('max')`), true, '工时日期不应有最大日期限制');
  await setInput('entry-date', FUTURE3);
  await chooseSubitem('entry-subitem', 'Program');
  await setInput('entry-hours', '2');
  await setInput('entry-note', '未来工作');
  await shot('f03-entry-form-future.png');
  await submitForm('entry-form', '保存未来工时');
  await waitFor(`document.querySelectorAll('.detail-metric-value')[1].textContent.trim() === '2h'`, '未来工时计入项目');
  assert.equal(await evaluate(`document.querySelector('.detail-title-main .status-chip').textContent.trim()`), '进行中');
  assert.equal(await evaluate(`document.querySelectorAll('.recent-row').length`), 1);
  assert.equal(await evaluate(`document.querySelector('.recent-note').textContent`), '未来工作');

  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '第二个项目表单');
  await setInput('project-name', '第二项目');
  await setInput('project-planned', '10');
  await checkTemplate('template-Program', true);
  await submitForm('project-form', '创建第二个项目');
  await waitFor(`document.querySelector('.detail-name').textContent === '第二项目'`, '第二个项目详情');
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-card').length`), 1, '只勾选 Program 时只创建一个子条目');
  assert.equal(await evaluate(`document.querySelector('.subitem-card .kind-badge').textContent.trim()`), 'Program');

  console.log('4. add today entries for both projects');
  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '日期页日历');
  assert.equal(await evaluate(`document.querySelector('.period-tab[data-period="month"]').classList.contains('is-active')`), true, '默认应为 30 日/当月日历视图');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '当月');
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时日历');
  assert.equal(await evaluate(`document.querySelector('.calendar-grid').classList.contains('is-week')`), false);
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').classList.contains('is-today')`), true);
  if (await evaluate(`Boolean(document.querySelector('.install-tip'))`)) {
    await evaluate(`document.querySelector('.install-tip [data-action="dismiss-install-tip"]').click(); true`);
    await waitFor(`!document.querySelector('.install-tip')`, '关闭安装提示');
  }

  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '今日直记表单');
  await evaluate(`(() => {
    const project = document.getElementById('entry-project');
    const projectOption = Array.from(project.options).find(item => item.textContent === '周期测试项目');
    project.value = projectOption.value;
    project.dispatchEvent(new Event('change', { bubbles: true }));
    const subitem = document.getElementById('entry-subitem');
    subitem.value = '';
    subitem.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await setInput('entry-hours', '1');
  await setInput('entry-note', '今日工作');
  await submitForm('entry-form', '保存今日直记');

  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '第二项目工时表单');
  await evaluate(`(() => {
    const select = document.getElementById('entry-project');
    const option = Array.from(select.options).find(item => item.textContent === '第二项目');
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await chooseSubitem('entry-subitem', 'Program');
  await setInput('entry-hours', '4');
  await setInput('entry-note', '第二项目工作');
  await submitForm('entry-form', '保存第二项目工时');
  await waitFor(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent === '5h'`, '今日日历工时更新为 5h');

  console.log('5. verify the default month calendar, future date and project preview');
  const monthProject1 = 1 + (SAME_MONTH ? 2 : 0);
  const monthTotal = monthProject1 + 4;
  const monthDays = 1 + (SAME_MONTH ? 1 : 0);
  const monthLabel = monthTitle(TODAY);
  await waitFor(`document.querySelector('.period-range strong').textContent === ${JSON.stringify(monthLabel)}`, '当月范围标签');
  assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), `${monthTotal}h`);
  assert.equal(await evaluate(`document.querySelector('.calendar-head-meta').textContent.trim()`), `${monthDays} 天有记录 · 2 个项目`);
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '5h');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.period-project-row')).map(row => [row.querySelector('.period-project-name').textContent.trim(), row.querySelector('.period-project-hours').textContent.trim()])`),
    [['第二项目', '4h'], ['周期测试项目', `${monthProject1}h`]]
  );
  assert.equal(await evaluate(`document.querySelector('.period-projects-head span').textContent.trim()`), `本期 ${monthTotal}h · 2 个项目`);
  if (SAME_MONTH) {
    assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-day[data-date="${FUTURE3}"].has-hours'))`), true, '当月应显示未来日期的工时');
    assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-day[data-date="${FUTURE3}"].is-outside'))`), false);
    assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${FUTURE3}"] .calendar-day-hours').textContent`), '2h');
  }
  await sleep(2500);
  await shot('f04-month-calendar.png');

  console.log('6. navigate to the next month and back');
  const nextMonthStart = addDaysString(monthRange(TODAY).end, 1);
  const nextMonthLabel = monthTitle(nextMonthStart);
  await evaluate(`document.querySelector('[data-action="period-next"]').click(); true`);
  await waitFor(`document.querySelector('.period-range strong').textContent === ${JSON.stringify(nextMonthLabel)}`, '下一月视图');
  await waitFor(`document.querySelector('.page-today-btn')`, '离开当前周期后出现今天按钮');
  assert.equal(await evaluate(`Boolean(document.querySelector('.period-current'))`), false);

  if (SAME_MONTH) {
    assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), '0h');
    assert.equal(await evaluate(`document.querySelector('.calendar-head-meta').textContent.trim()`), '还没有记录');
    assert.equal(await evaluate(`Boolean(document.querySelector('.period-projects'))`), false);
  } else {
    assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), '2h');
    assert.equal(await evaluate(`document.querySelector('.calendar-head-meta').textContent.trim()`), '1 天有记录 · 1 个项目');
    assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-day[data-date="${FUTURE3}"].has-hours'))`), true, '下月日历应显示未来工时');
    assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-day[data-date="${FUTURE3}"].is-outside'))`), false);
    assert.equal(await evaluate(`document.querySelector('.period-projects-head span').textContent.trim()`), '本期 2h · 1 个项目');
    assert.deepEqual(
      await evaluate(`Array.from(document.querySelectorAll('.period-project-row')).map(row => [row.querySelector('.period-project-name').textContent.trim(), row.querySelector('.period-project-hours').textContent.trim()])`),
      [['周期测试项目', '2h']]
    );
  }
  await sleep(2500);
  await shot('f05-next-month.png');

  await evaluate(`document.querySelector('.page-today-btn').click(); true`);
  await waitFor(`document.querySelector('.period-range strong').textContent === ${JSON.stringify(monthTitle(TODAY))}`, '回到当月');
  await waitFor(`!document.querySelector('.page-today-btn')`, '回到当月后隐藏今天按钮');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '当月');

  console.log('7. switch to 7-day (week) view and navigate weeks');
  const weekProject1 = 1 + (F3_IN_WEEK ? 2 : 0);
  const weekTotal = weekProject1 + 4;
  const weekLabel = `${dateShortSmart(WEEK.start, TODAY)}–${dateShortSmart(WEEK.end, TODAY)}`;
  const weekDays = 1 + (F3_IN_WEEK ? 1 : 0);
  await evaluate(`document.querySelector('.period-tab[data-period="week"]').click(); true`);
  await waitFor(`document.querySelector('.period-tab[data-period="week"]').classList.contains('is-active')`, '切回 7 日视图');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '本周');
  assert.equal(await evaluate(`document.querySelector('.period-range strong').textContent`), weekLabel);
  assert.equal(await evaluate(`document.querySelector('.calendar-grid').classList.contains('is-week')`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.calendar-grid .calendar-day').length`), 7);
  assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), `${weekTotal}h`);
  assert.equal(await evaluate(`document.querySelector('.calendar-head-meta').textContent.trim()`), `${weekDays} 天有记录 · 2 个项目`);
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '5h');
  if (F3_IN_WEEK) {
    assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-day[data-date="${FUTURE3}"].has-hours'))`), true, '本周日历应显示未来日期工时');
    assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-day[data-date="${FUTURE3}"].is-outside'))`), false);
    assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${FUTURE3}"] .calendar-day-hours').textContent`), '2h');
  }
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.period-project-row')).map(row => [row.querySelector('.period-project-name').textContent.trim(), row.querySelector('.period-project-hours').textContent.trim()])`),
    [['第二项目', '4h'], ['周期测试项目', `${weekProject1}h`]]
  );
  assert.equal(await evaluate(`document.querySelector('.period-projects-head span').textContent.trim()`), `本期 ${weekTotal}h · 2 个项目`);
  await sleep(2500);
  await shot('f06-week-calendar.png');

  const nextWeek = weekRange(addDaysString(WEEK.start, 7));
  const nextWeekLabel = `${dateShortSmart(nextWeek.start, TODAY)}–${dateShortSmart(nextWeek.end, TODAY)}`;
  await evaluate(`document.querySelector('[data-action="period-next"]').click(); true`);
  await waitFor(`document.querySelector('.period-range strong').textContent === ${JSON.stringify(nextWeekLabel)}`, '下一周视图');
  await waitFor(`document.querySelector('.page-today-btn')`, '下一周出现今天按钮');
  assert.equal(await evaluate(`Boolean(document.querySelector('.period-current'))`), false);
  assert.equal(await evaluate(`document.querySelector('.calendar-grid').classList.contains('is-week')`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.calendar-grid .calendar-day').length`), 7);
  await sleep(2500);
  await shot('f07-other-week.png');

  await evaluate(`document.querySelector('.page-today-btn').click(); true`);
  await waitFor(`document.querySelector('.period-range strong').textContent === ${JSON.stringify(weekLabel)}`, '回到本周');
  await waitFor(`!document.querySelector('.page-today-btn')`, '回到本周后隐藏今天按钮');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '本周');

  console.log('8. project preview opens the project; subitem completion stays manual');
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.period-project-row')).find(item => item.textContent.includes('周期测试项目'));
    row.click();
    return true;
  })()`);
  await waitFor(`document.querySelector('.detail-name') && document.querySelector('.detail-name').textContent === '周期测试项目'`, '从工时预览打开项目');
  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    card.querySelector('.subitem-main').click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#subitem-form')`, 'DB 子条目表单');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.segmented label span')).map(el => el.textContent.trim()).includes('Design Basis')`), true);
  assert.equal(await evaluate(`document.getElementById('subitem-name').placeholder`), '例如：总体方案');
  await setInput('subitem-completed', FAR);
  await submitForm('subitem-form', '保存 DB 完成日期');
  await waitFor(`document.querySelector('.detail-hero')`, '返回项目详情');
  await waitFor(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    return card && card.querySelector('.subitem-metrics') && card.textContent.includes('完成日期');
  })()`, 'DB 子条目显示完成日期');
  const dbDoneAfterDate = await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    return card.querySelector('.status-chip').textContent.trim();
  })()`);
  assert.notEqual(dbDoneAfterDate, '已完成', '只填写子条目完成日期不应自动完成子条目');

  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    card.querySelector('.toggle-done-btn').click();
    return true;
  })()`);
  await waitFor(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    return card.querySelector('.status-chip').textContent.trim() === '已完成';
  })()`, 'DB 子条目手动完成');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].subitems.find(sub => sub.kind === 'DB').completedDate`), FAR, '手动完成不应改写子条目完成日期');

  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    card.querySelector('.toggle-done-btn').click();
    return true;
  })()`);
  await waitFor(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('DB'));
    return card.querySelector('.status-chip').textContent.trim() !== '已完成';
  })()`, 'DB 子条目重新开启');

  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历页');
  await sleep(2500);
  await shot('f08-final-week-view.png');

  console.log('9. narrow date-page viewport');
  if (await evaluate(`Boolean(document.querySelector('.install-tip'))`)) {
    await evaluate(`document.querySelector('.install-tip [data-action="dismiss-install-tip"]').click(); true`);
    await waitFor(`!document.querySelector('.install-tip')`, '关闭安装提示');
  }
  await send('Emulation.setDeviceMetricsOverride', {
    width: 320, height: 568, deviceScaleFactor: 2, mobile: true, screenWidth: 320, screenHeight: 568
  });
  await sleep(300);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '320px 日期页不应横向溢出');
  await shot('f09-week-320.png');
  await evaluate(`document.querySelector('.period-tab[data-period="month"]').click(); true`);
  await waitFor(`document.querySelector('.period-tab[data-period="month"]').classList.contains('is-active')`, '320px 切到 30 日视图');
  await sleep(300);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '320px 30 日视图不应横向溢出');
  await shot('f10-month-320.png');

  console.log('browser problems:', problems.length ? problems : 'none');
  if (problems.length) throw new Error('浏览器中出现脚本错误');
  console.log('\nUI feature test passed.');
} catch (error) {
  console.error('\nUI FEATURE TEST FAILED:', error.message);
  try {
    console.error('page state:', await evaluate(`JSON.stringify({ hash: location.hash, title: document.title, sheet: document.querySelector('.sheet-title')?.textContent || '', error: document.querySelector('.form-error.is-visible')?.textContent || '', period: document.querySelector('.period-range')?.textContent.trim() || '', body: document.body.innerText.slice(0, 800) })`));
    await shot('f99-failure.png');
  } catch (_) { /* ignore */ }
  console.error('browser problems:', problems);
  process.exitCode = 1;
} finally {
  browser.ws.close();
}
