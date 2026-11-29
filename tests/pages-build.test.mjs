import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const DIST = path.resolve('dist/pages');

async function exists(relativePath) {
  try {
    await fs.access(path.join(DIST, relativePath));
    return true;
  } catch {
    return false;
  }
}

test('Pages 产物包含顶层入口和 PWA 文件', async () => {
  for (const file of ['index.html', 'portable-notes.html', 'manifest.webmanifest', 'sw.js', '.nojekyll']) {
    assert.equal(await exists(file), true, `缺少 dist/pages/${file}`);
  }
  const index = await fs.readFile(path.join(DIST, 'index.html'), 'utf8');
  assert.match(index, /<title>Portable Notes<\/title>/);
  assert.match(index, /portable-notes-core\.js\?v=9/);
});

test('Pages 产物不包含开发和本地服务文件', async () => {
  for (const file of ['package.json', 'package-lock.json', 'start_notes.py', 'tests', 'src', 'node_modules']) {
    assert.equal(await exists(file), false, `不应发布 dist/pages/${file}`);
  }
});

test('Service Worker 预缓存资源在 Pages 产物中全部存在', async () => {
  const worker = await fs.readFile(path.join(DIST, 'sw.js'), 'utf8');
  const shellBlock = worker.slice(worker.indexOf('APP_SHELL'), worker.indexOf('];'));
  const resources = [...shellBlock.matchAll(/'\.\/([^']*)'/g)].map(match => match[1]);
  assert.ok(resources.length > 20, '预缓存资源数量异常');
  const missing = [];
  for (const resource of resources) {
    const target = resource === '' ? 'index.html' : resource.split(/[?#]/)[0];
    if (!await exists(target)) missing.push(target);
  }
  assert.deepEqual(missing, []);
});

test('单文件产物只包含内联资源', async () => {
  const directory = path.resolve('dist/standalone');
  assert.deepEqual(await fs.readdir(directory), ['portable-notes.html']);
  const dom = new JSDOM(await fs.readFile(path.join(directory, 'portable-notes.html'), 'utf8'));
  assert.equal(dom.window.document.querySelectorAll('script[src], link[rel="stylesheet"], link[rel="manifest"]').length, 0);
  for (const link of dom.window.document.querySelectorAll('link[href]')) {
    assert.match(link.getAttribute('href'), /^data:/);
  }
  for (const style of dom.window.document.querySelectorAll('style')) {
    const urls = [...style.textContent.matchAll(/url\(([^)]+)\)/g)].map(match => match[1].replace(/^['"]|['"]$/g, ''));
    assert.ok(urls.every(url => url.startsWith('data:')), '样式引用了外部资源');
  }
  dom.window.close();
});


test('两种产物包含编辑器依赖的许可声明', async () => {
  const bundle = await fs.readFile(path.join(DIST, 'assets/vendor/portable-notes-live.js'), 'utf8');
  const single = await fs.readFile(path.resolve('dist/standalone/portable-notes.html'), 'utf8');
  for (const output of [bundle, single]) {
    assert.match(output, /\/\/ @codemirror\/view/);
    assert.match(output, /\/\/ prosemirror-tables/);
    assert.match(output, /Permission is hereby granted/);
  }
});
