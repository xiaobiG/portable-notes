import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { marked } from 'marked';
import createDOMPurify from 'dompurify';
import katex from 'katex';
import { renderMarkdown } from '../src/markdown.js';

function render(source) {
  const window = new JSDOM('').window;
  const purifier = createDOMPurify(window);
  return renderMarkdown(source, { marked, purifier, katex });
}

test('渲染常见 Markdown', () => {
  const html = render('# 标题\n\n- one\n- two');
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /<li>one<\/li>/);
});

test('移除脚本、事件属性和 javascript 链接', () => {
  const html = render('<script>bad()</script><img src=x onerror="bad()"> [x](javascript:bad())');
  assert.doesNotMatch(html, /<script|onerror|javascript:/i);
});

test('渲染行内和块级数学公式', () => {
  const html = render('行内 $E=mc^2$\n\n$$\\int_0^1 x^2\\,dx$$');
  assert.match(html, /class="katex"/);
  assert.match(html, /class="katex-display"/);
});

test('代码中的美元符号不作为公式渲染', () => {
  const html = render('`price = $5`\n\n```js\nconst price = "$5";\n```');
  assert.equal((html.match(/class="katex"/g) || []).length, 0);
  assert.match(html, /price = \$5/);
});

test('错误公式不导致整篇预览失败', () => {
  const html = render('before $\\badcommand{$ after');
  assert.match(html, /before/);
});
