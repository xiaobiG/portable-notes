const EXTENSION_RE = /\.([^.]+)$/;

export function inferFormat(fileName = '', mimeType = '') {
  const match = String(fileName).match(EXTENSION_RE);
  const extension = match?.[1]?.toLowerCase();
  if (extension === 'md' || extension === 'markdown') return 'md';
  if (extension === 'txt') return 'txt';
  if (!extension && mimeType === 'text/markdown') return 'md';
  if (!extension && mimeType === 'text/plain') return 'txt';
  return null;
}

export function sanitizeBaseName(value = '') {
  const cleaned = String(value)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
  return cleaned || 'untitled';
}

export async function parseTextFile(file) {
  const format = inferFormat(file?.name, file?.type);
  if (!format) throw new Error('仅支持 .txt 和 .md 文件');
  const raw = await file.text();
  const content = String(raw).replace(/^\uFEFF/, '');
  const sourceName = String(file.name || `untitled.${format}`);
  const title = sanitizeBaseName(sourceName.replace(/\.(?:md|markdown|txt)$/i, ''));
  return { title, content, format, sourceName };
}

export function getExportName(note = {}, requestedFormat) {
  const format = requestedFormat === 'txt' ? 'txt' : 'md';
  return `${sanitizeBaseName(note.title)}.${format}`;
}

export function downloadText(text, fileName, format = 'md') {
  const mime = format === 'txt' ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8';
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
