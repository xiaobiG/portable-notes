import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startTestServer } from './helpers/http-server.mjs';
import { findBrowser } from './helpers/browser.mjs';
import { dropFiles } from './helpers/files.mjs';

const CHROME = findBrowser();
let server;
let URL;
before(async () => { server = await startTestServer('dist/pages'); URL = `${server.origin}/portable-notes.html`; });
after(async () => { if (server) await server.close(); });

async function withPage(run) {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await page.goto(URL, { waitUntil: 'networkidle' });
    await run({ page, context });
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
}

test('默认 MD 可安全预览 Markdown 和 KaTeX', async () => {
  await withPage(async ({ page }) => {
    await page.waitForSelector('#formatBadge');
    assert.equal(await page.locator('#formatBadge').textContent(), 'MD');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('# 标题\n\n行内 $E=mc^2$\n\n<img src=x onerror="window.pwned=1">');
    await page.locator('#previewModeBtn').click();
    await page.waitForSelector('#markdownPreview .katex');
    assert.equal(await page.locator('#markdownPreview h1').textContent(), '标题');
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.equal(await page.locator('#markdownPreview [onerror]').count(), 0);
  });
});

test('新建按钮默认创建 Markdown 且菜单可以创建 TXT', async () => {
  await withPage(async ({ page }) => {
    await page.waitForSelector('#formatBadge');
    await page.locator('#newBtn').click();
    assert.equal(await page.locator('#formatBadge').textContent(), 'MD');

    await page.locator('#newMenuBtn').click();
    await page.locator('#newTxtBtn').click();
    await page.waitForFunction(() => document.querySelector('#formatBadge')?.textContent === 'TXT');
    assert.equal(await page.locator('#formatBadge').textContent(), 'TXT');
    assert.equal(await page.locator('#previewModeBtn').isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '编辑操作' }).count(), 0);
    assert.match(await page.locator('#editorText').getAttribute('placeholder'), /plain text/i);
  });
});

test('集合支持创建、查看、重命名、移动笔记和无损删除', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Work');
    await page.locator('#saveCollectionBtn').click();

    const work = page.locator('.collection-row', { hasText: 'Work' });
    await work.waitFor();
    assert.equal(await work.locator('.collection-count').textContent(), '0');

    await page.locator('#newBtn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-row')]
      .find(row => row.textContent.includes('Work'))?.querySelector('.collection-count')?.textContent === '1');
    assert.equal(await page.locator('#noteList .note-item').count(), 1);

    await work.locator('.collection-rename').click();
    await page.locator('#collectionNameInput').fill('Projects');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: 'Projects' }).waitFor();

    await page.locator('#moveCollectionSelect').selectOption('');
    await page.waitForFunction(() => document.querySelector('.uncategorized-row .collection-count')?.textContent === '2');

    await page.locator('#moveCollectionSelect').selectOption({ label: 'Projects' });
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-row')]
      .find(row => row.textContent.includes('Projects'))?.querySelector('.collection-count')?.textContent === '1');

    const projects = page.locator('.collection-row', { hasText: 'Projects' });
    await projects.locator('.collection-delete').click();
    await page.locator('#confirmCollectionDeleteBtn').click();
    await projects.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.uncategorized-row .collection-count').textContent(), '2');

    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('.collection-row', { hasText: 'Projects' }).count(), 0);
    assert.equal(await page.locator('.uncategorized-row .collection-count').textContent(), '2');
  });
});

test('选择集合内笔记后新建会沿用该集合', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Context');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('#newBtn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-row')]
      .find(row => row.textContent.includes('Context'))?.querySelector('.collection-count')?.textContent === '1');

    await page.reload({ waitUntil: 'networkidle' });
    const collection = page.locator('.collection-row', { hasText: 'Context' });
    await collection.locator('.collection-toggle').click();
    await page.locator('#noteList .note-item').click();
    await page.locator('#newBtn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-row')]
      .find(row => row.textContent.includes('Context'))?.querySelector('.collection-count')?.textContent === '2');
  });
});

test('删除集合会处理当前标签尚未加载的并发笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Concurrent');
    await page.locator('#saveCollectionBtn').click();
    const collection = page.locator('.collection-row', { hasText: 'Concurrent' });
    const collectionId = await collection.getAttribute('data-collection-id');

    await page.evaluate(async id => {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('portable-notes-db');
        request.onsuccess = () => {
          const database = request.result;
          const tx = database.transaction('notes', 'readwrite');
          tx.objectStore('notes').put({
            id: 'concurrent-note', title: 'Concurrent note', content: 'safe', format: 'md',
            collectionId: id, pinned: false, images: [], createdAt: Date.now(), updatedAt: Date.now()
          });
          tx.oncomplete = () => { database.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      });
    }, collectionId);

    await collection.locator('.collection-delete').click();
    await page.locator('#confirmCollectionDeleteBtn').click();
    const storedCollectionId = await page.evaluate(async () => new Promise((resolve, reject) => {
      const request = indexedDB.open('portable-notes-db');
      request.onsuccess = () => {
        const database = request.result;
        const tx = database.transaction('notes', 'readonly');
        const get = tx.objectStore('notes').get('concurrent-note');
        get.onsuccess = () => { database.close(); resolve(get.result?.collectionId ?? null); };
        get.onerror = () => reject(get.error);
      };
      request.onerror = () => reject(request.error);
    }));
    assert.equal(storedCollectionId, null);
  });
});

test('备份中的保留集合 ID 会安全重映射', async () => {
  await withPage(async ({ page }) => {
    const now = Date.now();
    const payload = JSON.stringify({
      version: 4,
      collections: [{ id: 'all', name: 'Hidden', createdAt: now, updatedAt: now }],
      notes: [{
        id: 'reserved-note', title: 'Reserved note', content: 'safe', format: 'md', collectionId: 'all',
        pinned: false, images: [], createdAt: now, updatedAt: now
      }]
    });
    await page.locator('#importInput').setInputFiles({
      name: 'reserved.json', mimeType: 'application/json', buffer: Buffer.from(payload)
    });
    await page.locator('#confirmImportBtn').click();
    const collection = page.locator('.collection-row', { hasText: 'Hidden' });
    await collection.waitFor();
    assert.notEqual(await collection.getAttribute('data-collection-id'), 'all');
    await collection.locator('.collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Reserved note' }).count(), 1);
  });
});

test('移动笔记写入失败时回滚内存和选择器', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Failure target');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.uncategorized-row .collection-toggle').click();
    await page.locator('#noteList .note-item').click();

    await page.evaluate(() => {
      const originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        IDBObjectStore.prototype.put = originalPut;
        throw new DOMException('simulated quota failure', 'QuotaExceededError');
      };
    });
    await page.locator('#moveCollectionSelect').selectOption({ label: 'Failure target' });
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '移动失败');
    assert.equal(await page.locator('#moveCollectionSelect').inputValue(), '');
    assert.equal(await page.locator('#noteList .note-item').count(), 1);
  });
});

test('IndexedDB v1 升级到 v2 后旧笔记无损进入未分类', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await page.goto(`${server.origin}/assets/vendor/marked.js`);
    await page.evaluate(async () => {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('portable-notes-db', 1);
        request.onupgradeneeded = () => {
          const store = request.result.createObjectStore('notes', { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt');
          store.createIndex('pinned', 'pinned');
        };
        request.onsuccess = () => {
          const database = request.result;
          const tx = database.transaction('notes', 'readwrite');
          tx.objectStore('notes').put({
            id: 'legacy-v1', title: 'Legacy V1', content: 'preserved', format: 'md',
            pinned: false, images: [], createdAt: 100, updatedAt: 100
          });
          tx.oncomplete = () => { database.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      });
    });

    await page.goto(URL, { waitUntil: 'networkidle' });
    await page.locator('.uncategorized-row .collection-toggle').click();
    const legacy = page.locator('#noteList .note-item', { hasText: 'Legacy V1' });
    await legacy.waitFor();
    await legacy.click();
    assert.equal(await page.locator('#editorText').inputValue(), 'preserved');
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
});

test('v5 备份包含集合且笔记保留集合引用', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Archive');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('#newBtn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.collection-row')]
      .find(row => row.textContent.includes('Archive'))?.querySelector('.collection-count')?.textContent === '1');

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#exportBtn').click();
    const download = await downloadPromise;
    const payload = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
    assert.equal(payload.version, 5);
    assert.equal(payload.collections.length, 1);
    assert.equal(payload.collections[0].name, 'Archive');
    assert.equal(payload.notes.some(note => note.collectionId === payload.collections[0].id), true);
  });
});

test('v4 备份导入后恢复集合和笔记归属', async () => {
  await withPage(async ({ page }) => {
    const now = Date.now();
    const payload = JSON.stringify({
      app: 'Portable Notes',
      version: 4,
      collections: [{ id: 'imported-c1', name: 'Imported Collection', createdAt: now, updatedAt: now }],
      notes: [{
        id: 'imported-n1', title: 'Imported Note', content: 'restored', format: 'md',
        collectionId: 'imported-c1', pinned: false, images: [], createdAt: now, updatedAt: now
      }]
    });
    await page.locator('#importInput').setInputFiles({
      name: 'v4-backup.json', mimeType: 'application/json', buffer: Buffer.from(payload)
    });
    await page.locator('#confirmImportBtn').click();
    const collection = page.locator('.collection-row', { hasText: 'Imported Collection' });
    await collection.waitFor();
    await collection.locator('.collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Imported Note' }).count(), 1);

    await page.reload({ waitUntil: 'networkidle' });
    const restored = page.locator('.collection-row', { hasText: 'Imported Collection' });
    await restored.locator('.collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Imported Note' }).count(), 1);
  });
});

test('v3 备份仍可导入并归入未分类', async () => {
  await withPage(async ({ page }) => {
    const now = Date.now();
    const payload = JSON.stringify({
      version: 3,
      notes: [{
        id: 'legacy-v3', title: 'Legacy V3', content: 'compatible', format: 'md',
        pinned: false, images: [], createdAt: now, updatedAt: now
      }]
    });
    await page.locator('#importInput').setInputFiles({
      name: 'v3-backup.json', mimeType: 'application/json', buffer: Buffer.from(payload)
    });
    await page.locator('#confirmImportBtn').click();
    await page.locator('.uncategorized-row .collection-toggle').click();
    const legacy = page.locator('#noteList .note-item', { hasText: 'Legacy V3' });
    await legacy.waitFor();
    assert.equal(await legacy.count(), 1);
  });
});

test('备份记录数超限时拒绝导入', async () => {
  await withPage(async ({ page }) => {
    const payload = JSON.stringify({
      version: 4,
      notes: Array.from({ length: 10001 }, (_, index) => ({ id: `n-${index}` }))
    });
    await page.locator('#importInput').setInputFiles({
      name: 'oversized-count.json', mimeType: 'application/json', buffer: Buffer.from(payload)
    });
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '备份文件格式无效');
    assert.equal(await page.locator('#importModal').getAttribute('class'), 'modal');
  });
});

test('导入同名集合时合并到本地集合', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('Same Name');
    await page.locator('#saveCollectionBtn').click();
    const now = Date.now();
    const payload = JSON.stringify({
      version: 4,
      collections: [{ id: 'other-id', name: 'same name', createdAt: now, updatedAt: now }],
      notes: [{
        id: 'same-name-note', title: 'Merged note', content: '', format: 'md', collectionId: 'other-id',
        pinned: false, images: [], createdAt: now, updatedAt: now
      }]
    });
    await page.locator('#importInput').setInputFiles({
      name: 'same-name.json', mimeType: 'application/json', buffer: Buffer.from(payload)
    });
    await page.locator('#confirmImportBtn').click();
    await page.locator('.note-item', { hasText: 'Merged note' }).waitFor();
    const matching = page.locator('.collection-row').filter({ hasText: /Same Name/i });
    assert.equal(await matching.count(), 1);
    await matching.locator('.collection-toggle').click();
    assert.equal(await page.locator('#noteList .note-item', { hasText: 'Merged note' }).count(), 1);
  });
});

test('TXT 文件预览保存为笔记后可下载原文', async () => {
  await withPage(async ({ page }) => {
    await dropFiles(page, [{ name: 'fixture.txt', type: 'text/plain', content: await fs.readFile('tests/fixture.txt', 'utf8') }]);
    await page.locator('#previewBanner').waitFor();
    assert.equal(await page.locator('#titleInput').inputValue(), 'fixture.txt');
    await page.locator('#savePreviewBtn').click();
    await page.waitForFunction(() => document.querySelector('#previewBanner').hidden);
    assert.equal(await page.locator('#titleInput').inputValue(), 'fixture');
    assert.equal(await page.locator('#previewModeBtn').isDisabled(), true);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#saveFileBtn').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'fixture.txt');
    const body = await fs.readFile(await download.path(), 'utf8');
    assert.match(body, /纯文本内容/);
  });
});

test('恶意 JSON 备份不能注入事件属性', async () => {
  await withPage(async ({ page }) => {
    const payload = JSON.stringify({
      notes: [{
        id: 'x" onclick="window.pwned=1',
        title: 'Imported',
        content: 'safe',
        format: 'md',
        images: [{ id: 'i" onclick="window.pwned=2', name: 'x', data: 'data:image/png;base64,iVBORw0KGgo=' }]
      }]
    });
    await page.locator('#importInput').setInputFiles({
      name: 'malicious.json',
      mimeType: 'application/json',
      buffer: Buffer.from(payload)
    });
    await page.locator('#confirmImportBtn').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.note-item')].some(item => item.textContent.includes('Imported')));
    assert.equal(await page.locator('[onclick]').count(), 0);
    assert.equal(await page.evaluate(() => window.pwned), undefined);
  });
});

test('输入后立即新建不会丢失上一条笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('Old note');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('must persist');
    await page.locator('#newBtn').click();
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.note-item', { hasText: 'Old note' }).click();
    assert.equal(await page.locator('#editorText').inputValue(), 'must persist');
  });
});

test('输入后立即预览文件不会丢失上一条笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('Before import');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('persist before import');
    await dropFiles(page, [{ name: 'fixture.txt', type: 'text/plain', content: await fs.readFile('tests/fixture.txt', 'utf8') }]);
    await page.locator('#previewBanner').waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.note-item', { hasText: 'Before import' }).click();
    assert.equal(await page.locator('#editorText').inputValue(), 'persist before import');
  });
});

test('同 ID 备份导入不会被旧的延迟保存反向覆盖', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('Same ID');
    await page.waitForTimeout(350);
    const id = await page.locator('.note-item.active').getAttribute('data-id');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill('local delayed edit');
    const now = Date.now();
    const payload = JSON.stringify({
      notes: [{ id, title: 'Same ID', content: 'backup wins', format: 'md', images: [], createdAt: now, updatedAt: now }]
    });
    await page.locator('#importInput').setInputFiles({
      name: 'same-id.json', mimeType: 'application/json', buffer: Buffer.from(payload)
    });
    await page.locator('#confirmImportBtn').click();
    await page.waitForTimeout(500);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.note-item', { hasText: 'Same ID' }).click();
    assert.equal(await page.locator('#editorText').inputValue(), 'backup wins');
  });
});

test('直接打开 HTML 仍可进入基础编辑模式', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const fileUrl = pathToFileURL(path.resolve('dist/standalone/portable-notes.html')).href;
    await page.goto(fileUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('#formatBadge')?.textContent === 'MD');
    assert.match(await page.locator('#dbInfo').textContent(), /NO PWA/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('旧 Service Worker 缓存的 core 不会与新版 HTML 混用', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/assets/vendor/portable-notes-core.js*', async route => {
      const requestUrl = new globalThis.URL(route.request().url());
      if (requestUrl.searchParams.get('v') === '9') {
        await route.continue();
        return;
      }
      await route.fulfill({
        contentType: 'application/javascript',
        body: `window.PortableNotesCore = {
          normalizeNote: value => value,
          createEmptyNote: value => value,
          parseTextFile: async () => ({}),
          getExportName: () => 'note.md',
          downloadText: () => {},
          renderMarkdown: value => value
        };`
      });
    });
    await page.goto(URL, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('#addCollectionBtn').isVisible(), true);
    assert.equal(await page.getByText('IndexedDB 初始化失败').count(), 0);
  } finally {
    await browser.close();
  }
});

test('移动端工具栏保留可用的标题输入宽度', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(URL, { waitUntil: 'networkidle' });
    const width = await page.locator('#titleInput').evaluate(element => element.getBoundingClientRect().width);
    assert.ok(width >= 120, `标题输入框宽度仅 ${width}px`);
    const collectionGridArea = await page.locator('#moveCollectionSelect').evaluate(element => getComputedStyle(element).gridArea);
    assert.equal(collectionGridArea, 'collection');
    assert.equal(await page.locator('#moveCollectionSelect').isVisible(), true);
    assert.equal(await page.locator('#openTextBtn').count(), 0);
    const preview = page.locator('#previewModeBtn');
    assert.equal(await preview.isVisible(), true);
    const buttonBounds = await preview.boundingBox();
    const switchBounds = await page.locator('.mode-switch').boundingBox();
    assert.ok(buttonBounds.x >= switchBounds.x && buttonBounds.x + buttonBounds.width <= switchBounds.x + switchBounds.width);
    await preview.click();
    assert.equal(await page.locator('#markdownPreview').isVisible(), true);
  } finally {
    await browser.close();
  }
});

test('长内容只滚动编辑区且首尾均可完整访问', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(URL, { waitUntil: 'networkidle' });
    const content = Array.from({ length: 300 }, (_, index) => `LINE ${index + 1}`).join('\n');
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill(content);
    const result = await page.locator('#editorText').evaluate(element => {
      element.scrollTop = element.scrollHeight;
      const bottom = element.scrollTop + element.clientHeight;
      const max = element.scrollHeight;
      element.scrollTop = 0;
      const toolbar = document.querySelector('.toolbar').getBoundingClientRect();
      const tabs = document.querySelector('.tabs-bar').getBoundingClientRect();
      const app = document.querySelector('.app');
      const editorMain = document.querySelector('#editorMain');
      return {
        reachesBottom: Math.abs(bottom - max) <= 1,
        rootScrollTop: document.scrollingElement.scrollTop,
        toolbarTop: toolbar.top,
        tabsTop: tabs.top,
        tabsBottom: tabs.bottom,
        toolbarVisible: toolbar.bottom > 0,
        appPosition: getComputedStyle(app).position,
        appBottom: app.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
        editorOverflow: getComputedStyle(editorMain).overflow
      };
    });
    assert.equal(result.reachesBottom, true);
    assert.equal(result.rootScrollTop, 0);
    assert.equal(result.tabsTop, 0);
    assert.equal(result.toolbarTop, result.tabsBottom);
    assert.equal(result.toolbarVisible, true);
    assert.equal(result.appPosition, 'fixed');
    assert.equal(result.appBottom, result.viewportHeight);
    assert.equal(result.editorOverflow, 'hidden');
  } finally {
    await browser.close();
  }
});

test('左侧目录拥有独立滚动区域', async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 500 } });
  try {
    await page.goto(URL, { waitUntil: 'networkidle' });
    const result = await page.locator('#noteList').evaluate(element => {
      const filler = document.createElement('div');
      filler.style.height = '2000px';
      element.append(filler);
      element.scrollTop = element.scrollHeight;
      return {
        scrollable: element.scrollHeight > element.clientHeight,
        reachedBottom: element.scrollTop > 0,
        overflowY: getComputedStyle(element).overflowY,
        overscrollBehavior: getComputedStyle(element).overscrollBehaviorY,
        rootScrollTop: document.scrollingElement.scrollTop
      };
    });
    assert.equal(result.scrollable, true);
    assert.equal(result.reachedBottom, true);
    assert.equal(result.overflowY, 'auto');
    assert.equal(result.overscrollBehavior, 'contain');
    assert.equal(result.rootScrollTop, 0);
  } finally {
    await browser.close();
  }
});

test('拖放遮罩会在离开、取消和窗口失焦时复位', async () => {
  await withPage(async ({ page }) => {
    const state = await page.locator('#dropZone').evaluate(element => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['text'], 'test.txt', { type: 'text/plain' }));
      element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
      for (let index = 0; index < 5; index++) {
        element.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: transfer }));
      }
      element.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: transfer }));
      const afterLeave = document.querySelector('#fileDropOverlay').classList.contains('show');
      element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const afterEscape = document.querySelector('#fileDropOverlay').classList.contains('show');
      element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }));
      window.dispatchEvent(new Event('blur'));
      return { afterLeave, afterEscape, afterBlur: document.querySelector('#fileDropOverlay').classList.contains('show') };
    });
    assert.deepEqual(state, { afterLeave: false, afterEscape: false, afterBlur: false });
  });
});

test('复制按钮复制当前笔记的完整原始文本', async () => {
  await withPage(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: text => { window.__copiedText = text; return Promise.resolve(); } }
      });
    });
    await page.reload({ waitUntil: 'networkidle' });
    const content = '# 标题\n\n完整文本 $E=mc^2$\n最后一行';
    if (!await page.locator('#editorText').isVisible()) await page.locator('#editModeBtn').click();
    await page.locator('#editorText').fill(content);
    await page.getByRole('button', { name: '复制当前笔记全文' }).click();
    assert.equal(await page.evaluate(() => window.__copiedText), content);
  });
});

test('工具栏随机漫游按钮会选择另一篇笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('ALPHA');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('BETA');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('GAMMA');
    await page.evaluate(() => { Math.random = () => 0; });

    assert.equal(await page.locator('#randomNoteBtn').count(), 1);
    await page.getByRole('button', { name: '随机漫游一篇笔记' }).click();
    await page.waitForFunction(() => document.querySelector('#titleInput').value !== 'GAMMA');
    assert.notEqual(await page.locator('#titleInput').inputValue(), 'GAMMA');
  });
});

test('F2 会随机漫游且不会原地选择当前笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('ALPHA');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('BETA');
    await page.locator('#newBtn').click();
    await page.locator('#titleInput').fill('GAMMA');
    await page.evaluate(() => { Math.random = () => 0.999; });

    await page.keyboard.press('F2');
    await page.waitForFunction(() => document.querySelector('#titleInput').value !== 'GAMMA');
    assert.notEqual(await page.locator('#titleInput').inputValue(), 'GAMMA');
  });
});

test('Service Worker 控制页面并支持离线重载', async () => {
  await withPage(async ({ page, context }) => {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.title(), 'Portable Notes');
    assert.equal(await page.locator('#formatBadge').count(), 1);
  });
});
