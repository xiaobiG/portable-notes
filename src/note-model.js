const VALID_FORMATS = new Set(['md', 'txt']);

export function normalizeNote(input = {}) {
  const now = Date.now();
  return {
    id: typeof input.id === 'string' && input.id ? input.id : '',
    title: typeof input.title === 'string' ? input.title : '',
    content: typeof input.content === 'string' ? input.content : '',
    format: VALID_FORMATS.has(input.format) ? input.format : 'md',
    pinned: Boolean(input.pinned),
    images: Array.isArray(input.images) ? input.images : [],
    createdAt: Number(input.createdAt) || now,
    updatedAt: Number(input.updatedAt) || Number(input.createdAt) || now
  };
}

export function createEmptyNote({ id, now = Date.now(), title = '' } = {}) {
  return normalizeNote({
    id,
    title,
    content: '',
    format: 'md',
    pinned: false,
    images: [],
    createdAt: now,
    updatedAt: now
  });
}

export function isSupportedFormat(format) {
  return VALID_FORMATS.has(format);
}
