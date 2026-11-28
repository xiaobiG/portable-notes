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

test('GFM 表格中的转义竖线属于单元格内容，不产生额外列', () => {
  const html = render('| 名称 | 说明 |\n| :--- | ---: |\n| 甲 | 一\\|二 |\n| 乙 | `x\\|y` |');
  const document = new JSDOM(html).window.document;
  const rows = [...document.querySelectorAll('table tr')].map(row =>
    [...row.querySelectorAll('th, td')].map(cell => cell.textContent));
  assert.deepEqual(rows, [['名称', '说明'], ['甲', '一|二'], ['乙', 'x|y']]);
});

test('表格单元格中的公式渲染，代码中的美元符号保持原文', () => {
  const html = render('| 类型 | 内容 |\n| --- | --- |\n| 公式 | $x^2$ |\n| 代码 | `price=$5` |');
  const document = new JSDOM(html).window.document;
  const rows = document.querySelectorAll('tbody tr');
  assert.equal(rows[0].querySelectorAll('.katex').length, 1);
  assert.equal(rows[1].querySelectorAll('.katex').length, 0);
  assert.equal(rows[1].querySelector('code').textContent, 'price=$5');
});

test('表格内的恶意 HTML 被清洗，其他单元格仍可阅读', () => {
  const html = render('| 名称 | 内容 |\n| --- | --- |\n| 安全 | 文字 |\n| 图片 | <img src=x onerror="alert(1)"> |');
  const document = new JSDOM(html).window.document;
  assert.equal(document.querySelector('script, [onerror], [onload]'), null);
  assert.equal(document.querySelector('tbody tr td').textContent, '安全');
  assert.equal(document.querySelectorAll('tbody tr').length, 2);
});
