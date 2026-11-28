import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

// The explicit override is authoritative: a typo must not silently test a
// different browser from the one requested by a developer or CI job.
export function findBrowser({ env = process.env, platform = process.platform,
  exists = fs.existsSync, bundled = chromium.executablePath() } = {}) {
  if (env.CHROME_PATH) {
    if (!exists(env.CHROME_PATH)) throw new Error('CHROME_PATH 指向的浏览器不存在：' + env.CHROME_PATH);
    return env.CHROME_PATH;
  }
  const win = path.win32;
  const windows = [
    win.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    win.join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    env.LOCALAPPDATA && win.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    win.join(env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe')
  ];
  const common = [bundled, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  const candidates = platform === 'win32' ? [...windows, ...common] : [...common, ...windows];
  const browser = candidates.filter(Boolean).find(exists);
  if (!browser) throw new Error('找不到 Chrome、Chromium 或 Edge；请通过 CHROME_PATH 指定浏览器路径');
  return browser;
}
