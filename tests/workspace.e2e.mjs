import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { startTestServer } from './helpers/http-server.mjs';
import { findBrowser } from './helpers/browser.mjs';
import { pasteImage } from './helpers/files.mjs';

const chrome = findBrowser();
let server;
before(async () => { server = await startTestServer('dist/pages'); });
after(async () => { if (server) await server.close(); });

async function openPage(viewport = { width: 1440, height: 900 }) {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
  return { browser, context, page, errors };
}

test('多标签切换、固定、颜色备份和刷新恢复', async () => {
  const { browser, page, errors } = await openPage();
  try {
    await page.locator('#titleInput').fill('First');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('first text');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Second');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('second text');
    const first = page.locator('.workspace-tab', { hasText: 'First' });
    const second = page.locator('.workspace-tab', { hasText: 'Second' });
    await first.locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#editorText').value === 'first text');
    assert.equal(await page.locator('#editorText').inputValue(), 'first text');
    await first.locator('.tab-menu').click();
    await page.locator('.tab-menu-popover [data-action="pin"]').click();
    await first.locator('.tab-menu').click();
    await page.locator('.tab-menu-popover [data-color="blue"]').click();
    await page.waitForFunction(() => document.querySelector('.workspace-tab')?.style.getPropertyValue('--tab-color') === '#5687c5');
    await second.locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#editorText').value === 'second text');
    assert.equal(await page.locator('#editorText').inputValue(), 'second text');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('.workspace-tab').count(), 2);
    assert.equal(await page.locator('#editorText').inputValue(), 'second text');
    assert.equal(await first.locator('.tab-close').count(), 0);
    assert.equal(await first.evaluate(el => el.style.getPropertyValue('--tab-color')), '#5687c5');
    const event = page.waitForEvent('download');
    await page.locator('#exportBtn').click();
    const backup = JSON.parse(await fsp.readFile(await (await event).path(), 'utf8'));
    assert.equal(backup.notes.find(note => note.title === 'First').tabColor, 'blue');
    const importedContext = await browser.newContext();
    const imported = await importedContext.newPage();
    await imported.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await imported.locator('#importInput').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    await imported.locator('#confirmImportBtn').click();
    await imported.locator('#noteList .note-item', { hasText: 'First' }).click();
    await imported.waitForFunction(() => document.querySelector('#titleInput')?.value === 'First');
    assert.equal(await imported.locator('.workspace-tab', { hasText: 'First' }).evaluate(el => el.style.getPropertyValue('--tab-color')), '#5687c5');
    await importedContext.close();
    await second.locator('.tab-close').click();
    await page.waitForFunction(() => document.querySelector('#editorText').value === 'first text');
    assert.equal(await page.locator('#editorText').inputValue(), 'first text');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('集合分列和键盘排序在刷新后保持', async () => {
  const { browser, page, errors } = await openPage();
  try {
    for (const name of ['Alpha', 'Beta']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
    }
    await page.locator('.collection-row', { hasText: 'Alpha' }).locator('.collection-toggle').click();
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Alpha note');
    await page.locator('.collection-row', { hasText: 'Beta' }).locator('.collection-toggle').click();
    assert.equal(await page.locator('#documentListTitle').textContent(), 'Beta');
    assert.equal(await page.locator('#titleInput').inputValue(), 'Alpha note');
    const handle = page.locator('.collection-row', { hasText: 'Beta' }).locator('.drag-handle');
    await handle.focus(); await handle.press('ArrowUp');
    await page.waitForFunction(() => [...document.querySelectorAll('.drag-handle')].map(el => el.parentElement.textContent).join().indexOf('Beta') < [...document.querySelectorAll('.drag-handle')].map(el => el.parentElement.textContent).join().indexOf('Alpha'));
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.collection-row .collection-name').allTextContents(), ['ALL NOTES', 'Beta', 'Alpha', 'UNCATEGORIZED']);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('保存失败时拒绝切换标签并保留文本，恢复后可重试', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Safe A');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Safe B');
    await page.evaluate(() => {
      window.__originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function () { throw new DOMException('test quota', 'QuotaExceededError'); };
    });
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('unsaved text');
    await page.locator('.workspace-tab', { hasText: 'Safe A' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVE ERROR');
    assert.equal(await page.locator('#titleInput').inputValue(), 'Safe B');
    assert.equal(await page.locator('#editorText').inputValue(), 'unsaved text');
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.__originalPut; });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.locator('.workspace-tab', { hasText: 'Safe A' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput')?.value === 'Safe A');
    await page.locator('.workspace-tab', { hasText: 'Safe B' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput')?.value === 'Safe B');
    assert.equal(await page.locator('#editorText').inputValue(), 'unsaved text');
  } finally { await browser.close(); }
});

test('集合拖动排序不将文档误移动，刷新后仍有效', async () => {
  const { browser, page } = await openPage();
  try {
    for (const name of ['One', 'Two']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
    }
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Two note');
    await page.evaluate(() => {
      window.__dragEvents = [];
      ['pointerdown', 'dragstart', 'dragover', 'drop', 'dragend'].forEach(type => document.addEventListener(type, event => {
        if (event.target.closest('.collection-row')) window.__dragEvents.push({ type, target: event.target.className, types: event.dataTransfer ? [...event.dataTransfer.types] : [] });
      }, true));
    });
    const source = page.locator('.collection-row', { hasText: 'Two' }).locator('.drag-handle');
    const target = page.locator('.collection-row', { hasText: 'One' });
    await source.dragTo(target, { targetPosition: { x: 30, y: 3 } });
    try {
      await page.waitForFunction(() => [...document.querySelectorAll('.collection-name')].map(el => el.textContent).join('|') === 'ALL NOTES|Two|One|UNCATEGORIZED', null, { timeout: 5000 });
    } catch (error) {
      error.message += `\nRows: ${JSON.stringify(await page.locator('.collection-name').allTextContents())}\nEvents: ${JSON.stringify(await page.evaluate(() => window.__dragEvents))}`;
      throw error;
    }
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.collection-row .collection-name').allTextContents(), ['ALL NOTES', 'Two', 'One', 'UNCATEGORIZED']);
    await page.locator('.collection-row', { hasText: 'Two' }).locator('.collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Two note' }).count(), 1);
  } finally { await browser.close(); }
});

test('手机抽屉可进入集合、打开文档并返回集合', async () => {
  const { browser, page } = await openPage({ width: 390, height: 844 });
  try {
    await page.locator('#menuBtn').click();
    await page.locator('.uncategorized-row .collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item').count(), 1);
    await page.locator('#noteList .note-item').click();
    assert.equal(await page.locator('#sidebar').evaluate(el => el.classList.contains('open')), false);
    await page.locator('#menuBtn').click();
    await page.locator('#collectionsBackBtn').click();
    assert.equal(await page.locator('.uncategorized-row').isVisible(), true);
    assert.equal(await page.locator('.workspace-tab').count(), 1);
  } finally { await browser.close(); }
});

test('将文档从列表拖到集合不会触发集合排序', async () => {
  const { browser, page } = await openPage();
  try {
    for (const name of ['Source', 'Destination']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
    }
    await page.locator('.collection-row', { hasText: 'Source' }).locator('.collection-toggle').click();
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Move me');
    await page.locator('#noteList .note-item', { hasText: 'Move me' }).waitFor();
    await page.locator('#noteList .note-item', { hasText: 'Move me' }).dragTo(page.locator('.collection-row', { hasText: 'Destination' }));
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-row')].find(row => row.textContent.includes('Destination'))?.querySelector('.collection-count')?.textContent === '1');
    assert.deepEqual(await page.locator('.collection-row .collection-name').allTextContents(), ['ALL NOTES', 'Source', 'Destination', 'UNCATEGORIZED']);
    await page.locator('.collection-row', { hasText: 'Destination' }).locator('.collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Move me' }).count(), 1);
  } finally { await browser.close(); }
});

test('导入集合保留本地顺序并按备份顺序追加新集合', async () => {
  const { browser, page } = await openPage();
  try {
    for (const name of ['Local B', 'Local A']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
    }
    const backup = { version: 4, collections: [
      { id: 'new-a', name: 'New A', sortOrder: 1 },
      { id: 'other', name: 'local b', sortOrder: 2 },
      { id: 'new-z', name: 'New Z', sortOrder: 0 }
    ], notes: [] };
    await page.locator('#importInput').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    await page.locator('#confirmImportBtn').click();
    await page.locator('.collection-row', { hasText: 'New A' }).waitFor();
    assert.deepEqual(await page.locator('.collection-row .collection-name').allTextContents(), ['ALL NOTES', 'Local B', 'Local A', 'New Z', 'New A', 'UNCATEGORIZED']);
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.collection-row .collection-name').allTextContents(), ['ALL NOTES', 'Local B', 'Local A', 'New Z', 'New A', 'UNCATEGORIZED']);
  } finally { await browser.close(); }
});

test('旧集合迁移后新集合追加末尾并跨刷新保持', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(`${server.origin}/assets/vendor/marked.js`);
    await page.evaluate(() => new Promise((resolve, reject) => {
      const req = indexedDB.open('portable-notes-db', 2);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('notes', { keyPath: 'id' });
        const store = req.result.createObjectStore('collections', { keyPath: 'id' });
        store.put({ id: 'b', name: 'Beta', createdAt: 1 });
        store.put({ id: 'a', name: 'Alpha', createdAt: 1 });
      };
      req.onsuccess = () => { req.result.close(); resolve(); };
      req.onerror = () => reject(req.error);
    }));
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.collection-name').allTextContents(), ['ALL NOTES', 'Alpha', 'Beta', 'UNCATEGORIZED']);
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('New');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: 'New' }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.collection-name').allTextContents(), ['ALL NOTES', 'Alpha', 'Beta', 'New', 'UNCATEGORIZED']);
  } finally { await browser.close(); }
});

test('手机触控手势可拖动集合排序', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await page.locator('#menuBtn').click();
    for (const name of ['One', 'Two']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
    }
    const source = await page.locator('.collection-row', { hasText: 'Two' }).locator('.drag-handle').boundingBox();
    const target = await page.locator('.collection-row', { hasText: 'One' }).boundingBox();
    const client = await context.newCDPSession(page);
    const x = source.x + source.width / 2;
    const start = source.y + source.height / 2;
    const end = target.y + 3;
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: start }] });
    for (let step = 1; step <= 5; step++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: start + (end - start) * step / 5 }] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-name')].map(el => el.textContent).join('|') === 'ALL NOTES|Two|One|UNCATEGORIZED');
  } finally { await browser.close(); }
});

test('两个页面同时排序时检测旧顺序而非覆盖已保存结果', async () => {
  const { browser, context, page } = await openPage();
  try {
    for (const name of ['One', 'Two']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
    }
    const other = await context.newPage();
    await other.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    const firstHandle = page.locator('.collection-row', { hasText: 'Two' }).locator('.drag-handle');
    await firstHandle.focus(); await firstHandle.press('ArrowUp');
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-name')].map(el => el.textContent).join('|') === 'ALL NOTES|Two|One|UNCATEGORIZED');
    const secondHandle = other.locator('.collection-row', { hasText: 'Two' }).locator('.drag-handle');
    await secondHandle.focus(); await secondHandle.press('ArrowUp');
    await other.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('顺序已变化'));
    await other.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await other.locator('.collection-name').allTextContents(), ['ALL NOTES', 'Two', 'One', 'UNCATEGORIZED']);
  } finally { await browser.close(); }
});

test('关闭最后一个标签不删除文档，刷新后保持空工作区', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Keep this note');
    await page.locator('.workspace-tab .tab-close').click();
    await page.waitForFunction(() => document.querySelectorAll('.workspace-tab').length === 0);
    assert.equal(await page.locator('#editorText').isDisabled(), true);
    assert.equal(await page.locator('#deleteBtn').isDisabled(), true);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('.workspace-tab').count(), 0);
    await page.locator('#noteList .note-item', { hasText: 'Keep this note' }).click();
    await page.waitForFunction(() => document.querySelector('#titleInput')?.value === 'Keep this note');
  } finally { await browser.close(); }
});

test('普通标签可拖动排序并在刷新后恢复', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('First tab');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Second tab');
    const second = page.locator('.workspace-tab', { hasText: 'Second tab' });
    const first = page.locator('.workspace-tab', { hasText: 'First tab' });
    await second.dragTo(first, { targetPosition: { x: 4, y: 15 } });
    await page.waitForFunction(() => [...document.querySelectorAll('.workspace-tab .tab-select')].map(el => el.textContent).join('|') === 'Second tab|First tab');
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(await page.locator('.workspace-tab .tab-select').allTextContents(), ['Second tab', 'First tab']);
  } finally { await browser.close(); }
});

test('搜索限定当前集合，全部文档结果显示所属集合', async () => {
  const { browser, page } = await openPage();
  try {
    for (const name of ['Alpha', 'Beta']) {
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill(name);
      await page.locator('#saveCollectionBtn').click();
      await page.locator('.collection-row', { hasText: name }).waitFor();
      await page.locator('#newBtn').click();
      await page.locator('#titleInput').fill(`Find ${name}`);
    }
    await page.locator('.collection-row', { hasText: 'Alpha' }).locator('.collection-toggle').click();
    await page.locator('#searchInput').fill('Find');
    assert.equal(await page.locator('#noteList .note-item').count(), 1);
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Find Alpha' }).count(), 1);
    await page.locator('.all-notes-row .collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item').count(), 2);
    assert.match(await page.locator('#noteList .note-item', { hasText: 'Find Alpha' }).locator('.note-meta').innerText(), /Alpha/);
    assert.match(await page.locator('#noteList .note-item', { hasText: 'Find Beta' }).locator('.note-meta').innerText(), /Beta/);
  } finally { await browser.close(); }
});

test('切换标签恢复各自的编辑和预览模式', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Markdown');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('# Preview this');
    await page.locator('#previewModeBtn').click();
    await page.locator('#markdownPreview h1').waitFor();
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Other');
    await page.locator('.workspace-tab', { hasText: 'Markdown' }).locator('.tab-select').click();
    await page.locator('#markdownPreview h1').waitFor();
    assert.equal(await page.locator('#markdownPreview').isVisible(), true);
    await page.locator('.workspace-tab', { hasText: 'Other' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Other');
    assert.equal(await page.locator('#liveEditor').isVisible(), true);
  } finally { await browser.close(); }
});

test('异步读取图片时切换标签仍将图片保存到原文档', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Image A');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Text B');
    await page.locator('.workspace-tab', { hasText: 'Image A' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Image A');
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function (file) { setTimeout(() => read.call(this, file), 700); };
    });
    await pasteImage(page);
    await page.locator('.workspace-tab', { hasText: 'Text B' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Text B');
    await page.waitForTimeout(1400);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.workspace-tab', { hasText: 'Image A' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Image A');
    assert.equal(await page.locator('#imageGrid img').count(), 1);
  } finally { await browser.close(); }
});

test('移动文档保存期间继续输入不会被旧快照覆盖', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/portable-notes.html', async route => {
      const response = await route.fetch();
      const html = (await response.text()).replace('function idbPut(note) {', 'async function idbPut(note) { if (window.__slowMove && note.collectionId) await new Promise(resolve => setTimeout(resolve, 700));');
      await route.fulfill({ response, body: html });
    });
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Destination');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: 'Destination' }).waitFor();
    await page.locator('#titleInput').fill('Moving note');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('before move');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.evaluate(() => { window.__slowMove = true; });
    await page.locator('#moveCollectionSelect').selectOption({ label: 'Destination' });
    await page.waitForTimeout(100);
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('edited while moving');
    await page.waitForTimeout(1600);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#editorText').inputValue(), 'edited while moving');
    assert.equal(await page.locator('#moveCollectionSelect option:checked').textContent(), 'Destination');
  } finally { await browser.close(); }
});

test('后台图片保存失败后可切回原标签重试并保留图片', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Failed image A');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Active B');
    await page.locator('.workspace-tab', { hasText: 'Failed image A' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Failed image A');
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function (file) { setTimeout(() => read.call(this, file), 700); };
      window.__originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (value?.title === 'Failed image A') throw new DOMException('test quota', 'QuotaExceededError');
        return window.__originalPut.call(this, value, ...args);
      };
    });
    await pasteImage(page);
    await page.locator('.workspace-tab', { hasText: 'Active B' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Active B');
    await page.locator('.workspace-tab.save-error', { hasText: 'Failed image A' }).waitFor();
    await page.locator('.workspace-tab', { hasText: 'Failed image A' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Failed image A');
    assert.equal(await page.locator('#imageGrid img').count(), 1);
    assert.equal(await page.locator('#saveState').textContent(), 'SAVE ERROR');
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.__originalPut; });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#imageGrid img').count(), 1);
  } finally { await browser.close(); }
});

test('图片读取期间删除原文档不会使该文档重新出现', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Delete image note');
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function (file) { setTimeout(() => read.call(this, file), 700); };
    });
    await pasteImage(page);
    await page.locator('#deleteBtn').click();
    await page.locator('#confirmDeleteBtn').click();
    await page.waitForFunction(() => document.querySelectorAll('.workspace-tab').length === 0);
    await page.waitForTimeout(1200);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Delete image note' }).count(), 0);
  } finally { await browser.close(); }
});

test('较旧保存完成时不能将尚有新修改的文档显示为已保存', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/portable-notes.html', async route => {
      const response = await route.fetch();
      const html = (await response.text()).replace('function idbPut(note) {', 'async function idbPut(note) { if (window.__slowSave) await new Promise(resolve => setTimeout(resolve, 800));');
      await route.fulfill({ response, body: html });
    });
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await page.evaluate(() => { window.__slowSave = true; });
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('first change');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVING');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('second change');
    await page.waitForTimeout(650);
    assert.notEqual(await page.locator('#saveState').textContent(), 'SAVED');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#editorText').inputValue(), 'second change');
  } finally { await browser.close(); }
});

test('移动失败回滚集合时保留期间新增的编辑', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/portable-notes.html', async route => {
      const response = await route.fetch();
      const html = (await response.text()).replace('function idbPut(note) {', 'async function idbPut(note) { if (window.__failMove && note.collectionId) { await new Promise(resolve => setTimeout(resolve, 700)); window.__failMove = false; throw new DOMException("test failure", "QuotaExceededError"); }');
      await route.fulfill({ response, body: html });
    });
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Destination');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: 'Destination' }).waitFor();
    await page.locator('#titleInput').fill('Rollback note');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('before move');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.evaluate(() => { window.__failMove = true; });
    await page.locator('#moveCollectionSelect').selectOption({ label: 'Destination' });
    await page.waitForTimeout(100);
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('keep this edit');
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '移动失败');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#moveCollectionSelect').inputValue(), '');
    assert.equal(await page.locator('#editorText').inputValue(), 'keep this edit');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#moveCollectionSelect').inputValue(), '');
    assert.equal(await page.locator('#editorText').inputValue(), 'keep this edit');
  } finally { await browser.close(); }
});
