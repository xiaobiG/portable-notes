import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const CHROME = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean).find(candidate => fsSync.existsSync(candidate));

if (!CHROME) throw new Error('找不到 Chrome/Chromium；可通过 CHROME_PATH 指定浏览器路径');
const URL = 'http://127.0.0.1:8765/portable-notes.html';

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
    await page.locator('#editorText').fill('# 标题\n\n行内 $E=mc^2$\n\n<img src=x onerror="window.pwned=1">');
    await page.locator('#previewModeBtn').click();
    await page.waitForSelector('#markdownPreview .katex');
    assert.equal(await page.locator('#markdownPreview h1').textContent(), '标题');
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.equal(await page.locator('#markdownPreview [onerror]').count(), 0);
  });
});

test('TXT 文件导入后禁用预览并可下载原文', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#textFileInput').setInputFiles('tests/fixture.txt');
    await page.waitForFunction(() => document.querySelector('#formatBadge')?.textContent === 'TXT');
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
    await page.waitForFunction(() => document.querySelector('.note-item')?.textContent.includes('Imported'));
    assert.equal(await page.locator('[onclick]').count(), 0);
    assert.equal(await page.evaluate(() => window.pwned), undefined);
  });
});

test('输入后立即新建不会丢失上一条笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('Old note');
    await page.locator('#editorText').fill('must persist');
    await page.locator('#newBtn').click();
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.note-item', { hasText: 'Old note' }).click();
    assert.equal(await page.locator('#editorText').inputValue(), 'must persist');
  });
});

test('输入后立即导入文件不会丢失上一条笔记', async () => {
  await withPage(async ({ page }) => {
    await page.locator('#titleInput').fill('Before import');
    await page.locator('#editorText').fill('persist before import');
    await page.locator('#textFileInput').setInputFiles('tests/fixture.txt');
    await page.waitForFunction(() => document.querySelector('#formatBadge')?.textContent === 'TXT');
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
    const fileUrl = pathToFileURL(path.resolve('portable-notes.html')).href;
    await page.goto(fileUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('#formatBadge')?.textContent === 'MD');
    assert.match(await page.locator('#dbInfo').textContent(), /NO PWA/);
    assert.deepEqual(errors, []);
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
    assert.equal(await page.locator('#openTextBtn').isVisible(), true);
    assert.equal(await page.locator('#previewModeBtn').isVisible(), true);
  } finally {
    await browser.close();
  }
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
