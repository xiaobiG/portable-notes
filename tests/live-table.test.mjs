import test from 'node:test';
import assert from 'node:assert/strict';
import { tablesIn, matrix, tableNode, patchCells, patchExpandedTable, serializeCell } from '../src/live-editor/table.js';
import { nestedTableSource, mapNestedChanges } from '../src/live-editor/nested-table.js';

function apply(source, patches) {
  for (const patch of (Array.isArray(patches) ? patches : [patches]).sort((a, b) => b.from - a.from)) {
    source = source.slice(0, patch.from) + patch.insert + source.slice(patch.to);
  }
  return source;
}

function sample(source) {
  const info = tablesIn(source)[0];
  assert.ok(info, '样本必须识别为可编辑表格');
  return { info, cells: matrix(tableNode([info.token.header, ...info.token.rows])) };
}

test('只修改目标单元格，未触及的强调与竖线源文不变', () => {
  const source = '前文\n\n| 标题 | 内容 |\n| :--- | ---: |\n| 甲 | 一\\|二 |\n| 乙 | __加粗__ |\n\n后文';
  const { info, cells } = sample(source);
  const rows = cells.map(row => [...row]); rows[1][0] = '甲追加';
  const after = matrix(tableNode(rows));
  assert.equal(apply(source, patchCells(info, cells, after)), source.replace('| 甲 |', '| 甲追加 |'));
});

test('插入行时保留相邻单元格原有的 Markdown 拼写', () => {
  const source = '| A | B |\n| --- | --- |\n| x | y |\n| z | __加粗__ |';
  const { info, cells } = sample(source);
  const rows = [cells[0], cells[1], ['', ''], cells[2]];
  const change = patchExpandedTable(info, cells, matrix(tableNode(rows)));
  assert.ok(change);
  assert.equal(apply(source, change), '| A | B |\n| --- | --- |\n| x | y |\n|  |  |\n| z | __加粗__ |');
});

test('无外竖线的表格增删首列仍保留空列、对齐和单列表格边界', () => {
  const source = 'A | B\n:--- | ---:\nx | y';
  const { info, cells } = sample(source);
  const expanded = matrix(tableNode(cells.map(row => ['', ...row])));
  assert.equal(apply(source, patchExpandedTable(info, cells, expanded, 0)),
    '|  | A | B\n--- | :--- | ---:\n|  | x | y');
  const reduced = matrix(tableNode(cells.map(row => row.slice(1))));
  assert.equal(apply(source, patchExpandedTable(info, cells, reduced, 0)), '| B |\n| ---: |\n| y |');
});

test('删除视觉内容相同的行时只删除指定行的 Markdown 写法', () => {
  const source = '| A | B |\n| --- | --- |\n| **同** | a\\|b |\n| __同__ | a\\|b |\n| 尾 | 留 |';
  const { info, cells } = sample(source);
  const shortened = cells.toSpliced(2, 1);
  assert.ok(cells[1].every((cell, column) => cell.eq(cells[2][column])));
  assert.equal(apply(source, patchExpandedTable(info, cells, shortened, 2)),
    source.replace('| __同__ | a\\|b |\n', ''));
});

test('删除列时拒绝无法与指定索引对应的结构变动', () => {
  const source = '| A | B | C |\n| :--- | ---: | :---: |\n| x | y | z |';
  const { info, cells } = sample(source);
  const shortened = cells.map(row => row.toSpliced(1, 1));
  assert.equal(patchExpandedTable(info, cells, shortened, 0), null);
  assert.equal(patchExpandedTable(info, cells, shortened, 3), null);
  assert.equal(apply(source, patchExpandedTable(info, cells, shortened, 1)), '| A | C |\n| :--- | :---: |\n| x | z |');
});

test('在缺列行前插入空列时保留原有转义和隐式空单元格', () => {
  const source = '| A | B | C |\n| ---: | :---: | --- |\n| x\\|y |\n| 1 | 2 | 3 |';
  const { info, cells } = sample(source);
  const expanded = matrix(tableNode(cells.map(row => row.toSpliced(0, 0, ''))));
  assert.equal(apply(source, patchExpandedTable(info, cells, expanded, 0)),
    '|  | A | B | C |\n| --- | ---: | :---: | --- |\n|  | x\\|y |\n|  | 1 | 2 | 3 |');
});

test('单元格解析显示实体和换行，支持相对链接', () => {
  const { cells } = sample('| A | B |\n| --- | --- |\n| 一 | a&amp;b<br>[说明](doc.md) |');
  const cell = cells[1][1];
  assert.equal(cell.textContent, 'a&b说明');
  assert.equal(cell.firstChild.child(1).type.name, 'hard_break');
  assert.equal(cell.firstChild.lastChild.marks[0].attrs.href, 'doc.md');
  assert.match(serializeCell(cell), /a&amp;b<br>\[说明\]\(doc\.md\)/);
});

test('复杂单元格可编辑且相邻修改保留其原始内容', () => {
  const source = '| A | B |\n| --- | --- |\n| x | <kbd>Enter</kbd> |';
  const { info, cells } = sample(source);
  assert.equal(cells[1][1].textContent, '<kbd>Enter</kbd>');
  const rows = cells.map(row => [...row]); rows[1][0] = '已确认';
  assert.equal(apply(source, patchCells(info, cells, matrix(tableNode(rows)))), source.replace('| x |', '| 已确认 |'));
});

test('不安全链接以原始文字提供编辑，不能生成为可执行链接或图片', () => {
  for (const raw of ['![图片](javascript:alert)', '[坏](javascript:alert)']) {
    const { cells } = sample(`| A | B |\n| --- | --- |\n| x | ${raw} |`);
    assert.equal(cells[1][1].textContent, raw);
    assert.equal(cells[1][1].firstChild.firstChild.isText, true);
    assert.equal(serializeCell(cells[1][1]), raw);
  }
});

test('复杂单元格写回保留已有转义，并转义新输入的表格分隔符', () => {
  const source = '| A | B |\n| --- | --- |\n| x | <kbd>a\\|b</kbd> |';
  const { info, cells } = sample(source);
  const old = cells[1][1];
  const edited = old.type.create(old.attrs, old.firstChild.type.create(null,
    old.type.schema.text('<kbd>a\\|b</kbd>|新')));
  const rows = cells.map(row => [...row]); rows[1][1] = edited;
  assert.equal(apply(source, patchCells(info, cells, matrix(tableNode(rows)))),
    '| A | B |\n| --- | --- |\n| x | <kbd>a\\|b</kbd>\\|新 |');
});

test('增加行或列时保留复杂单元格及其源码模式', () => {
  const source = '| A | B |\n| --- | --- |\n| x | <kbd>Enter</kbd> |';
  const { info, cells } = sample(source);
  const rows = [cells[0], cells[1], ['', '']];
  const after = matrix(tableNode(rows));
  assert.equal(after[1][1].attrs.sourceMode, true);
  assert.equal(apply(source, patchExpandedTable(info, cells, after)), source + '\n|  |  |');
});

test('容器前缀不一致时不创建可能破坏原文的映射', () => {
  assert.equal(nestedTableSource('| A | B |\n>| --- | --- |\n> | x | y |', '> ', 'Blockquote'), null);
  assert.equal(nestedTableSource('| A | B |\n | --- | --- |\n  | x | y |', '  ', 'ListItem'), null);
});

test('容器内删除中间行保留下一行原有前缀', () => {
  const source = '| A | B |\n> | --- | --- |\n> | x | y |\n> | p | q |';
  const nested = nestedTableSource(source, '> ', 'Blockquote');
  const info = { from: 0, raw: nested.raw, nested };
  const from = nested.raw.indexOf('| x |');
  const to = nested.raw.indexOf('| p |');
  assert.equal(apply(source, mapNestedChanges(info, { from, to, insert: '' })),
    '| A | B |\n> | --- | --- |\n> | p | q |');
});


test('短于表头的合法表格行可编辑缺失的空单元格', () => {
  const source = '| A | B |\n| --- | --- |\n| 只有一格 |';
  const { info, cells } = sample(source);
  const rows = cells.map(row => [...row]); rows[1][1] = '补齐';
  assert.equal(apply(source, patchCells(info, cells, matrix(tableNode(rows)))),
    '| A | B |\n| --- | --- |\n| 只有一格 | 补齐 |');
});


test('图片单元格保留图片目标和替代文本', () => {
  const { cells } = sample('| A | B |\n| --- | --- |\n| x | ![示例](/icon.png) |');
  const cell = cells[1][1];
  assert.equal(cell.firstChild.firstChild.attrs.src, '/icon.png');
  assert.equal(cell.firstChild.firstChild.attrs.alt, '示例');
  assert.equal(serializeCell(cell), '![示例](/icon.png)');
});

test('GFM 删除线单元格可以解析和序列化', () => {
  const { cells } = sample('| A | B |\n| --- | --- |\n| x | ~~完成~~ |');
  assert.equal(cells[1][1].textContent, '完成');
  assert.equal(cells[1][1].firstChild.firstChild.marks[0].type.name, 'strike');
  assert.equal(serializeCell(cells[1][1]), '~~完成~~');
});

test('已转义的美元符号在单元格序列化时仍保留为文字', () => {
  const source = '| A | B |\n| --- | --- |\n| x | \\$x^2\\$ |';
  const { cells } = sample(source);
  assert.equal(cells[1][1].textContent, '$x^2$');
  assert.equal(serializeCell(cells[1][1]), '\\$x^2\\$');
});
