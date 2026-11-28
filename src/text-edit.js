// A textarea exposes all line endings as LF. Map its edits back to the original
// UTF-16 string instead of writing its normalized value over the whole note.
export function displayText(raw) {
  return String(raw ?? '').replace(/\r\n?|\n/g, '\n');
}

export function rawOffset(raw, target) {
  let rawIndex = 0, displayIndex = 0;
  while (rawIndex < raw.length && displayIndex < target) {
    if (raw[rawIndex] === '\r' && raw[rawIndex + 1] === '\n') rawIndex++;
    rawIndex++;
    displayIndex++;
  }
  return rawIndex;
}

export function localLineEnding(raw, offset) {
  const before = raw.slice(0, offset).match(/\r\n|\r|\n/g);
  if (before?.length) return before[before.length - 1];
  return raw.slice(offset).match(/\r\n|\r|\n/)?.[0] || '\n';
}

function hintedRange(before, after, hint) {
  if (!hint || !Number.isInteger(hint.start) || !Number.isInteger(hint.end)) return null;
  let { start, end } = hint;
  if (start < 0 || end < start || end > before.length) return null;
  const removed = before.length - after.length;
  if (start === end && removed > 0) {
    if (/^delete.*Backward$/.test(hint.inputType || '')) start = Math.max(0, start - removed);
    else if (/^delete.*Forward$/.test(hint.inputType || '')) end = Math.min(before.length, end + removed);
  }
  const suffixLength = before.length - end;
  if (after.length < start + suffixLength ||
      !after.startsWith(before.slice(0, start)) ||
      !after.endsWith(before.slice(end))) return null;
  return { start, end, insert: after.slice(start, after.length - suffixLength) };
}

export function applyTextareaChange(raw, before, after, hint = null) {
  raw = String(raw ?? '');
  if (displayText(raw) !== before) throw new Error('编辑器与原文状态不一致');
  if (before === after) return raw;
  let change = hintedRange(before, after, hint);
  if (!change) {
    // If the original uses only LF, any valid textarea result is the exact
    // representation. For mixed endings, a fallback changing line breaks is
    // ambiguous and must not silently normalize the note.
    if (!raw.includes('\r')) return after;
    let start = 0, oldEnd = before.length, newEnd = after.length;
    while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
    while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
    if (before.slice(start, oldEnd).includes('\n') || after.slice(start, newEnd).includes('\n')) {
      throw new Error('无法安全确定换行编辑的位置');
    }
    change = { start, end: oldEnd, insert: after.slice(start, newEnd) };
  }
  const from = rawOffset(raw, change.start), to = rawOffset(raw, change.end);
  const ending = localLineEnding(raw, from);
  return raw.slice(0, from) + change.insert.replace(/\n/g, ending) + raw.slice(to);
}
