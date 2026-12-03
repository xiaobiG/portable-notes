import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { findBrowser } from './helpers/browser.mjs';
import { startTestServer } from './helpers/http-server.mjs';
import { pasteImage } from './helpers/files.mjs';
let server, browser;
before(async () => { server = await startTestServer('dist/pages'); browser = await chromium.launch({executablePath:findBrowser(),headless:true}); });
after(async () => { await browser?.close(); await server?.close(); });
async function pageFor(run, options = {}) {
  const context = await browser.newContext({acceptDownloads:true, ...options});
  await context.addInitScript(() => { window.showSaveFilePicker = async () => ({ createWritable: async () => ({ write: async text => { window.__exported = text; }, close: async () => {} }) }); });
  const page = await context.newPage(); const errors=[]; page.on('pageerror', e=>errors.push(e.message));
  try { await page.goto(server.origin + '/portable-notes.html', {waitUntil:'networkidle'}); await run(page); assert.deepEqual(errors, []); }
  finally { await context.close(); }
}

async function openCreateTableFromFooter(page) {
  await page.getByRole('button', { name: '编辑操作' }).click();
  await page.getByRole('menuitem', { name: '新建表格…' }).click();
  await page.getByRole('dialog', { name: '新建表格' }).waitFor();
}

test('插入表格在即时编辑可用，源码模式可插入并撤销', () => pageFor(async page => {
  await page.locator('#liveEditor .cm-line').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '新建表格…' }).click();
  await page.locator('#tableRows').fill('4'); await page.locator('#tableColumns').fill('2');
  await page.locator('#insertTableForm button[type=submit]').click();
  await page.locator('#liveEditor table').waitFor();
  assert.equal(await page.locator('#liveEditor table tr').count(),4);
  assert.equal(await page.locator('#liveEditor table th').count(),2);
  await page.waitForFunction(() => document.activeElement.matches('.live-table .ProseMirror'));
  await page.locator('#editModeBtn').click();
  const edit=page.locator('#editorText'); await edit.fill('正文'); await edit.evaluate(e=>e.setSelectionRange(e.value.length,e.value.length));
  await page.getByRole('button', { name: '编辑操作' }).press('Enter');
  await page.getByRole('menuitem', { name: '新建表格…' }).press('Enter');
  await page.locator('#tableRows').fill('2'); await page.locator('#tableColumns').fill('2');
  await page.locator('#insertTableForm button[type=submit]').click();
  assert.match(await edit.inputValue(), /^正文\n\n\| 表头 1 \| 表头 2 \|/);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z'); assert.equal(await edit.inputValue(),'正文');
}));

test('建表弹窗校验行列与单元格总数，保留正文并接受上限', () => pageFor(async page => {
  await page.locator('#editModeBtn').click();
  const editor = page.locator('#editorText');
  await editor.fill('保留这段正文');
  await openCreateTableFromFooter(page);
  const dialog = page.getByRole('dialog', { name: '新建表格' });
  const rows = dialog.getByRole('spinbutton', { name: '行数（包含表头）' });
  const columns = dialog.getByRole('spinbutton', { name: '列数' });
  const submit = dialog.getByRole('button', { name: '插入', exact: true });
  assert.deepEqual([await rows.inputValue(), await columns.inputValue()], ['3', '3']);

  for (const [invalidRows, invalidColumns] of [['1', '3'], ['101', '3'], ['2.5', '3'], ['2', '0'], ['2', '101'], ['', '3']]) {
    await rows.fill(invalidRows);
    await columns.fill(invalidColumns);
    await submit.click();
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await editor.inputValue(), '保留这段正文');
    assert.equal(await dialog.locator('input:invalid').count(), 1);
  }

  await rows.fill('100');
  await columns.fill('11');
  await submit.click();
  assert.match(await dialog.getByRole('alert').textContent(), /不超过 1000/);
  assert.equal(await editor.inputValue(), '保留这段正文');

  await columns.fill('10');
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  const [paragraph, table] = (await editor.inputValue()).split('\n\n');
  assert.equal(paragraph, '保留这段正文');
  const lines = table.split('\n');
  assert.equal(lines.length, 101);
  assert.equal(lines[1], '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  assert.equal(lines[0], '| 表头 1 | 表头 2 | 表头 3 | 表头 4 | 表头 5 | 表头 6 | 表头 7 | 表头 8 | 表头 9 | 表头 10 |');
}));

test('取消和 Escape 关闭建表弹窗，恢复入口焦点且保留正文', () => pageFor(async page => {
  await page.locator('#editModeBtn').click();
  const editor = page.locator('#editorText');
  const original = '第一段\n\n第二段';
  await editor.fill(original);
  const actions = page.getByRole('button', { name: '编辑操作' });
  const dialog = page.getByRole('dialog', { name: '新建表格' });
  for (const dismiss of [() => dialog.getByRole('button', { name: '取消' }).click(), () => page.keyboard.press('Escape')]) {
    await openCreateTableFromFooter(page);
    await dismiss();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await actions.evaluate(button => button === document.activeElement), true);
    assert.equal(await editor.inputValue(), original);
  }

  // Reopening after cancellation takes a fresh insertion position.
  await editor.evaluate(element => { element.focus(); element.setSelectionRange(1, 1); });
  await openCreateTableFromFooter(page);
  await dialog.getByRole('button', { name: '插入', exact: true }).click();
  assert.match(await editor.inputValue(), /^第一段\n\n\| 表头 1 .*\n\n第二段$/s);
}));

test('失效的建表菜单和弹窗拒绝写入已经变动的笔记', () => pageFor(async page => {
  await page.locator('#editModeBtn').click();
  const editor = page.locator('#editorText');
  const actions = page.getByRole('button', { name: '编辑操作' });
  const dialog = page.getByRole('dialog', { name: '新建表格' });
  await editor.fill('旧正文');
  await actions.click();
  // An editor update can arrive without the outside pointer event that dismisses the menu.
  await editor.fill('更新后的正文');
  await page.getByRole('menuitem', { name: '新建表格…' }).click();
  await page.getByText('编辑状态已变化，请重新打开菜单', { exact: true }).waitFor();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await editor.inputValue(), '更新后的正文');

  await openCreateTableFromFooter(page);
  // Deliver a pending input event while the modal makes the editor inert to pointer input.
  await editor.evaluate(element => {
    element.value = '弹窗打开后更新的正文';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  });
  await dialog.getByRole('button', { name: '插入', exact: true }).click();
  await page.getByText('编辑状态已变化，请重新打开建表菜单', { exact: true }).waitFor();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await editor.inputValue(), '弹窗打开后更新的正文');
}));

test('表格菜单支持键盘循环、跳过禁用项、退出和执行当前列命令', () => pageFor(async page => {
  await page.locator('#editModeBtn').click();
  await page.locator('#editorText').fill('| 左 | 右 |\n| --- | ---: |\n| 甲 | 乙 |');
  await page.locator('#liveModeBtn').click();
  const table = page.locator('.live-table table');
  const leftCell = table.getByRole('cell', { name: '甲' });
  const leftAlignment = await leftCell.evaluate(cell => getComputedStyle(cell).textAlign);
  await table.locator('th', { hasText: '右' }).click();
  const actions = page.getByRole('button', { name: '编辑操作' });
  const menu = page.getByRole('menu', { name: '表格操作' });
  const focused = async label => {
    assert.equal(await menu.locator('button:focus').textContent(), label);
  };

  await actions.press('Enter');
  assert.equal(await actions.getAttribute('aria-expanded'), 'true');
  assert.equal(await menu.getByRole('menuitem', { name: '上方插入行' }).isDisabled(), true);
  assert.equal(await menu.getByRole('menuitem', { name: '删除此行' }).isDisabled(), true);
  assert.equal(await menu.getByRole('menuitemradio', { name: '列右对齐' }).getAttribute('aria-checked'), 'true');
  await focused('下方插入行');
  for (const [key, label] of [['ArrowUp', '列右对齐'], ['ArrowDown', '下方插入行'], ['End', '列右对齐'], ['Home', '下方插入行'],
    ['ArrowDown', '左侧插入列'], ['ArrowDown', '右侧插入列'], ['ArrowDown', '删除此列']]) {
    await page.keyboard.press(key);
    await focused(label);
  }
  await page.keyboard.press('Escape');
  assert.equal(await menu.isVisible(), false);
  assert.equal(await actions.getAttribute('aria-expanded'), 'false');
  assert.equal(await actions.evaluate(button => button === document.activeElement), true);

  await actions.press('Space');
  await focused('下方插入行');
  await page.keyboard.press('Tab');
  assert.equal(await menu.isVisible(), false);
  await actions.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  assert.equal(await menu.isVisible(), false);
  assert.equal(await table.getByRole('cell', { name: '乙' }).evaluate(cell => getComputedStyle(cell).textAlign), 'center');
  assert.equal(await leftCell.evaluate(cell => getComputedStyle(cell).textAlign), leftAlignment);
}));

test('底部菜单随编辑位置、标签和模式变化关闭或切换', () => pageFor(async page => {
  await page.locator('#titleInput').fill('表格笔记');
  await page.locator('#newBtn').click();
  await page.locator('#titleInput').fill('正文笔记');
  await page.getByRole('tab', { name: /表格笔记/ }).locator('.tab-select').click();
  await page.locator('#editModeBtn').click();
  await page.locator('#editorText').fill('| A |\n| --- |\n| 甲 |\n\n测试正文');
  await page.locator('#liveModeBtn').click();
  const actions = page.getByRole('button', { name: '编辑操作' });
  await page.locator('.live-table td').click();
  await actions.click();
  await page.getByRole('menu', { name: '表格操作' }).waitFor();
  await page.locator('#liveEditor .cm-line', { hasText: '测试正文' }).click();
  assert.equal(await page.getByRole('menu').count(), 0);
  await actions.click();
  assert.equal(await page.getByRole('menuitem', { name: '新建表格…' }).isVisible(), true);
  await page.getByRole('tab', { name: /正文笔记/ }).locator('.tab-select').click();
  await page.waitForFunction(() => document.querySelector('#titleInput').value === '正文笔记');
  assert.equal(await page.getByRole('menu').count(), 0);

  await actions.click();
  assert.equal(await page.getByRole('menuitem', { name: '新建表格…' }).isVisible(), true);
  await page.locator('#previewModeBtn').click();
  assert.equal(await page.getByRole('menu').count(), 0);
  assert.equal(await actions.isVisible(), false);
}));

test('粘贴图片内嵌正文，渲染、导出、刷新和撤销均有效', () => pageFor(async page => {
  await page.locator('#editModeBtn').click(); const edit=page.locator('#editorText'); await edit.fill('图片：');
  await edit.evaluate(e=>e.setSelectionRange(e.value.length,e.value.length)); await pasteImage(page);
  await page.waitForFunction(()=>document.querySelector('#editorText').value.includes('data:image/png;base64,'));
  const source=await edit.inputValue(); assert.match(source,/^图片：!\[图片\]\(data:image\/png;base64,/);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  assert.equal(await edit.inputValue(), '图片：');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
  assert.equal(await edit.inputValue(), source);
  await page.locator('#liveModeBtn').click(); await page.locator('.live-image').waitFor();
  await page.getByRole('button', { name: '删除图片' }).click();
  assert.equal(await page.locator('.live-image').count(), 0);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.locator('.live-image').waitFor();
  await page.locator('#previewModeBtn').click(); assert.equal(await page.locator('#markdownPreview img').count(),1);
  await page.locator('#saveFileBtn').click();
  await page.waitForFunction(() => window.__exported); assert.equal(await page.evaluate(() => window.__exported),source);
  await page.waitForFunction(()=>document.querySelector('#saveState').textContent==='SAVED');
  await page.reload({waitUntil:'networkidle'}); await page.locator('#editModeBtn').click(); assert.equal(await edit.inputValue(),source);
}));
for (const [content, position] of [['```\n代码\n```', 5], ['```\n代码\n', 7]]) {
  test(`源码编辑保护${content.endsWith('```') ? '已闭合' : '未闭合'}的代码块`, () => pageFor(async page => {
    await page.locator('#editModeBtn').click();
    const edit = page.locator('#editorText'); await edit.fill(content);
    await edit.evaluate((e, offset) => e.setSelectionRange(offset, offset), position);
    await page.getByRole('button', { name: '编辑操作' }).click();
    assert.equal(await page.getByRole('menu').count(), 0);
    assert.equal(await page.locator('#insertTableDialog').evaluate(e => e.open), false);
    assert.equal(await edit.inputValue(), content);
  }));
}
test('触屏可从底部新建表格和打开单元格操作，阅读模式隐藏入口', () => pageFor(async page => {
  const actions = page.getByRole('button', { name: '编辑操作' });
  await actions.tap();
  await page.getByRole('menuitem', { name: '新建表格…' }).tap();
  await page.locator('#insertTableForm button[type=submit]').tap();
  const cell = page.locator('.live-table tr').nth(1).locator('td').first();
  await cell.tap();
  await actions.tap();
  const menu = page.getByRole('menu', { name: '表格操作' });
  assert.equal(await menu.evaluate(element => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
  }), true, '窄屏菜单必须完整显示在视口内');
  await page.getByRole('menuitem', { name: '下方插入行' }).tap();
  assert.equal(await page.locator('.live-table tr').count(), 4);
  await page.locator('#previewModeBtn').tap();
  assert.equal(await actions.count(), 0);
}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }));
test('后台标签保存失败时批量关闭不丢失任何标签', () => pageFor(async page => {
  await page.locator('#titleInput').fill('Failed A');
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
  await page.locator('#newBtn').click(); await page.locator('#titleInput').fill('Current B');
  await page.waitForFunction(() => document.querySelector('#saveState').textContent === 'SAVED');
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (value?.title === 'Failed A') throw new DOMException('quota', 'QuotaExceededError');
      return original.call(this, value, ...args);
    };
  });
  await page.locator('.workspace-tab', {hasText:'Failed A'}).locator('.tab-menu').click();
  await page.locator('.tab-menu-popover [data-color=blue]').click();
  await page.locator('.workspace-tab.save-error', {hasText:'Failed A'}).waitFor();
  await page.locator('.workspace-tab', {hasText:'Current B'}).locator('.tab-menu').click();
  await page.locator('[data-action=close-all]').click();
  await page.getByText('部分标签保存失败，请先重试', {exact:true}).waitFor();
  assert.equal(await page.locator('.workspace-tab').count(), 2);
}));
test('批量关闭保留固定标签，以右键标签为参照并恢复工作区', () => pageFor(async page => {
  await page.locator('#titleInput').fill('A');
  await page.locator('.workspace-tab .tab-menu').click(); await page.locator('[data-action=pin]').click();
  await page.locator('#newBtn').click(); await page.locator('#titleInput').fill('B');
  await page.locator('#newBtn').click(); await page.locator('#titleInput').fill('C');
  await page.locator('.workspace-tab',{hasText:'B'}).click({button:'right'}); await page.locator('[data-action=close-others]').click();
  await page.waitForFunction(() => document.querySelectorAll('.workspace-tab').length === 2); assert.equal(await page.locator('#titleInput').inputValue(),'B');
  await page.locator('.workspace-tab',{hasText:'B'}).click({button:'right'}); await page.locator('[data-action=close-all]').click();
  await page.waitForFunction(() => document.querySelectorAll('.workspace-tab').length === 1); assert.equal(await page.locator('#titleInput').inputValue(),'A');
  await page.reload({waitUntil:'networkidle'}); assert.equal(await page.locator('.workspace-tab').count(),1); assert.equal(await page.locator('#titleInput').inputValue(),'A');
}));
