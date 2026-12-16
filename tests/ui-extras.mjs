/*
 * Browser checks for 1.4/1.5 features:
 * - new projects use optional sub-item templates (nothing selected by default)
 * - templates can be renamed, removed and extended with custom sub-items
 * - the new-project sheet stays inside narrow viewports
 * - non-project time (休假 / 会议 / 培训 / 其他) on the day-detail page
 * - the day's 工作琐事记录 note, persisted and included in backups
 * - calendar days above 8 hours are highlighted in orange
 * - tab label "记录"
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
const SECOND_DAY = (() => {
  const now = new Date();
  const day = now.getDate() === 1 ? 2 : 1;
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(day)}`;
})();
const NOTE_TEXT = '处理邮件\n下午周会';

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
  async function setMetric(width, height) {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 2, mobile: true, screenWidth: width, screenHeight: height
    });
    await sleep(250);
  }
  return { ws, send, evaluate, waitFor, shot, setMetric, problems };
}

const browser = await connect();
const { send, evaluate, waitFor, shot, setMetric, problems } = browser;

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

async function chooseRadio(name, value) {
  await evaluate(`(() => {
    const input = Array.from(document.querySelectorAll('input[name="${name}"]')).find(el => el.value === ${JSON.stringify(value)});
    if (!input) throw new Error('找不到单选项: ' + ${JSON.stringify(value)});
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function sheetMetrics() {
  return evaluate(`(() => {
    const sheet = document.querySelector('.sheet');
    const rect = sheet.getBoundingClientRect();
    const body = sheet.querySelector('.sheet-body');
    return {
      left: rect.left,
      right: rect.right,
      width: rect.width,
      innerWidth: window.innerWidth,
      bodyScrollWidth: body ? body.scrollWidth : 0,
      bodyClientWidth: body ? body.clientWidth : 0
    };
  })()`);
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await setMetric(390, 844);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone', acceptLanguage: 'zh-CN,zh;q=0.9' });

  console.log('1. reset, check the project-template form and sheet width');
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
  assert.equal(await evaluate(`document.querySelector('.tab[data-tab="dates"] span').textContent`), '记录');
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时记录');

  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '新建项目表单');
  assert.equal(await evaluate(`document.querySelectorAll('.template-row').length`), 3);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-check')).every(el => !el.checked)`), true, '子条目模板应默认不勾选');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-hours-input')).every(el => el.disabled)`), true);
  await setInput('project-name', '杂项测试项目');
  await setInput('project-planned', '10');
  await checkTemplate('template-Program', true);
  await setInput('template-hours-Program', '4');
  await evaluate(`document.querySelector('.template-list').scrollIntoView({ block: 'center' }); true`);
  await shot('e01-project-template-form.png');

  let metrics = await sheetMetrics();
  assert.ok(metrics.width <= metrics.innerWidth - 8, '新建项目弹窗应比屏幕略窄');
  assert.ok(metrics.left >= 0 && metrics.right <= metrics.innerWidth + 0.5, '新建项目弹窗不应越过右边界');
  assert.ok(metrics.bodyScrollWidth <= metrics.bodyClientWidth + 1, '新建项目表单内容不应横向溢出');

  await setMetric(320, 568);
  await evaluate(`document.querySelector('.template-list').scrollIntoView({ block: 'center' }); true`);
  await shot('e02-project-template-320.png');
  metrics = await sheetMetrics();
  assert.ok(metrics.width <= metrics.innerWidth - 8, '320px 下弹窗应比屏幕略窄');
  assert.ok(metrics.left >= 0 && metrics.right <= metrics.innerWidth + 0.5, '320px 下弹窗不应越过右边界');
  assert.ok(metrics.bodyScrollWidth <= metrics.bodyClientWidth + 1, '320px 下表单内容不应横向溢出');
  await setMetric(390, 844);
  await evaluate(`(() => {
    const body = document.querySelector('.sheet-body');
    const input = document.getElementById('project-name');
    input.scrollIntoView({ block: 'center' });
    return true;
  })()`);

  await submitForm('project-form', '创建项目');
  await waitFor(`document.querySelector('.detail-hero')`, '项目详情');
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-card').length`), 1, '只选择 Program 时应只创建一个子条目');
  assert.equal(await evaluate(`document.querySelector('.subitem-card .kind-badge').textContent.trim()`), 'Program');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-name')).some(el => el.textContent === 'Design Basis')`), false, '未选择 DB 时不应出现 DB 子条目');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-name')).some(el => el.textContent === '文档')`), false, '未选择 Document 时不应出现 Document 子条目');

  console.log('2. add a project entry and inspect the calendar day detail');
  await evaluate(`document.querySelector('.detail-actions [data-action="open-entry"]').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '项目工时表单');
  await evaluate(`(() => {
    const sel = document.getElementById('entry-subitem');
    const option = Array.from(sel.options).find(item => item.textContent.includes('Program'));
    sel.value = option.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await setInput('entry-hours', '2');
  await setInput('entry-note', '程序开发');
  await submitForm('entry-form', '保存项目工时');
  await waitFor(`document.querySelectorAll('.detail-metric-value')[1].textContent.trim() === '2h'`, '项目已用工时为 2h');

  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '日历页');
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时日历');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '当月');
  await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').click(); true`);
  await waitFor(`document.querySelector('.day-hero') && location.hash === '#/day/${TODAY}'`, '日期详情页');
  assert.equal(await evaluate(`document.querySelector('.day-actions [data-action="open-entry"]') !== null`), true);
  assert.equal(await evaluate(`document.querySelector('.day-actions [data-action="open-nonproject-entry"]') !== null`), true);
  assert.equal(await evaluate(`document.querySelector('.day-actions [data-action="open-nonproject-entry"]').textContent.includes('记一笔非项目时间')`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('.day-note-card'))`), true);
  assert.equal(await evaluate(`document.querySelector('.day-total strong').textContent.trim()`), '2h');

  console.log('3. add 会议 and 休假 non-project time');
  await evaluate(`document.querySelector('.day-actions [data-action="open-nonproject-entry"]').click(); true`);
  await waitFor(`document.querySelector('#nonproject-form')`, '非项目时间表单');
  assert.equal(await evaluate(`document.querySelector('.sheet-title').textContent`), '记一笔非项目时间');
  assert.equal(await evaluate(`document.querySelector('input[name="category"]:checked').value`), '休假');
  assert.equal(await evaluate(`document.getElementById('nonproject-date').value`), TODAY);
  await chooseRadio('category', '会议');
  await setInput('nonproject-hours', '1.5');
  await setInput('nonproject-note', '周会');
  await submitForm('nonproject-form', '保存会议时间');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '3.5h'`, '当天合计加入会议时间');
  assert.equal(await evaluate(`Boolean(document.querySelector('.nonproject-group'))`), true);
  assert.equal(await evaluate(`document.querySelector('.nonproject-row .kind-badge').textContent.trim()`), '非项目');
  assert.equal(await evaluate(`document.querySelector('.nonproject-row').textContent.includes('周会')`), true);
  assert.equal(await evaluate(`document.querySelector('.day-detail-card .project-group:not(.nonproject-group) .project-group-total').textContent.trim()`), '2h');

  await evaluate(`document.querySelector('.day-actions [data-action="open-nonproject-entry"]').click(); true`);
  await waitFor(`document.querySelector('#nonproject-form')`, '休假日表单');
  await chooseRadio('category', '休假');
  await setInput('nonproject-hours', '8');
  await setInput('nonproject-note', '年假');
  await submitForm('nonproject-form', '保存休假时间');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '11.5h'`, '当天合计加入休假时间');
  assert.equal(await evaluate(`document.querySelectorAll('.nonproject-row').length`), 2);
  assert.equal(await evaluate(`document.querySelector('.nonproject-group .project-group-total').textContent.trim()`), '9.5h');

  console.log('4. edit and delete a non-project entry, then save the work note');
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.nonproject-row')).find(el => el.textContent.includes('会议'));
    row.click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#nonproject-form')`, '编辑非项目时间表单');
  assert.equal(await evaluate(`document.querySelector('.sheet-title').textContent`), '编辑非项目时间');
  assert.equal(await evaluate(`document.getElementById('nonproject-hours').value`), '1.5');
  await setInput('nonproject-hours', '2');
  await setInput('nonproject-note', '周会与讨论');
  await submitForm('nonproject-form', '更新会议时间');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '12h'`, '编辑会议时间后当天合计');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.nonproject-row')).some(el => el.textContent.includes('周会与讨论'))`), true);

  await setInput('day-note-input', NOTE_TEXT);
  await evaluate(`document.querySelector('[data-action="save-day-note"]').click(); true`);
  await waitFor(`Boolean(document.querySelector('.day-note-saved'))`, '工作琐事已保存');
  assert.equal(await evaluate(`document.querySelector('.day-note-input').value`), NOTE_TEXT);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).dayNotes[${JSON.stringify(TODAY)}]`), NOTE_TEXT);
  await evaluate(`document.querySelector('.day-note-card').scrollIntoView({ block: 'center' }); true`);
  await sleep(2500);
  await shot('e03-day-detail-note.png');

  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.nonproject-row')).find(el => el.textContent.includes('周会与讨论'));
    row.click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#nonproject-form')`, '删除非项目时间表单');
  await evaluate(`document.querySelector('[data-action="delete-nonproject-entry"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '删除非项目时间确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '删除这条非项目时间？');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card') && !document.querySelector('#sheet-root .sheet')`, '删除非项目时间完成');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '10h'`, '删除会议时间后当天合计');
  assert.equal(await evaluate(`document.querySelectorAll('.nonproject-row').length`), 1);
  assert.equal(await evaluate(`document.querySelector('.day-note-input').value`), NOTE_TEXT, '删除工时不应影响当天备注');

  await send('Page.reload', {});
  await waitFor(`document.querySelector('.day-hero')`, '刷新后仍在日期详情');
  assert.equal(await evaluate(`document.querySelector('.day-total strong').textContent.trim()`), '10h');
  assert.equal(await evaluate(`document.querySelectorAll('.nonproject-row').length`), 1);
  assert.equal(await evaluate(`document.querySelector('.day-note-input').value`), NOTE_TEXT);
  assert.equal(await evaluate(`Boolean(document.querySelector('.day-note-saved'))`), true);
  await setMetric(320, 568);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '320px 下日期详情不应横向溢出');
  await evaluate(`document.querySelector('.day-note-card').scrollIntoView({ block: 'center' }); true`);
  await shot('e05-day-detail-320.png');
  await setMetric(390, 844);

  console.log('5. verify totals on calendar and record pages');
  await evaluate(`document.querySelector('[data-action="go-calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '10h');
  assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), '10h');
  assert.equal(await evaluate(`document.querySelector('.period-projects-head span').textContent.trim()`), '本期 2h · 1 个项目');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.period-project-row')).length`), 1);

  await evaluate(`document.querySelector('[data-tab="dates"]').click(); true`);
  await waitFor(`document.querySelector('.date-card.is-today')`, '记录页');
  assert.equal(await evaluate(`document.querySelector('.tab[data-tab="dates"] span').textContent`), '记录');
  assert.equal(await evaluate(`document.querySelector('.date-card.is-today .hours-pill').textContent`), '10h');
  assert.equal(await evaluate(`document.querySelector('.date-card.is-today .project-group:not(.nonproject-group) .project-group-total').textContent.trim()`), '2h');
  assert.equal(await evaluate(`document.querySelector('.date-card.is-today .nonproject-group .project-group-total').textContent.trim()`), '8h');
  assert.equal(await evaluate(`document.querySelectorAll('.date-card.is-today .nonproject-row').length`), 1);
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.stat-card .stat-value')).map(el => el.textContent.trim())`),
    ['10h', '10h', '1个']
  );
  assert.equal(await evaluate(`document.querySelector('.period-projects-head span').textContent.trim()`), '本期 2h · 1 个项目');
  await sleep(2500);
  await shot('e04-record-page-nonproject.png');
  await setMetric(320, 568);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '320px 下含非项目时间的记录页不应横向溢出');
  await evaluate(`window.scrollTo(0, 0); true`);
  await shot('e06-record-page-320.png');
  await setMetric(390, 844);

  console.log('6. switch from the project entry form to non-project time');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '记一笔工时表单');
  assert.equal(await evaluate(`Boolean(document.querySelector('#entry-form [data-action="open-nonproject-entry"]'))`), true);
  await evaluate(`document.querySelector('#entry-form [data-action="open-nonproject-entry"]').click(); true`);
  await waitFor(`document.querySelector('#nonproject-form')`, '切换后的非项目时间表单');
  assert.equal(await evaluate(`document.querySelector('.sheet-title').textContent`), '记一笔非项目时间');
  assert.equal(await evaluate(`document.getElementById('nonproject-date').value`), TODAY);
  await evaluate(`document.querySelector('.sheet-close').click(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '关闭非项目时间表单');

  console.log('7. project totals stay project-only and backups include notes + non-project time');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表');
  await evaluate(`document.querySelector('.project-card').click(); true`);
  await waitFor(`document.querySelector('.detail-hero')`, '项目详情');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.detail-metric-value')).map(el => el.textContent.trim())`),
    ['10h', '2h', '8h'],
    '非项目时间不应计入项目的已用/剩余工时'
  );

  await evaluate(`document.querySelector('[data-tab="settings"]').click(); true`);
  await waitFor(`document.querySelector('.settings-stack')`, '设置页');
  await evaluate(`document.querySelector('[data-action="open-backup-text"]').click(); true`);
  await waitFor(`document.querySelector('#backup-text')`, '文本备份弹层');
  const backup = JSON.parse(await evaluate(`document.getElementById('backup-text').value`));
  assert.equal(backup.dayNotes[TODAY], NOTE_TEXT);
  assert.equal(backup.entries.filter(entry => entry.type === 'nonproject').length, 1);
  assert.equal(backup.entries.find(entry => entry.type === 'nonproject').category, '休假');
  assert.equal(backup.entries.find(entry => entry.type === 'nonproject').hours, 8);
  assert.equal(backup.entries.filter(entry => entry.type === 'project').length, 1);
  await evaluate(`document.querySelector('.sheet-close').click(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '备份弹层关闭');

  console.log('8. a project can also be created with no sub-item templates');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表（准备无模板项目）');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '无模板项目表单');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-check')).every(el => !el.checked)`), true, '每次新建项目时模板都应默认不勾选');
  await setInput('project-name', '无模板项目');
  await setInput('project-planned', '5');
  await submitForm('project-form', '创建无模板项目');
  await waitFor(`document.querySelector('.detail-name').textContent === '无模板项目'`, '无模板项目详情');
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-card').length`), 0, '不勾选模板时不应自动创建任何子条目');

  console.log('9. highlight calendar days above 8 hours');
  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '日历页（超时检查）');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').classList.contains('is-over')`), true, '10 小时应标记为超过 8 小时');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').getAttribute('aria-label').includes('超过 8 小时')`), true);
  await evaluate(`document.querySelector('.calendar-day[data-date="${SECOND_DAY}"]').click(); true`);
  await waitFor(`document.querySelector('.day-hero') && location.hash === '#/day/${SECOND_DAY}'`, '8 小时测试日详情');
  await evaluate(`document.querySelector('.day-actions [data-action="open-nonproject-entry"]').click(); true`);
  await waitFor(`document.querySelector('#nonproject-form')`, '8 小时非项目时间表单');
  await chooseRadio('category', '培训');
  await setInput('nonproject-hours', '8');
  await setInput('nonproject-note', '培训日');
  await submitForm('nonproject-form', '保存 8 小时培训');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '8h'`, '8 小时测试日合计');
  await evaluate(`document.querySelector('[data-action="go-calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历（超时检查）');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '10h');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${SECOND_DAY}"] .calendar-day-hours').textContent`), '8h');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${SECOND_DAY}"]').classList.contains('is-over')`), false, '正好 8 小时不应标记为超过 8 小时');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${SECOND_DAY}"]').classList.contains('has-hours')`), true);
  assert.notEqual(
    await evaluate(`getComputedStyle(document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours')).color`),
    await evaluate(`getComputedStyle(document.querySelector('.calendar-day[data-date="${SECOND_DAY}"] .calendar-day-hours')).color`),
    '超过 8 小时和未超过的日期工时颜色应不同'
  );
  await sleep(2600);
  await shot('e09-calendar-overtime.png');

  console.log('10. rename, remove and extend sub-item templates');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表（模板编辑）');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '带模板的项目表单');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.template-name-input')).map(el => el.value)`),
    ['DB', 'Program', 'Document']
  );
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.template-row')).find(item => item.querySelector('.template-name-input').value === 'Program');
    const input = row.querySelector('.template-name-input');
    input.value = '开发';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.template-row')).find(item => item.querySelector('.template-name-input').value === 'Document');
    row.querySelector('.template-remove').click();
    return true;
  })()`);
  await evaluate(`document.querySelector('.template-add').click(); true`);
  assert.equal(await evaluate(`(() => {
    const rows = document.querySelectorAll('.template-row');
    return rows[rows.length - 1].querySelector('.template-check').checked;
  })()`), true, '新加的子条目模板默认应勾选');
  await evaluate(`(() => {
    const rows = document.querySelectorAll('.template-row');
    const row = rows[rows.length - 1];
    const input = row.querySelector('.template-name-input');
    input.value = '需求分析';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.template-name-input')).map(el => el.value)`),
    ['DB', '开发', '需求分析']
  );
  await checkTemplate('template-Program', true);
  await setInput('template-hours-Program', '3');
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.template-row')).find(item => item.querySelector('.template-name-input').value === '需求分析');
    row.querySelector('.template-hours-input').value = '2';
    row.querySelector('.template-hours-input').dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await setInput('project-name', '自定义模板项目');
  await setInput('project-planned', '8');
  await shot('e07-custom-template-form.png');
  await submitForm('project-form', '创建自定义模板项目');
  await waitFor(`document.querySelector('.detail-name').textContent === '自定义模板项目'`, '自定义模板项目详情');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.subitem-name')).map(el => el.textContent.trim())`),
    ['开发', '需求分析']
  );
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.subitem-card .kind-badge')).map(el => el.textContent.trim())`),
    ['自定义', '自定义'],
    '改名和新增的子条目模板不应再绑定固定的 DB / Program / Document 类型'
  );

  await evaluate(`Array.from(document.querySelectorAll('.section-head .text-btn')).find(item => item.textContent.includes('添加')).click(); true`);
  await waitFor(`document.querySelector('#subitem-form')`, '添加自定义子条目表单');
  await evaluate(`(() => {
    const input = document.querySelector('#subitem-form input[name="kind"][value="Custom"]');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await setInput('subitem-name', '测试用例');
  await setInput('subitem-planned', '1');
  await submitForm('subitem-form', '添加自定义子条目');
  await waitFor(`document.querySelectorAll('.subitem-card').length === 3`, '自定义子条目已添加');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.subitem-name').textContent === '测试用例').querySelector('.kind-badge').textContent.trim()`), '自定义');
  await sleep(2600);
  await shot('e08-custom-subitems-detail.png');

  await send('Page.reload', {});
  await waitFor(`document.querySelector('.detail-name') && document.querySelector('.detail-name').textContent === '自定义模板项目'`, '刷新后自定义项目仍在');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表（模板持久化）');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '再次打开项目模板');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.template-name-input')).map(el => el.value)`),
    ['DB', '开发', '需求分析'],
    '修改、删除和新增的子条目模板应持久保存'
  );
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-check')).every(el => !el.checked)`), true, '再次打开时模板仍默认不勾选');
  await evaluate(`document.querySelector('.sheet-close').click(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '关闭项目模板表单');

  console.log('browser problems:', problems.length ? problems : 'none');
  if (problems.length) throw new Error('浏览器中出现脚本错误');
  console.log('\nUI extras test passed.');
} catch (error) {
  console.error('\nUI EXTRAS TEST FAILED:', error.message);
  try {
    console.error('page state:', await evaluate(`JSON.stringify({ hash: location.hash, title: document.title, sheet: document.querySelector('.sheet-title')?.textContent || '', error: document.querySelector('.form-error.is-visible')?.textContent || '', body: document.body.innerText.slice(0, 700) })`));
    await shot('e99-failure.png');
  } catch (_) { /* ignore */ }
  console.error('browser problems:', problems);
  process.exitCode = 1;
} finally {
  browser.ws.close();
}
