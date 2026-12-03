import { Schema } from 'prosemirror-model';
import { schema as baseSchema } from 'prosemirror-schema-basic';
import { tableNodes } from 'prosemirror-tables';
import { marked } from 'marked';
import { decodeHTML } from 'entities';
import { escapeTableText as escapeCell } from './clipboard.js';

const schema = new Schema({ nodes: baseSchema.spec.nodes.append(tableNodes({ tableGroup: 'block', cellContent: 'paragraph+', cellAttributes: { sourceMode: { default: false } } })), marks: baseSchema.spec.marks.addToEnd('strike', { parseDOM: [{ tag: 's' }, { tag: 'del' }], toDOM() { return ['s', 0]; } }).addToEnd('literal_dollar', { toDOM() { return ['span', 0]; } }) });

function matrix(table) {
  const rows = [];
  table.forEach(row => { const cells = []; row.forEach(cell => cells.push(cell)); rows.push(cells); });
  return rows;
}
function inlineNodes(tokens, marks=[]) {
  const out=[];
  for(const token of tokens || []) {
    if (token.type === 'escape' && token.text === '$') { out.push(schema.text('$', [...marks, schema.marks.literal_dollar.create()])); continue; }
    let mark=null;
    if(token.type==='strong') mark=schema.marks.strong.create();
    if(token.type==='em') mark=schema.marks.em.create();
    if(token.type==='del') mark=schema.marks.strike.create();
    if(token.type==='link' && safeLink(token.href || '')) mark=schema.marks.link.create({href:token.href,title:token.title||null});
    if(mark && token.tokens) out.push(...inlineNodes(token.tokens,[...marks,mark]));
    else if(token.type==='image' && safeLink(token.href || '')) out.push(schema.nodes.image.create({src:token.href || '', alt:token.text || '', title:token.title || null}, null, marks));
    else if(token.type==='codespan') out.push(schema.text(token.text,[...marks,schema.marks.code.create()]));
    else if(token.type==='br' || (token.type==='html' && /^<br\s*\/?>$/i.test(token.raw))) out.push(schema.nodes.hard_break.create());
    else { const text=token.text ?? token.raw ?? ''; if(text) out.push(schema.text(decodeHTML(text),marks)); }
  }
  return out;
}

function safeLink(value = '') {
  // Relative Markdown destinations are allowed; explicit executable schemes are not.
  return !/^[a-z][a-z\d+.-]*:/i.test(value) || /^(https?:|mailto:)/i.test(value);
}

function supportedInline(tokens) {
  return (tokens || []).every(token => {
    if (['text', 'escape', 'codespan', 'br'].includes(token.type)) return true;
    if (token.type === 'html') return /^<br\s*\/?>$/i.test(token.raw);
    if (['strong', 'em', 'del'].includes(token.type)) return supportedInline(token.tokens);
    if (token.type === 'link') return safeLink(token.href) && supportedInline(token.tokens);
    if (token.type === 'image') return safeLink(token.href);
    return false;
  });
}
function serializeCell(cell) {
  if (cell.attrs.sourceMode) {
    // Raw Markdown stays text in the DOM. Escape only newly typed unescaped
    // table delimiters so they cannot turn one cell into two on writeback.
    const paragraphs = [];
    cell.forEach(paragraph => {
      let text = '';
      paragraph.forEach(child => { text += child.type.name === 'hard_break' ? '<br>' : child.textContent; });
      paragraphs.push(text.replace(/(\\*)\|/g, (_match, slashes) => slashes + (slashes.length % 2 ? '' : '\\') + '|'));
    });
    return paragraphs.join('<br>');
  }
  let paragraphs=[];
  cell.forEach(paragraph=>{
    let text=''; paragraph.forEach(child=>{
      if(child.type.name==='hard_break') {text+='<br>';return;}
      if(child.type.name==='image') {
        const src=child.attrs.src.replace(/\\/g,'\\\\').replace(/\)/g,'\\)');
        const title=child.attrs.title ? ' "'+child.attrs.title.replace(/"/g,'\\"')+'"' : '';
        text+='!['+escapeCell(child.attrs.alt || '')+']('+src+title+')';return;
      }
      if(!child.isText) {text+=escapeCell(child.textContent);return;}
      let part=escapeCell(child.text, { escapeMath: child.marks.some(mark => mark.type.name === 'literal_dollar') });
      for(const mark of child.marks) {
        if(mark.type.name==='strong') part='**'+part+'**';
        else if(mark.type.name==='em') part='*'+part+'*';
        else if(mark.type.name==='strike') part='~~'+part+'~~';
        else if(mark.type.name==='code') {
          const ticks = [...child.text.matchAll(/`+/g)].reduce((max, match) => Math.max(max, match[0].length), 0);
          const fence = '`'.repeat(ticks + 1), content = child.text.replace(/\|/g,'\\|');
          const padding = /^`|`$|^ | $/.test(content) ? ' ' : '';
          part = fence + padding + content + padding + fence;
        }
        else if(mark.type.name==='link') part='['+part+']('+mark.attrs.href.replace(/\\/g,'\\\\').replace(/\)/g,'\\)')+(mark.attrs.title ? ' \"'+mark.attrs.title.replace(/\"/g,'\\\"')+'\"' : '')+')';
      }
      text+=part;
    }); paragraphs.push(text);
  });
  return paragraphs.join('<br>');
}
function tableNode(rows, { literalText = false } = {}) {
  const width = Math.max(1, ...rows.map(row => row.length));
  return schema.nodes.table.create(null, rows.map((row, r) => schema.nodes.table_row.create(null, Array.from({length: width}, (_, c) => {
    const value = row[c] ?? '', type=schema.nodes[r === 0 ? 'table_header' : 'table_cell'];
    if(value?.type?.name === 'table_cell' || value?.type?.name === 'table_header') return type.create(value.attrs,value.content);
    if (value?.sourceRaw !== undefined) return type.create({sourceMode: true}, schema.nodes.paragraph.create(null, value.sourceRaw ? schema.text(value.sourceRaw) : null));
    if(value?.tokens) return type.create(null,schema.nodes.paragraph.create(null,inlineNodes(value.tokens)));
    const text=String(value);return type.create(null, schema.nodes.paragraph.create(null, text ? schema.text(text, literalText && text.includes('$') ? [schema.marks.literal_dollar.create()] : null) : null));
  }))));
}
function serializeTable(rows, aligns) {
  const line = cells => '| ' + cells.map(serializeCell).join(' | ') + ' |';
  const sep = rows[0].map((_, i) => aligns[i] === 'left' ? ':---' : aligns[i] === 'right' ? '---:' : aligns[i] === 'center' ? ':---:' : '---');
  return [line(rows[0]), '| ' + sep.join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n');
}
function cellSegments(line) {
  const delimiters = [];
  for (let i = 0; i < line.length; i++) if (line[i] === '|') {
    let slashes = 0; for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) slashes++;
    if (slashes % 2 === 0) delimiters.push(i);
  }
  const borders = [-1, ...delimiters, line.length];
  const segments = [];
  for (let i = 0; i < borders.length - 1; i++) segments.push([borders[i] + 1, borders[i + 1]]);
  if (delimiters.length && !line.slice(0, delimiters[0]).trim()) segments.shift();
  if (delimiters.length && !line.slice(delimiters.at(-1) + 1).trim()) segments.pop();
  return segments;
}

// Locate original cell spans without rewriting surrounding separators or whitespace.
function cellSpan(raw, row, column) {
  const lines = raw.split('\n'); const lineIndex = row === 0 ? 0 : row + 1;
  const line = lines[lineIndex]; if (line == null) return null;
  const segment = cellSegments(line)[column]; if (!segment) return null;
  const part = line.slice(...segment), left = part.match(/^\s*/)[0].length, right = part.match(/\s*$/)[0].length;
  const prefix = lines.slice(0, lineIndex).reduce((n, s) => n + s.length + 1, 0);
  const from = prefix + segment[0] + left;
  return {from, to: Math.max(from, prefix + segment[1] - right)};
}
function patchCells(info, before, after) {
  if (before.length !== after.length || before.some((row, r) => row.length !== after[r].length)) return null;
  const patches=[], lines=info.raw.split('\n');
  for (let r=0;r<before.length;r++) {
    let missingChanged = false;
    for (let c=0;c<before[r].length;c++) if(!before[r][c].eq(after[r][c])) {
      const span=cellSpan(info.raw,r,c);
      if (!span) { missingChanged = true; continue; }
      patches.push({from:info.from+span.from,to:info.from+span.to,insert:serializeCell(after[r][c])});
    }
    if (missingChanged) {
      const lineIndex=r===0?0:r+1, line=lines[lineIndex];
      if (line == null) return null;
      const firstMissing=after[r].findIndex((_cell,c)=>!cellSpan(info.raw,r,c));
      if (firstMissing < 0 || after[r].slice(firstMissing).some((_cell,i)=>cellSpan(info.raw,r,firstMissing+i))) return null;
      const end=line.trimEnd().length, start=lines.slice(0,lineIndex).reduce((n,s)=>n+s.length+1,0);
      const values=after[r].slice(firstMissing).map(serializeCell).join(' | ');
      const prefix=line.slice(0,end).endsWith('|') ? ' ' : ' | ';
      patches.push({from:info.from+start+end,to:info.from+start+end,insert:prefix+values+' |'});
    }
  }
  return patches.length ? patches : null;
}
// Keep untouched newline characters out of structural edits. A full-table
// replacement would rewrite mixed CRLF, LF and CR endings in the raw document.
function sourceEdits(info, edits) {
  const ordered = edits.map((edit, index) => ({ from: info.from + edit.from,
    to: info.from + (edit.to ?? edit.from), insert: edit.insert ?? '', index }))
    .sort((a, b) => a.from - b.from || a.index - b.index);
  const result = [];
  for (const edit of ordered) {
    const last = result.at(-1);
    if (last && last.from === edit.from && last.to === edit.to && edit.from === edit.to) last.insert += edit.insert;
    else result.push({ from: edit.from, to: edit.to, insert: edit.insert });
  }
  return result;
}
function patchExpandedTable(info, before, after, targetIndex) {
  const oldWidth=before[0]?.length || 0, width=after[0]?.length || 0;
  const candidates = (start, end) => targetIndex === undefined
    ? Array.from({ length: end - start }, (_, offset) => start + offset)
    : targetIndex >= start && targetIndex < end ? [targetIndex] : [];
  if(oldWidth>1 && after.length===before.length && width===oldWidth-1) {
    for(const removed of candidates(0, oldWidth)) {
      if(!after.every((row,r)=>row.every((cell,c)=>cell.eq(before[r][c<removed?c:c+1])))) continue;
      const lines=info.raw.split('\n'), edits=[];
      for(let r=-1;r<before.length;r++) {
        const lineIndex=r===-1?1:r===0?0:r+1,line=lines[lineIndex];if(line==null)return null;
        const segments = cellSegments(line);
        if (!segments.length || segments.length > oldWidth) return null;
        // GFM pads short rows with implicit empty cells. Deleting one of
        // those cells needs no source edit; deleting the sole explicit cell
        // must leave a row marker so the remaining cells stay addressable.
        if (removed >= segments.length) continue;
        const start=lines.slice(0,lineIndex).reduce((n,s)=>n+s.length+1,0);
        if (segments.length === 1) {
          const span = cellSpan(info.raw, r, 0);
          if (!span || r < 0) return null;
          const [left, right] = segments[0];
          const rowMarker = (left === 0 ? '| ' : '') + (right === line.length ? ' |' : '');
          edits.push({from:span.from,to:span.to,insert:rowMarker});
          continue;
        }
        const last=removed===segments.length-1;
        const [left, right] = segments[removed];
        const from = last && right < line.length ? segments[removed - 1][1] : left;
        const to = last ? right : segments[removed + 1][0] - (left === 0 ? 1 : 0);
        edits.push({from:start+from,to:start+to});
        if (width === 1 && !last && segments[1][1] === line.length) {
          edits.push({ from: start + line.trimEnd().length, insert: ' |' });
        }
      }
      return sourceEdits(info, edits);
    }
  }
  if(oldWidth && after.length===before.length-1 && width===oldWidth) {
    for(const removed of candidates(1, before.length)) {
      if(!after.every((row,r)=>row.every((cell,c)=>cell.eq(before[r<removed?r:r+1][c])))) continue;
      const lines=info.raw.split('\n'), lineIndex=removed+1;
      let start=lines.slice(0,lineIndex).reduce((n,line)=>n+line.length+1,0);
      let end=start+lines[lineIndex].length;
      if(lineIndex===lines.length-1) start--; else end++;
      return {from:info.from+start,to:info.from+end,insert:''};
    }
  }
  if (!oldWidth || after.length < before.length || width < oldWidth ||
      before.some(row=>row.length!==oldWidth) || after.some(row=>row.length!==width)) return null;
  // Preserve existing row spelling when one row is inserted in the middle.
  if (after.length===before.length+1 && width===oldWidth) {
    for (const insertAt of candidates(1, after.length)) {
      const same=before.every((row,r)=>row.every((cell,c)=>cell.eq(after[r<insertAt?r:r+1][c])));
      if (!same) continue;
      const lines=info.raw.split('\n');
      const row='| '+after[insertAt].map(serializeCell).join(' | ')+' |';
      if(insertAt===before.length) return {from:info.to,to:info.to,insert:'\n'+row};
      const offset=lines.slice(0,insertAt+1).reduce((n,line)=>n+line.length+1,0);
      return {from:info.from+offset,to:info.from+offset,insert:row+'\n'};
    }
  }
  if(after.length===before.length && width===oldWidth+1) {
    for(const insertAt of candidates(0, width)) {
      const same=before.every((row,r)=>row.every((cell,c)=>cell.eq(after[r][c<insertAt?c:c+1])));
      if(!same) continue;
      const lines=info.raw.split('\n'), edits=[];
      for(let r=-1;r<before.length;r++) {
        const lineIndex=r===-1?1:r===0?0:r+1, line=lines[lineIndex]; if(line==null) return null;
        const start = lines.slice(0, lineIndex).reduce((length, row) => length + row.length + 1, 0);
        const segments = cellSegments(line);
        const value = r === -1 ? '---' : serializeCell(after[r][insertAt]);
        const segment = segments[insertAt];
        if (segment) {
          const [position] = segment;
          const insert = position === 0 ? (value || '| ') + ' | ' : ' ' + value + ' |';
          edits.push({ from: start + position, insert });
        } else if (value || segments.length === oldWidth) {
          const position = line.trimEnd().length;
          const hasClosingPipe = segments.at(-1)?.[1] < position;
          const cells = [...Array(insertAt - segments.length).fill(''), value].join(' | ');
          edits.push({ from: start + position, insert: (hasClosingPipe ? ' ' : ' | ') + cells + ' |' });
        }
      }
      return sourceEdits(info, edits);
    }
  }
  if (targetIndex !== undefined) return null;
  const edits=[], lines=info.raw.split('\n');
  for (let r=0; r<before.length; r++) {
    const missing=before[r].findIndex((_cell,c)=>!cellSpan(info.raw,r,c));
    const existing=missing < 0 ? oldWidth : missing;
    for (let c=0;c<existing;c++) if (!before[r][c].eq(after[r][c])) {
      const span=cellSpan(info.raw,r,c);
      edits.push({...span,insert:serializeCell(after[r][c])});
    }
    const missingChanged=missing >= 0 && before[r].slice(missing).some((cell,i)=>!cell.eq(after[r][missing+i]));
    if (width>oldWidth || missingChanged) {
      const lineIndex=r===0?0:r+1, line=lines[lineIndex]; if(line==null) return null;
      const start=lines.slice(0,lineIndex).reduce((n,s)=>n+s.length+1,0);
      const end=line.trimEnd().length, hasPipe=line.slice(0,end).endsWith('|');
      const additions=after[r].slice(existing).map(serializeCell);
      const insert=hasPipe ? ' '+additions.join(' | ')+' |' : ' | '+additions.join(' | ');
      edits.push({from:start+end,to:start+end,insert});
    }
  }
  if(width>oldWidth) {
    const start=lines[0].length+1, line=lines[1]; if(line==null) return null;
    const end=line.trimEnd().length, hasPipe=line.slice(0,end).endsWith('|');
    const additions=Array(width-oldWidth).fill('---');
    const insert=hasPipe ? ' '+additions.join(' | ')+' |' : ' | '+additions.join(' | ');
    edits.push({from:start+end,to:start+end,insert});
  }
  if(after.length>before.length) {
    const rows=after.slice(before.length).map(row=>'| '+row.map(serializeCell).join(' | ')+' |').join('\n');
    edits.push({from:info.raw.length,to:info.raw.length,insert:'\n'+rows});
  }
  return sourceEdits(info, edits);
}
function tablesIn(doc) {
  let offset = 0, found = [];
  for (const token of marked.lexer(doc)) {
    if (token.type === 'table') {
      const core = token.raw.replace(/\n+$/, '');
      const rows = [token.header, ...token.rows];
      // A cell whose syntax cannot be modelled losslessly remains editable as
      // literal source inside the grid. Its original spelling comes from the
      // source span, not marked's normalized token text.
      if (rows.every((row, rowIndex) => row.every((cell, column) =>
        cellSpan(core, rowIndex, column) || (rowIndex > 0 && cell.text === '')))) {
        rows.forEach((row, rowIndex) => row.forEach((cell, column) => {
          if (!supportedInline(cell.tokens)) {
            const span = cellSpan(core, rowIndex, column);
            cell.sourceRaw = span ? core.slice(span.from, span.to) : '';
          }
        }));
        found.push({ from: offset, to: offset + core.length, token, raw: core });
      }
    }
    offset += token.raw.length;
  }
  return found;
}

export { schema, matrix, tableNode, cellSpan, patchCells, patchExpandedTable, tablesIn, serializeCell };
