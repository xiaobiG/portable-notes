import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { startTestServer } from './helpers/http-server.mjs';

const CHROME = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean).find(candidate => fs.existsSync(candidate));

if (!CHROME) throw new Error('找不到 Chrome/Chromium；可通过 CHROME_PATH 指定浏览器路径');

test('GitHub Pages 子路径产物可安装并离线重载', async () => {
  const server = await startTestServer('.');
  const url = `${server.origin}/dist/pages/`;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    assert.equal(await page.title(), 'Portable Notes');
    assert.match(await page.locator('link[rel="manifest"]').getAttribute('href'), /manifest\.webmanifest/);
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    assert.match(scope, /\/dist\/pages\/$/);
    await page.reload({ waitUntil: 'networkidle' });
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.title(), 'Portable Notes');
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
});

test('旧版 Service Worker 更新后保留笔记并可离线重载', async () => {
  const fsPromises = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'portable-notes-pwa-upgrade-'));
  const target = path.join(root, 'repo');
  await fsPromises.cp('dist/pages', target, { recursive: true });
  await fsPromises.copyFile('tests/fixtures/sw-v13.js', path.join(target, 'sw.js'));
  const server = await startTestServer(root);
  const url = `${server.origin}/repo/portable-notes.html`;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(async () => (await caches.keys()).includes('portable-notes-v13'));
    await page.locator('#titleInput').fill('Upgrade retained');
    await page.locator('#editorText').fill('PWA migration stays safe');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');

    await fsPromises.copyFile('sw.js', path.join(target, 'sw.js'));
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await page.waitForFunction(async () => {
      const names = await caches.keys();
      return names.includes('portable-notes-v14') && !names.includes('portable-notes-v13');
    });
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await page.locator('#editorText').inputValue(), 'PWA migration stays safe');
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('#editorText').inputValue(), 'PWA migration stays safe');
  } finally {
    if (browser) await browser.close();
    await server.close();
    await fsPromises.rm(root, { recursive: true, force: true });
  }
});
