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
  assert.equal(note.collectionId, null);
  assert.equal(note.createdAt, 123);
  assert.equal(note.updatedAt, 123);
});

test('可以显式新建 txt 笔记并归入集合', () => {
  const note = createEmptyNote({
    id: 'n2',
    now: 456,
    title: 'Plain text',
    format: 'txt',
    collectionId: 'collection-1'
  });
  assert.equal(note.format, 'txt');
  assert.equal(note.collectionId, 'collection-1');
});

test('非法格式和非法集合 ID 回退到安全默认值', () => {
  const note = createEmptyNote({ format: 'html', collectionId: 42 });
  assert.equal(note.format, 'md');
  assert.equal(note.collectionId, null);
});

test('标签颜色可随笔记归一化，非法颜色回退默认', () => {
  assert.equal(normalizeNote({ tabColor: 'blue' }).tabColor, 'blue');
  assert.equal(normalizeNote({ tabColor: 'url(javascript:bad)' }).tabColor, null);
  assert.equal(normalizeNote({}).tabColor, null);
});
