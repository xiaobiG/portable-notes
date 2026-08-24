import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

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

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForServer(url) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(url);
      await response.arrayBuffer();
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Pages 产物测试服务器未就绪');
}

test('GitHub Pages 子路径产物可安装并离线重载', async () => {
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}/dist/`;
  const server = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: process.cwd(),
    stdio: 'ignore',
    windowsHide: true
  });
  let browser;
  try {
    await waitForServer(url);
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    assert.equal(await page.title(), 'Portable Notes');
    assert.match(await page.locator('link[rel="manifest"]').getAttribute('href'), /manifest\.webmanifest/);
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    assert.match(scope, /\/dist\/$/);
    await page.reload({ waitUntil: 'networkidle' });
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.equal(await page.title(), 'Portable Notes');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
