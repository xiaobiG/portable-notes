import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startTestServer } from './helpers/http-server.mjs';

const CHROME = [process.env.CHROME_PATH, chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(candidate => fsSync.existsSync(candidate));
if (!CHROME) throw new Error('找不到 Chrome/Chromium；可通过 CHROME_PATH 指定浏览器路径');

let server;
before(async () => { server = await startTestServer('dist/pages'); });
after(async () => { if (server) await server.close(); });

test('单文件在空目录离线运行，备份可在 Pages 与文件之间迁移', async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-notes-standalone-'));
  const file = path.join(temporary, 'portable-notes.html');
  await fs.copyFile('dist/standalone/portable-notes.html', file);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const pageErrors = [];
  const consoleProblems = [];
  const requests = [];
  try {
    // Start on the PWA origin, create realistic content, and export it.
    const online = await browser.newContext({ acceptDownloads: true });
    const original = await online.newPage();
    await original.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await original.locator('#addCollectionBtn').click();
    await original.locator('#collectionNameInput').fill('Migration');
    await original.locator('#saveCollectionBtn').click();
    await original.locator('#newBtn').click();
    await original.locator('#titleInput').fill('Offline transfer');
    await original.locator('#editorText').fill('# Offline\n\n$E=mc^2$');
    await original.locator('#imageInput').setInputFiles('assets/icons/icon-192.png');
    await original.waitForFunction(() => document.querySelector('#imageCountLabel')?.textContent.includes('1'));
    const downloaded = original.waitForEvent('download');
    await original.locator('#exportBtn').click();
    const backup = await fs.readFile(await (await downloaded).path());
    await online.close();

    const offline = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
    await offline.setOffline(true);
    const page = await offline.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) consoleProblems.push(message.text());
    });
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    assert.equal(await page.title(), 'Portable Notes');
    assert.equal(await page.locator('#editorText').isVisible(), true);
    assert.match(await page.locator('#dbInfo').textContent(), /NO PWA/);
    await page.locator('#importInput').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backup });
    await page.locator('#confirmImportBtn').click();
    const group = page.locator('.collection-row', { hasText: 'Migration' });
    await group.waitFor();
    const toggle = group.locator('.collection-toggle');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const item = page.locator('.note-item', { hasText: 'Offline transfer' });
    await item.waitFor();
    await item.click();
    assert.equal(await page.locator('#editorText').inputValue(), '# Offline\n\n$E=mc^2$');
    assert.equal(await page.locator('#imageGrid img').count(), 1);
    assert.equal(await page.locator('#moveCollectionSelect').locator('option:checked').textContent(), 'Migration');
    await page.locator('#previewModeBtn').click();
    await page.locator('#markdownPreview .katex').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.fonts.check('normal 1em KaTeX_Main')), true);
    assert.equal(await page.evaluate(() => [...document.fonts].some(font => font.family === 'KaTeX_Main' && font.status === 'loaded')), true);
    await page.reload({ waitUntil: 'load' });
    await page.locator('.note-item', { hasText: 'Offline transfer' }).click();
    assert.equal(await page.locator('#editorText').inputValue(), '# Offline\n\n$E=mc^2$');
    const exported = page.waitForEvent('download');
    await page.locator('#exportBtn').click();
    const exportedBackup = await fs.readFile(await (await exported).path());
    const result = JSON.parse(exportedBackup.toString('utf8'));
    const migrated = result.notes.find(note => note.title === 'Offline transfer');
    assert.equal(migrated.images.length, 1);
    assert.equal(result.collections.find(collection => collection.id === migrated.collectionId).name, 'Migration');
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleProblems, []);
    assert.deepEqual(requests, []);
    if (process.env.PN_QA_SCREENSHOT_DIR) {
      await fs.mkdir(process.env.PN_QA_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.PN_QA_SCREENSHOT_DIR, 'standalone-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: path.join(process.env.PN_QA_SCREENSHOT_DIR, 'standalone-mobile.png') });
    }
    await offline.close();

    const destination = await browser.newContext();
    const restored = await destination.newPage();
    await restored.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    await restored.locator('#importInput').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: exportedBackup });
    await restored.locator('#confirmImportBtn').click();
    const restoredGroup = restored.locator('.collection-row', { hasText: 'Migration' });
    await restoredGroup.waitFor();
    const restoredToggle = restoredGroup.locator('.collection-toggle');
    if (await restoredToggle.getAttribute('aria-expanded') === 'false') await restoredToggle.click();
    await restoredGroup.locator('.note-item', { hasText: 'Offline transfer' }).click();
    assert.equal(await restored.locator('#editorText').inputValue(), '# Offline\n\n$E=mc^2$');
    assert.equal(await restored.locator('#imageGrid img').count(), 1);
    await destination.close();
  } finally {
    await browser.close();
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
