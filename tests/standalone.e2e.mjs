import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startTestServer } from './helpers/http-server.mjs';
import { findBrowser } from './helpers/browser.mjs';
import { pasteImage } from './helpers/files.mjs';

const CHROME = findBrowser();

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
    if (!await original.locator('#editorText').isVisible()) await original.locator('#editModeBtn').click();
    await original.locator('#editorText').fill('# Offline\n\n$E=mc^2$');
    await pasteImage(original);
    await original.waitForFunction(() => document.querySelector('#imageStatus')?.textContent.startsWith('1 '));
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
    await page.locator('#liveEditor').waitFor({ state: 'visible' });
    assert.match(await page.locator('#dbInfo').textContent(), /NO PWA/);
    await page.locator('#importInput').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backup });
    await page.locator('#confirmImportBtn').click();
    const group = page.locator('.collection-row', { hasText: 'Migration' });
    await group.waitFor();
    const toggle = group.locator('.collection-toggle');
    await toggle.click();
    const item = page.locator('.note-item', { hasText: 'Offline transfer' });
    await item.waitFor();
    await item.click();
    assert.match(await page.locator('#editorText').inputValue(), /data:image\/png;base64,/);
    assert.equal(await page.locator('#imageStatus').textContent(), '1 IMAGE');
    assert.equal(await page.locator('#moveCollectionSelect').locator('option:checked').textContent(), 'Migration');
    await page.locator('#previewModeBtn').click();
    await page.locator('#markdownPreview .katex').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.fonts.check('normal 1em KaTeX_Main')), true);
    assert.equal(await page.evaluate(() => [...document.fonts].some(font => font.family === 'KaTeX_Main' && font.status === 'loaded')), true);

    await page.locator('#liveModeBtn').click();
    await page.locator('#liveEditor .cm-line', { hasText: 'Offline' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '新建表格…' }).click();
    await page.getByRole('dialog', { name: '新建表格' }).getByRole('button', { name: '插入' }).click();
    const table = page.locator('#liveEditor table');
    await table.locator('td').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: '上方插入行' }).click();
    assert.equal(await table.locator('tr').count(), 4);
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');

    await page.reload({ waitUntil: 'load' });
    await page.locator('.note-item', { hasText: 'Offline transfer' }).click();
    await table.locator('th', { hasText: '表头 1' }).waitFor({ timeout: 5000 });
    assert.equal(await table.locator('tr').count(), 4);
    assert.match(await page.locator('#editorText').inputValue(), /data:image\/png;base64,/);
    const exported = page.waitForEvent('download');
    await page.locator('#exportBtn').click();
    const exportedBackup = await fs.readFile(await (await exported).path());
    const result = JSON.parse(exportedBackup.toString('utf8'));
    const migrated = result.notes.find(note => note.title === 'Offline transfer');
    assert.match(migrated.content, /^# Offline\n\n\| 表头 1 \| 表头 2 \| 表头 3 \|/);
    assert.match(migrated.content, /data:image\/png;base64,/);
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
    await restoredToggle.click();
    await restored.locator('#noteList .note-item', { hasText: 'Offline transfer' }).click();
    assert.equal(await restored.locator('#editorText').inputValue(), migrated.content);
    assert.equal(await restored.locator('#imageStatus').textContent(), '1 IMAGE');
    await destination.close();
  } finally {
    await browser.close();
    await fs.rm(temporary, { recursive: true, force: true });
  }
});
