import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { history, undo, redo, isolateHistory } from '@codemirror/commands';
import { rawDocument, rawDocumentField, rawDocumentHistory, setRawDocumentEffect } from '../src/live-editor/raw-document.js';

function editor(raw) {
  let state = EditorState.create({ doc: raw, extensions: [
    rawDocumentField.init(() => rawDocument(raw)), rawDocumentHistory, history()
  ] });
  return {
    change(spec) { state = state.update(spec).state; },
    undo() { return undo({ state, dispatch(transaction) { state = transaction.state; } }); },
    redo() { return redo({ state, dispatch(transaction) { state = transaction.state; } }); },
    get raw() { return state.field(rawDocumentField).raw; },
    get endings() { return state.field(rawDocumentField).endings; }
  };
}

test('混合换行删除、撤销及重做保留实际源文', () => {
  const e = editor('甲\r\n乙\n丙\r丁');
  e.change({ changes: { from: 3, to: 4, insert: '' }, annotations: isolateHistory.of('full') });
  assert.equal(e.raw, '甲\r\n乙丙\r丁');
  assert.equal(e.undo(), true); assert.equal(e.raw, '甲\r\n乙\n丙\r丁');
  assert.equal(e.redo(), true); assert.equal(e.raw, '甲\r\n乙丙\r丁');
});

test('连续输入的历史合并与撤销恢复原始行尾', () => {
  const e = editor('A\r\nB\nC\rD');
  e.change({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
  e.change({ changes: { from: 1, insert: 'y' }, userEvent: 'input.type' });
  assert.equal(e.raw, 'xyA\r\nB\nC\rD');
  assert.equal(e.undo(), true); assert.equal(e.raw, 'A\r\nB\nC\rD');
  assert.equal(e.redo(), true); assert.equal(e.raw, 'xyA\r\nB\nC\rD');
});

test('非换行输入复用元数据，批量变更保持原文位置', () => {
  const e = editor('a\r\nb\nc\rd');
  const metadata = e.endings;
  e.change({ changes: [{ from: 0, to: 1, insert: 'A' }, { from: 4, to: 5, insert: 'C' }] });
  assert.equal(e.raw, 'A\r\nb\nC\rd');
  assert.equal(e.endings, metadata);
  assert.equal(e.undo(), true); assert.equal(e.raw, 'a\r\nb\nc\rd');
});

test('连续新增及删除换行的分组撤销准确还原', () => {
  const e = editor('a\r\nb\nc');
  e.change({ changes: { from: 1, to: 2, insert: '' }, userEvent: 'delete.forward' });
  e.change({ changes: { from: 1, to: 2, insert: '' }, userEvent: 'delete.forward' });
  assert.equal(e.raw, 'a\nc');
  assert.equal(e.undo(), true); assert.equal(e.raw, 'a\r\nb\nc');
  assert.equal(e.redo(), true); assert.equal(e.raw, 'a\nc');
});

test('合并历史跨越不同数量和类型的行尾时可逆', () => {
  const e = editor('a\r\n\nb');
  e.change({ changes: { from: 1, to: 2, insert: '' }, userEvent: 'delete.forward' });
  e.change({ changes: { from: 1, to: 2, insert: '' }, userEvent: 'delete.forward' });
  assert.equal(e.raw, 'ab');
  assert.equal(e.undo(), true); assert.equal(e.raw, 'a\r\n\nb');
  assert.equal(e.redo(), true); assert.equal(e.raw, 'ab');
});

test('从源码视图同步到同一历史时保留行尾并可撤销', () => {
  const e = editor('甲\r\n乙\n尾');
  e.change({ changes: { from: 2, to: 3, insert: '新' }, effects: setRawDocumentEffect.of('甲\r\n新\n尾') });
  assert.equal(e.raw, '甲\r\n新\n尾');
  assert.equal(e.undo(), true); assert.equal(e.raw, '甲\r\n乙\n尾');
  assert.equal(e.redo(), true); assert.equal(e.raw, '甲\r\n新\n尾');
});
