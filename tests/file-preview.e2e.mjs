import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startTestServer } from './helpers/http-server.mjs';
import { findBrowser } from './helpers/browser.mjs';
import { dropFiles, pasteImage } from './helpers/files.mjs';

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

test('Markdown 拖入为只读临时预览，不进入数据库或备份且刷新后消失', async () => {
  const { browser, page, errors } = await openPage();
  try {
    await page.locator('#titleInput').fill('Original');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('keep me');
    const preventNavigation = await dropFiles(page, [{ name: 'guide.md', type: 'text/markdown', content: '# Guide\n\n$E=mc^2$\n\n<img src=x onerror="window.pwned=1">' }]);
    assert.equal(preventNavigation, false);
    await page.locator('#previewBanner').waitFor();
    assert.equal(await page.locator('#titleInput').inputValue(), 'guide.md');
    assert.equal(await page.locator('#titleInput').isDisabled(), true);
    assert.equal(await page.locator('#editorText').getAttribute('readonly'), '');
    assert.equal(await page.getByRole('button', { name: '编辑操作' }).count(), 0);
    assert.equal(await page.locator('#markdownPreview h1').textContent(), 'Guide');
    assert.equal(await page.locator('#markdownPreview .katex').count(), 1);
    assert.equal(await page.locator('#markdownPreview [onerror]').count(), 0);
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.equal(await page.locator('.preview-tab').count(), 1);
    await page.locator('#editModeBtn').click();
    assert.match(await page.locator('#editorText').inputValue(), /# Guide/);
    assert.equal(await page.getByRole('button', { name: '编辑操作' }).count(), 0);
    const download = page.waitForEvent('download');
    await page.locator('#exportBtn').click();
    const backup = JSON.parse(await fsp.readFile(await (await download).path(), 'utf8'));
    assert.equal(backup.notes.some(note => note.title === 'guide.md' || note.title === 'guide'), false);
    const stored = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('portable-notes-db');
      request.onsuccess = () => { const db = request.result; const get = db.transaction('notes').objectStore('notes').getAll(); get.onsuccess = () => { db.close(); resolve(get.result); }; get.onerror = () => reject(get.error); };
      request.onerror = () => reject(request.error);
    }));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].content, 'keep me');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('.preview-tab').count(), 0);
    assert.equal(await page.locator('#titleInput').inputValue(), 'Original');
    assert.equal(await page.locator('#editorText').inputValue(), 'keep me');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('TXT 预览显式保存到当前集合，之后可编辑且刷新保留', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Work');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: 'Work' }).waitFor();
    await dropFiles(page, [{ name: 'notes.txt', type: 'text/plain', content: '\uFEFFhello preview' }], '#noteList');
    await page.locator('#previewBanner').waitFor();
    assert.equal(await page.locator('#editorText').inputValue(), 'hello preview');
    assert.equal(await page.locator('#previewModeBtn').isDisabled(), true);
    assert.equal(await page.locator('#editorText').getAttribute('readonly'), '');
    await page.locator('#savePreviewBtn').click();
    await page.waitForFunction(() => document.querySelector('#previewBanner').hidden);
    assert.equal(await page.locator('#titleInput').inputValue(), 'notes');
    assert.equal(await page.locator('#editorText').getAttribute('readonly'), null);
    assert.equal(await page.getByRole('button', { name: '编辑操作' }).count(), 0);
    assert.equal(await page.locator('#moveCollectionSelect option:checked').textContent(), 'Work');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('edited copy');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#editorText').inputValue(), 'edited copy');
    assert.equal(await page.locator('#moveCollectionSelect option:checked').textContent(), 'Work');
  } finally { await browser.close(); }
});

test('拒绝图片、多文件和超大文件拖放，普通图片粘贴仍有效', async () => {
  const { browser, page } = await openPage();
  try {
    await dropFiles(page, [{ name: 'photo.png', type: 'image/png', content: 'not an image' }], 'body');
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('仅支持'));
    assert.equal(await page.locator('.preview-tab').count(), 0);
    assert.equal(await page.locator('#imageGrid img').count(), 0);
    await dropFiles(page, [{ name: 'a.txt', content: 'a' }, { name: 'b.md', content: 'b' }]);
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('一次拖入一个'));
    await page.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(64 * 1024 * 1024 + 1)], 'large.txt', { type: 'text/plain' }));
      document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('64 MiB'));
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await pasteImage(page);
    await page.waitForFunction(() => document.querySelector('#editorText').value.includes('data:image/png;base64,'));
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    assert.match(await page.locator('#editorText').inputValue(), /data:image\/png;base64,/);
  } finally { await browser.close(); }
});

test('原笔记保存失败时不会切换到文件预览', async () => {
  const { browser, page } = await openPage();
  try {
    await page.evaluate(() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('quota', 'QuotaExceededError'); }; });
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('unsaved content');
    await dropFiles(page, [{ name: 'guide.md', content: '# Guide' }]);
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVE ERROR');
    assert.equal(await page.locator('.preview-tab').count(), 0);
    assert.equal(await page.locator('#editorText').inputValue(), 'unsaved content');
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.__put; });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
  } finally { await browser.close(); }
});

test('预览保存失败后保留临时内容并可重试', async () => {
  const { browser, page } = await openPage();
  try {
    await dropFiles(page, [{ name: 'readme.md', content: '# Keep' }]);
    await page.locator('#previewBanner').waitFor();
    await page.evaluate(() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('quota', 'QuotaExceededError'); }; });
    await page.locator('#savePreviewBtn').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('预览仍保留'));
    assert.equal(await page.locator('#markdownPreview h1').textContent(), 'Keep');
    assert.equal(await page.locator('.preview-tab').count(), 1);
    await page.evaluate(() => { IDBObjectStore.prototype.put = window.__put; });
    await page.locator('#savePreviewBtn').click();
    await page.waitForFunction(() => document.querySelector('#previewBanner').hidden);
    assert.equal(await page.locator('#titleInput').inputValue(), 'readme');
  } finally { await browser.close(); }
});

test('按钮位于文档列，手机抽屉中仍可访问', async () => {
  const { browser, page } = await openPage({ width: 390, height: 844 });
  try {
    assert.equal(await page.locator('#openTextBtn, #imageBtn').count(), 0);
    assert.equal(await page.locator('.documents-actions #importBtn, .documents-actions #exportBtn, .documents-actions #randomNoteBtn').count(), 3);
    assert.equal(await page.locator('.toolbar #saveFileBtn').count(), 1);
    await page.locator('#menuBtn').click();
    await page.locator('.all-notes-row .collection-toggle').click();
    for (const id of ['importBtn', 'exportBtn', 'randomNoteBtn']) assert.equal(await page.locator(`#${id}`).isVisible(), true);
  } finally { await browser.close(); }
});

test('离线单文件支持拖入 Markdown 预览', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await context.setOffline(true);
    await page.goto(pathToFileURL(path.resolve('dist/standalone/portable-notes.html')).href);
    await dropFiles(page, [{ name: 'offline.md', content: '# Offline' }]);
    await page.locator('#previewBanner').waitFor();
    assert.equal(await page.locator('#markdownPreview h1').textContent(), 'Offline');
  } finally { await browser.close(); }
});

test('临时标签可切换与关闭，刷新恢复上一个正式笔记', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('First');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('Second');
    await page.locator('.workspace-tab', { hasText: 'First' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'First');
    await dropFiles(page, [{ name: 'read.md', content: '# Example' }]);
    await page.locator('#previewBanner').waitFor();
    assert.equal(await page.locator('.workspace-tab').count(), 3);
    await page.locator('.workspace-tab', { hasText: 'Second' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Second');
    await page.locator('.preview-tab .tab-select').click();
    await page.locator('#previewBanner').waitFor();
    await page.locator('.workspace-tab', { hasText: 'First' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'First');
    await page.locator('.preview-tab .tab-select').click();
    await page.locator('#previewBanner').waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('.preview-tab').count(), 0);
    assert.equal(await page.locator('.workspace-tab').count(), 2);
    assert.equal(await page.locator('#titleInput').inputValue(), 'First');
  } finally { await browser.close(); }
});

test('临时预览中粘贴图片不会添加附件，关闭预览后原笔记不变', async () => {
  const { browser, page } = await openPage();
  try {
    await page.locator('#titleInput').fill('Original');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('keep original');
    await dropFiles(page, [{ name: 'plain.txt', content: 'read only' }]);
    await page.locator('#previewBanner').waitFor();
    await pasteImage(page);
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('请先保存为笔记'));
    assert.equal(await page.locator('#imageGrid img').count(), 0);
    await page.locator('.preview-tab .tab-close').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Original');
    assert.equal(await page.locator('#editorText').inputValue(), 'keep original');
  } finally { await browser.close(); }
});

test('保存预览期间切换标签不会抢占当前编辑器', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/portable-notes.html', async route => {
      const response = await route.fetch();
      const html = (await response.text()).replace('function idbPut(note) {', 'async function idbPut(note) { if (window.__slowPreview && note.title === "slow") await new Promise(resolve => setTimeout(resolve, 700));');
      await route.fulfill({ response, body: html });
    });
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await page.locator('#titleInput').fill('Original');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('keep editing');
    await dropFiles(page, [{ name: 'slow.txt', content: 'preview content' }]);
    await page.locator('#previewBanner').waitFor();
    await page.evaluate(() => { window.__slowPreview = true; });
    await page.locator('#savePreviewBtn').click();
    await page.locator('.preview-tab .tab-close').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('等待预览保存'));
    assert.equal(await page.locator('.preview-tab').count(), 1);
    await page.locator('.workspace-tab', { hasText: 'Original' }).locator('.tab-select').click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value === 'Original');
    await page.locator('.workspace-tab', { hasText: 'slow' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.preview-tab'));
    assert.equal(await page.locator('#titleInput').inputValue(), 'Original');
    assert.equal(await page.locator('#editorText').inputValue(), 'keep editing');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#titleInput').inputValue(), 'Original');
    assert.equal(await page.locator('.workspace-tab', { hasText: 'slow' }).count(), 1);
  } finally { await browser.close(); }
});

for (const operation of ['deleteCollection', 'importBackup']) {
  test(`${operation} 进行期间不能保存临时预览，完成后可重试`, async () => {
    const browser = await chromium.launch({ executablePath: chrome, headless: true });
    const page = await browser.newPage();
    try {
      await page.route('**/portable-notes.html', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const start = body.indexOf(`async function ${operation}(`);
        const marker = 'libraryMutationInProgress = true;';
        const position = body.indexOf(marker, start);
        assert.ok(start >= 0 && position > start, 'test hook must match the operation');
        const html = body.slice(0, position + marker.length) +
          ' await new Promise(resolve => { window.__releaseLibraryMutation = resolve; });' +
          body.slice(position + marker.length);
        await route.fulfill({ response, body: html });
      });
      await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
      await page.locator('#addCollectionBtn').click();
      await page.locator('#collectionNameInput').fill('Work');
      await page.locator('#saveCollectionBtn').click();
      const group = page.locator('.collection-row', { hasText: 'Work' });
      await group.waitFor();
      await dropFiles(page, [{ name: 'keep.txt', content: 'preview content' }]);
      await page.locator('#previewBanner').waitFor();
      if (operation === 'deleteCollection') {
        await group.locator('.collection-delete').click();
        await page.locator('#confirmCollectionDeleteBtn').click();
      } else {
        const payload = JSON.stringify({ notes: [{ id: 'imported', title: 'Imported', content: 'backup' }] });
        await page.locator('#importInput').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(payload) });
        await page.locator('#confirmImportBtn').click();
      }
      await page.waitForFunction(() => typeof window.__releaseLibraryMutation === 'function');
      await page.keyboard.press('Escape');
      await page.locator('#savePreviewBtn').click();
      await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('等待备份导入或集合删除'));
      assert.equal(await page.locator('.preview-tab').count(), 1);
      await page.evaluate(() => window.__releaseLibraryMutation());
      if (operation === 'deleteCollection') await group.waitFor({ state: 'detached' });
      else await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('NOTES IMPORTED'));
      await page.locator('#savePreviewBtn').click();
      await page.waitForFunction(() => document.querySelector('#previewBanner').hidden);
      assert.equal(await page.locator('#editorText').inputValue(), 'preview content');
      if (operation === 'deleteCollection') assert.equal(await page.locator('#moveCollectionSelect').inputValue(), '');
      await page.reload({ waitUntil: 'networkidle' });
      assert.equal(await page.locator('#editorText').inputValue(), 'preview content');
    } finally { await browser.close(); }
  });
}

test('保存预览期间阻止删除目标集合，完成后可安全删除', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/portable-notes.html', async route => {
      const response = await route.fetch();
      const html = (await response.text()).replace('function idbPut(note) {', 'async function idbPut(note) { if (window.__slowPreview && note.title === "slow") await new Promise(resolve => setTimeout(resolve, 700));');
      await route.fulfill({ response, body: html });
    });
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Work');
    await page.locator('#saveCollectionBtn').click();
    const group = page.locator('.collection-row', { hasText: 'Work' });
    await group.waitFor();
    await dropFiles(page, [{ name: 'slow.txt', content: 'kept' }]);
    await page.locator('#previewBanner').waitFor();
    await page.evaluate(() => { window.__slowPreview = true; });
    await page.locator('#savePreviewBtn').click();
    await group.locator('.collection-delete').click();
    await page.locator('#confirmCollectionDeleteBtn').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('等待预览保存'));
    await page.waitForFunction(() => document.querySelector('#previewBanner').hidden);
    await page.locator('#confirmCollectionDeleteBtn').click();
    await group.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#moveCollectionSelect').inputValue(), '');
    assert.equal(await page.locator('#editorText').inputValue(), 'kept');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#editorText').inputValue(), 'kept');
  } finally { await browser.close(); }
});
