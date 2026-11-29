import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { marked } from 'marked';
import { parseClipboardGrid, parseDelimitedGrid, gridToMarkdown } from '../src/live-editor/clipboard.js';

test('HTML 表格优先保留显示文本、空值与单元格内换行', () => {
  const html = '<table><tr><td>001</td><td>甲<br>乙</td></tr><tr><td></td><td>一|二</td></tr></table>';
  assert.deepEqual(parseClipboardGrid({ html, text: 'fallback' }), [['001', '甲\n乙'], ['', '一|二']]);
});

test('TSV 引号、制表符、换行和末尾空格按矩阵处理', () => {
  assert.deepEqual(parseDelimitedGrid('"a\tb"\t"甲\n乙"\n"x""y"\t \n'), [['a\tb', '甲\n乙'], ['x"y', ' ']]);
  assert.deepEqual(parseClipboardGrid({ text: '名称\t值\n001\t甲|乙' }), [['名称', '值'], ['001', '甲|乙']]);
  assert.equal(parseClipboardGrid({ text: '普通文字' }), null);
  assert.equal(parseClipboardGrid({ text: '第一段\n第二段' }), null);
});

test('拒绝合并单元格、嵌套表格、格式错误和超限内容', () => {
  assert.throws(() => parseClipboardGrid({ html: '<table><tr><td colspan="2">x</td></tr><tr><td>y</td></tr></table>' }), /合并/);
  assert.throws(() => parseClipboardGrid({ html: '<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>' }), /嵌套/);
  assert.throws(() => parseDelimitedGrid('"未闭合\t内容'), /闭合/);
  assert.throws(() => parseClipboardGrid({ text: 'x'.repeat(1_000_001) + '\t值' }), /过大/);
  assert.equal(parseClipboardGrid({ text: 'x'.repeat(1_000_001) }), null);
  assert.throws(() => parseClipboardGrid({ html: ' '.repeat(1_000_001), text: 'A\tB\n1\t2' }), /过大/);
  assert.equal(parseClipboardGrid({ html: ' '.repeat(1_000_001), text: '普通长文' }), null);
});

test('粘贴值生成的 Markdown 表格不把内容当作语法', () => {
  const markdown = gridToMarkdown([['名称', '内容'], ['001', '  **字** | &copy;  '], ['', '甲\n乙']]);
  const document = new JSDOM(marked.parse(markdown)).window.document;
  const cells = [...document.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));
  assert.deepEqual(cells, [['001', '  **字** | &copy;  '], ['', '甲乙']]);
  assert.equal(document.querySelectorAll('tbody strong').length, 0);
  assert.equal(document.querySelectorAll('tbody br').length, 1);
});

test('不解析或执行粘贴 HTML 中的脚本与图片', () => {
  const html = '<table><tr><td>安全<script>bad()</script><img src="https://example.invalid/a"></td><td>值</td></tr><tr><td>1</td><td>2</td></tr></table>';
  assert.deepEqual(parseClipboardGrid({ html }), [['安全', '值'], ['1', '2']]);
});

test('粘贴内容中的波浪号按原文显示，而不变为删除线', () => {
  const markdown = gridToMarkdown([['名称', '值'], ['项目', '~~保留原文~~']]);
  const document = new JSDOM(marked.parse(markdown)).window.document;
  assert.equal(document.querySelector('tbody tr td:last-child').textContent, '~~保留原文~~');
  assert.equal(document.querySelectorAll('tbody del, tbody s').length, 0);
});

test('真实 LibreOffice macOS 剪贴板 HTML 提取显示值与矩阵', async () => {
  const {readFile} = await import('node:fs/promises');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/libreoffice-macos-clipboard.json', import.meta.url), 'utf8'));
  assert.deepEqual(parseClipboardGrid(fixture), [['Name', 'Value'], ['1', 'A|B']]);
});

test('包含正文或多个表格的 HTML 不应截取第一个表格', () => {
  const table = '<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>';
  for (const html of [`<p>正文</p>${table}`, `${table}<p>结尾</p>`, `${table}${table}`, `${table}<img src="x">`]) {
    assert.equal(parseClipboardGrid({ html, text: '全文' }), null);
  }
  assert.equal(parseClipboardGrid({ html:table, text:'标题\n正文\n结尾' }), null);
  assert.equal(parseClipboardGrid({ html:'<table><caption>说明</caption><tr><td>A</td><td>B</td></tr></table>', text:'说明\nA\tB' }), null);
  assert.deepEqual(parseClipboardGrid({ html: `<html><head><style>p { color: red }</style></head><body><div>${table}</div></body></html>`, text: 'A\tB\n1\t2' }), [['A','B'],['1','2']]);
});

test('普通多段文本内的制表符和 Markdown 文档不应变成矩阵', () => {
  assert.equal(parseClipboardGrid({ text: '标题\n\n\t缩进的正文\n下一段' }), null);
  assert.equal(parseClipboardGrid({ html:'<table><tr><td>A</td><td>B</td></tr></table>', text:'# 标题\n\n| A | B |\n| --- | --- |\n| 1 | 2 |' }), null);
  assert.equal(parseClipboardGrid({ text: '普通文本\n' + 'x'.repeat(1_000_001) + '\t缩进' }), null);
});
