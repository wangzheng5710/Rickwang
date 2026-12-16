/*
 * Optional visual/smoke test for 工时簿.
 * Requires a running preview server (default http://127.0.0.1:8765/) and a
 * headless Chromium/Edge with remote debugging (default http://127.0.0.1:9333).
 *
 *   node tests/ui-smoke.mjs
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
function addDaysString(value, offset) {
  const [year, month, day] = value.split('-').map(Number);
  const d = new Date(year, month - 1, day + offset);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const TODAY = localDate(0);
// A second day guaranteed to be in the same calendar month as today.
const OTHER_DAY = Number(TODAY.slice(8, 10)) === 1 ? addDaysString(TODAY, 1) : addDaysString(TODAY, -1);
const DUE = localDate(16);
const monthDay = value => {
  const [, month, day] = value.split('-').map(Number);
  return `${month}月${day}日`;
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
  async function waitFor(expression, description, timeout = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await sleep(60);
    }
    throw new Error(`等待超时: ${description}`);
  }
  async function shot(name) {
    await sleep(180);
    const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const file = path.join(SCREEN_DIR, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  screenshot ${path.relative(process.cwd(), file)}`);
    return file;
  }
  async function setMetric(width, height) {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 2, mobile: true,
      screenWidth: width, screenHeight: height
    });
  }
  return { ws, send, evaluate, waitFor, shot, setMetric, problems };
}

const browser = await connect();
const { send, evaluate, waitFor, shot, setMetric, problems } = browser;

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await setMetric(390, 844);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone', acceptLanguage: 'zh-CN,zh;q=0.9' });

  console.log('1. load and reset');
  await send('Page.navigate', { url: BASE });
  await waitFor(`document.querySelector('#view .page-head')`, '页面首次加载');
  await evaluate(`(async () => {
    localStorage.clear();
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map(item => item.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.map(key => caches.delete(key)));
    return true;
  })()`);
  await send('Page.reload', { ignoreCache: true });
  await waitFor(`document.querySelector('#view .page-head')`, '重置后页面加载');
  await waitFor(`document.querySelector('#view .empty-state')`, '空状态');
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时记录');
  assert.equal(await evaluate(`document.querySelectorAll('.tabbar .tab').length`), 4);
  assert.equal(await evaluate(`document.querySelector('.tab[data-tab="dates"]').classList.contains('is-active')`), true);
  assert.equal(await evaluate(`document.querySelector('.tab[data-tab="dates"] span').textContent`), '记录');
  assert.equal(await evaluate(`Boolean(document.querySelector('.install-tip'))`), true, 'iPhone Safari 应显示添加到主屏幕提示');
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '页面不应横向溢出');
  await shot('01-date-empty.png');

  console.log('2. create project');
  await evaluate(`document.querySelector('#fab').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '新建项目表单');
  assert.equal(await evaluate(`document.querySelector('.sheet-title').textContent`), '新建项目');
  assert.equal(await evaluate(`document.querySelectorAll('.template-check').length`), 3);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-check')).every(el => !el.checked)`), true, '子条目模板默认不应勾选');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.template-hours-input')).every(el => el.disabled)`), true);
  await shot('02-new-project.png');

  await evaluate(`(() => {
    const check = (id, checked) => {
      const el = document.getElementById(id);
      el.checked = checked;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const set = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    check('template-DB', true);
    check('template-Program', true);
    check('template-Document', true);
    set('project-name', '官网改版');
    set('project-planned', '40');
    set('project-start', ${JSON.stringify(TODAY)});
    set('project-due', ${JSON.stringify(DUE)});
    set('project-note', '首页、产品页与后台管理系统的整体改版');
    set('template-hours-DB', '8');
    set('template-hours-Program', '20');
    set('template-hours-Document', '6');
    return true;
  })()`);
  await evaluate(`document.getElementById('project-form').requestSubmit(); true`);
  await sleep(200);
  const projectError = await evaluate(`(document.querySelector('#project-form .form-error.is-visible') || {}).textContent || ''`);
  assert.equal(projectError, '', '项目表单不应有校验错误');
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '项目表单关闭');
  await waitFor(`document.querySelector('.detail-hero') && location.hash.startsWith('#/projects/')`, '项目详情页');
  assert.equal(await evaluate(`document.querySelector('.detail-name').textContent`), '官网改版');
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-card').length`), 3);
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.subitem-card .kind-badge')).map(el => el.textContent.trim())`),
    ['DB', 'Program', 'Document']
  );
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.detail-metric-value')).map(el => el.textContent.trim())`),
    ['40h', '0h', '40h']
  );
  await shot('03-project-detail.png');

  console.log('3. log first entry to Program');
  await evaluate(`document.querySelector('.detail-actions [data-action="open-entry"]').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '工时表单');
  await shot('04-entry-form.png');
  await evaluate(`(() => {
    const sel = document.getElementById('entry-subitem');
    const option = Array.from(sel.options).find(item => item.textContent.includes('Program'));
    sel.value = option.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const hours = document.getElementById('entry-hours');
    hours.value = '2.5';
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('entry-note').value = '接口联调';
    return true;
  })()`);
  await evaluate(`document.getElementById('entry-form').requestSubmit(); true`);
  await sleep(200);
  assert.equal(await evaluate(`(document.querySelector('#entry-form .form-error.is-visible') || {}).textContent || ''`), '');
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '工时表单关闭');
  await waitFor(`document.querySelectorAll('.subitem-card')[1] && document.querySelectorAll('.subitem-card')[1].textContent.includes('2.5h')`, '子条目工时更新');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.detail-metric-value')).map(el => el.textContent.trim())`),
    ['40h', '2.5h', '37.5h']
  );
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-metrics'))[1].textContent.replace(/\\s+/g, ' ').trim()`), '计划 20h 已用 2.5h 剩余 17.5h');
  await shot('05-project-detail-after-entry.png');

  console.log('4. verify the V1.1 date page and add a direct entry');
  await evaluate(`document.querySelector('[data-tab="dates"]').click(); true`);
  await waitFor(`document.querySelector('.date-card.is-today')`, '日期页');
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时记录');
  assert.equal(await evaluate(`document.querySelector('.period-tab[data-period="week"]').classList.contains('is-active')`), true, '日期页默认应为 7 日视图');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '本周');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.stat-label')).map(el => el.textContent.trim())`),
    ['7日工时', '今日工时', '进行中项目']
  );
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.stat-card .stat-value')).map(el => el.textContent.trim())`),
    ['2.5h', '2.5h', '1个']
  );
  assert.equal(await evaluate(`document.querySelectorAll('.date-card').length`), 1);
  assert.equal(await evaluate(`document.querySelector('.date-card.is-today .hours-pill').textContent`), '2.5h');
  assert.equal(await evaluate(`document.querySelector('.date-card.is-today .project-group-name').textContent`), '官网改版');
  assert.equal(await evaluate(`document.querySelector('.date-card.is-today .entry-row').textContent.includes('接口联调')`), true);
  await shot('06-date-page.png');

  await evaluate(`document.querySelector('.date-card.is-today .date-add').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '日期页记工时表单');
  await evaluate(`(() => {
    const subitem = document.getElementById('entry-subitem');
    subitem.value = '';
    subitem.dispatchEvent(new Event('change', { bubbles: true }));
    const hours = document.getElementById('entry-hours');
    hours.value = '1';
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('entry-note').value = '需求沟通';
    return true;
  })()`);
  await evaluate(`document.getElementById('entry-form').requestSubmit(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '日期页记工时表单关闭');
  await waitFor(`document.querySelector('.date-card.is-today .hours-pill').textContent === '3.5h'`, '日期页今日工时更新');
  assert.equal(await evaluate(`document.querySelectorAll('.date-card.is-today .entry-row').length`), 2);
  await evaluate(`document.querySelector('.install-tip [data-action="dismiss-install-tip"]')?.click(); true`);
  await shot('06b-date-page-two-entries.png');

  console.log('4b. open the separate calendar page and a day detail');
  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '日历页');
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时日历');
  assert.equal(await evaluate(`document.querySelector('.tab[data-tab="calendar"]').classList.contains('is-active')`), true);
  assert.equal(await evaluate(`document.querySelector('.period-tab[data-period="month"]').classList.contains('is-active')`), true, '日历页默认应显示当月');
  assert.equal(await evaluate(`document.querySelector('.period-current').textContent`), '当月');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '3.5h');
  assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), '3.5h');
  assert.equal(await evaluate(`document.querySelector('.calendar-head-meta').textContent.trim()`), '1 天有记录 · 1 个项目');
  await shot('07-calendar-page.png');

  await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').click(); true`);
  await waitFor(`document.querySelector('.day-hero') && location.hash === '#/day/${TODAY}'`, '日期详情页');
  assert.ok((await evaluate(`document.querySelector('.day-title').textContent.replace(/\\s+/g, '')`)).startsWith(monthDay(TODAY)));
  assert.equal(await evaluate(`document.querySelector('.tab[data-tab="calendar"]').classList.contains('is-active')`), true, '日期详情页应归属日历标签');
  assert.equal(await evaluate(`document.querySelector('.day-total strong').textContent.trim()`), '3.5h');
  assert.equal(await evaluate(`document.querySelector('.day-detail-card .project-group-name').textContent`), '官网改版');
  assert.equal(await evaluate(`document.querySelectorAll('.day-detail-card .entry-row').length`), 2);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.day-detail-card .entry-note')).some(el => el.textContent.includes('需求沟通'))`), true);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.day-detail-card .entry-note')).some(el => el.textContent.includes('接口联调'))`), true);
  await shot('07b-day-detail.png');
  await evaluate(`document.querySelector('[data-action="go-calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历');

  console.log('5. open an empty day, add DB work, then compare the date page');
  await evaluate(`document.querySelector('.calendar-day[data-date="${OTHER_DAY}"]').click(); true`);
  await waitFor(`document.querySelector('.day-hero') && location.hash === '#/day/${OTHER_DAY}'`, '空白日期详情页');
  assert.equal(await evaluate(`Boolean(document.querySelector('.day-empty-state'))`), true);
  assert.equal(await evaluate(`document.querySelector('.day-total strong').textContent.trim()`), '0h');
  await evaluate(`document.querySelector('.day-actions [data-action="open-entry"]').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '另一日记工时表单');
  assert.equal(await evaluate(`document.getElementById('entry-date').value`), OTHER_DAY);
  await evaluate(`(() => {
    const sel = document.getElementById('entry-subitem');
    const option = Array.from(sel.options).find(item => item.textContent.includes('DB'));
    sel.value = option.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const hours = document.getElementById('entry-hours');
    hours.value = '1.5';
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('entry-note').value = 'Design Basis 梳理';
    return true;
  })()`);
  await evaluate(`document.getElementById('entry-form').requestSubmit(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '另一日详情记工时关闭');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '1.5h'`, '空白日期工时更新');
  assert.equal(await evaluate(`document.querySelector('.day-detail-card .entry-row .entry-name').textContent.trim()`), 'Design Basis');
  assert.equal(await evaluate(`document.querySelector('.day-detail-card .entry-row').textContent.includes('Design Basis 梳理')`), true);
  assert.equal(await evaluate(`document.querySelector('.day-detail-card .entry-row .kind-badge').textContent.trim()`), 'DB');
  await shot('08-day-detail-db.png');
  await evaluate(`document.querySelector('[data-action="go-calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历');
  await waitFor(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent === '3.5h'`, '日历中的今日工时保持');
  await waitFor(`document.querySelector('.calendar-day[data-date="${OTHER_DAY}"] .calendar-day-hours').textContent === '1.5h'`, '日历中的另一日工时更新');
  assert.equal(await evaluate(`document.querySelector('.calendar-head-value').textContent.trim()`), '5h');
  assert.equal(await evaluate(`document.querySelector('.calendar-head-meta').textContent.trim()`), '2 天有记录 · 1 个项目');
  await shot('08b-calendar-two-days.png');

  await evaluate(`document.querySelector('[data-tab="dates"]').click(); true`);
  await waitFor(`document.querySelector('.date-card')`, '返回日期页');
  await evaluate(`document.querySelector('.period-tab[data-period="month"]').click(); true`);
  await waitFor(`document.querySelector('.period-tab[data-period="month"]').classList.contains('is-active')`, '日期页切到 30 日');
  await waitFor(`document.querySelectorAll('.date-card').length === 2`, '日期页按日期列出两天');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.date-title')).map(el => el.textContent.replace('今天', '').replace('未来', '').trim())`),
    [monthDay(TODAY), monthDay(OTHER_DAY)]
  );
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.date-card .hours-pill')).map(el => el.textContent)`),
    ['3.5h', '1.5h']
  );
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.date-card .entry-row')).some(el => el.textContent.includes('接口联调'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-card'))`), false, '日期页不应出现日历网格');
  await shot('09-date-page-two-days.png');

  console.log('6. reload and verify persistence');
  await send('Page.reload', {});
  await waitFor(`document.querySelectorAll('.date-card').length === 2`, '刷新后日期页仍在');
  assert.equal(await evaluate(`document.querySelector('.period-tab[data-period="month"]').classList.contains('is-active')`), true);
  assert.equal(await evaluate(`document.querySelectorAll('.date-card .hours-pill')[0].textContent`), '3.5h');
  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '刷新后日历仍在');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '3.5h');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${OTHER_DAY}"] .calendar-day-hours').textContent`), '1.5h');
  assert.equal(await evaluate(`Boolean(document.querySelector('.install-tip'))`), false, '关闭安装提示后不再显示');

  console.log('7. projects tab summary');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表');
  assert.equal(await evaluate(`document.querySelector('.project-card-name').textContent`), '官网改版');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.project-card .pstat-value')).map(el => el.textContent.trim())`),
    ['40h', '5h', '35h']
  );
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.stat-card .stat-value')).map(el => el.textContent.trim())`),
    ['40h', '5h', '35h']
  );
  await shot('08-projects-list.png');

  await evaluate(`document.querySelector('.project-card').click(); true`);
  await waitFor(`document.querySelector('.detail-hero')`, '项目详情');
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-card').length`), 3);
  await shot('09-project-detail-list.png');

  console.log('8. complete a subitem and the project');
  await sleep(2700);
  await evaluate(`window.scrollTo(0, 560); true`);
  await shot('10-project-detail-lower.png');
  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('Program'));
    card.querySelector('.toggle-done-btn').click();
    return true;
  })()`);
  await waitFor(`Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('Program')).querySelector('.status-chip').textContent.trim() === '已完成'`, 'Program 子条目已完成');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.kind-badge').textContent.includes('Program')).querySelector('.toggle-done-btn').classList.contains('is-done')`), true);

  await evaluate(`document.querySelector('.detail-actions [data-action="toggle-project-done"]').click(); true`);
  await waitFor(`document.querySelector('.detail-title-main .status-chip').textContent.trim() === '已完成'`, '项目标记完成');
  assert.equal(await evaluate(`document.querySelector('.detail-actions [data-action="toggle-project-done"]').textContent.includes('重新开启')`), true);
  await evaluate(`window.scrollTo(0, 0); true`);
  await shot('11-project-complete.png');

  await sleep(2700);
  await evaluate(`document.querySelector('.detail-actions [data-action="toggle-project-done"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '重新开启确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '重新开启项目？');
  await evaluate(`document.querySelector('[data-confirm="cancel"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card')`, '取消确认框');
  assert.equal(await evaluate(`document.querySelector('.detail-title-main .status-chip').textContent.trim()`), '已完成');

  await evaluate(`document.querySelector('.detail-actions [data-action="toggle-project-done"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '重新开启确认框（确认）');
  await shot('12-reopen-confirm.png');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card')`, '确认框关闭');
  await waitFor(`document.querySelector('.detail-title-main .status-chip').textContent.trim() === '进行中'`, '项目恢复进行中');
  assert.equal(await evaluate(`document.querySelectorAll('.detail-meta strong')[2].textContent.trim()`), '未设置');

  console.log('9. edit project');
  await evaluate(`document.querySelector('.detail-topbar [data-action="edit-project"]').click(); true`);
  await waitFor(`document.querySelector('#project-form')`, '编辑项目表单');
  assert.equal(await evaluate(`document.getElementById('project-name').value`), '官网改版');
  assert.equal(await evaluate(`document.getElementById('project-planned').value`), '40');
  await evaluate(`(() => {
    const set = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('project-name', '官网改版 2.0');
    set('project-planned', '50');
    return true;
  })()`);
  await evaluate(`document.getElementById('project-form').requestSubmit(); true`);
  await sleep(200);
  assert.equal(await evaluate(`(document.querySelector('#project-form .form-error.is-visible') || {}).textContent || ''`), '');
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '编辑项目表单关闭');
  await waitFor(`document.querySelector('.detail-name').textContent === '官网改版 2.0'`, '项目改名生效');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.detail-metric-value')).map(el => el.textContent.trim())`),
    ['50h', '5h', '45h']
  );
  assert.equal(await evaluate(`document.querySelectorAll('.subitem-card').length`), 3);

  console.log('10. add, log and delete a custom subitem');
  await evaluate(`Array.from(document.querySelectorAll('.section-head .text-btn')).find(item => item.textContent.includes('添加')).click(); true`);
  await waitFor(`document.querySelector('#subitem-form')`, '添加子条目表单');
  assert.equal(await evaluate(`document.querySelector('input[name="kind"]:checked').value`), 'Program');
  await shot('13-subitem-form.png');
  await evaluate(`(() => {
    const set = (id, value) => {
      const el = document.getElementById(id);
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('subitem-name', '测试与上线');
    set('subitem-planned', '10');
    return true;
  })()`);
  await evaluate(`document.getElementById('subitem-form').requestSubmit(); true`);
  await sleep(200);
  assert.equal(await evaluate(`(document.querySelector('#subitem-form .form-error.is-visible') || {}).textContent || ''`), '');
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '添加子条目表单关闭');
  await waitFor(`document.querySelectorAll('.subitem-card').length === 4`, '子条目数量更新');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.subitem-name')).some(el => el.textContent === '测试与上线')`), true);

  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.subitem-name').textContent === '测试与上线');
    card.querySelector('[data-action="open-entry"]').click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#entry-form')`, '自定义子条目记工时表单');
  await evaluate(`(() => {
    const sel = document.getElementById('entry-subitem');
    const option = Array.from(sel.options).find(item => item.textContent.includes('测试与上线'));
    sel.value = option.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const hours = document.getElementById('entry-hours');
    hours.value = '1';
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('entry-note').value = '回归测试';
    return true;
  })()`);
  await evaluate(`document.getElementById('entry-form').requestSubmit(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '自定义子条目工时表单关闭');
  await waitFor(`document.querySelectorAll('.detail-metric-value')[1].textContent.trim() === '6h'`, '项目已用工时变为 6h');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.detail-metric-value')).map(el => el.textContent.trim())`),
    ['50h', '6h', '44h']
  );

  await evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.subitem-card')).find(item => item.querySelector('.subitem-name').textContent === '测试与上线');
    card.querySelector('.subitem-main').click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#subitem-form')`, '编辑自定义子条目表单');
  await evaluate(`document.querySelector('[data-action="delete-subitem"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '删除子条目确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '删除这个子条目？');
  assert.equal(await evaluate(`document.querySelector('.confirm-message').textContent.includes('1 条工时记录')`), true);
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card') && !document.querySelector('#sheet-root .sheet')`, '删除子条目完成');
  await waitFor(`document.querySelectorAll('.subitem-card').length === 3`, '子条目数量恢复');
  await waitFor(`document.querySelectorAll('.detail-metric-value')[1].textContent.trim() === '5h'`, '删除子条目后项目工时回落');
  assert.equal(await evaluate(`localStorage.getItem('worklog.v1').includes('回归测试')`), false);

  console.log('11. edit and delete entries from a date detail');
  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历');
  await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').click(); true`);
  await waitFor(`document.querySelector('.day-hero')`, '今日详情');
  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.day-detail-card .entry-row')).find(item => item.textContent.includes('需求沟通'));
    row.click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#entry-form')`, '编辑工时表单');
  assert.equal(await evaluate(`document.getElementById('entry-hours').value`), '1');
  await evaluate(`(() => {
    const hours = document.getElementById('entry-hours');
    hours.value = '1.5';
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('entry-note').value = '需求沟通与评审';
    return true;
  })()`);
  await evaluate(`document.getElementById('entry-form').requestSubmit(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '工时编辑表单关闭');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '4h'`, '当日工时更新为 4h');

  await evaluate(`document.querySelector('.day-actions [data-action="open-entry"]').click(); true`);
  await waitFor(`document.querySelector('#entry-form')`, '临时工时表单');
  await evaluate(`(() => {
    const sel = document.getElementById('entry-subitem');
    const option = Array.from(sel.options).find(item => item.textContent.includes('Document'));
    sel.value = option.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const hours = document.getElementById('entry-hours');
    hours.value = '0.5';
    hours.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('entry-note').value = '临时记录';
    return true;
  })()`);
  await evaluate(`document.getElementById('entry-form').requestSubmit(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '临时工时表单关闭');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '4.5h'`, '当日工时变为 4.5h');

  await evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.day-detail-card .entry-row')).find(item => item.textContent.includes('临时记录'));
    row.click();
    return true;
  })()`);
  await waitFor(`document.querySelector('#entry-form')`, '删除工时表单');
  await evaluate(`document.querySelector('[data-action="delete-entry"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '删除工时确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '删除这条工时记录？');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card') && !document.querySelector('#sheet-root .sheet')`, '删除工时完成');
  await waitFor(`document.querySelector('.day-total strong').textContent.trim() === '4h'`, '当日工时回落为 4h');
  assert.equal(await evaluate(`document.querySelectorAll('.day-detail-card .entry-row').length`), 2);
  await sleep(2600);
  await shot('14b-day-detail-after-edits.png');
  await evaluate(`document.querySelector('[data-action="go-calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历');
  await waitFor(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent === '4h'`, '日历中的今日工时更新为 4h');
  await shot('14-calendar-after-edits.png');

  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '项目列表');
  await waitFor(`document.querySelector('.project-card-name').textContent === '官网改版 2.0'`, '项目列表中显示新名称');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.project-card .pstat-value')).map(el => el.textContent.trim())`),
    ['50h', '5.5h', '44.5h']
  );
  await evaluate(`document.querySelector('.project-card').click(); true`);
  await waitFor(`document.querySelector('.detail-hero')`, '项目详情');
  assert.deepEqual(
    await evaluate(`Array.from(document.querySelectorAll('.detail-metric-value')).map(el => el.textContent.trim())`),
    ['50h', '5.5h', '44.5h']
  );
  await evaluate(`window.scrollTo(0, document.body.scrollHeight); true`);
  await shot('15-project-detail-bottom.png');

  console.log('12. settings, backup text, clear and restore');
  await evaluate(`document.querySelector('[data-tab="settings"]').click(); true`);
  await waitFor(`document.querySelector('.settings-stack')`, '设置页');
  assert.equal(await evaluate(`Boolean(document.querySelector('#fab').hidden)`), true, '设置页隐藏悬浮按钮');
  const storageCells = await evaluate(`Array.from(document.querySelectorAll('.storage-cell')).map(el => el.querySelector('strong').textContent.trim() + ' / ' + el.querySelector('span').textContent.trim())`);
  assert.deepEqual(storageCells.slice(0, 2), ['1 / 项目', '3 / 工时记录']);
  assert.match(storageCells[2], /^(\d+(\.\d+)? (B|KB|MB)) \/ 占用空间$/);
  await shot('16-settings.png');

  await evaluate(`document.querySelector('[data-action="open-backup-text"]').click(); true`);
  await waitFor(`document.querySelector('#backup-text')`, '文本备份弹层');
  const backupText = await evaluate(`document.getElementById('backup-text').value`);
  const backupData = JSON.parse(backupText);
  assert.equal(backupData.projects.length, 1);
  assert.equal(backupData.entries.length, 3);
  assert.equal(backupData.projects[0].plannedHours, 50);
  await shot('17-backup-text.png');
  await evaluate(`document.querySelector('.sheet-close').click(); true`);
  await waitFor(`!document.querySelector('#sheet-root .sheet')`, '文本备份弹层关闭');

  await evaluate(`document.querySelector('[data-action="clear-data"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '清空确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '清空所有数据？');
  await shot('18-clear-confirm.png');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card')`, '清空确认框关闭');
  await waitFor(`document.querySelector('#view .empty-state') && location.hash === '#/dates'`, '清空后显示引导页');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects.length`), 0);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).entries.length`), 0);
  await sleep(2600);
  await shot('19-cleared.png');

  await evaluate(`document.querySelector('[data-tab="settings"]').click(); true`);
  await waitFor(`document.querySelector('.settings-stack')`, '设置页');
  await evaluate(`document.querySelector('[data-action="open-backup-text"]').click(); true`);
  await waitFor(`document.querySelector('#backup-text')`, '文本备份弹层（恢复）');
  await evaluate(`(() => {
    const textarea = document.getElementById('backup-text');
    textarea.value = ${JSON.stringify(backupText)};
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await evaluate(`document.querySelector('[data-action="restore-backup-text"]').click(); true`);
  await waitFor(`document.querySelector('.confirm-card')`, '恢复确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '恢复这份备份？');
  await shot('20-restore-confirm.png');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card') && !document.querySelector('#sheet-root .sheet')`, '恢复完成');
  await waitFor(`JSON.parse(localStorage.getItem('worklog.v1')).projects.length === 1`, '项目已恢复');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).entries.length`), 3);
  await shot('21-settings-restored.png');

  await evaluate(`document.querySelector('[data-tab="dates"]').click(); true`);
  await waitFor(`document.querySelectorAll('.date-card').length === 2`, '恢复后日期页');
  assert.equal(await evaluate(`document.querySelectorAll('.date-card .hours-pill')[0].textContent`), '4h');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.date-card .entry-note')).some(el => el.textContent.includes('需求沟通与评审'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('.calendar-card'))`), false);
  await shot('22a-restored-date-page.png');

  await evaluate(`document.querySelector('[data-tab="calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '恢复后日历页');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '4h');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${OTHER_DAY}"] .calendar-day-hours').textContent`), '1.5h');
  await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"]').click(); true`);
  await waitFor(`document.querySelector('.day-hero')`, '恢复后今日详情');
  assert.equal(await evaluate(`document.querySelector('.day-total strong').textContent.trim()`), '4h');
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.day-detail-card .entry-note')).some(el => el.textContent.includes('需求沟通与评审'))`), true);
  await evaluate(`document.querySelector('[data-action="go-calendar"]').click(); true`);
  await waitFor(`document.querySelector('.calendar-card')`, '返回日历');
  await sleep(2600);
  await shot('22-restored-calendar.png');

  console.log('13. service worker and offline reload');
  const swState = await evaluate(`(async () => {
    if (!('serviceWorker' in navigator)) return { supported: false };
    const registration = await navigator.serviceWorker.ready;
    for (let i = 0; i < 60 && !navigator.serviceWorker.controller; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const keys = await caches.keys();
    let cached = 0;
    if (keys.length) {
      const cache = await caches.open(keys[0]);
      cached = (await cache.keys()).length;
    }
    return {
      supported: true,
      active: Boolean(registration.active),
      controller: Boolean(navigator.serviceWorker.controller),
      keys,
      cached
    };
  })()`);
  console.log('  service worker:', JSON.stringify(swState));
  assert.equal(swState.supported, true);
  assert.equal(swState.active, true);
  assert.equal(swState.keys.includes('worklog-v1.5.0'), true, '离线缓存应使用当前缓存版本');
  assert.ok(swState.cached >= 10, '离线缓存应包含应用资源');
  if (!swState.controller) {
    await send('Page.reload', {});
    await waitFor(`document.querySelector('.calendar-card')`, '重新加载以接管页面');
    await waitFor(`navigator.serviceWorker.controller !== null`, 'Service Worker 接管页面');
  }
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0, connectionType: 'none' });
  await send('Page.reload', {});
  await waitFor(`document.querySelector('.calendar-card')`, '离线刷新后页面仍可用', 10000);
  assert.equal(await evaluate(`document.querySelector('.page-title').textContent`), '工时日历');
  assert.equal(await evaluate(`document.querySelector('.calendar-day[data-date="${TODAY}"] .calendar-day-hours').textContent`), '4h');
  await shot('23-offline.png');
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'wifi' });
  await send('Page.reload', {});
  await waitFor(`document.querySelector('.calendar-card')`, '恢复联网后页面加载');

  console.log('14. dark mode and narrow viewport');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await sleep(150);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true);
  await shot('24-date-dark.png');
  await evaluate(`document.querySelector('[data-tab="projects"]').click(); true`);
  await waitFor(`document.querySelector('.project-card')`, '暗色项目列表');
  await evaluate(`document.querySelector('.project-card').click(); true`);
  await waitFor(`document.querySelector('.detail-hero')`, '暗色项目详情');
  await sleep(150);
  await shot('25-project-dark.png');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await sleep(150);
  await setMetric(320, 568);
  await sleep(250);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '320px 宽度不应横向溢出');
  await shot('26-project-320.png');
  await setMetric(430, 932);
  await sleep(250);
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, '430px 宽度不应横向溢出');
  await setMetric(390, 844);

  console.log('browser problems:', problems.length ? problems : 'none');
  if (problems.length) throw new Error('浏览器中出现脚本错误');
  console.log('\nUI smoke test passed (part 1).');
} catch (error) {
  console.error('\nUI TEST FAILED:', error.message);
  try {
    await shot('99-failure.png');
    console.error('page state:', await evaluate(`JSON.stringify({ hash: location.hash, title: document.title, sheet: document.querySelector('.sheet-title')?.textContent || '', error: document.querySelector('.form-error.is-visible')?.textContent || '', body: document.body.innerText.slice(0, 600) })`));
  } catch (_) { /* ignore */ }
  console.error('browser problems:', problems);
  process.exitCode = 1;
} finally {
  browser.ws.close();
}
