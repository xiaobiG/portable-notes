import { parseFragment } from 'parse5';

const MAX_CLIPBOARD_CHARS = 1_000_000;
const MAX_ROWS = 1_000;
const MAX_COLUMNS = 100;
const MAX_CELLS = 10_000;

function rectangular(rows) {
  if (!rows.length) return null;
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (!width) return null;
  if (rows.length > MAX_ROWS || width > MAX_COLUMNS || rows.length * width > MAX_CELLS) {
    throw new Error('粘贴的表格过大');
  }
  return rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? ''));
}

export function parseDelimitedGrid(input) {
  const text = String(input ?? '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [], value = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else value += char;
    } else if (char === '"' && value === '' && !closed) quoted = true;
    else if (char === '\t' || char === '\n') {
      row.push(value); value = ''; closed = false;
      if (row.length > MAX_COLUMNS) throw new Error('粘贴的表格列数过多');
      if (char === '\n') {
        rows.push(row); row = [];
        if (rows.length > MAX_ROWS) throw new Error('粘贴的表格行数过多');
      }
    } else {
      if (closed) throw new Error('粘贴内容中的引号格式不明确');
      value += char;
    }
  }
  if (quoted) throw new Error('粘贴内容中的引号没有闭合');
  if (row.length || value || !text.endsWith('\n')) { row.push(value); rows.push(row); }
  return rectangular(rows);
}

function findTable(node) {
  if (node.tagName === 'table') return node;
  for (const child of node.childNodes || []) {
    const table = findTable(child);
    if (table) return table;
  }
  return null;
}

function cellText(node) {
  if (node.nodeName === '#text') return node.value;
  if (['script', 'style', 'iframe', 'object', 'svg', 'img'].includes(node.tagName)) return '';
  if (node.tagName === 'table') throw new Error('暂不支持粘贴嵌套表格');
  if (node.tagName === 'br') return '\n';
  return (node.childNodes || []).map(cellText).join('');
}

function htmlGrid(html) {
  // parse5 builds a data-only tree: no pasted DOM, scripts or network requests.
  const table = findTable(parseFragment(html));
  if (!table) return null;
  const rowNodes = [];
  for (const child of table.childNodes || []) {
    if (child.tagName === 'tr') rowNodes.push(child);
    else if (['thead', 'tbody', 'tfoot'].includes(child.tagName)) {
      rowNodes.push(...(child.childNodes || []).filter(node => node.tagName === 'tr'));
    }
  }
  if (rowNodes.length > MAX_ROWS) throw new Error('粘贴的表格行数过多');
  const rows = rowNodes.map(row => (row.childNodes || []).filter(cell => ['th', 'td'].includes(cell.tagName)).map(cell => {
    for (const attr of cell.attrs || []) {
      if (['rowspan', 'colspan'].includes(attr.name) && Number(attr.value) !== 1) {
        throw new Error('暂不支持粘贴合并单元格');
      }
    }
    return cellText(cell).replace(/\u00a0/g, ' ');
  }));
  return rectangular(rows);
}

export function parseClipboardGrid({ html = '', text = '' } = {}) {
  if (html.length + text.length > MAX_CLIPBOARD_CHARS) throw new Error('剪贴板内容过大');
  if (html) {
    const grid = htmlGrid(html);
    if (grid && (grid.length > 1 || grid[0].length > 1)) return grid;
  }
  // Plain multi-paragraph text is not sufficient evidence of a spreadsheet.
  // A single-column spreadsheet has no distinct plain-text representation and
  // remains a normal text paste unless HTML supplies a table.
  if (!text.includes('\t')) return null;
  const grid = parseDelimitedGrid(text);
  return grid && (grid.length > 1 || grid[0].length > 1) ? grid : null;
}

export function escapeTableText(value, { escapeMath = false } = {}) {
  return String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map(line => {
    const leading = line.match(/^ */)[0].length;
    const trailing = line.match(/ *$/)[0].length;
    const end = Math.max(leading, line.length - trailing);
    let middle = line.slice(leading, end).replace(/&/g, '&amp;')
      .replace(/\\/g, '\\\\').replace(/\|/g, '\\|')
      .replace(/([*_`~\[\]<>])/g, '\\$1');
    if (escapeMath) middle = middle.replace(/\$/g, '\\$&');
    return '&#32;'.repeat(leading) + middle + '&#32;'.repeat(line.length - end);
  }).join('<br>');
}

export function gridToMarkdown(rows) {
  rows = rectangular(rows);
  if (!rows) throw new Error('没有可粘贴的表格数据');
  const line = row => `| ${row.map(value => escapeTableText(value, { escapeMath: true })).join(' | ')} |`;
  const separator = `| ${rows[0].map(() => '---').join(' | ')} |`;
  return [line(rows[0]), separator, ...rows.slice(1).map(line)].join('\n');
}
