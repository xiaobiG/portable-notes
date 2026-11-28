import { StateEffect, StateField } from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';
import { displayText, rawOffset, localLineEnding } from '../text-edit.js';

// LF-only documents share a sentinel. Mixed line-ending metadata is retained
// independently of text so normal character typing doesn't snapshot the document.
function endingsOf(raw) {
  if (!raw.includes('\r')) return null;
  return [...raw.matchAll(/\r\n|\r|\n/g)].map(match =>
    match[0] === '\r\n' ? '2' : match[0] === '\r' ? '1' : '0').join('');
}

function restoreEndings(normalized, endings) {
  if (endings === null) return normalized;
  let index = 0;
  const raw = normalized.replace(/\n/g, () => {
    const value = endings[index++];
    if (value === '2') return '\r\n';
    if (value === '1') return '\r';
    if (value === '0') return '\n';
    throw new Error('撤销时行尾元数据不足');
  });
  if (index !== endings.length) throw new Error('撤销时行尾元数据不匹配');
  return raw;
}

export function rawDocument(raw) {
  raw = String(raw ?? '');
  return { raw, endings: endingsOf(raw) };
}

const restoreEndingsEffect = StateEffect.define();
export const setRawDocumentEffect = StateEffect.define();

export const rawDocumentField = StateField.define({
  create(state) { return rawDocument(state.doc.toString()); },
  update(previous, transaction) {
    const overrides = transaction.effects.filter(effect => effect.is(setRawDocumentEffect));
    if (overrides.length) {
      const raw = overrides.at(-1).value;
      if (displayText(raw) !== transaction.newDoc.toString()) throw new Error('替换后的原文与编辑器不一致');
      return rawDocument(raw);
    }
    if (!transaction.docChanged) return previous;
    const restores = transaction.effects.filter(effect => effect.is(restoreEndingsEffect));
    if (restores.length) {
      // History can combine several transactions. The final inverse effect is
      // the line-ending state from before the entire grouped operation.
      const endings = restores.at(-1).value;
      const raw = restoreEndings(transaction.newDoc.toString(), endings);
      return { raw, endings };
    }
    if (displayText(previous.raw) !== transaction.startState.doc.toString()) {
      throw new Error('编辑器文档与原文不一致');
    }
    const edits = [];
    let changesLines = false;
    transaction.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
      const start = rawOffset(previous.raw, from), end = rawOffset(previous.raw, to);
      const text = inserted.toString();
      if (/[\r\n]/.test(previous.raw.slice(start, end)) || text.includes('\n')) changesLines = true;
      edits.push({ start, end, text: text.replace(/\n/g, localLineEnding(previous.raw, start)) });
    });
    let raw = previous.raw;
    for (const edit of edits.reverse()) raw = raw.slice(0, edit.start) + edit.text + raw.slice(edit.end);
    return { raw, endings: changesLines ? endingsOf(raw) : previous.endings };
  }
});

export const rawDocumentHistory = invertedEffects.of(transaction => transaction.docChanged
  ? [restoreEndingsEffect.of(transaction.startState.field(rawDocumentField).endings)]
  : []);
