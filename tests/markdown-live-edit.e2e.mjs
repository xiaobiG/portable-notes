import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { marked } from 'marked';
import { startTestServer } from './helpers/http-server.mjs';
import { findBrowser } from './helpers/browser.mjs';

// L1–L5 are product requirements, not assertions about the isolated P0 prototype.
// See docs/requirements/markdown-live-edit.md. Tests use the built production app.
const chrome = findBrowser();

const title = '即时编辑回归样本';
const noteId = 'markdown-live-edit-regression';
const source = '# 回归标题\n\n回归正文\n\n| 项目 | 数值 |\n| --- | --- |\n| 甲 | 一 |\n| 乙 | 二 |\n';
const clipboard = JSON.parse(await fs.readFile(new URL('./fixtures/markdown-live-clipboard.json', import.meta.url), 'utf8'));
let server, browser;

before(async () => {
  server = await startTestServer('dist/pages');
  browser = await chromium.launch({ executablePath: chrome, headless: true });
});
after(async () => {
  if (browser) await browser.close();
  if (server) await server.close();
});

async function withNote(content, run, { captureClipboard = false } = {}) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
  if (captureClipboard) {
    // Only the browser clipboard boundary is replaced. The production copy
    // button, note state and export code still run unchanged.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: text => { window.__copiedMarkdown = text; return Promise.resolve(); } }
      });
    });
  }
  const page = await context.newPage();
  try {
    await page.goto(`${server.origin}/portable-notes.html`, { waitUntil: 'networkidle' });
    // Import through the public backup flow so the same fixture works before and
    // after replacing textarea with the live editor. Each context has its own DB.
    const timestamp = 1_700_000_000_000;
    const backup = {
      app: 'Portable Notes', version: 4, collections: [],
      notes: [{ id: noteId, title, content, format: 'md', collectionId: null,
        pinned: false, images: [], createdAt: timestamp, updatedAt: timestamp }]
    };
    await page.locator('#importInput').setInputFiles({
      name: 'live-edit-fixture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup))
    });
    await page.locator('#confirmImportBtn').click();
    const note = page.locator('#noteList .note-item', { hasText: title });
    await note.waitFor({ state: 'visible' });
    await note.click();
    await page.waitForFunction(expected => document.querySelector('#titleInput')?.value === expected, title);
    await run(page);
  } finally {
    await context.close();
  }
}

test('L4 追加内容后未修改的混合换行仍在备份和刷新后保留', async () => {
  const original = '# 标题\r\n\r\n甲\n乙\r尾';
  await withNote(original, async page => {
    await page.locator('#editModeBtn').click();
    const textarea = page.locator('#editorText');
    await textarea.focus();
    await textarea.evaluate(element => element.setSelectionRange(element.value.length, element.value.length));
    await page.keyboard.insertText('!');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    assert.equal(await exportNote(page), `${original}!`, '修改末尾不应改写其他行的行尾');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#noteList .note-item', { hasText: title }).click();
    assert.equal(await exportNote(page), `${original}!`);
  });
});

test('L4 无 Clipboard API 时复制回退保留原始混合换行', async () => {
  const original = '# 标题\r\n\r\n甲\n乙\r尾';
  await withNote(original, async page => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = command => {
        if (command !== 'copy') return false;
        const data = new DataTransfer();
        const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data });
        document.activeElement.dispatchEvent(event);
        window.__fallbackCopied = data.getData('text/plain');
        return true;
      };
    });
    await page.getByRole('button', { name: '复制当前笔记全文' }).click();
    assert.equal(await page.evaluate(() => window.__fallbackCopied), original);
  });
});

test('L4 删除混合行尾后撤销，恢复原始换行而不是规范化全文', async () => {
  const original = '甲\r\n乙\n丙\r丁';
  await withNote(original, async page => {
    await page.locator('#editModeBtn').click();
    const textarea = page.locator('#editorText');
    await textarea.focus();
    await textarea.evaluate(element => element.setSelectionRange(3, 4));
    await page.keyboard.press('Backspace');
    assert.equal(await exportNote(page), '甲\r\n乙丙\r丁');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await page.waitForFunction(() => document.querySelector('#editorText')?.value === '甲\n乙\n丙\n丁');
    assert.equal(await exportNote(page), original);
  });
});

test('L4 无法定位换行变更时保留草稿，元数据刷新不能覆盖', async () => {
  const original = '甲\r\n乙\n丙';
  await withNote(original, async page => {
    await page.locator('#editModeBtn').click();
    const textarea = page.locator('#editorText');
    // Simulate a browser input without a preceding usable beforeinput range.
    await textarea.evaluate(element => {
      element.value = '甲\n乙丙';
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }));
    });
    assert.equal(await page.locator('#saveState').textContent(), 'EDIT ERROR');
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('保留草稿');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: '保留草稿' }).waitFor();
    assert.equal(await textarea.inputValue(), '甲\n乙丙');
    assert.equal(await page.locator('#saveState').textContent(), 'EDIT ERROR');
    await textarea.evaluate(element => {
      element.value = '甲\n乙\n丙';
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'historyUndo' }));
    });
    assert.equal(await exportNote(page), original);
  });
});

async function exportNote(page) {
  const pending = page.waitForEvent('download');
  await page.locator('#exportBtn').click();
  const payload = JSON.parse(await fs.readFile(await (await pending).path(), 'utf8'));
  const note = payload.notes.find(item => item.id === noteId);
  assert.ok(note, '导出的备份应包含当前正式笔记');
  return note.content;
}

async function visibleTable(page, message) {
  // Both native tables and accessible editor grids represent the same user
  // contract; avoid tying the test to a particular editor framework.
  const table = page.locator('#editorMain').locator('table, [role="table"], [role="grid"]').first();
  try {
    await table.waitFor({ state: 'visible', timeout: 5000 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    assert.fail(message);
  }
  return table;
}

function bodyCell(table, row, column) {
  return table.locator('tr:has(td), [role="row"]:has([role="cell"], [role="gridcell"])')
    .nth(row).locator('td, [role="cell"], [role="gridcell"]').nth(column);
}

async function pasteGrid(page, includeHtml) {
  // This deterministic clipboard boundary uses a synthetic event; it verifies
  // application handling, not the data produced by a real Excel installation.
  await page.evaluate(({ text, html, includeHtml }) => {
    const target = document.activeElement;
    if (!target || !document.querySelector('#editorMain').contains(target)) {
      throw new Error('粘贴目标不在编辑器中');
    }
    const data = new DataTransfer();
    data.setData('text/plain', text);
    if (includeHtml) data.setData('text/html', html);
    target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, { ...clipboard, includeHtml });
}

async function bodyRows(table) {
  return table.locator('tr, [role="row"]').evaluateAll(rows => rows.map(row =>
    [...row.querySelectorAll('td, [role="cell"], [role="gridcell"]')].map(cell => cell.textContent.trim()))
    .filter(cells => cells.length));
}

function markdownTableRows(content) {
  const table = marked.lexer(content).find(token => token.type === 'table');
  assert.ok(table, '备份正文中应包含可解析的 Markdown 表格');
  return {
    header: table.header.map(cell => cell.text),
    rows: table.rows.map(row => row.map(cell => cell.text))
  };
}

test('L1 默认展示渲染后的正文，并在同一区域直接编辑', async () => {
  await withNote(source, async page => {
    const editor = page.locator('#editorMain');
    const heading = editor.getByText('回归标题', { exact: true }).first();
    assert.equal(await heading.isVisible(), true, 'L1：打开正式 Markdown 时应默认显示渲染后的标题');
    const paragraph = editor.getByText('回归正文', { exact: true }).first();
    assert.equal(await paragraph.isVisible(), true, 'L1：正文应在即时渲染区域可见');
    await paragraph.click({ position: { x: 20, y: 10 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.insertText('追加');
    assert.match(await exportNote(page), /回归正文追加/, 'L1：直接输入必须进入导出的 Markdown');
  });
});

test('L2/L4 源码与阅读模式切换、刷新及备份不改写未编辑原文', async () => {
  await withNote(source, async page => {
    await page.locator('#previewModeBtn').click();
    assert.equal(await page.locator('#markdownPreview h1').textContent(), '回归标题');
    assert.equal(await page.locator('#editorText').isVisible(), false, '阅读模式不应暴露可编辑源码');
    await page.locator('#editModeBtn').click();
    assert.equal(await page.locator('#editorText').inputValue(), source);
    assert.equal(await exportNote(page), source);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#noteList .note-item', { hasText: title }).click();
    assert.equal(await page.locator('#editorText').inputValue(), source);
    assert.equal(await exportNote(page), source);
  });
});

test('L4 复制未编辑的 Markdown 全文时保留原始混合换行', async () => {
  // README promises that the toolbar copies the complete original text.
  // A textarea normalizes CRLF/CR in its value, so readback needs this case.
  const original = '# 回归标题\r\n\r\n第一行\n第二行\r末尾';
  await withNote(original, async page => {
    assert.equal(await exportNote(page), original, '备份中的原文应保持导入时的换行');
    await page.getByRole('button', { name: '复制当前笔记全文' }).click();
    await page.waitForFunction(() => typeof window.__copiedMarkdown === 'string');
    assert.equal(await page.evaluate(() => window.__copiedMarkdown), original,
      'L4：复制全文时不得将未编辑的 CRLF 或 CR 转成 LF');
  }, { captureClipboard: true });
});

test('L3 在渲染表格中直接编辑单元格，正文和备份同步', async () => {
  await withNote(source, async page => {
    const table = await visibleTable(page, 'L3：即时编辑视图应展示可直接编辑的 Markdown 表格');
    const cell = bodyCell(table, 0, 1);
    assert.equal(await cell.textContent(), '一');
    await cell.click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('追加');
    assert.equal(await cell.textContent(), '一追加', 'L3：输入应更新被点击的单元格');
    const expected = {
      header: ['项目', '数值'], rows: [['甲', '一追加'], ['乙', '二']]
    };
    assert.deepEqual(markdownTableRows(await exportNote(page)), expected);
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#noteList .note-item', { hasText: title }).click();
    const restored = await visibleTable(page, 'L3：刷新后应恢复可编辑的渲染表格');
    assert.deepEqual(await bodyRows(restored), expected.rows, 'L4：刷新后表格编辑必须保持');
    assert.deepEqual(markdownTableRows(await exportNote(page)), expected);
  });
});

test('L3 复杂单元格在网格内编辑，其他原文、撤销和刷新保持一致', async () => {
  const original = '前文\r\n\r\n| 操作 | 按键 |\r\n| :--- | ---: |\n| 确认 | <kbd>Enter</kbd> |\r尾文';
  const lineEnd = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End';
  await withNote(original, async page => {
    let table = await visibleTable(page, '复杂单元格不能使整张表退回源码');
    let raw = bodyCell(table, 0, 1);
    assert.equal(await raw.textContent(), '<kbd>Enter</kbd>');
    await bodyCell(table, 0, 0).click();
    await page.keyboard.press(lineEnd);
    await page.keyboard.insertText('操作');
    const adjacent = original.replace('| 确认 |', '| 确认操作 |');
    assert.equal(await exportNote(page), adjacent, '编辑相邻单元格不能改写复杂片段与混合换行');
    await raw.click();
    await page.keyboard.press(lineEnd);
    await page.keyboard.insertText('!');
    const edited = adjacent.replace('<kbd>Enter</kbd>', '<kbd>Enter</kbd>!');
    assert.equal(await exportNote(page), edited, '复杂片段必须可在该单元格直接编辑');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), adjacent, '撤销应恢复修改前的原始片段');
    assert.equal(await raw.textContent(), '<kbd>Enter</kbd>', '撤销后界面必须与源码一致');
    const paragraph = raw.locator('p');
    const bounds = await paragraph.boundingBox();
    await paragraph.click({ position: { x: bounds.width - 5, y: bounds.height / 2 } });
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.live-table') !== null), true, '点击单元格应聚焦表格');
    await page.keyboard.press(lineEnd);
    await page.keyboard.insertText('!');
    assert.equal(await exportNote(page), edited, '撤销后继续输入不能丢失原始字符');
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#noteList .note-item', { hasText: title }).click();
    table = await visibleTable(page, '刷新后仍应是可编辑网格');
    raw = bodyCell(table, 0, 1);
    assert.equal(await raw.textContent(), '<kbd>Enter</kbd>!');
    assert.equal(await exportNote(page), edited);
  });
});

test('L3 不安全的 HTML 和链接以文字显示，编辑相邻单元格不执行也不丢失', async () => {
  const original = '| A | B |\n| --- | --- |\n| 修改 | <img src=x onerror=alert(1)> [坏](javascript:alert) |';
  await withNote(original, async page => {
    const table = await visibleTable(page, '不安全片段不应使表格退回源码');
    const cell = bodyCell(table, 0, 1);
    assert.equal(await cell.locator('img, a').count(), 0, '不安全片段不能作为 DOM 元素执行');
    assert.equal(await cell.textContent(), '<img src=x onerror=alert(1)> [坏](javascript:alert)');
    await bodyCell(table, 0, 0).click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('完成');
    assert.equal(await exportNote(page), original.replace('| 修改 |', '| 修改完成 |'));
  });
});

for (const [name, original, edited] of [
  ['引用块', '> | 项目 | 状态 |\n> | --- | --- |\n> | 甲 | 一 |', '> | 项目 | 状态 |\n> | --- | --- |\n> | 甲 | 一追加 |'],
  ['列表', '- 清单\n\n  | 项目 | 状态 |\n  | --- | --- |\n  | 甲 | 一 |', '- 清单\n\n  | 项目 | 状态 |\n  | --- | --- |\n  | 甲 | 一追加 |']
]) {
  test(`L3 ${name}内的表格支持直接编辑并保留容器`, async () => {
    await withNote(original, async page => {
      const table = await visibleTable(page, `${name}内表格应为可编辑网格`);
      if (name === '引用块') {
        assert.equal(await page.locator('#liveEditor .cm-line').evaluateAll(lines => lines.some(line => line.textContent.trim() === '>')), false,
          '引用标记不能作为单独一行显示在表格上方');
      }
      await bodyCell(table, 0, 1).click();
      await page.keyboard.press('End');
      await page.keyboard.insertText('追加');
      assert.equal(await exportNote(page), edited);
    });
  });
}

test('L3 代码块里的表格文本不创建可编辑网格', async () => {
  const original = '```markdown\n| A | B |\n| --- | --- |\n| x | y |\n```';
  await withNote(original, async page => {
    assert.equal(await page.locator('#editorMain table, #editorMain [role="grid"]').count(), 0);
    assert.equal(await exportNote(page), original);
  });
});

for (const [name, prefix, preamble] of [['引用块', '> ', ''], ['列表', '  ', '- 清单\n\n']]) {
  test(`L3 ${name}表格的结构操作保留前缀、复杂内容和混合行尾`, async () => {
    const original = preamble + `${prefix}| A | B |\r\n${prefix}| --- | --- |\n${prefix}| 甲 | <kbd>Enter</kbd> |\r${prefix}| 乙 | 二 |`;
    await withNote(original, async page => {
      const table = await visibleTable(page, `${name}表格应可编辑`);
      await bodyCell(table, 0, 0).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '下方插入行' }).click();
      const added = preamble + `${prefix}| A | B |\r\n${prefix}| --- | --- |\n${prefix}| 甲 | <kbd>Enter</kbd> |\r${prefix}|  |  |\r${prefix}| 乙 | 二 |`;
      assert.equal(await exportNote(page), added, '插入行应生成正确的容器前缀且保留旧原文');
      await bodyCell(table, 1, 0).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '删除此行' }).click();
      assert.equal(await exportNote(page), original, '删除该行应还原混合行尾和原始内容');
      await bodyCell(table, 0, 0).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '右侧插入列' }).click();
      const withColumn = preamble + `${prefix}| A |  | B |\r\n${prefix}| --- | --- | --- |\n${prefix}| 甲 |  | <kbd>Enter</kbd> |\r${prefix}| 乙 |  | 二 |`;
      assert.equal(await exportNote(page), withColumn);
      await bodyCell(table, 0, 1).click({ button: 'right' });
      await page.getByRole('menuitemradio', { name: '列居中' }).click();
      assert.equal(await exportNote(page), withColumn.replace('| --- | --- | --- |', '| --- | :---: | --- |'));
    });
  });
}

test('L3 引用块表格扩展粘贴与撤销保留容器和原文', async () => {
  const original = '> | 项目 | 数值 |\n> | --- | --- |\n> | 甲 | 一 |\n> | 乙 | 二 |';
  await withNote(original, async page => {
    const table = await visibleTable(page, '引用块内表格应可编辑');
    await bodyCell(table, 1, 1).click();
    await pasteGrid(page, false);
    assert.equal(await exportNote(page), '> | 项目 | 数值 |  |\n> | --- | --- | --- |\n> | 甲 | 一 |  |\n> | 乙 | 名称 | 内容 |\n> |  | 001 | 甲\\|乙 |');
    await bodyCell(table, 1, 1).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original);
  });
});

for (const representation of ['html+text', 'text']) {
  test(`L5 将 ${representation} 矩阵粘贴到表格，按行列保存`, async () => {
    await withNote(source, async page => {
      const table = await visibleTable(page, 'L5：粘贴之前应能在即时编辑视图操作表格单元格');
      await bodyCell(table, 0, 0).click();
      await pasteGrid(page, representation === 'html+text');
      await page.waitForFunction(() => {
        const first = document.querySelector('#editorMain :is(table, [role="table"], [role="grid"]) :is(td, [role="cell"], [role="gridcell"])');
        return first?.textContent.trim() === '名称';
      }, null, { timeout: 3000 });
      assert.deepEqual(await bodyRows(table), [['名称', '内容'], ['001', '甲|乙']]);
      assert.deepEqual(markdownTableRows(await exportNote(page)), {
        header: ['项目', '数值'], rows: [['名称', '内容'], ['001', '甲|乙']]
      });
    });
  });
}

test('L5 正文中粘贴矩阵自动创建表格，首行成为表头', async () => {
  await withNote('# 回归标题\n\n输入位置\n', async page => {
    const paragraph = page.locator('#editorMain').getByText('输入位置', { exact: true }).first();
    if (await paragraph.isVisible()) {
      await paragraph.click();
    } else {
      // The current production editor is a textarea. Exercise its real paste
      // handler too, so a missing live view does not mask the L5 operation.
      const fallback = page.locator('#editorText');
      assert.equal(await fallback.isVisible(), true, 'L5：找不到可接收粘贴的正文编辑区域');
      await fallback.click();
    }
    await page.keyboard.press('End');
    await pasteGrid(page, true);
    const table = page.locator('#editorMain').locator('table, [role="table"], [role="grid"]').first();
    try {
      await table.waitFor({ state: 'visible', timeout: 3000 });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      assert.fail('L5：正文粘贴多行多列后应自动创建可见 Markdown 表格');
    }
    assert.deepEqual(await table.locator('th, [role="columnheader"]').allTextContents(), ['名称', '内容']);
    assert.deepEqual(await bodyRows(table), [['001', '甲|乙']]);
    const content = await exportNote(page);
    assert.match(content, /输入位置/, '原正文不能因粘贴表格而丢失');
    assert.deepEqual(markdownTableRows(content), {
      header: ['名称', '内容'], rows: [['001', '甲|乙']]
    });
  });
});


test('L2/L3 表格编辑可撤销并与源码模式共享内容', async () => {
  await withNote(source, async page => {
    const table = await visibleTable(page, '表格应可编辑');
    await bodyCell(table, 0, 1).click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('新');
    assert.deepEqual(markdownTableRows(await exportNote(page)).rows, [['甲', '一新'], ['乙', '二']]);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.deepEqual(markdownTableRows(await exportNote(page)).rows, [['甲', '一'], ['乙', '二']]);
    await page.locator('#editModeBtn').click();
    assert.equal(await page.locator('#editorText').inputValue(), source);
    await page.locator('#liveModeBtn').click();
    assert.deepEqual(await bodyRows(await visibleTable(page, '切换后表格应保留')), [['甲', '一'], ['乙', '二']]);
  });
});

test('L5 粘贴超出表格范围时扩展网格并可一次撤销', async () => {
  await withNote(source, async page => {
    const table = await visibleTable(page, '表格应可编辑');
    await bodyCell(table, 1, 1).click();
    await pasteGrid(page, false);
    assert.deepEqual(markdownTableRows(await exportNote(page)), {
      header: ['项目', '数值', ''], rows: [['甲', '一', ''], ['乙', '名称', '内容'], ['', '001', '甲|乙']]
    });
    await bodyCell(table, 1, 1).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), source);
  });
});

test('L3 单元格右键菜单可插入行列、设置对齐并保存', async () => {
  await withNote(source, async page => {
    const table = await visibleTable(page, '表格应可编辑');
    await bodyCell(table, 0, 0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '下方插入行' }).click();
    assert.deepEqual(markdownTableRows(await exportNote(page)).rows, [['甲', '一'], ['', ''], ['乙', '二']]);
    await bodyCell(table, 2, 1).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '左侧插入列' }).click();
    assert.deepEqual(markdownTableRows(await exportNote(page)).header, ['项目', '', '数值']);
    await bodyCell(table, 0, 1).click({ button: 'right' });
    await page.getByRole('menuitemradio', { name: '列居中' }).click();
    assert.equal(await bodyCell(table, 0, 1).evaluate(cell => getComputedStyle(cell).textAlign), 'center');
    const saved = await exportNote(page);
    const parsed = marked.lexer(saved).find(token => token.type === 'table');
    assert.deepEqual(parsed.align, [null, 'center', null]);
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#noteList .note-item', { hasText: title }).click();
    assert.equal(await exportNote(page), saved);
    assert.equal(await bodyCell(table, 0, 1).evaluate(cell => getComputedStyle(cell).textAlign), 'center');
  });
});

test('右键只删除命中的表格列，重复列保留正确对齐，撤销恢复混合换行', async () => {
  const first = '| 一 | 二 |\n| --- | --- |\n| x | y |';
  const second = '| 同名 | 同名 |\r\n| :--- | ---: |\n| 甲 | 甲 |\r| 乙 | 乙 |';
  const original = `${first}\n\n分隔段落\n\n${second}\n\n后文`;
  await withNote(original, async page => {
    const tables = page.locator('.live-table table');
    await bodyCell(tables.first(), 0, 0).click();
    await bodyCell(tables.last(), 0, 1).click({ button: 'right' });
    assert.equal(await page.getByRole('menuitemradio', { name: '列右对齐' }).getAttribute('aria-checked'), 'true');
    assert.equal(await bodyCell(tables.last(), 0, 1).evaluate(cell => getComputedStyle(cell).textAlign), 'right');
    await page.getByRole('menuitem', { name: '删除此列' }).click();
    const updated = `${first}\n\n分隔段落\n\n| 同名 |\r\n| :--- |\n| 甲 |\r| 乙 |\n\n后文`;
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original);
    await bodyCell(tables.last(), 0, 1).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除此列' }).click();
    assert.equal(await exportNote(page), updated);

    await tables.last().locator('th').click({ button: 'right' });
    assert.equal(await page.getByRole('menuitem', { name: '上方插入行' }).isDisabled(), true);
    assert.equal(await page.getByRole('menuitem', { name: '删除此行' }).isDisabled(), true);
    assert.equal(await page.getByRole('menuitem', { name: '删除此列' }).isDisabled(), true);
    await page.keyboard.press('Escape');
    await bodyCell(tables.last(), 0, 0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除此行' }).click();
    await bodyCell(tables.last(), 0, 0).click({ button: 'right' });
    assert.equal(await page.getByRole('menuitem', { name: '删除此行' }).isDisabled(), true);
  });
});

test('正文右键在点中的完整段落后建表，文字选区保留原生菜单', async () => {
  const original = '光标原位置\n\n目标段落第一行\n目标段落第二行\n\n后文';
  await withNote(original, async page => {
    const line = text => page.locator('#liveEditor .cm-line', { hasText: text });
    await line('光标原位置').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home');
    await page.keyboard.press('Shift+ArrowRight');
    const native = await line('光标原位置').evaluate(element => element.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    assert.equal(native, true);
    assert.equal(await page.getByRole('menu').count(), 0);
    await page.keyboard.press('ArrowLeft');
    await line('目标段落第一行').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '新建表格…' }).click();
    await page.locator('#insertTableForm button[type=submit]').click();
    const saved = await exportNote(page);
    assert.match(saved, /^光标原位置\n\n目标段落第一行\n目标段落第二行\n\n\| 表头 1 \|/);
    assert.match(saved, /\|\n\n后文$/);
  });
});

test('源码模式建表保留所选正文与原有混合换行，可以撤销', async () => {
  const original = '段落\r\n续行\n\n后文\r末尾';
  await withNote(original, async page => {
    await page.locator('#editModeBtn').click();
    const editor = page.locator('#editorText');
    await editor.evaluate(element => { element.focus(); element.setSelectionRange(0, 2); });
    await page.getByRole('button', { name: '编辑操作' }).click();
    await page.getByRole('menuitem', { name: '新建表格…' }).click();
    await page.locator('#insertTableForm button[type=submit]').click();
    const saved = await exportNote(page);
    assert.match(saved, /^段落\r\n续行\r\n\r\n\| 表头 1 \|/);
    assert.match(saved, /\|\n\n后文\r末尾$/);
    await editor.focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original);
  });
});

test('右键插入行拥有单独的撤销记录，并可按编辑顺序重做', async () => {
  const original = '表前\r\n\r\n| A | B |\r\n| :--- | ---: |\n| 甲 | 一 |\r| 乙 | 二 |\n\n尾文';
  const edited = original.replace('| 甲 |', '| 甲新 |');
  const expanded = edited.replace('| 乙 | 二 |', '|  |  |\r| 乙 | 二 |');
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const redoKey = process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y';
  await withNote(original, async page => {
    const table = page.locator('.live-table table');
    await bodyCell(table, 0, 0).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.insertText('新');
    await bodyCell(table, 1, 0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '上方插入行' }).click();
    assert.deepEqual(await bodyRows(table), [['甲新', '一'], ['', ''], ['乙', '二']]);

    await page.keyboard.press(`${modifier}+z`);
    assert.equal(await exportNote(page), edited);
    await bodyCell(table, 0, 0).click();
    await page.keyboard.press(`${modifier}+z`);
    assert.equal(await exportNote(page), original);
    for (const expected of [edited, expanded]) {
      await bodyCell(table, 0, 0).click();
      await page.keyboard.press(redoKey);
      assert.equal(await exportNote(page), expected);
    }
  });
});

test('代码块、列表、引用及单元格链接和图片保留浏览器右键入口', async () => {
  const original = [
    '```\n代码段\n```', '- 列表项', '> 引用段',
    '| 链接 | 图片 |\n| --- | --- |\n| [单元格链接](./guide.md) | ![示例](assets/icons/icon-192.png) |'
  ].join('\n\n');
  await withNote(original, async page => {
    const line = text => page.locator('#liveEditor .cm-line', { hasText: text });
    const targets = [line('代码段'), line('列表项'), line('引用段'),
      page.locator('.live-table a', { hasText: '单元格链接' }), page.getByRole('img', { name: '示例' })];
    for (const target of targets) {
      const nativeAllowed = await target.evaluate(element => {
        const { left, top, height } = element.getBoundingClientRect();
        return element.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: left + 8, clientY: top + height / 2
        }));
      });
      assert.equal(nativeAllowed, true);
      assert.equal(await page.getByRole('menu').count(), 0);
    }
    assert.equal(await exportNote(page), original);
  });
});

test('长文滚动后右键尾部表格，菜单留在视口内且只改命中的表格', async () => {
  const first = '| 顶部表格 | 数值 |\n| --- | --- |\n| 保留 | 1 |';
  const middle = Array.from({ length: 150 }, (_, index) => `第 ${index + 1} 段。用足够多的段落让两张表无法同时显示。`).join('\n\n');
  const last = '| 尾部表格 | 数值 |\n| --- | ---: |\n| 末行 | 2 |';
  const original = [first, middle, last].join('\n\n');
  await withNote(original, async page => {
    await page.locator('.live-table td', { hasText: '保留' }).click();
    const scroller = page.locator('#liveEditor .cm-scroller');
    await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
    const lastCell = page.locator('.live-table td', { hasText: '末行' });
    await lastCell.click({ button: 'right' });
    assert.ok(await scroller.evaluate(element => element.scrollTop > element.clientHeight));
    const menu = page.getByRole('menu', { name: '表格操作' });
    assert.equal(await menu.evaluate(element => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
    }), true);
    await menu.getByRole('menuitem', { name: '右侧插入列' }).click();
    const expanded = '| 尾部表格 |  | 数值 |\n| --- | --- | ---: |\n| 末行 |  | 2 |';
    assert.equal(await exportNote(page), [first, middle, expanded].join('\n\n'));
  });
});

test('L4 即时编辑和撤销不会改写未修改的混合行尾', async () => {
  const original = '第一行\r\n第二行\n第三行\r末尾';
  await withNote(original, async page => {
    const line = page.locator('#liveEditor .cm-line', { hasText: '第二行' });
    await line.click({ position: { x: 12, y: 8 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.insertText('追加');
    assert.equal(await exportNote(page), '第一行\r\n第二行追加\n第三行\r末尾');
    await line.click({ position: { x: 12, y: 8 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original);
  });
});

test('L4 在混合行尾的表格插入列，不改写原有行尾', async () => {
  const original = '| A | B |\r\n| --- | --- |\n| 甲 | 一 |\r| 乙 | 二 |\r\n';
  await withNote(original, async page => {
    const table = await visibleTable(page, '混合行尾表格应可编辑');
    await bodyCell(table, 0, 0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '右侧插入列' }).click();
    const result = await exportNote(page);
    assert.deepEqual(result.match(/\r\n|\r|\n/g), ['\r\n', '\n', '\r', '\r\n']);
    assert.deepEqual(markdownTableRows(result), { header: ['A', '', 'B'], rows: [['甲', '', '一'], ['乙', '', '二']] });
  });
});

test('L3 删除表格行列并保留其他单元格', async () => {
  await withNote(source, async page => {
    const table = await visibleTable(page, '表格应可编辑');
    await bodyCell(table, 0, 0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除此行' }).click();
    assert.deepEqual(markdownTableRows(await exportNote(page)), { header: ['项目', '数值'], rows: [['乙', '二']] });
    await bodyCell(table, 0, 0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除此列' }).click();
    assert.deepEqual(markdownTableRows(await exportNote(page)), { header: ['数值'], rows: [['二']] });
  });
});

test('L1 链接在即时视图渲染，点击编辑保留 Markdown 链接目标', async () => {
  const text = '请看 [说明](https://example.com/doc)\n\n结尾';
  await withNote(text, async page => {
    const link = page.locator('#liveEditor .live-link');
    assert.equal(await link.textContent(), '说明');
    const line = page.locator('#liveEditor .cm-line', { hasText: '请看' });
    await line.click({ position: { x: 5, y: 8 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home');
    await page.keyboard.insertText('新');
    assert.equal(await exportNote(page), `新${text}`);
  });
});

test('L4 输入法合成期间阻止切换模式并保留草稿', async () => {
  await withNote(source, async page => {
    await page.locator('#editModeBtn').click();
    const input = page.locator('#editorText');
    await input.evaluate(element => {
      element.focus();
      element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
      element.value += '输入中';
    });
    await page.locator('#liveModeBtn').click();
    assert.equal(await input.isVisible(), true);
    assert.match(await input.inputValue(), /输入中$/);
    await page.locator('#addCollectionBtn').click();
    await page.locator('#collectionNameInput').fill('合成中');
    await page.locator('#saveCollectionBtn').click();
    await page.locator('.collection-row', { hasText: '合成中' }).waitFor();
    assert.match(await input.inputValue(), /输入中$/);
    await input.evaluate(element => {
      element.value = element.value.slice(0, -3);
      element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });
    await page.locator('#liveModeBtn').click();
    assert.equal(await page.locator('#liveEditor').isVisible(), true);
    assert.equal(await exportNote(page), source);
  });
});

test('L3 不足列数的合法 Markdown 表格可直接编辑空单元格', async () => {
  await withNote('| A | B |\n| --- | --- |\n| 内容 |\n', async page => {
    const table = await visibleTable(page, '短行表格应显示可编辑单元格');
    await bodyCell(table, 0, 1).click();
    await page.keyboard.insertText('补齐');
    assert.deepEqual(markdownTableRows(await exportNote(page)), {
      header: ['A', 'B'], rows: [['内容', '补齐']]
    });
  });
});

test('L3 含图片的表格仍可直接编辑其他单元格并保留图片', async () => {
  const original = '| 名称 | 图片 |\n| --- | --- |\n| 产品 | ![示例](/assets/icons/icon-192.png) |\n';
  await withNote(original, async page => {
    const table = await visibleTable(page, '含图片的表格应可直接编辑');
    assert.equal(await table.locator('img[alt="示例"]').count(), 1);
    await bodyCell(table, 0, 0).locator('p').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('一');
    assert.equal(await exportNote(page), original.replace('产品', '产品一'));
  });
});

test('L1 即时显示行内和块级公式，点击行内公式可编辑并保留其他原文', async () => {
  const original = '正文 $E=mc^2$ 结束\r\n\r\n$$\n\\frac{1}{2}\n$$\n\n`$not_math$`\n\n末尾';
  await withNote(original, async page => {
    const editor = page.locator('#liveEditor');
    assert.equal(await editor.locator('.live-math-inline .katex').count(), 1, '行内公式应以 KaTeX 即时渲染');
    assert.equal(await editor.locator('.live-math-block .katex-display').count(), 1, '块公式应以 KaTeX 即时渲染');
    assert.equal(await editor.locator('.live-code .katex').count(), 0, '代码中的美元符号不应作为公式');
    assert.equal(await exportNote(page), original);
    await editor.locator('.live-math-inline').click();
    await page.keyboard.insertText('x');
    assert.equal(await exportNote(page), original.replace('$E=', '$xE='));
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#noteList .note-item', { hasText: title }).click();
    assert.equal(await exportNote(page), original.replace('$E=', '$xE='));
  });
});

test('L5 粘贴到缺列的表格时扩展行列并保留原行尾', async () => {
  const original = '| A | B |\r\n| --- | --- |\n| 短 |\r\n';
  await withNote(original, async page => {
    const table = await visibleTable(page, '缺列的 Markdown 表格应可编辑');
    await bodyCell(table, 0, 1).click();
    await pasteGrid(page, false);
    const result = await exportNote(page);
    assert.deepEqual(markdownTableRows(result), {
      header: ['A', 'B', ''], rows: [['短', '名称', '内容'], ['', '001', '甲|乙']]
    });
    assert.deepEqual(result.match(/\r\n|\r|\n/g).slice(0, 2), ['\r\n', '\n']);
    await bodyCell(table, 0, 1).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original, '矩阵粘贴应是单次可撤销事务');
  });
});

test('L1 代码中的未配对美元符号不会吞掉后续公式', async () => {
  const original = '代码 `$` 后是 $x^2$\n\n```\n$$ not math\n```\n\n真正的 $y$\n\n结束';
  await withNote(original, async page => {
    const editor = page.locator('#liveEditor');
    assert.equal(await editor.locator('.live-math-inline .katex').count(), 2);
    assert.equal(await editor.locator('.live-code .katex, .live-code-block .katex').count(), 0);
    assert.equal(await exportNote(page), original);
  });
});

test('L3 含删除线的 GFM 表格可逐格编辑并保留原标记', async () => {
  const original = '| 项目 | 状态 |\n| --- | --- |\n| 第一项 | ~~已完成~~ |\n';
  await withNote(original, async page => {
    const table = await visibleTable(page, '含删除线的表格应显示为可编辑网格');
    assert.equal(await bodyCell(table, 0, 1).locator('s, del').textContent(), '已完成');
    await bodyCell(table, 0, 0).click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('追加');
    assert.equal(await exportNote(page), original.replace('第一项', '第一项追加'));
  });
});

test('L1 块级公式点击后可编辑、撤销并恢复渲染', async () => {
  const original = '前文\r\n\r\n$$\r\nx^2\r\n$$\r\n\r\n后文';
  await withNote(original, async page => {
    const formula = page.locator('#liveEditor .live-math-block');
    assert.equal(await formula.locator('.katex-display').count(), 1);
    await formula.click();
    await page.keyboard.insertText('z');
    assert.equal(await exportNote(page), original.replace('$$\r\n', () => '$$z\r\n'));
    await page.locator('#liveEditor .cm-line', { hasText: '$$z' }).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original);
    await page.locator('#previewModeBtn').click();
    assert.equal(await page.locator('#markdownPreview .katex-display').count(), 1);
    await page.locator('#liveModeBtn').click();
    await page.locator('#liveEditor .cm-line', { hasText: '后文' }).click();
    assert.equal(await page.locator('#liveEditor .live-math-block .katex-display').count(), 1);
  });
});

test('L1 不可信公式不能创建脚本或危险链接', async () => {
  const original = '公式 $\\href{javascript:alert(1)}{点这里}$\n\n结束';
  await withNote(original, async page => {
    const editor = page.locator('#liveEditor');
    assert.equal(await editor.locator('.live-math-inline .katex').count(), 1);
    assert.equal(await editor.locator('script, [onerror], [onclick], a[href^="javascript:"]').count(), 0);
    assert.equal(await exportNote(page), original);
  });
});

test('L3 表格中的公式可即时渲染并点击编辑，代码美元符号保持原样', async () => {
  const original = '| 类型 | 内容 |\n| --- | --- |\n| 公式 | $x^2$ |\n| 代码 | `$5` |\n';
  await withNote(original, async page => {
    const table = await visibleTable(page, '含公式的表格应可直接编辑');
    const formula = bodyCell(table, 0, 1).locator('.live-table-math');
    assert.equal(await formula.locator('.katex').count(), 1);
    assert.equal(await bodyCell(table, 1, 1).locator('.katex').count(), 0);
    assert.equal(await exportNote(page), original);
    await formula.click();
    await page.keyboard.insertText('z');
    assert.equal(await exportNote(page), original.replace('$x^2$', '$zx^2$'));
  });
});

test('L1 键盘可激活公式编辑，正文删除线保持源文', async () => {
  const original = '~~已完成~~ 与 $x^2$\n\n结束';
  await withNote(original, async page => {
    const editor = page.locator('#liveEditor');
    assert.equal(await editor.locator('.live-strike').textContent(), '已完成');
    const formula = editor.locator('.live-math-inline');
    await formula.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('z');
    assert.equal(await exportNote(page), original.replace('$x^2$', '$zx^2$'));
  });
});

test('L3 表格块公式显示、点击编辑且保留美元定界符', async () => {
  const original = '| 类型 | 内容 |\n| --- | --- |\n| 公式 | $$x^2$$ |\n';
  await withNote(original, async page => {
    const table = await visibleTable(page, '表格应可直接编辑');
    const formula = bodyCell(table, 0, 1).locator('.live-table-math');
    assert.equal(await formula.locator('.katex-display').count(), 1);
    await formula.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('z');
    assert.equal(await exportNote(page), original.replace('$$x^2$$', () => '$$zx^2$$'));
  });
});

test('L1 仅含一个公式的文档默认直接渲染且不改写源码', async () => {
  const original = '$x^2$';
  await withNote(original, async page => {
    assert.equal(await page.locator('#liveEditor .live-math-inline .katex').count(), 1);
    assert.equal(await exportNote(page), original);
  });
});

test('L4 长文列表预览受限但正文与尾部搜索完整保留', async () => {
  const original = '开头 ' + '甲'.repeat(100_000) + ' 尾部查找标记';
  await withNote(original, async page => {
    const preview = await page.locator('#noteList .note-item', { hasText: title }).locator('.note-preview').textContent();
    assert.ok(preview.length <= 512, `两行预览不应把整篇长文放入 DOM，实际 ${preview.length} 字符`);
    assert.equal(await exportNote(page), original);
    await page.locator('#searchInput').fill('尾部查找标记');
    assert.equal(await page.locator('#noteList .note-item', { hasText: title }).count(), 1, '搜索仍应匹配预览截断之后的正文');
  });
});

test('L3 缺列行所在表格可删除已有列或缺失列', async () => {
  const original = '| A | B |\n| --- | --- |\n| 短 |\n';
  for (const scenario of [
    { column: 0, header: ['B'], rows: [['']] },
    { column: 1, header: ['A'], rows: [['短']] }
  ]) {
    await withNote(original, async page => {
      const table = await visibleTable(page, '缺列的表格应可编辑');
      await bodyCell(table, 0, scenario.column).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '删除此列' }).click();
      assert.deepEqual(markdownTableRows(await exportNote(page)), { header: scenario.header, rows: scenario.rows });
    });
  }
});

test('L1 光标位于文末公式后时输入不会覆盖公式', async () => {
  const original = '$x^2$';
  await withNote(original, async page => {
    await page.locator('#liveEditor .cm-content').focus();
    await page.keyboard.insertText('!');
    assert.equal(await exportNote(page), '$x^2$!');
  });
});

for (const destination of ['正文', '表格']) {
  test(`L5 ${destination}粘贴的 Markdown 符号保持文字，刷新和编辑后仍不变`, async () => {
    const original = destination === '正文' ? '输入位置\n' : source;
    await withNote(original, async page => {
      if (destination === '正文') {
        await page.locator('#liveEditor .cm-line', { hasText: '输入位置' }).click();
      } else {
        await bodyCell(await visibleTable(page, '应显示表格'), 0, 0).click();
      }
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData('text/plain', '~~保留~~\t$x^2$\n一\t二');
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
      });
      await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('#noteList .note-item', { hasText: title }).click();
      const table = await visibleTable(page, '粘贴后应显示表格');
      const row = destination === '正文' ? table.locator('tr').first() : table.locator('tr:has(td)').first();
      assert.deepEqual(await row.locator('th,td').allTextContents(), ['~~保留~~', '$x^2$']);
      assert.equal(await row.locator('s,del,.katex').count(), 0, '粘贴值不能被解释为 Markdown 或公式');
      const last = row.locator('th,td').nth(1);
      await last.locator('p').click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
      await page.keyboard.insertText('!');
      await page.locator('#previewModeBtn').click();
      const preview = page.locator('#markdownPreview table').first();
      const previewRow = destination === '正文' ? preview.locator('tr').first() : preview.locator('tr:has(td)').first();
      assert.deepEqual(await previewRow.locator('th,td').allTextContents(), ['~~保留~~', '$x^2$!']);
      assert.equal(await previewRow.locator('s,del,.katex').count(), 0);
    });
  });
}

for (const destination of ['正文', '表格']) {
  test(`L5 ${destination}粘贴同时含表格文本和图片的剪贴板时优先按矩阵处理`, async () => {
    const original = destination === '正文' ? '输入位置\n' : source;
    await withNote(original, async page => {
      if (destination === '正文') {
        await page.locator('#liveEditor .cm-line', { hasText: '输入位置' }).click();
      } else {
        await bodyCell(await visibleTable(page, '应显示表格'), 0, 0).click();
      }
      await page.evaluate(({text, html, destination}) => {
        const data = new DataTransfer();
        data.setData('text/plain', text);
        if (destination === '正文') data.setData('text/html', html);
        data.items.add(new File([new Uint8Array([137,80,78,71])], 'preview.png', {type:'image/png'}));
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
      }, {...clipboard, destination});
      const table = page.locator('#liveEditor table').first();
      await table.waitFor({state:'visible', timeout:3000});
      await page.waitForFunction(() => document.querySelector('#liveEditor table td')?.textContent.trim() === '名称' ||
        document.querySelector('#liveEditor table th')?.textContent.trim() === '名称', null, {timeout:3000});
      const expected = destination === '正文'
        ? {header:['名称','内容'], rows:[['001','甲|乙']]}
        : {header:['项目','数值'], rows:[['名称','内容'],['001','甲|乙']]};
      assert.deepEqual(markdownTableRows(await exportNote(page)), expected);
      assert.match(await page.locator('#imageStatus').textContent(), /0/);
    });
  });
}

test('L4 仅含图片的剪贴板插入正文', async () => {
  await withNote(source, async page => {
    await page.locator('#liveEditor .cm-content').focus();
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([137,80,78,71])], 'only-image.png', {type:'image/png'}));
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
    });
    await page.waitForFunction(() => document.querySelector('#imageStatus')?.textContent.startsWith('1 '));
    assert.match(await exportNote(page), /!\[图片\]\(data:image\/png;base64,/);
  });
});

for (const destination of ['正文', '表格']) {
  test(`L5 ${destination}的合并单元格剪贴板带图片时仍拒绝并保留原文`, async () => {
    const original = destination === '正文' ? '输入位置\n' : source;
    await withNote(original, async page => {
      if (destination === '正文') await page.locator('#liveEditor .cm-line', { hasText:'输入位置' }).click();
      else await bodyCell(await visibleTable(page, '应显示表格'), 0, 0).click();
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.setData('text/plain', '合并\t\n一\t二');
        data.setData('text/html', '<table><tr><td colspan="2">合并</td></tr><tr><td>一</td><td>二</td></tr></table>');
        data.items.add(new File([new Uint8Array([137,80,78,71])], 'preview.png', {type:'image/png'}));
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
      });
      await page.getByText('暂不支持粘贴合并单元格', {exact:true}).waitFor();
      assert.equal(await exportNote(page), original);
      assert.match(await page.locator('#imageStatus').textContent(), /0/);
    });
  });
}

test('L5 实际 LibreOffice macOS HTML 加图片的剪贴板自动建表', async () => {
  const fixture = JSON.parse(await fs.readFile(new URL('./fixtures/libreoffice-macos-clipboard.json', import.meta.url), 'utf8'));
  await withNote('输入位置\n', async page => {
    await page.locator('#liveEditor .cm-line', {hasText:'输入位置'}).click();
    await page.evaluate(({text, html}) => {
      const data = new DataTransfer();
      data.setData('text/plain', text); data.setData('text/html', html);
      data.items.add(new File([new Uint8Array([137,80,78,71])], 'calc-preview.png', {type:'image/png'}));
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));
    }, fixture);
    const table = await visibleTable(page, '真实样本应自动创建表格');
    assert.deepEqual(await table.locator('th').allTextContents(), ['Name','Value']);
    assert.deepEqual(await bodyRows(table), [['1','A|B']]);
    assert.deepEqual(markdownTableRows(await exportNote(page)), {header:['Name','Value'],rows:[['1','A|B']]});
    assert.match(await page.locator('#imageStatus').textContent(), /0/);
  });
});

async function pasteContent(page, {text = '', html = '', image = false}) {
  return page.evaluate(({text, html, image}) => {
    const data = new DataTransfer();
    if (text) data.setData('text/plain', text);
    if (html) data.setData('text/html', html);
    if (image) data.items.add(new File([new Uint8Array([137,80,78,71])], 'preview.png', {type:'image/png'}));
    const event = new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data});
    document.activeElement.dispatchEvent(event);
    return event.defaultPrevented;
  }, {text, html, image});
}

test('长篇 Markdown 与多个 HTML 表格粘贴后完整保存、撤销并刷新', async () => {
  const text = await fs.readFile(new URL('./fixtures/multiple-tables-document.md', import.meta.url), 'utf8');
  const html = marked.parse(text);
  const original = '原正文';
  await withNote(original, async page => {
    await page.locator('#liveEditor .cm-content').focus();
    assert.equal(await pasteContent(page, {text, html}), true);
    assert.equal(await exportNote(page), original + text);
    await page.locator('#liveEditor .cm-content').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await exportNote(page), original);
    await page.locator('#liveEditor .cm-content').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
    assert.equal(await exportNote(page), original + text);
    await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === 'SAVED');
    await page.reload({waitUntil:'networkidle'});
    await page.locator('#noteList .note-item', {hasText:title}).click();
    assert.equal(await exportNote(page), original + text);
  });
});

test('文档和图片同时粘贴时保留文档并提示图片未插入', async () => {
  const text = '# 标题\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n结尾';
  await withNote('正文', async page => {
    await page.locator('#liveEditor .cm-content').focus();
    await pasteContent(page, {text, html:marked.parse(text), image:true});
    await page.getByText('已粘贴文本，图片未插入', {exact:true}).waitFor();
    assert.equal(await exportNote(page), '正文' + text);
  });
});

test('表格单元格中拒绝文档型粘贴并保留原文', async () => {
  await withNote(source, async page => {
    await bodyCell(await visibleTable(page, '应显示表格'), 0, 0).click();
    await pasteContent(page, {text:'标题\n\n正文', html:'<p>标题</p><p>正文</p><table><tr><td>A</td><td>B</td></tr></table>'});
    await page.getByText('请将光标移到表格外粘贴文档', {exact:true}).waitFor();
    assert.equal(await exportNote(page), source);
  });
});

test('代码块中粘贴 TSV 保留为原始文本', async () => {
  await withNote('```\n代码位置\n```', async page => {
    await page.locator('#liveEditor .cm-line', {hasText:'代码位置'}).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await pasteContent(page, {text:'A\tB\n1\t2'});
    assert.equal(await exportNote(page), '```\n代码位置A\tB\n1\t2\n```');
  });
});

test('文档粘贴替换选区并保留未修改区域的混合换行', async () => {
  const original = '前\r\n需要替换\n后\r末尾';
  await withNote(original, async page => {
    await page.locator('#liveEditor .cm-line', {hasText:'需要替换'}).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+ArrowRight' : 'Shift+End');
    await pasteContent(page, {text:'第一\n第二', html:'<p>第一</p><p>第二</p>'});
    assert.equal(await exportNote(page), '前\r\n第一\r\n第二\n后\r末尾');
  });
});

test('无纯文本的多块 HTML 不会部分粘贴', async () => {
  await withNote('原正文', async page => {
    await page.locator('#liveEditor .cm-content').focus();
    await pasteContent(page, {html:'<p>标题</p><table><tr><td>A</td><td>B</td></tr></table>'});
    await page.getByText('无法安全粘贴此内容，请使用纯文本粘贴', {exact:true}).waitFor();
    assert.equal(await exportNote(page), '原正文');
  });
});

test('单张图片包含 HTML 表示时仍可粘贴', async () => {
  await withNote('原正文', async page => {
    await page.locator('#liveEditor .cm-content').focus();
    await pasteContent(page, {html:'<img src="cid:clipboard">', image:true});
    await page.waitForFunction(() => document.querySelector('#imageStatus')?.textContent.startsWith('1 '));
    assert.match(await exportNote(page), /!\[图片\]\(data:image\/png;base64,/);
  });
});

test('真实键盘粘贴纯文本保留完整内容', async () => {
  await withNote('正文', async page => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => navigator.clipboard.writeText('标题\n\n普通文字\n第二段'));
    await page.locator('#liveEditor .cm-content').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
    await page.waitForFunction(() => document.querySelector('#liveEditor')?.textContent.includes('第二段'));
    assert.equal(await exportNote(page), '正文标题\n\n普通文字\n第二段');
  });
});
