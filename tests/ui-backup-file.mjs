/*
 * Extra browser check for JSON export/import. Requires the preview server and
 * headless Edge (same setup as ui-smoke.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// A fresh directory per run avoids stale/locked downloads from earlier runs.
const DOWNLOAD_DIR = path.join(__dirname, `downloads-${Date.now()}`);
fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8765/';
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9333';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const list = await (await fetch(`${CDP}/json/list`)).json();
const page = list.find(target => target.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', event => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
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
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  return response.result.value;
}
async function waitFor(expression, description, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await sleep(80);
  }
  throw new Error(`等待超时: ${description}`);
}

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: `${BASE}#/settings` });
  await waitFor(`document.querySelector('.settings-stack')`, '设置页');
  const baseline = JSON.parse(await evaluate(`localStorage.getItem('worklog.v1')`));

  console.log('1. export JSON through the button');
  let downloadMode = 'Browser.setDownloadBehavior';
  try {
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
  } catch (error) {
    downloadMode = 'Page.setDownloadBehavior';
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });
  }
  console.log('  using', downloadMode);
  await evaluate(`document.querySelector('[data-action="export-backup"]').click(); true`);
  let exported = null;
  for (let i = 0; i < 60; i += 1) {
    const files = fs.readdirSync(DOWNLOAD_DIR).filter(name => name.endsWith('.json'));
    if (files.length) {
      exported = path.join(DOWNLOAD_DIR, files[0]);
      break;
    }
    await sleep(100);
  }
  assert.ok(exported, '应下载一个 JSON 备份文件');
  await sleep(200);
  const exportedData = JSON.parse(fs.readFileSync(exported, 'utf8'));
  assert.equal(exportedData.projects.length, baseline.projects.length);
  assert.equal(exportedData.entries.length, baseline.entries.length);
  console.log('  exported', path.basename(exported), `${exportedData.projects.length} project(s), ${exportedData.entries.length} entry(ies)`);

  console.log('2. import a modified JSON via the hidden file input');
  exportedData.projects[0].name = '导入验证项目';
  exportedData.projects[0].plannedHours = 66;
  const importFile = path.join(DOWNLOAD_DIR, 'import-test.json');
  fs.writeFileSync(importFile, JSON.stringify(exportedData, null, 2), 'utf8');

  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  await evaluate(`document.querySelector('[data-action="import-backup"]').click(); true`);
  await waitFor(`document.querySelector('input[type="file"]')`, '隐藏的文件选择框');
  await evaluate(`(async () => {
    const input = document.querySelector('input[type="file"]');
    const response = await fetch('data:application/json;base64,${Buffer.from(JSON.stringify(exportedData)).toString('base64')}');
    const blob = await response.blob();
    const file = new File([blob], 'import-test.json', { type: 'application/json' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(`document.querySelector('.confirm-card')`, '导入确认框');
  assert.equal(await evaluate(`document.querySelector('.confirm-title').textContent`), '恢复这份备份？');
  await evaluate(`document.querySelector('[data-confirm="ok"]').click(); true`);
  await waitFor(`!document.querySelector('.confirm-card')`, '导入确认框关闭');
  await waitFor(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].name === '导入验证项目'`, '导入后的项目名称生效');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('worklog.v1')).projects[0].plannedHours`), 66);

  console.log('3. restore the original state');
  await evaluate(`localStorage.setItem('worklog.v1', ${JSON.stringify(JSON.stringify(baseline))}); true`);
  await send('Page.navigate', { url: `${BASE}#/settings` });
  await waitFor(`document.querySelector('.settings-stack')`, '设置页');
  console.log('\nBackup file test passed.');
} catch (error) {
  console.error('\nBACKUP FILE TEST FAILED:', error.message);
  try {
    console.error(await evaluate(`JSON.stringify({ hash: location.hash, sheet: document.querySelector('.sheet-title')?.textContent || '', confirm: document.querySelector('.confirm-title')?.textContent || '', inputs: document.querySelectorAll('input[type=file]').length })`));
  } catch (_) { /* ignore */ }
  process.exitCode = 1;
} finally {
  ws.close();
}
