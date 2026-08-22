import test from 'node:test';
import assert from 'node:assert/strict';
import { inferFormat, sanitizeBaseName, parseTextFile, getExportName } from '../src/file-io.js';

test('根据 txt 和 md 扩展名识别格式且忽略大小写', () => {
  assert.equal(inferFormat('README.MD'), 'md');
  assert.equal(inferFormat('notes.txt'), 'txt');
  assert.equal(inferFormat('notes.pdf'), null);
});

test('Windows 非法文件名字符会被移除', () => {
  assert.equal(sanitizeBaseName(' a<b>:c/ \\d?*|. '), 'a b c d');
  assert.equal(sanitizeBaseName('...'), 'untitled');
});

test('解析 UTF-8 BOM markdown 文件', async () => {
  const file = { name: 'demo.md', type: 'text/markdown', text: async () => '\uFEFF# 标题' };
  assert.deepEqual(await parseTextFile(file), {
    title: 'demo', content: '# 标题', format: 'md', sourceName: 'demo.md'
  });
});

test('拒绝不支持的扩展名', async () => {
  await assert.rejects(() => parseTextFile({ name: 'a.html', text: async () => '' }), /仅支持/);
});

test('导出名采用安全标题和明确格式', () => {
  assert.equal(getExportName({ title: 'A:B', format: 'md' }, 'txt'), 'A B.txt');
});
