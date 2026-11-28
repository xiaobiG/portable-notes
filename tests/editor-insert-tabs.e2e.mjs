import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { findBrowser } from './helpers/browser.mjs';
import { startTestServer } from './helpers/http-server.mjs';
import { pasteImage } from './helpers/files.mjs';
let server, browser;
before(async () => { server = await startTestServer('dist/pages'); browser = await chromium.launch({executablePath:findBrowser(),headless:true}); });
after(async () => { await browser?.close(); await server?.close(); });
async function pageFor(run) {
  const context = await browser.newContext({acceptDownloads:true});
  await context.addInitScript(() => { window.showSaveFilePicker = async () => ({ createWritable: async () => ({ write: async text => { window.__exported = text; }, close: async () => {} }) }); });
  const page = await context.newPage(); const errors=[]; page.on('pageerror', e=>errors.push(e.message));
  try { await page.goto(server.origin + '/portable-notes.html', {waitUntil:'networkidle'}); await run(page); assert.deepEqual(errors, []); }
  finally { await context.close(); }
}
test('插入表格在即时编辑可用，源码模式可插入并撤销', () => pageFor(async page => {
  await page.locator('#insertTableBtn').click();
  await page.locator('#tableRows').fill('4'); await page.locator('#tableColumns').fill('2');
  await page.locator('#insertTableForm button[type=submit]').click();
  await page.locator('#liveEditor table').waitFor();
  assert.equal(await page.locator('#liveEditor table tr').count(),4);
  assert.equal(await page.locator('#liveEditor table th').count(),2);
  await page.locator('#editModeBtn').click();
  const edit=page.locator('#editorText'); await edit.fill('正文'); await edit.evaluate(e=>e.setSelectionRange(e.value.length,e.value.length));
  await page.locator('#insertTableBtn').click(); await page.locator('#tableRows').fill('2'); await page.locator('#tableColumns').fill('2');
  await page.locator('#insertTableForm button[type=submit]').click();
  assert.match(await edit.inputValue(), /^正文\n\n\| 表头 1 \| 表头 2 \|/);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z'); assert.equal(await edit.inputValue(),'正文');
}));
test('粘贴图片内嵌正文，渲染、导出、刷新和撤销均有效', () => pageFor(async page => {
  await page.locator('#editModeBtn').click(); const edit=page.locator('#editorText'); await edit.fill('图片：');
  await edit.evaluate(e=>e.setSelectionRange(e.value.length,e.value.length)); await pasteImage(page);
  await page.waitForFunction(()=>document.querySelector('#editorText').value.includes('data:image/png;base64,'));
  const source=await edit.inputValue(); assert.match(source,/^图片：!\[图片\]\(data:image\/png;base64,/);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  assert.equal(await edit.inputValue(), '图片：');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
  assert.equal(await edit.inputValue(), source);
  await page.locator('#liveModeBtn').click(); await page.locator('.live-image').waitFor();
  await page.getByRole('button', { name: '删除图片' }).click();
  assert.equal(await page.locator('.live-image').count(), 0);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.locator('.live-image').waitFor();
  await page.locator('#previewModeBtn').click(); assert.equal(await page.locator('#markdownPreview img').count(),1);
  await page.locator('#saveFileBtn').click();
  await page.waitForFunction(() => window.__exported); assert.equal(await page.evaluate(() => window.__exported),source);
  await page.waitForFunction(()=>document.querySelector('#saveState').textContent==='SAVED');
  await page.reload({waitUntil:'networkidle'}); await page.locator('#editModeBtn').click(); assert.equal(await edit.inputValue(),source);
}));
test('源码代码块内拒绝插入表格，正文保持原样', () => pageFor(async page => {
  await page.locator('#editModeBtn').click();
  const edit = page.locator('#editorText'); await edit.fill('```\n代码\n```');
  await edit.evaluate(e => e.setSelectionRange(5, 5));
  await page.locator('#insertTableBtn').click();
  assert.equal(await page.locator('#insertTableDialog').evaluate(e => e.open), false);
  assert.equal(await edit.inputValue(), '```\n代码\n```');
}));
test('后台标签保存失败时批量关闭不丢失任何标签', () => pageFor(async page => {
  await page.locator('#titleInput').fill('Failed A');
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
  await page.locator('#newBtn').click(); await page.locator('#titleInput').fill('Current B');
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (value?.title === 'Failed A') throw new DOMException('quota', 'QuotaExceededError');
      return original.call(this, value, ...args);
    };
  });
  await page.locator('.workspace-tab', {hasText:'Failed A'}).locator('.tab-menu').click();
  await page.locator('.tab-menu-popover [data-color=blue]').click();
  await page.locator('.workspace-tab.save-error', {hasText:'Failed A'}).waitFor();
  await page.locator('.workspace-tab', {hasText:'Current B'}).locator('.tab-menu').click();
  await page.locator('[data-action=close-all]').click();
  await page.getByText('部分标签保存失败，请先重试', {exact:true}).waitFor();
  assert.equal(await page.locator('.workspace-tab').count(), 2);
}));
test('批量关闭保留固定标签，以右键标签为参照并恢复工作区', () => pageFor(async page => {
  await page.locator('#titleInput').fill('A');
  await page.locator('.workspace-tab .tab-menu').click(); await page.locator('[data-action=pin]').click();
  await page.locator('#newBtn').click(); await page.locator('#titleInput').fill('B');
  await page.locator('#newBtn').click(); await page.locator('#titleInput').fill('C');
  await page.locator('.workspace-tab',{hasText:'B'}).click({button:'right'}); await page.locator('[data-action=close-others]').click();
  await page.waitForFunction(() => document.querySelectorAll('.workspace-tab').length === 2); assert.equal(await page.locator('#titleInput').inputValue(),'B');
  await page.locator('.workspace-tab',{hasText:'B'}).click({button:'right'}); await page.locator('[data-action=close-all]').click();
  await page.waitForFunction(() => document.querySelectorAll('.workspace-tab').length === 1); assert.equal(await page.locator('#titleInput').inputValue(),'A');
  await page.reload({waitUntil:'networkidle'}); assert.equal(await page.locator('.workspace-tab').count(),1); assert.equal(await page.locator('#titleInput').inputValue(),'A');
}));
