import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { normalizeHtmlStorage, normalizeHtmlDocument, htmlPreviewSource } from '../src/html-library.js';

test('HTML 文档和页面数据按原始源码保存并验证', () => {
  const source = '<!doctype html>\r\n<html><script>const x = 1;</script></html>';
  const doc = normalizeHtmlDocument({ id:'h1', title:'示例', source, storage:[['__proto__','内容'],['key','value']], updatedAt:1 });
  assert.equal(doc.source, source);
  assert.deepEqual(doc.storage, [['__proto__','内容'],['key','value']]);
  assert.throws(() => normalizeHtmlStorage([['x','1'],['x','2']]), /格式无效/);
  assert.throws(() => normalizeHtmlStorage([['x', 1]]), /格式无效/);
  assert.throws(() => normalizeHtmlStorage([['x','a'.repeat(5 * 1024 * 1024)]]), /超过限制/);
});

test('预览启动脚本不被保存数据里的 script 标签提前截断', () => {
  const html = htmlPreviewSource('<!doctype html><html><body>内容</body></html>', [['x','</script><script>bad()</script>']]);
  const document = new JSDOM(html).window.document;
  assert.equal(document.querySelectorAll('script').length, 1);
  assert.equal(document.body.textContent, '内容');
  assert.match(html, /^<!doctype html>/i);
});

test('doctype 前有注释时预览仍保持标准模式', () => {
  const source = '<!-- 开头注释 -->\n<!doctype html><html><body>内容</body></html>';
  const document = new JSDOM(htmlPreviewSource(source, [])).window.document;
  assert.equal(document.compatMode, 'CSS1Compat');
  assert.equal(document.body.textContent, '内容');
});
