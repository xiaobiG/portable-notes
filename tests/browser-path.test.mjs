import test from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser } from './helpers/browser.mjs';

test('Windows 默认发现 Edge，覆盖路径优先且路径有误时明确失败', () => {
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const exists = file => [edge, chrome].includes(file);
  assert.equal(findBrowser({env:{}, platform:'win32', exists, bundled:'/missing'}), edge);
  assert.equal(findBrowser({env:{CHROME_PATH:chrome}, platform:'win32', exists, bundled:'/missing'}), chrome);
  assert.throws(() => findBrowser({env:{CHROME_PATH:'C:\\missing.exe'}, platform:'win32', exists, bundled:'/missing'}), /CHROME_PATH/);
});

test('Windows 支持按用户安装的 Edge，缺少浏览器时明确报错', () => {
  const edge = 'D:\\Users\\test\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe';
  assert.equal(findBrowser({env:{LOCALAPPDATA:'D:\\Users\\test\\AppData\\Local'}, platform:'win32', exists:file=>file===edge, bundled:'/missing'}), edge);
  assert.throws(() => findBrowser({env:{}, platform:'win32', exists:()=>false, bundled:'/missing'}), /找不到/);
});
