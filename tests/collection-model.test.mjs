import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCollection,
  normalizeCollectionName,
  isCollectionNameAvailable,
  sortCollections,
  resolveCollectionId,
  isSafeCollectionId
} from '../src/collection-model.js';

test('集合名称会去除首尾空白但保留内部空格', () => {
  assert.equal(normalizeCollectionName('  Work notes  '), 'Work notes');
  assert.equal(normalizeCollectionName(42), '');
});

test('集合归一化会生成稳定的数据结构', () => {
  assert.deepEqual(normalizeCollection({ id: 'c1', name: ' Work ', createdAt: 10, updatedAt: 20 }), {
    id: 'c1',
    name: 'Work',
    sortOrder: null,
    createdAt: 10,
    updatedAt: 20
  });
});

test('集合名称大小写不敏感地禁止重名并允许保留自身名称', () => {
  const collections = [{ id: 'c1', name: 'Work' }];
  assert.equal(isCollectionNameAvailable(collections, ' work '), false);
  assert.equal(isCollectionNameAvailable(collections, 'WORK', 'c1'), true);
  assert.equal(isCollectionNameAvailable(collections, ''), false);
});

test('集合按名称进行自然排序', () => {
  const sorted = sortCollections([
    { id: 'c2', name: 'Work 10' },
    { id: 'c1', name: 'Work 2' },
    { id: 'c3', name: 'Archive' }
  ]);
  assert.deepEqual(sorted.map(collection => collection.id), ['c3', 'c1', 'c2']);
});

test('手动顺序优先，旧集合与异常顺序按名称稳定回退', () => {
  const sorted = sortCollections([
    { id: 'a', name: 'Archive' },
    { id: 'b', name: 'Beta', sortOrder: 0 },
    { id: 'c', name: 'Charlie', sortOrder: 1 },
    { id: 'd', name: 'Delta', sortOrder: -1 }
  ]);
  assert.deepEqual(sorted.map(item => item.id), ['b', 'c', 'a', 'd']);
});

test('不存在的集合引用回退到未分类', () => {
  const collections = [{ id: 'c1', name: 'Work' }];
  assert.equal(resolveCollectionId('c1', collections), 'c1');
  assert.equal(resolveCollectionId('missing', collections), null);
  assert.equal(resolveCollectionId(null, collections), null);
});

test('集合 ID 拒绝保留值、控制字符和超长输入', () => {
  assert.equal(isSafeCollectionId('collection-1'), true);
  assert.equal(isSafeCollectionId('all'), false);
  assert.equal(isSafeCollectionId('bad\u0000id'), false);
  assert.equal(isSafeCollectionId('x'.repeat(129)), false);
});
