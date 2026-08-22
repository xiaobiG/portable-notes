import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNote, createEmptyNote } from '../src/note-model.js';

test('旧笔记默认归一化为 md 且保留内容', () => {
  const note = normalizeNote({ id: 'old', title: '旧笔记', content: 'hello' });
  assert.equal(note.format, 'md');
  assert.equal(note.content, 'hello');
  assert.deepEqual(note.images, []);
});

test('非法格式回退为 md', () => {
  assert.equal(normalizeNote({ format: 'html' }).format, 'md');
});

test('新建笔记默认采用 md', () => {
  const note = createEmptyNote({ id: 'n1', now: 123, title: 'New' });
  assert.equal(note.format, 'md');
  assert.equal(note.createdAt, 123);
  assert.equal(note.updatedAt, 123);
});
