import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTextareaChange, displayText } from '../src/text-edit.js';

test('末尾输入保留其他位置的 CRLF、LF 与 CR', () => {
  const raw = '甲\r\n乙\n丙\r尾', before = displayText(raw);
  assert.equal(applyTextareaChange(raw, before, `${before}!`, { start: before.length, end: before.length, inputType: 'insertText' }), `${raw}!`);
});

test('删除指定换行不改写相邻不同行尾', () => {
  const raw = '甲\r\n乙\n丙\r丁', before = displayText(raw);
  assert.equal(applyTextareaChange(raw, before, '甲\n乙丙\n丁', { start: 3, end: 4, inputType: 'deleteContentForward' }), '甲\r\n乙丙\r丁');
});

test('重复行中的选区决定实际删除位置', () => {
  const raw = 'a\r\na\na\rb', before = displayText(raw);
  assert.equal(applyTextareaChange(raw, before, 'a\na\nb', { start: 0, end: 2, inputType: 'deleteByCut' }), 'a\na\rb');
});

test('新增换行遵循就近的原始行尾并保留 emoji', () => {
  const raw = '😀甲\r\n乙\n尾', before = displayText(raw);
  assert.equal(applyTextareaChange(raw, before, '😀甲\n乙\n新\n尾', { start: 5, end: 5, inputType: 'insertText' }), '😀甲\r\n乙\r\n新\n尾');
});

test('缺少位置且涉及混合换行时拒绝不安全的全篇覆盖', () => {
  const raw = 'a\r\nb\nc';
  assert.throws(() => applyTextareaChange(raw, displayText(raw), 'a\nbc'), /无法安全/);
});

test('纯 LF 文档可处理程序化替换，状态不一致时拒绝写回', () => {
  assert.equal(applyTextareaChange('old\ntext', 'old\ntext', 'new\ntext'), 'new\ntext');
  assert.throws(() => applyTextareaChange('old\r\ntext', 'stale', 'new'), /不一致/);
});
