export function normalizeCollectionName(name) {
  return typeof name === 'string' ? name.trim() : '';
}

export function normalizeCollection(input = {}) {
  const now = Date.now();
  const createdAt = Number(input.createdAt) || now;
  return {
    id: typeof input.id === 'string' && input.id ? input.id : '',
    name: normalizeCollectionName(input.name),
    createdAt,
    updatedAt: Number(input.updatedAt) || createdAt
  };
}

export function isCollectionNameAvailable(collections, name, excludeId = null) {
  const normalized = normalizeCollectionName(name).toLocaleLowerCase();
  if (!normalized) return false;
  return !collections.some(collection => (
    collection.id !== excludeId
    && normalizeCollectionName(collection.name).toLocaleLowerCase() === normalized
  ));
}

export function sortCollections(collections) {
  return [...collections].sort((a, b) => a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: 'base'
  }));
}

export function resolveCollectionId(collectionId, collections) {
  if (typeof collectionId !== 'string' || !collectionId) return null;
  return collections.some(collection => collection.id === collectionId) ? collectionId : null;
}

export function isSafeCollectionId(id) {
  return typeof id === 'string'
    && id !== 'all'
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
}
