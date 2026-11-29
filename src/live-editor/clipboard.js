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

export function parseDelimitedGrid(input, { requireRectangular = false } = {}) {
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
        if (requireRectangular && rows.length && row.length !== rows[0].length) return null;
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
  if (requireRectangular && rows.some(row => row.length !== rows[0]?.length)) return null;
  return rectangular(rows);
}

function inspectHtml(node, result = { tables: [], outside: false, images: 0, other: false }) {
  if (['script', 'style', 'head', 'meta', 'link', 'title'].includes(node.tagName)) return result;
  if (node.tagName === 'table') { result.tables.push(node); return result; }
  if (node.nodeName === '#text' && node.value.trim()) result.outside = result.other = true;
  if (node.tagName === 'img') { result.outside = true; result.images++; }
  if (['svg', 'video', 'audio', 'iframe', 'object', 'hr', 'br', 'input'].includes(node.tagName)) result.outside = result.other = true;
  for (const child of node.childNodes || []) inspectHtml(child, result);
  return result;
}

function cellText(node) {
  if (node.nodeName === '#text') return node.value;
  if (['script', 'style', 'iframe', 'object', 'svg', 'img'].includes(node.tagName)) return '';
  if (node.tagName === 'table') throw new Error('暂不支持粘贴嵌套表格');
  if (node.tagName === 'br') return '\n';
  return (node.childNodes || []).map(cellText).join('');
}

function htmlGrid(table) {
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

export function classifyClipboard({ html = '', text = '' } = {}) {
  // A Markdown table in the text representation is document source, even if
  // another representation happens to contain only one rendered table.
  const markdownTable = /^[ \t]*\|[^\r\n]+\|[ \t]*\r?\n[ \t]*\|[ \t:|\-]+\|/m.test(text);
  if (markdownTable) return { kind: 'text', text };
  if (html) {
    // Never parse an unbounded HTML representation just to classify it.
    if (html.length > MAX_CLIPBOARD_CHARS) {
      if (text) {
        const fallback = classifyClipboard({ text });
        if (fallback.kind === 'grid') throw new Error('剪贴板内容过大');
        return fallback;
      }
      throw new Error('剪贴板内容过大');
    }
    // parse5 builds a data-only tree: no pasted DOM, scripts or requests.
    const { tables, outside, images, other } = inspectHtml(parseFragment(html));
    const caption = tables.some(table => (table.childNodes || []).some(node => node.tagName === 'caption' && inspectHtml(node).outside));
    if (tables.length === 1 && !outside && !caption) {
      if (html.length + text.length > MAX_CLIPBOARD_CHARS) throw new Error('剪贴板内容过大');
      const grid = htmlGrid(tables[0]);
      if (grid && (grid.length > 1 || grid[0].length > 1)) {
        // If a structured text representation disagrees with the HTML table,
        // it may contain a larger document. Preserve it instead of guessing.
        if (/[\t\r\n]/.test(text)) {
          let plainGrid;
          try { plainGrid = parseDelimitedGrid(text, { requireRectangular: true }); }
          catch { return { kind: 'text', text }; }
          if (!plainGrid || plainGrid.length !== grid.length || plainGrid[0].length !== grid[0].length ||
              grid.some((row, r) => row.some((cell, c) => cell !== plainGrid[r][c].replace(/\u00a0/g, ' ')))) return { kind: 'text', text };
        }
        return { kind: 'grid', grid };
      }
    } else if (!tables.length && images && !other && !text) {
      return { kind: 'image' };
    } else if (tables.length || outside || caption) {
      return text ? { kind: 'text', text } : { kind: 'unsupported' };
    }
  }
  if (!text) return html ? { kind: 'unsupported' } : { kind: 'empty' };
  if (!text.includes('\t')) return { kind: 'text', text };
  if (text.length > MAX_CLIPBOARD_CHARS) {
    // Large prose with an occasional tab is not evidence of a spreadsheet.
    const lines = text.split(/\r\n?|\n/);
    if (lines.some((line, index) => !line.includes('\t') && (line || index < lines.length - 1))) return { kind: 'text', text };
    throw new Error('剪贴板内容过大');
  }
  let grid;
  try { grid = parseDelimitedGrid(text, { requireRectangular: true }); }
  catch (error) {
    if (/引号/.test(error.message)) return { kind: 'text', text };
    throw error;
  }
  return grid && grid[0].length > 1 ? { kind: 'grid', grid } : { kind: 'text', text };
}

export function parseClipboardGrid(input) {
  const result = classifyClipboard(input);
  return result.kind === 'grid' ? result.grid : null;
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
