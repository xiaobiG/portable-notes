// Support uniform, explicit container prefixes only. Irregular or nested
// containers remain source until their mapping can be proved lossless.
export function nestedTableSource(source, prefix, parent) {
  if (!prefix || !(parent === 'Blockquote' ? /^(?: {0,3}>[ \t]?)+$/.test(prefix) :
    parent === 'ListItem' && /^[ \t]+$/.test(prefix))) return null;
  const lines = source.split('\n');
  const clean = [lines[0]], starts = [{ clean: 0, source: 0, prefix: 0 }];
  let cleanOffset = lines[0].length, sourceOffset = lines[0].length;
  for (const line of lines.slice(1)) {
    if (!line.startsWith(prefix)) return null;
    cleanOffset++; sourceOffset++;
    starts.push({ clean: cleanOffset, source: sourceOffset, prefix: prefix.length });
    clean.push(line.slice(prefix.length));
    cleanOffset += line.length - prefix.length;
    sourceOffset += line.length;
  }
  return { raw: clean.join('\n'), sourceRaw: source, prefix, parent, starts };
}

export function mapNestedChanges(info, changes) {
  const { starts, prefix } = info.nested;
  function offset(position, beforePrefix = false) {
    const relative = position - info.from;
    let low = 0, high = starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle].clean <= relative) low = middle + 1;
      else high = middle;
    }
    const line = starts[low - 1];
    if (!line || relative > info.raw.length) throw new Error('无法定位嵌套表格的原文位置');
    return info.from + line.source + (beforePrefix && relative === line.clean ? 0 : line.prefix) + relative - line.clean;
  }
  return (Array.isArray(changes) ? changes : [changes]).map(change => {
    const deletingLines = change.to > change.from && info.raw.slice(change.from - info.from, change.to - info.from).includes('\n');
    return { from: offset(change.from, deletingLines), to: offset(change.to, deletingLines),
      insert: change.insert.replace(/\n/g, '\n' + prefix) };
  });
}
