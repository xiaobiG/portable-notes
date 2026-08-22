import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const DIST = path.resolve('dist');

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
    assert.equal(await exists(file), true, `缺少 dist/${file}`);
  }
  const index = await fs.readFile(path.join(DIST, 'index.html'), 'utf8');
  assert.match(index, /<title>Portable Notes<\/title>/);
  assert.match(index, /portable-notes-core\.js\?v=4/);
});

test('Pages 产物不包含开发和本地服务文件', async () => {
  for (const file of ['package.json', 'package-lock.json', 'start_notes.py', 'tests', 'src', 'node_modules']) {
    assert.equal(await exists(file), false, `不应发布 dist/${file}`);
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
