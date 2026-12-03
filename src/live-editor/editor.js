import { EditorState, StateField, Transaction } from '@codemirror/state';
import { EditorView, Decoration, WidgetType, ViewPlugin, keymap } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { history, undo, redo, defaultKeymap, historyKeymap, isolateHistory } from '@codemirror/commands';
import { EditorState as PMState, Plugin, TextSelection } from 'prosemirror-state';
import { EditorView as PMView, Decoration as PMDecoration, DecorationSet } from 'prosemirror-view';
import { keymap as pmKeymap } from 'prosemirror-keymap';
import { baseKeymap } from 'prosemirror-commands';
import { TableMap, tableEditing, goToNextCell, addRowBefore, addRowAfter, addColumnBefore, addColumnAfter, deleteRow, deleteColumn } from 'prosemirror-tables';
import { displayText } from '../text-edit.js';
import { rawDocument, rawDocumentField, rawDocumentHistory, setRawDocumentEffect } from './raw-document.js';
import { classifyClipboard, gridToMarkdown } from './clipboard.js';
import { schema, matrix, tableNode, cellSpan, patchCells, patchExpandedTable, tablesIn } from './table.js';
import { nestedTableSource, mapNestedChanges } from './nested-table.js';

const structureIndex = 'tableStructureIndex';
const structureCommands = {
  'row-before': addRowBefore, 'row-after': addRowAfter,
  'column-before': addColumnBefore, 'column-after': addColumnAfter,
  'delete-row': deleteRow, 'delete-column': deleteColumn
};

function cellPosition(selection) {
  const position = selection.$from;
  let row = -1, column = -1;
  for (let depth = position.depth; depth > 0; depth--) {
    const node = position.node(depth);
    if (node.type.name === 'table_cell' || node.type.name === 'table_header') column = position.index(depth - 1);
    if (node.type.name === 'table_row') row = position.index(depth - 1);
  }
  return row >= 0 && column >= 0 ? { row, column } : null;
}

function parsedTables(state) {
  const result = [];
  syntaxTree(state).iterate({ enter(node) {
    if (node.name !== 'Table') return;
    const parent = node.node.parent?.name;
    const source = state.doc.sliceString(node.from, node.to);
    const line = state.doc.lineAt(node.from);
    const nested = parent === 'Document' ? null : nestedTableSource(source, line.text.slice(0, node.from - line.from), parent);
    if (parent !== 'Document' && !nested) return false;
    const raw = nested?.raw ?? source;
    const table = tablesIn(raw)[0];
    if (table && table.from === 0 && table.to === raw.length) {
      result.push({ ...table, from: node.from, to: node.to, raw, sourceRaw: source, nested });
    }
    return false;
  } });
  return result;
}

function tableDecorations(widget, state) {
  const table = state.doc.firstChild, decorations = [];
  if (!table) return DecorationSet.empty;
  table.forEach((row, rowOffset, rowIndex) => row.forEach((cell, cellOffset, column) => {
    const cellStart = 2 + rowOffset + cellOffset;
    const align = widget.info.token.align[column];
    if (align) decorations.push(PMDecoration.node(cellStart, cellStart + cell.nodeSize, { style: `text-align:${align}` }));
    // Only render math when the cell text maps losslessly to the source.
    if (cell.childCount !== 1 || cell.firstChild.childCount !== 1) return;
    const text = cell.firstChild.firstChild;
    if (!text.isText || text.marks.length) return;
    const span = cellSpan(widget.info.raw, rowIndex, column);
    if (!span || widget.info.raw.slice(span.from, span.to) !== text.text) return;
    const start = cellStart + 2;
    const pattern = /(?<!\\)\$\$([^$\n]+?)(?<!\\)\$\$|(?<![\\$])\$(?!\$)([^$\n]+?)(?<!\\)\$(?!\$)/g;
    for (const match of text.text.matchAll(pattern)) {
      const display = match[1] !== undefined, expression = (match[1] ?? match[2]).trim();
      const from = start + match.index, to = from + match[0].length;
      if (!expression || expression.length > 16384 || (state.selection.empty ? state.selection.from > from && state.selection.from < to : state.selection.from < to && state.selection.to > from)) continue;
      decorations.push(PMDecoration.inline(from, to, { class: 'live-table-math-source' }));
      decorations.push(PMDecoration.widget(from, view => {
        const dom = renderMathElement(expression, display, 'live-table-math', 'span');
        const activate = event => {
          if (event.type === 'mousedown' ? event.button !== 0 : !['Enter', ' '].includes(event.key)) return;
          event.preventDefault();
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from + (display ? 2 : 1))));
          view.focus();
        };
        dom.addEventListener('mousedown', activate);
        dom.addEventListener('keydown', activate);
        return dom;
      }, { side: -1, stopEvent: event => event.type === 'mousedown' || event.type === 'keydown' }));
    }
  }));
  return DecorationSet.create(state.doc, decorations);
}

class TableWidget extends WidgetType {
  constructor(owner, info) { super(); this.owner = owner; this.info = info; this.view = null; }
  eq(other) { return this === other; }
  ignoreEvent() { return true; }

  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'live-table';
    if (this.info.nested) wrap.classList.add(this.info.nested.parent === 'Blockquote' ? 'live-table-quote' : 'live-table-list');
    const widget = this;
    const rows = [this.info.token.header, ...this.info.token.rows];
    const state = PMState.create({ schema, doc: schema.nodes.doc.create(null, tableNode(rows)), plugins: [
      pmKeymap({
        'Mod-z': () => this.owner.undo(), 'Mod-Shift-z': () => this.owner.redo(), 'Mod-y': () => this.owner.redo(),
        Tab: (current, dispatch, view) => goToNextCell(1)(current, dispatch, view) ||
          (addRowAfter(current, dispatch) && goToNextCell(1)(view.state, view.dispatch, view)),
        'Shift-Tab': goToNextCell(-1)
      }),
      pmKeymap(baseKeymap),
      new Plugin({ props: { decorations(state) { return tableDecorations(widget, state); } } }),
      new Plugin({ props: {
        handlePaste(view, event) { return widget.owner.handleTablePaste(widget, view, event); },
        handleDOMEvents: {
          focus() { widget.owner.activeTable = widget; return false; },
          mousedown(_view, event) {
            const link = event.target.closest?.('a[href]');
            if (link && !(event.metaKey || event.ctrlKey)) event.preventDefault();
            return false;
          }
        }
      } }),
      tableEditing()
    ] });
    this.view = new PMView(wrap, { state, dispatchTransaction(transaction) {
      const previous = widget.view.state;
      const next = previous.apply(transaction);
      widget.owner.activeTable = widget;
      if (!transaction.docChanged) { widget.view.updateState(next); return; }
      const before = matrix(previous.doc.firstChild), after = matrix(next.doc.firstChild);
      const localInfo = { ...widget.info, to: widget.info.from + widget.info.raw.length };
      const index = transaction.getMeta(structureIndex);
      let patches = patchCells(localInfo, before, after) || patchExpandedTable(localInfo, before, after, index);
      if (!patches || widget.owner.view.state.doc.sliceString(widget.info.from, widget.info.to) !== widget.info.sourceRaw) {
        widget.owner.message('无法安全更新这个表格，请使用源码模式编辑');
        widget.view.updateState(previous);
        return;
      }
      try {
        if (widget.info.nested) patches = mapNestedChanges(widget.info, patches);
        widget.view.updateState(next);
        widget.owner.internalTable = widget;
        widget.owner.view.dispatch({ changes: patches, userEvent: 'input.table',
          annotations: index === undefined ? undefined : isolateHistory.of('full') });
        if (before[0].length !== after[0].length) widget.view?.updateState(next);
      } catch (error) {
        widget.view.updateState(previous);
        widget.owner.message('表格更新失败，原文未改变');
        console.error(error);
      } finally { widget.owner.internalTable = null; }
    } });
    wrap.addEventListener('focusin', () => { this.owner.activeTable = this; });
    return wrap;
  }

  destroy() {
    if (this.owner.activeTable === this) this.owner.activeTable = null;
    this.view?.destroy();
    this.view = null;
  }
}

function tableExtension(owner) {
  function make(state, previous, change) {
    const widgets = [], ranges = [];
    for (const info of parsedTables(state)) {
      const reusable = previous.find(widget => {
        const from = change ? change.mapPos(widget.info.from, -1) : widget.info.from;
        const to = change ? change.mapPos(widget.info.to, 1) : widget.info.to;
        return from === info.from && to === info.to &&
          (widget === owner.internalTable || widget.info.sourceRaw === info.sourceRaw);
      });
      const widget = reusable || new TableWidget(owner, info);
      widget.info = info;
      widgets.push(widget);
      const displayFrom = info.nested ? info.from - info.nested.prefix.length : info.from;
      ranges.push(Decoration.replace({ widget, block: true }).range(displayFrom, info.to));
    }
    return { widgets, decorations: Decoration.set(ranges, true) };
  }
  return StateField.define({
    create(state) { return make(state, [], null); },
    update(value, transaction) {
      if (!transaction.docChanged && syntaxTree(transaction.startState) === syntaxTree(transaction.state)) return value;
      return make(transaction.state, value.widgets, transaction.changes);
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations)
  });
}

// Use the Markdown syntax tree to keep code and tables outside the math scan.
// Offsets are CodeMirror's normalized UTF-16 positions; the original text is
// still maintained by rawDocumentField and is never replaced by rendered HTML.
function mathRanges(state) {
  const source = state.doc.toString();
  if (!source.includes('$')) return [];
  const blocked = [];
  syntaxTree(state).iterate({ enter(node) {
    if (['FencedCode', 'CodeBlock', 'InlineCode', 'Table', 'HTMLBlock', 'HTMLTag', 'URL'].includes(node.name)) {
      blocked.push({ from: node.from, to: node.to });
      return false;
    }
  } });
  const found = [];
  const scan = (start, end) => {
    const pattern = /(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$|(?<!\\)\$([^$\n]+?)(?<!\\)\$/g;
    for (const match of source.slice(start, end).matchAll(pattern)) {
      const from = start + match.index, to = from + match[0].length;
      const display = match[1] !== undefined, expression = (match[1] ?? match[2]).trim();
      if (!expression || expression.length > 16384) continue;
      const first = state.doc.lineAt(from), last = state.doc.lineAt(to);
      // A multiline replacement must occupy complete lines to avoid hiding text.
      const block = display && first.number !== last.number;
      if (block && (source.slice(first.from, from).trim() || source.slice(to, last.to).trim())) continue;
      found.push({ from, to, expression, display, block,
        decorationFrom: block ? first.from : from, decorationTo: block ? last.to : to });
    }
  };
  let start = 0;
  for (const range of blocked) {
    if (range.from > start) scan(start, range.from);
    start = Math.max(start, range.to);
  }
  if (start < source.length) scan(start, source.length);
  return found;
}

function renderMathElement(expression, display, className, tag) {
  const dom = document.createElement(tag);
  dom.className = className;
  dom.setAttribute('role', 'button');
  dom.tabIndex = 0;
  dom.setAttribute('aria-label', '编辑数学公式');
  try {
    const html = globalThis.katex.renderToString(expression, {
      displayMode: display, throwOnError: false, strict: 'ignore', trust: false,
      output: 'htmlAndMathml'
    });
    dom.innerHTML = globalThis.DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true, svg: true } });
  } catch {
    dom.textContent = expression;
  }
  return dom;
}

class MathWidget extends WidgetType {
  constructor(info) { super(); this.info = info; }
  eq(other) { return this.info.from === other.info.from && this.info.to === other.info.to && this.info.expression === other.info.expression && this.info.display === other.info.display; }
  toDOM(view) {
    const dom = renderMathElement(this.info.expression, this.info.display,
      this.info.block ? 'live-math-block' : 'live-math-inline', this.info.block ? 'div' : 'span');
    const activate = event => {
      if (event.type === 'mousedown' ? event.button !== 0 : !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.info.from + (this.info.display ? 2 : 1) }, scrollIntoView: true });
      view.focus();
    };
    dom.addEventListener('mousedown', activate);
    dom.addEventListener('keydown', activate);
    return dom;
  }
  ignoreEvent() { return false; }
}

const mathField = StateField.define({
  create(state) {
    const ranges = mathRanges(state);
    return { ranges, decorations: mathDecorations(state, ranges) };
  },
  update(value, transaction) {
    const changed = transaction.docChanged || syntaxTree(transaction.startState) !== syntaxTree(transaction.state);
    if (!changed && !transaction.selection) return value;
    const ranges = changed ? mathRanges(transaction.state) : value.ranges;
    return { ranges, decorations: mathDecorations(transaction.state, ranges) };
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations)
});

function mathDecorations(state, formulas) {
  const ranges = [];
  for (const info of formulas) {
    if (state.selection.ranges.some(range => range.empty ? range.from > info.from && range.from < info.to : range.from < info.to && range.to > info.from)) continue;
    ranges.push(Decoration.replace({ widget: new MathWidget(info), block: info.block })
      .range(info.decorationFrom, info.decorationTo));
  }
  return Decoration.set(ranges, true);
}

function marksExtension() {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = this.build(view); }
    update(update) {
      if (update.docChanged || update.selectionSet || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = this.build(update.view);
      }
    }
    build(view) {
      const decorations = [], selection = view.state.selection.ranges, math = view.state.field(mathField).ranges;
      const active = (from, to) => selection.some(range => range.from <= to && range.to >= from);
      for (const visible of view.visibleRanges) syntaxTree(view.state).iterate({ from: visible.from, to: visible.to, enter(node) {
        if (node.name === 'Table') return false;
        if (['StrongEmphasis', 'Emphasis', 'Strikethrough', 'InlineCode', 'Link'].includes(node.name) && math.some(range => node.from >= range.from && node.to <= range.to)) return false;
        if (['StrongEmphasis', 'Emphasis', 'Strikethrough', 'InlineCode'].includes(node.name)) {
          const first = node.node.firstChild, last = node.node.lastChild;
          if (!first || !last || first === last || first.to >= last.from) return;
          const name = node.name === 'StrongEmphasis' ? 'strong' : node.name === 'Emphasis' ? 'em' : node.name === 'Strikethrough' ? 'strike' : 'code';
          decorations.push(Decoration.mark({ class: `live-${name}` }).range(first.to, last.from));
          if (!active(node.from, node.to)) {
            decorations.push(Decoration.replace({}).range(first.from, first.to));
            decorations.push(Decoration.replace({}).range(last.from, last.to));
          }
        } else if (node.name === 'Image') {
          const source = view.state.doc.sliceString(node.from, node.to);
          const match = /^!\[([^\]]*)\]\((data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+|https?:\/\/[^\s)]+)\)$/.exec(source);
          const editing = selection.some(range => range.empty ? range.from > node.from && range.from < node.to : range.from < node.to && range.to > node.from);
          if (match && !editing) {
            decorations.push(Decoration.replace({ widget: new ImageWidget(match[2], match[1], node.from, node.to) }).range(node.from, node.to));
          }
        } else if (node.name === 'Link') {
          const marks = node.node.getChildren('LinkMark');
          const opening = marks[0], closing = marks[1];
          if (!opening || !closing || opening.to >= closing.from) return;
          decorations.push(Decoration.mark({ class: 'live-link' }).range(opening.to, closing.from));
          if (!active(node.from, node.to)) {
            decorations.push(Decoration.replace({}).range(node.from, opening.to));
            decorations.push(Decoration.replace({}).range(closing.from, node.to));
          }
        } else if (node.name === 'FencedCode') {
          for (let line = view.state.doc.lineAt(node.from); line.from <= node.to; ) {
            decorations.push(Decoration.line({ class: 'live-code-block' }).range(line.from));
            if (line.to >= node.to || line.number === view.state.doc.lines) break;
            line = view.state.doc.line(line.number + 1);
          }
        } else if (/^ATXHeading[1-6]$/.test(node.name)) {
          const level = node.name.slice(-1), marker = node.node.firstChild;
          decorations.push(Decoration.line({ class: `live-heading live-heading-${level}` }).range(node.from));
          if (marker?.name === 'HeaderMark' && !active(node.from, node.to)) {
            decorations.push(Decoration.replace({}).range(marker.from, marker.to));
          }
        } else if (node.name === 'Blockquote') {
          const line = view.state.doc.lineAt(node.from);
          decorations.push(Decoration.line({ class: 'live-quote' }).range(line.from));
        }
      } });
      return Decoration.set(decorations, true);
    }
  }, { decorations: value => value.decorations });
}

class ImageWidget extends WidgetType {
  constructor(src, alt, from, to) { super(); this.src = src; this.alt = alt; this.from = from; this.to = to; }
  eq(other) { return this.src === other.src && this.alt === other.alt && this.from === other.from && this.to === other.to; }
  toDOM(view) {
    const wrap = document.createElement('span');
    wrap.className = 'live-image-wrap';
    const image = document.createElement('img');
    image.className = 'live-image'; image.src = this.src; image.alt = this.alt;
    image.addEventListener('click', () => {
      const viewer = document.getElementById('viewer'), target = document.getElementById('viewerImg');
      if (viewer && target) { target.src = this.src; viewer.classList.add('show'); }
    });
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'live-image-remove';
    remove.textContent = '×'; remove.setAttribute('aria-label', '删除图片');
    remove.addEventListener('mousedown', event => event.preventDefault());
    remove.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      view.dispatch({ changes: { from: this.from, to: this.to, insert: '' }, annotations: isolateHistory.of('full'), userEvent: 'delete' });
      view.focus();
    });
    wrap.append(image, remove);
    return wrap;
  }
  ignoreEvent() { return false; }
}

export class LiveEditor {
  constructor(parent, callbacks = {}) {
    this.callbacks = callbacks;
    this.current = null;
    this.sessions = new Map();
    this.activeTable = null;
    this.internalTable = null;
    this.silent = false;
    this.tableField = tableExtension(this);
    this.extensions = [
      rawDocumentField, rawDocumentHistory, history(), markdown({ base: markdownLanguage }),
      keymap.of([...defaultKeymap, ...historyKeymap]), this.tableField, mathField, marksExtension(),
      EditorView.lineWrapping,
      EditorView.updateListener.of(update => {
        if (update.docChanged && !this.silent && this.current) {
          this.callbacks.onChange?.(this.current.id, update.state.field(rawDocumentField).raw);
        }
      }),
      EditorView.domEventHandlers({
        focus: () => { this.activeTable = null; },
        paste: event => this.handlePaste(event)
      })
    ];
    this.view = new EditorView({ parent, state: this.createState('') });
  }

  createState(raw) {
    return EditorState.create({ doc: raw, selection: { anchor: displayText(raw).length }, extensions: [
      ...this.extensions, rawDocumentField.init(() => rawDocument(raw))
    ] });
  }

  open(note) {
    if (this.current === note && this.getText() === (note.content || '')) return;
    if (this.current) this.sessions.set(this.current.id, { note: this.current, state: this.view.state });
    const saved = this.sessions.get(note.id);
    const state = saved?.note === note && saved.state.field(rawDocumentField).raw === (note.content || '')
      ? saved.state : this.createState(note.content || '');
    this.current = note;
    this.activeTable = null;
    this.silent = true;
    try { this.view.setState(state); } finally { this.silent = false; }
  }

  close(id) { this.sessions.delete(id); if (this.current?.id === id) this.current = null; }
  getText() { return this.view.state.field(rawDocumentField).raw; }
  isComposing() { return this.view.compositionStarted || Boolean(this.activeTable?.view?.composing); }
  focus() { this.view.focus(); }
  refresh() { this.view.requestMeasure(); }
  undo() { return undo(this.view); }
  redo() { return redo(this.view); }
  selection() { return this.view.state.selection.main; }
  setSelection(from, to) { this.view.dispatch({ selection: { anchor: from, head: to } }); }
  positionAtPointer(event) {
    return this.view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  }
  tableInsertionPoint(position) {
    const { state } = this.view;
    const line = state.doc.lineAt(position);
    // Parse beyond the clicked line to find the end of its containing block.
    const tree = ensureSyntaxTree(state, Math.min(state.doc.length, line.to + 4096), 50);
    if (!tree) return null;
    let block = tree.resolve(line.from, 1);
    while (block.parent && block.parent.name !== 'Document') block = block.parent;
    if (block.name === 'Document') {
      const previous = block.childBefore(line.from);
      if (previous?.name === 'FencedCode' &&
          (previous.firstChild?.from === previous.lastChild?.from || previous.lastChild?.name !== 'CodeMark')) return null;
      return line.text.trim() ? null : line.from;
    }
    if (block.to === tree.length && tree.length !== state.doc.length) return null;
    return block.name === 'Paragraph' || /^(ATX|Setext)Heading/.test(block.name) ? block.to : null;
  }
  insertText(text) {
    const { from, to } = this.view.state.selection.main;
    this.view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, annotations: isolateHistory.of('full'), userEvent: 'input.paste', scrollIntoView: true });
    this.view.focus();
  }
  focusTableAt(position) {
    const widget = this.view.state.field(this.tableField).widgets.find(item => item.info.from === position);
    if (!widget?.view) return false;
    const view = widget.view;
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(1))));
    view.focus();
    return true;
  }
  insertionContext() {
    if (this.activeTable?.view?.hasFocus()) return 'table';
    const { from, to } = this.view.state.selection.main;
    for (let node = syntaxTree(this.view.state).resolveInner(from, -1); node; node = node.parent) {
      if (['FencedCode', 'CodeBlock', 'Table', 'Blockquote', 'ListItem'].includes(node.name)) return node.name;
    }
    return from !== to ? 'selection' : 'text';
  }
  scrollTop() { return this.view.scrollDOM.scrollTop; }
  setScrollTop(value) { this.view.scrollDOM.scrollTop = value; }

  syncSource(raw, selection, inputType = '') {
    const before = this.view.state.doc.toString(), after = displayText(raw);
    if (before === after && this.getText() === raw) return;
    let start = 0, oldEnd = before.length, newEnd = after.length;
    while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
    while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
    this.view.dispatch({ changes: { from: start, to: oldEnd, insert: after.slice(start, newEnd) },
      effects: setRawDocumentEffect.of(raw),
      selection: { anchor: Math.min(selection.start, after.length), head: Math.min(selection.end, after.length) },
      userEvent: inputType.startsWith('delete') ? 'delete' : 'input.type' });
  }

  message(value) { this.callbacks.onMessage?.(value); }

  pasteImages(event) {
    const images = [...(event.clipboardData?.items || [])]
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile()).filter(Boolean);
    if (!images.length) return false;
    event.preventDefault();
    this.callbacks.onPasteImages?.(this.current?.id, images);
    return true;
  }

  handlePaste(event) {
    try {
      const html = event.clipboardData?.getData('text/html') || '';
      const plain = event.clipboardData?.getData('text/plain') || '';
      const images = [...(event.clipboardData?.items || [])].some(item => item.kind === 'file' && item.type.startsWith('image/'));
      // In code blocks, tabs and newlines are source text, not a spreadsheet.
      const inCode = ['FencedCode', 'CodeBlock'].includes(this.insertionContext());
      const result = inCode && plain ? { kind: 'text', text: plain } : classifyClipboard({ html, text: plain });
      if (result.kind === 'empty') return this.pasteImages(event);
      if (result.kind === 'image') {
        if (images) return this.pasteImages(event);
        throw new Error('无法安全粘贴此内容，请使用纯文本粘贴');
      }
      if (result.kind === 'unsupported') throw new Error('无法安全粘贴此内容，请使用纯文本粘贴');
      if (result.kind === 'text') {
        event.preventDefault();
        this.insertText(result.text);
        if (images) this.message('已粘贴文本，图片未插入');
        return true;
      }
      const grid = result.grid;
      const text = `\n\n${gridToMarkdown(grid)}\n\n`;
      const { from, to } = this.view.state.selection.main;
      this.view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.paste' });
      event.preventDefault();
      return true;
    } catch (error) { event.preventDefault(); this.message(error.message); return true; }
  }

  handleTablePaste(widget, view, event) {
    try {
      const result = classifyClipboard({ html: event.clipboardData?.getData('text/html') || '', text: event.clipboardData?.getData('text/plain') || '' });
      if (result.kind === 'empty') return this.pasteImages(event);
      if (result.kind === 'image') {
        if (this.pasteImages(event)) return true;
        throw new Error('无法安全粘贴此内容，请使用纯文本粘贴');
      }
      if (result.kind === 'unsupported') throw new Error('无法安全粘贴此内容，请使用纯文本粘贴');
      if (result.kind === 'text') {
        if (/[\r\n]/.test(result.text)) throw new Error('请将光标移到表格外粘贴文档');
        event.preventDefault();
        view.dispatch(view.state.tr.insertText(result.text));
        if ([...(event.clipboardData?.items || [])].some(item => item.kind === 'file' && item.type.startsWith('image/'))) this.message('已粘贴文本，图片未插入');
        return true;
      }
      const grid = result.grid;
      const position = cellPosition(view.state.selection);
      if (!position) throw new Error('请先选择表格单元格');
      const old = matrix(view.state.doc.firstChild);
      const width = Math.max(old[0].length, position.column + grid[0].length);
      const height = Math.max(old.length, position.row + grid.length);
      if (width * height > 10_000 || width > 100 || height > 1_000) throw new Error('目标表格过大');
      const rows = Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => old[row]?.[column] ?? ''));
      grid.forEach((row, rowIndex) => row.forEach((cell, column) => { rows[position.row + rowIndex][position.column + column] = cell; }));
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, tableNode(rows, { literalText: true })));
      event.preventDefault();
      return true;
    } catch (error) { event.preventDefault(); this.message(error.message); return true; }
  }

  tableActionTarget(element) {
    const cell = element?.closest('td, th');
    const table = element
      ? cell && this.view.state.field(this.tableField).widgets.find(widget => widget.view?.dom.contains(cell))
      : this.activeTable;
    const view = table?.view;
    if (!view) return null;
    const position = cell ? { row: cell.parentElement.rowIndex, column: cell.cellIndex } : cellPosition(view.state.selection);
    if (!position) return null;
    const map = TableMap.get(view.state.doc.firstChild);
    return { table, ...position, rowCount: map.height, columnCount: map.width,
      alignment: table.info.token.align[position.column] || 'left' };
  }

  tableCommand(action, { table, row, column }) {
    const view = table.view;
    if (!view || !this.view.state.field(this.tableField).widgets.includes(table)) {
      this.message('目标表格已变化，请重新打开菜单'); return;
    }
    const doc = view.state.doc, node = doc.firstChild, map = TableMap.get(node);
    if (row >= map.height || column >= map.width || (action === 'row-before' && row === 0) ||
        (action === 'delete-row' && (row === 0 || map.height <= 2)) ||
        (action === 'delete-column' && map.width <= 1)) return;
    const position = map.positionAt(row, column, node) + 2;
    view.dispatch(view.state.tr.setSelection(TextSelection.near(doc.resolve(position))));
    if (Object.hasOwn(structureCommands, action)) {
      const index = action === 'row-after' ? row + 1 : action === 'column-after' ? column + 1 :
        action === 'row-before' || action === 'delete-row' ? row : column;
      structureCommands[action](view.state, transaction => view.dispatch(transaction.setMeta(structureIndex, index)));
    } else if (['left', 'center', 'right'].includes(action)) {
      const lines = table.info.raw.split('\n'), span = cellSpan(lines[1] || '', 0, column);
      if (!span) { this.message('无法定位表格对齐标记'); return; }
      const dashes = lines[1].slice(span.from, span.to).replace(/:/g, '');
      if (!/^-+$/.test(dashes)) { this.message('表格对齐标记无效'); return; }
      const insert = action === 'left' ? `:${dashes}` : action === 'right' ? `${dashes}:` : `:${dashes}:`;
      const from = table.info.from + lines[0].length + 1;
      this.internalTable = table;
      const change = { from: from + span.from, to: from + span.to, insert };
      try { this.view.dispatch({ changes: table.info.nested ? mapNestedChanges(table.info, change) : change,
        annotations: isolateHistory.of('full'), userEvent: 'input.table' }); }
      finally { this.internalTable = null; }
      table.view?.updateState(view.state);
    }
    table.view?.focus();
  }
}

window.PortableNotesLiveEditor = { LiveEditor };
