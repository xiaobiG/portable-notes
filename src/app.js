const { normalizeNote, createEmptyNote, normalizeCollection, isCollectionNameAvailable, sortCollections, resolveCollectionId, isSafeCollectionId, parseTextFile, getExportName, downloadText, displayText, applyTextareaChange, renderMarkdown, normalizeHtmlDocument, createHtmlLibrary } = window.PortableNotesCore;

(() => {
  'use strict';

  const DB_NAME = 'portable-notes-db';
  const DB_VERSION = 3;
  const STORE = 'notes';
  const COLLECTIONS_STORE = 'collections';
  const HTML_STORE = 'html-documents';
  const SAVE_DELAY = 260;
  const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 单张 20MB 上限，避免误操作撑爆数据库
  const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
  const MAX_BACKUP_NOTES = 10000;
  const MAX_BACKUP_COLLECTIONS = 2000;
  const MAX_NOTE_TITLE_LENGTH = 1000;
  const MAX_NOTE_CONTENT_LENGTH = 60 * 1024 * 1024;
  const MAX_IMAGES_PER_NOTE = 200;
  const MAX_IMAGE_DATA_URL_LENGTH = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1024;

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const el = {
    sidebar: $('#sidebar'),
    mobileBackdrop: $('#mobileBackdrop'),
    menuBtn: $('#menuBtn'),
    newBtn: $('#newBtn'),
    newMenuBtn: $('#newMenuBtn'),
    newNoteMenu: $('#newNoteMenu'),
    newMdBtn: $('#newMdBtn'),
    newTxtBtn: $('#newTxtBtn'),
    searchInput: $('#searchInput'),
    collectionList: $('#collectionList'),
    documentListTitle: $('#documentListTitle'),
    documentListCount: $('#documentListCount'),
    collectionsBackBtn: $('#collectionsBackBtn'),
    tabsList: $('#tabsList'),
    noteList: $('#noteList'),
    noteCount: $('#noteCount'),
    addCollectionBtn: $('#addCollectionBtn'),
    titleInput: $('#titleInput'),
    editorText: $('#editorText'),
    liveEditor: $('#liveEditor'),
    liveEditorView: $('#liveEditorView'),
    editorActionsBtn: $('#editorActionsBtn'), editorActionsMenu: $('#editorActionsMenu'),
    insertTableDialog: $('#insertTableDialog'), insertTableForm: $('#insertTableForm'),
    tableRows: $('#tableRows'), tableColumns: $('#tableColumns'), tableError: $('#tableError'), cancelTableBtn: $('#cancelTableBtn'),
    liveModeBtn: $('#liveModeBtn'),
    markdownPreview: $('#markdownPreview'),
    formatBadge: $('#formatBadge'),
    moveCollectionSelect: $('#moveCollectionSelect'),
    editModeBtn: $('#editModeBtn'),
    previewModeBtn: $('#previewModeBtn'),
    saveFileBtn: $('#saveFileBtn'),
    copyTextBtn: $('#copyTextBtn'),
    randomNoteBtn: $('#randomNoteBtn'),
    installBtn: $('#installBtn'),
    editorMain: $('#editorMain'),
    dropZone: $('#dropZone'),
    fileDropOverlay: $('#fileDropOverlay'),
    previewBanner: $('#previewBanner'),
    savePreviewBtn: $('#savePreviewBtn'),
    saveState: $('#saveState'),
    pinBtn: $('#pinBtn'),
    exportBtn: $('#exportBtn'),
    importBtn: $('#importBtn'),
    deleteBtn: $('#deleteBtn'),
    charCount: $('#charCount'),
    lineCount: $('#lineCount'),
    imageStatus: $('#imageStatus'),
    updatedAt: $('#updatedAt'),
    attachments: $('#attachments'),
    imageCountLabel: $('#imageCountLabel'),
    imageGrid: $('#imageGrid'),
    importInput: $('#importInput'),
    deleteModal: $('#deleteModal'),
    cancelDeleteBtn: $('#cancelDeleteBtn'),
    confirmDeleteBtn: $('#confirmDeleteBtn'),
    importModal: $('#importModal'),
    cancelImportBtn: $('#cancelImportBtn'),
    confirmImportBtn: $('#confirmImportBtn'),
    collectionModal: $('#collectionModal'),
    collectionDialogTitle: $('#collectionDialogTitle'),
    collectionNameInput: $('#collectionNameInput'),
    collectionNameError: $('#collectionNameError'),
    cancelCollectionBtn: $('#cancelCollectionBtn'),
    saveCollectionBtn: $('#saveCollectionBtn'),
    collectionDeleteModal: $('#collectionDeleteModal'),
    collectionDeleteMessage: $('#collectionDeleteMessage'),
    cancelCollectionDeleteBtn: $('#cancelCollectionDeleteBtn'),
    confirmCollectionDeleteBtn: $('#confirmCollectionDeleteBtn'),
    toast: $('#toast'),
    viewer: $('#viewer'),
    viewerImg: $('#viewerImg')
  };

  let db = null;
  let notes = [];
  const filePreviews = new Map();
  const savingPreviews = new Set();
  let libraryMutationInProgress = false;
  let collections = [];
  let activeId = null;
  let lastPersistentId = null;
  let activeCollectionId = 'all';
  let tabs = [];
  let tabViews = Object.create(null);
  let saveChain = Promise.resolve(true);
  const failedNoteSaves = new Set();
  const noteSaveVersions = new Map();
  let navigationChain = Promise.resolve();
  let editRevision = 0;
  let creatingNote = false;
  let draggingCollection = false;
  const WORKSPACE_KEY = 'portable-notes-workspace-v1';
  let editingCollectionId = null;
  let pendingCollectionDeleteId = null;
  let filter = 'all';
  let saveTimer = null;
  let pendingImport = null;
  let draggingDepth = 0;
  const MAX_PREVIEW_BYTES = 64 * 1024 * 1024;
  let viewMode = 'live';
  let deferredInstallPrompt = null;
  let previewTimer = null;
  let textEditState = null;
  let textComposing = false;
  let editorActionsInvoker = null;
  let tableInsertion = null;
  let htmlLibrary = null;
  const liveEditor = new window.PortableNotesLiveEditor.LiveEditor(el.liveEditorView, {
    onChange(id, content) {
      const note = getActive();
      if (!note || note.id !== id || note.isFilePreview) return;
      note.content = content;
      editRevision++;
      updateStats();
      persistActive();
    },
    onMessage: toast,
    onPasteImages(id, files) { if (getActive()?.id === id) addImageFiles(files); }
  });

  function resetTextEditState(note) {
    textEditState = note ? { id: note.id, display: displayText(note.content || ''), hint: null, undo: [], redo: [], conflict: false } : null;
  }

  function rememberTextState(stack, raw, display) {
    // Bound retained snapshots; when an older mixed-ending undo cannot be
    // reconstructed safely, keep the draft rather than silently rewrite it.
    if (raw.length > 2_000_000) return;
    stack.push({ raw, display });
    let size = stack.reduce((sum, item) => sum + item.raw.length, 0);
    while (stack.length > 40 || size > 2_000_000) size -= stack.shift().raw.length;
  }

  function restoreTextHistory(state, note, after, type) {
    const from = type === 'historyUndo' ? state.undo : state.redo;
    const to = type === 'historyUndo' ? state.redo : state.undo;
    const index = from.findLastIndex(item => item.display === after);
    if (index < 0) return null;
    const restored = from[index].raw;
    rememberTextState(to, note.content || '', state.display);
    from.splice(index);
    return restored;
  }

  function uid() {
    return (crypto.randomUUID?.() || ('note-' + Date.now() + '-' + Math.random().toString(36).slice(2)));
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  // 新建笔记默认命名：YYYY-MM-DD HH:mm
  function defaultNoteTitle(date = new Date()) {
    return `${date.getFullYear()}-${pad2(date.getMonth()+1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function formatDate(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function shortDate(ts) {
    const d = new Date(ts);
    return `${pad2(d.getMonth()+1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function escapeHtml(s='') {
    return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt');
          store.createIndex('pinned', 'pinned');
        }
        if (!database.objectStoreNames.contains(COLLECTIONS_STORE)) {
          const collectionStore = database.createObjectStore(COLLECTIONS_STORE, { keyPath: 'id' });
          collectionStore.createIndex('name', 'name');
          collectionStore.createIndex('updatedAt', 'updatedAt');
        }
        if (!database.objectStoreNames.contains(HTML_STORE)) database.createObjectStore(HTML_STORE, { keyPath: 'id' });
      };

      req.onblocked = () => toast('数据库升级被其他页面阻塞，请关闭其他旧版 Portable Notes 页面');
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); toast('数据库已更新，请刷新页面'); };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
  }

  function htmlReadAll() {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(HTML_STORE, 'readonly'), request = tx.objectStore(HTML_STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  function htmlWrite(doc, expectedRevision) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(HTML_STORE, 'readwrite');
      const store = tx.objectStore(HTML_STORE), request = store.get(doc.id);
      let conflict = false, next = 0;
      request.onsuccess = () => {
        const current = request.result;
        if ((current?.revision ?? 0) !== expectedRevision || (!current && expectedRevision !== 0)) { conflict = true; tx.abort(); return; }
        next = expectedRevision + 1;
        store.put(normalizeHtmlDocument({ ...doc, revision: next }));
      };
      tx.oncomplete = () => resolve(next); tx.onerror = () => reject(tx.error);
      tx.onabort = () => { const error = new Error(conflict ? 'HTML 文档已在其他页面更改' : 'HTML 保存失败'); if (conflict) error.name = 'HtmlConflictError'; reject(error); };
    });
  }

  function htmlDelete(id, expectedRevision) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(HTML_STORE, 'readwrite'), store = tx.objectStore(HTML_STORE), request = store.get(id);
      request.onsuccess = () => { if (!request.result || request.result.revision !== expectedRevision) { tx.abort(); return; } store.delete(id); };
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('HTML 删除失败'));
    });
  }

  function idbGetAll() {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function idbGetAllCollections() {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(COLLECTIONS_STORE, 'readwrite');
      const store = tx.objectStore(COLLECTIONS_STORE);
      const req = store.getAll();
      let ordered = [];
      req.onsuccess = () => {
        const raw = req.result || [];
        ordered = sortCollections(raw.map(normalizeCollection).filter(collection => collection.id && collection.name));
        ordered.forEach((collection, index) => {
          const original = raw.find(item => item.id === collection.id);
          if (original.sortOrder !== index) store.put({ ...original, sortOrder: index });
          collection.sortOrder = index;
        });
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve(ordered);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Collection migration aborted'));
    });
  }

  function idbPutCollection(collection) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(COLLECTIONS_STORE, 'readwrite');
      tx.objectStore(COLLECTIONS_STORE).put(collection);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  function idbDeleteCollectionAndUnassignNotes(collectionId) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE, COLLECTIONS_STORE], 'readwrite');
      const noteStore = tx.objectStore(STORE);
      const now = Date.now();
      const cursorRequest = noteStore.openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        if (cursor.value?.collectionId === collectionId) {
          cursor.update({ ...cursor.value, collectionId: null, updatedAt: now });
        }
        cursor.continue();
      };
      tx.objectStore(COLLECTIONS_STORE).delete(collectionId);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  function idbPut(note) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(note);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  function idbDelete(id) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function getActive() {
    return notes.find(n => n.id === activeId) || filePreviews.get(activeId) || null;
  }

  function sortNotes(list) {
    return [...list].sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  function filteredNotes(list = notes) {
    const q = el.searchInput.value.trim().toLowerCase();

    return sortNotes(list).filter(note => {
      if (filter === 'pinned' && !note.pinned) return false;
      if (filter === 'images' && !/!\[[^\]]*\]\(/.test(note.content || '')) return false;

      if (!q) return true;

      const title = (note.title || '').toLowerCase();
      const content = (note.content || '').toLowerCase();
      return title.includes(q) || content.includes(q);
    });
  }

  function renderNoteItem(note) {
    // Only two lines are shown. Keeping the entire document in every list
    // item's DOM makes long notes expensive to lay out; search still uses the
    // untruncated note.content in filteredNotes().
    const summary = (note.content || '').slice(0, 1024).replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*/gi, '[图片数据]').replace(/\s+/g, ' ').trim();
    const preview = summary.slice(0, 512).replace(/[\uD800-\uDBFF]$/, '') || 'empty note';
    const collectionName = note.collectionId ? collections.find(item => item.id === note.collectionId)?.name : 'UNCATEGORIZED';
    return `
      <div class="note-item ${note.id === activeId ? 'active' : ''}" data-id="${escapeHtml(note.id)}" draggable="true">
        <div class="note-title-row">
          ${note.pinned ? '<span class="pin-dot" title="置顶"></span>' : ''}
          <div class="note-title">${escapeHtml(note.title || 'Untitled')}</div>
        </div>
        <div class="note-preview">${escapeHtml(preview)}</div>
        <div class="note-meta">
          <span>${shortDate(note.updatedAt || note.createdAt)}</span>
          <span>${note.format.toUpperCase()}</span>
          ${activeCollectionId === 'all' && collectionName ? `<span>${escapeHtml(collectionName)}</span>` : ''}
          ${/!\[[^\]]*\]\(/.test(note.content || '') ? '<span>IMG</span>' : ''}
        </div>
      </div>`;
  }

  async function reorderCollection(sourceId, targetId, after = false, restoreFocus = false) {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const ordered = sortCollections(collections);
    const source = ordered.find(item => item.id === sourceId);
    const target = ordered.find(item => item.id === targetId);
    if (!source || !target) return;
    const next = ordered.filter(item => item.id !== sourceId);
    next.splice(next.findIndex(item => item.id === targetId) + (after ? 1 : 0), 0, source);
    try {
      const tx = db.transaction(COLLECTIONS_STORE, 'readwrite');
      const store = tx.objectStore(COLLECTIONS_STORE);
      const existing = await new Promise((resolve, reject) => {
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const validExisting = existing.map(normalizeCollection).filter(item => item.id && item.name);
      if (validExisting.length !== next.length || next.some(item => !validExisting.some(value => value.id === item.id))) {
        tx.abort();
        toast('集合已变化，请刷新后重试');
        return;
      }
      const storedOrder = sortCollections(validExisting).map(item => item.id);
      if (storedOrder.some((id, index) => id !== ordered[index].id)) {
        tx.abort();
        toast('集合顺序已变化，请刷新后重试');
        return;
      }
      next.forEach((item, index) => store.put({ ...existing.find(value => value.id === item.id), sortOrder: index }));
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
      });
      next.forEach((item, index) => { item.sortOrder = index; });
      renderList();
      if (restoreFocus) [...el.collectionList.querySelectorAll('.collection-row')].find(row => row.dataset.collectionId === sourceId)?.querySelector('.drag-handle')?.focus();
      const selection = el.moveCollectionSelect.value;
      el.moveCollectionSelect.innerHTML = ['<option value="">UNCATEGORIZED</option>', ...sortCollections(collections).map(collection => `<option value="${escapeHtml(collection.id)}">${escapeHtml(collection.name)}</option>`)].join('');
      el.moveCollectionSelect.value = selection;
    } catch (error) { console.error(error); toast('排序保存失败'); renderList(); }
  }

  function renderList() {
    const all = filteredNotes();
    const visible = activeCollectionId === 'all' ? all : all.filter(note => (note.collectionId || '') === activeCollectionId);
    const ordered = sortCollections(collections);
    const row = (id, name, count, virtual = false) => `
      <div class="collection-row ${id === activeCollectionId ? 'active' : ''} ${id === '' ? 'uncategorized-row' : ''} ${id === 'all' ? 'all-notes-row' : ''}" data-collection-id="${escapeHtml(id)}">
        ${virtual ? '' : `<button class="drag-handle" draggable="true" aria-label="拖动排序 ${escapeHtml(name)}，也可使用上下方向键" title="拖动排序">⋮⋮</button>`}
        <button class="collection-toggle" type="button" aria-pressed="${id === activeCollectionId}"><span class="collection-name">${escapeHtml(name)}</span><span class="collection-count">${count}</span></button>
        ${virtual ? '' : `<button class="collection-action collection-rename" type="button" aria-label="重命名 ${escapeHtml(name)}">✎</button><button class="collection-action collection-delete" type="button" aria-label="删除 ${escapeHtml(name)}">×</button>`}
      </div>`;
    el.collectionList.innerHTML = [row('all', 'ALL NOTES', notes.length, true),
      ...ordered.map(item => row(item.id, item.name, notes.filter(note => note.collectionId === item.id).length)),
      row('', 'UNCATEGORIZED', notes.filter(note => !note.collectionId).length, true)].join('');
    el.documentListTitle.textContent = activeCollectionId === 'all' ? 'ALL NOTES' : (collections.find(item => item.id === activeCollectionId)?.name || 'UNCATEGORIZED');
    el.documentListCount.textContent = `NOTES / ${visible.length}`;
    el.noteCount.textContent = `${notes.length} NOTE${notes.length === 1 ? '' : 'S'}`;
    el.noteList.innerHTML = visible.length ? visible.map(renderNoteItem).join('') : '<div class="collection-empty">没有匹配的文档</div>';
    el.noteList.querySelectorAll('.note-item').forEach(item => {
      item.addEventListener('click', async () => { if (await selectNote(item.dataset.id)) closeSidebar(); });
      item.addEventListener('dragstart', event => { event.dataTransfer.setData('application/x-portable-note', item.dataset.id); event.dataTransfer.effectAllowed = 'move'; });
    });
    el.collectionList.querySelectorAll('.collection-row').forEach(row => {
      const id = row.dataset.collectionId;
      row.querySelector('.collection-toggle').addEventListener('click', () => { activeCollectionId = id; el.sidebar.dataset.pane = 'notes'; renderList(); });
      row.querySelector('.collection-rename')?.addEventListener('click', () => openCollectionDialog(id));
      row.querySelector('.collection-delete')?.addEventListener('click', () => openCollectionDelete(id));
      const handle = row.querySelector('.drag-handle');
      let nativeDragStarted = false;
      handle?.addEventListener('dragstart', event => { nativeDragStarted = true; draggingCollection = true; event.dataTransfer.setData('application/x-portable-collection', id); event.dataTransfer.effectAllowed = 'move'; });
      handle?.addEventListener('dragend', () => { nativeDragStarted = false; draggingCollection = false; renderList(); });
      handle?.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const index = ordered.findIndex(item => item.id === id);
        const target = ordered[index + (event.key === 'ArrowUp' ? -1 : 1)];
        if (target) reorderCollection(id, target.id, event.key === 'ArrowDown', true);
      });
      handle?.addEventListener('pointerdown', event => {
        draggingCollection = true;
        if (event.pointerType !== 'touch') {
          document.addEventListener('pointerup', () => {
            if (!nativeDragStarted && draggingCollection) { draggingCollection = false; renderList(); }
          }, { once: true });
          return;
        }
        handle.setPointerCapture(event.pointerId);
        const move = point => {
          el.collectionList.querySelectorAll('.sort-before, .sort-after').forEach(item => item.classList.remove('sort-before', 'sort-after'));
          const target = document.elementFromPoint(point.clientX, point.clientY)?.closest('.collection-row');
          if (target?.dataset.collectionId && target.dataset.collectionId !== 'all') {
            const rect = target.getBoundingClientRect();
            target.classList.add(point.clientY > rect.top + rect.height / 2 ? 'sort-after' : 'sort-before');
          }
          const list = el.collectionList.getBoundingClientRect();
          if (point.clientY < list.top + 28) el.collectionList.scrollTop -= 12;
          else if (point.clientY > list.bottom - 28) el.collectionList.scrollTop += 12;
        };
        const finish = end => {
          handle.removeEventListener('pointerup', finish);
          handle.removeEventListener('pointercancel', cancel);
          handle.removeEventListener('pointermove', move);
          draggingCollection = false;
          const target = document.elementFromPoint(end.clientX, end.clientY)?.closest('.collection-row');
          if (target?.dataset.collectionId && target.dataset.collectionId !== 'all') {
            const rect = target.getBoundingClientRect();
            reorderCollection(id, target.dataset.collectionId, end.clientY > rect.top + rect.height / 2);
          }
          renderList();
        };
        const cancel = () => { draggingCollection = false; renderList(); };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', finish);
        handle.addEventListener('pointercancel', cancel);
      });
      row.addEventListener('dragover', event => {
        const types = [...event.dataTransfer.types];
        if ((types.includes('application/x-portable-note') && id !== 'all') || (types.includes('application/x-portable-collection') && id && id !== 'all')) {
          event.preventDefault();
          row.classList.remove('drag-over', 'sort-before', 'sort-after');
          row.classList.add(types.includes('application/x-portable-note') ? 'drag-over' : (event.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2 ? 'sort-after' : 'sort-before'));
        }
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over', 'sort-before', 'sort-after'));
      row.addEventListener('drop', event => {
        event.preventDefault(); row.classList.remove('drag-over', 'sort-before', 'sort-after');
        const noteId = event.dataTransfer.getData('application/x-portable-note');
        const collectionId = event.dataTransfer.getData('application/x-portable-collection');
        if (noteId && id !== 'all') moveNoteToCollection(noteId, id || null);
        else if (collectionId && id && id !== 'all') reorderCollection(collectionId, id, event.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2);
      });
    });
    renderTabs();
  }

  function renderPreview() {
    const note = getActive();
    if (!note || note.format !== 'md') {
      el.markdownPreview.textContent = '';
      return;
    }
    try {
      el.markdownPreview.innerHTML = renderMarkdown(note.content || '');
      el.markdownPreview.querySelectorAll('a[href]').forEach(link => {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      });
    } catch (error) {
      console.error(error);
      el.markdownPreview.textContent = 'Markdown 预览失败';
    }
  }

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 140);
  }

  function setViewMode(mode, { record = true } = {}) {
    const note = getActive();
    if (record && (textComposing || liveEditor.isComposing())) { toast('请先完成输入法选字'); return; }
    if (textEditState?.conflict && mode !== 'edit') { toast('请先撤销无法安全保存的输入'); return; }
    closeEditorActions();
    const canLive = note?.format === 'md' && !note.isFilePreview;
    viewMode = mode === 'preview' && note?.format === 'md' ? 'preview'
      : mode === 'live' && canLive ? 'live' : 'edit';
    const previewing = viewMode === 'preview', live = viewMode === 'live';
    if (live) liveEditor.open(note);
    if (!live && note && !textEditState?.conflict && !textComposing) {
      el.editorText.value = note.content || '';
      resetTextEditState(note);
    }
    el.editorText.classList.toggle('hidden', previewing || live);
    el.liveEditor.classList.toggle('hidden', !live);
    el.editorActionsBtn.hidden = !canLive || previewing;
    el.markdownPreview.classList.toggle('hidden', !previewing);
    el.liveModeBtn.classList.toggle('active', live);
    el.editModeBtn.classList.toggle('active', viewMode === 'edit');
    el.previewModeBtn.classList.toggle('active', previewing);
    if (previewing) renderPreview();
    if (live) liveEditor.refresh();
    if (record && activeId) { captureTabView(); saveWorkspace(); }
  }

  function renderEditor() {
    const note = getActive();
    const isFilePreview = Boolean(note?.isFilePreview);
    el.previewBanner.hidden = !isFilePreview;
    el.savePreviewBtn.disabled = savingPreviews.has(activeId);
    el.editModeBtn.textContent = isFilePreview ? '原文' : '源码';
    el.previewModeBtn.textContent = isFilePreview ? '预览' : '阅读';
    el.liveModeBtn.disabled = !note || note.format !== 'md' || isFilePreview;
    el.editorText.readOnly = isFilePreview;

    if (!note) {
      resetTextEditState(null);
      el.titleInput.value = '';
      el.editorText.value = '';
      el.editorText.placeholder = '选择或新建文档';
      el.markdownPreview.textContent = '';
      el.titleInput.disabled = true;
      el.editorText.disabled = true;
      el.previewModeBtn.disabled = true;
      el.moveCollectionSelect.disabled = true;
      [el.pinBtn, el.deleteBtn, el.saveFileBtn, el.copyTextBtn].forEach(button => { button.disabled = true; });
      el.moveCollectionSelect.innerHTML = '<option value="">UNCATEGORIZED</option>';
      el.formatBadge.textContent = '—';
      el.attachments.classList.add('hidden');
      setViewMode('edit', { record: false });
      updateStats();
      return;
    }

    el.titleInput.disabled = isFilePreview;
    el.editorText.disabled = false;
    [el.pinBtn, el.deleteBtn, el.saveFileBtn].forEach(button => { button.disabled = isFilePreview; });
    el.copyTextBtn.disabled = false;
    el.previewModeBtn.disabled = note.format !== 'md';
    el.moveCollectionSelect.disabled = isFilePreview;
    el.moveCollectionSelect.innerHTML = isFilePreview ? '<option value="">未保存</option>' : [
      '<option value="">UNCATEGORIZED</option>',
      ...sortCollections(collections).map(collection => `<option value="${escapeHtml(collection.id)}">${escapeHtml(collection.name)}</option>`)
    ].join('');
    el.moveCollectionSelect.value = note.collectionId || '';
    el.formatBadge.textContent = note.format.toUpperCase();
    el.editorText.placeholder = note.format === 'txt'
      ? 'Start typing plain text...'
      : 'Start typing Markdown...\n\nInline math: $E=mc^2$\nBlock math: $$...$$';

    // 切换笔记时才赋值；输入时不重新 render，避免滚动位置被重置。
    el.titleInput.value = note.title || '';
    // Collection metadata refreshes can rerender the same note. Never replace
    // an uncommitted draft after an ambiguous textarea input.
    if (!(textEditState?.id === note.id && (textEditState.conflict || textComposing))) {
      el.editorText.value = note.content || '';
      resetTextEditState(note);
    }

    if (note.format === 'md' && !isFilePreview) liveEditor.open(note);
    if (note.format !== 'md') viewMode = 'edit';
    setViewMode(viewMode, { record: false });
    renderImages();
    updateStats();
    updatePinState();
  }

  function renderImages() {
    el.attachments.classList.add('hidden');
  }

  function updateStats() {
    const note = getActive();
    const text = note?.content || '';
    const lines = text ? text.split('\n').length : 1;
    const imageCount = (text.match(/!\[[^\]]*\]\(data:image\//g) || []).length;

    el.charCount.textContent = `${text.length} CHARS`;
    el.lineCount.textContent = `${lines} LINES`;
    el.imageStatus.textContent = `${imageCount} IMAGE${imageCount === 1 ? '' : 'S'}`;
    el.updatedAt.textContent = note ? `UPDATED ${formatDate(note.updatedAt)}` : '—';
  }

  function updatePinState() {
    const note = getActive();
    el.pinBtn.style.background = note?.pinned ? '#111' : '';
    el.pinBtn.style.color = note?.pinned ? '#fff' : '';
    el.pinBtn.title = note?.pinned ? '取消置顶' : '置顶';
  }

  function setSaveState(text, cls='') {
    el.saveState.textContent = text;
    el.saveState.className = `save-state ${cls}`.trim();
  }

  function saveWorkspace() {
    const persistentTabs = tabs.filter(tab => !filePreviews.has(tab.id));
    const ids = new Set(persistentTabs.map(tab => tab.id));
    if (!ids.has(lastPersistentId)) lastPersistentId = persistentTabs[0]?.id || null;
    const persistentActiveId = ids.has(activeId) ? activeId : lastPersistentId;
    const views = Object.fromEntries(Object.entries(tabViews).filter(([id]) => ids.has(id)));
    try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ tabs: persistentTabs, activeId: persistentActiveId, views })); }
    catch (error) { console.error(error); toast('标签状态保存失败'); }
  }

  function captureTabView() {
    if (!activeId) return;
    tabViews[activeId] = { mode: viewMode === 'edit' ? 'source' : viewMode, scroll: el.editorText.scrollTop, previewScroll: el.markdownPreview.scrollTop,
      start: el.editorText.selectionStart, end: el.editorText.selectionEnd };
  }

  function restoreTabView(id) {
    const state = tabViews[id] || {};
    viewMode = state.mode === 'preview' ? 'preview' : state.mode === 'source' ? 'edit' : 'live';
    renderEditor();
    el.editorText.scrollTop = Number(state.scroll) || 0;
    el.markdownPreview.scrollTop = Number(state.previewScroll) || 0;
    if (Number.isInteger(state.start) && Number.isInteger(state.end)) el.editorText.setSelectionRange(state.start, state.end);
  }

  function openTab(id) {
    if (!tabs.some(tab => tab.id === id)) tabs.push({ id, pinned: false });
    activeId = id;
    if (!filePreviews.has(id)) lastPersistentId = id;
    saveWorkspace();
  }

  function closeTabMenu() { document.querySelector('.tab-menu-popover')?.remove(); }

  function positionMenu(menu, x, y) {
    menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
  }

  function renderTabs() {
    const colors = { red: '#d05b5b', orange: '#d8894b', yellow: '#bb9a2f', green: '#57996a', blue: '#5687c5', purple: '#9670ba' };
    el.tabsList.innerHTML = tabs.map(tab => {
      const note = notes.find(item => item.id === tab.id) || filePreviews.get(tab.id);
      if (!note) return '';
      return `<div class="workspace-tab ${note.isFilePreview ? 'preview-tab' : ''} ${tab.id === activeId ? 'active' : ''} ${failedNoteSaves.has(tab.id) ? 'save-error' : ''}" data-tab-id="${escapeHtml(tab.id)}" draggable="true" style="--tab-color:${colors[note.tabColor] || (tab.id === activeId ? '#333' : 'transparent')}" role="tab" aria-selected="${tab.id === activeId}">
        <button class="tab-select" type="button" title="${escapeHtml(note.title || 'Untitled')}${failedNoteSaves.has(tab.id) ? ' - 保存失败，请重试' : ''}">${tab.pinned ? '📌 ' : ''}${failedNoteSaves.has(tab.id) ? '● ' : ''}${note.isFilePreview ? '预览 · ' : ''}${escapeHtml(note.title || 'Untitled')}</button>
        <button class="tab-menu" type="button" aria-label="标签操作 ${escapeHtml(note.title || 'Untitled')}" title="标签操作">⋯</button>
        ${tab.pinned ? '' : `<button class="tab-close" type="button" aria-label="关闭 ${escapeHtml(note.title || 'Untitled')}">×</button>`}</div>`;
    }).join('');
    el.tabsList.querySelectorAll('.workspace-tab').forEach(item => {
      const id = item.dataset.tabId;
      item.querySelector('.tab-select').addEventListener('click', () => selectNote(id));
      item.querySelector('.tab-close')?.addEventListener('click', () => closeTab(id));
      item.addEventListener('dragstart', event => { draggingCollection = true; event.dataTransfer.setData('application/x-portable-tab', id); event.dataTransfer.effectAllowed = 'move'; });
      item.addEventListener('dragend', () => { draggingCollection = false; renderList(); });
      item.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('application/x-portable-tab')) event.preventDefault(); });
      item.addEventListener('drop', event => {
        const sourceId = event.dataTransfer.getData('application/x-portable-tab');
        const source = tabs.find(tab => tab.id === sourceId);
        const target = tabs.find(tab => tab.id === id);
        if (!source || !target || source === target || source.pinned !== target.pinned) return;
        event.preventDefault();
        const next = tabs.filter(tab => tab.id !== sourceId);
        next.splice(next.findIndex(tab => tab.id === id) + (event.clientX > item.getBoundingClientRect().left + item.offsetWidth / 2 ? 1 : 0), 0, source);
        tabs = next; draggingCollection = false; saveWorkspace(); renderTabs();
      });
      const menu = item.querySelector('.tab-menu');
      menu?.addEventListener('click', event => { event.stopPropagation(); showTabMenu(id, menu, colors); });
      item.addEventListener('contextmenu', event => { event.preventDefault(); showTabMenu(id, menu, colors, event); });
    });
  }

  async function closeTab(id) {
    if (savingPreviews.has(id)) { toast('请等待预览保存完成'); return; }
    if (activeId === id && !await flushActive()) return;
    captureTabView();
    const index = tabs.findIndex(tab => tab.id === id);
    if (index < 0) return;
    tabs.splice(index, 1); delete tabViews[id]; filePreviews.delete(id); liveEditor.close(id);
    if (activeId === id) activeId = tabs[Math.min(index, tabs.length - 1)]?.id || null;
    closeTabMenu(); saveWorkspace(); renderList(); restoreTabView(activeId);
  }

  async function closeUnpinnedTabs(keepId = null) {
    const targets = tabs.filter(tab => !tab.pinned && tab.id !== keepId);
    if (!targets.length) return;
    const startingId = activeId, revision = editRevision;
    if (targets.some(tab => savingPreviews.has(tab.id))) { toast('请等待预览保存完成'); return; }
    if (!await flushActive()) return;
    await saveChain;
    if (targets.some(tab => failedNoteSaves.has(tab.id))) { toast('部分标签保存失败，请先重试'); return; }
    if (activeId !== startingId || editRevision !== revision || targets.some(tab => savingPreviews.has(tab.id) || tab.pinned || !tabs.includes(tab))) { toast('标签状态已变化，请重试'); return; }
    captureTabView();
    const closed = new Set(targets.map(tab => tab.id));
    const oldIndex = tabs.findIndex(tab => tab.id === activeId);
    for (const tab of targets) { delete tabViews[tab.id]; filePreviews.delete(tab.id); liveEditor.close(tab.id); }
    tabs = tabs.filter(tab => !closed.has(tab.id));
    if (keepId && tabs.some(tab => tab.id === keepId)) activeId = keepId;
    else if (closed.has(activeId)) activeId = tabs[Math.min(Math.max(oldIndex, 0), tabs.length - 1)]?.id || null;
    closeTabMenu(); saveWorkspace(); renderList(); restoreTabView(activeId);
  }

  function showTabMenu(id, button, colors, pointer = null) {
    closeTabMenu();
    const tab = tabs.find(item => item.id === id);
    if (!tab) return;
    const menu = document.createElement('div');
    menu.className = 'tab-menu-popover';
    const preview = filePreviews.has(id);
    menu.innerHTML = `${preview ? '' : `<button type="button" data-action="pin">${tab.pinned ? '取消固定标签' : '固定标签'}</button>`}<button type="button" data-action="close">关闭标签</button><button type="button" data-action="close-others" ${tabs.some(item => !item.pinned && item.id !== id) ? '' : 'disabled'}>关闭其他未固定标签</button><button type="button" data-action="close-all" ${tabs.some(item => !item.pinned) ? '' : 'disabled'}>关闭全部未固定标签</button>${preview ? '' : `<div class="tab-colors" aria-label="标签颜色"><button type="button" data-color="" aria-label="默认颜色" title="默认颜色"></button>${Object.entries(colors).map(([name, color]) => `<button type="button" data-color="${name}" style="--swatch:${color}" aria-label="${name}" title="${name}"></button>`).join('')}</div>`}`;
    document.body.appendChild(menu);
    const rect = button.getBoundingClientRect();
    positionMenu(menu, pointer?.clientX ?? rect.left, pointer?.clientY ?? rect.bottom + 4);
    const pinAction = menu.querySelector('[data-action="pin"]');
    if (pinAction) pinAction.onclick = () => {
      tab.pinned = !tab.pinned;
      tabs = [...tabs.filter(item => item.pinned), ...tabs.filter(item => !item.pinned)];
      saveWorkspace(); renderTabs(); closeTabMenu();
    };
    menu.querySelector('[data-action="close"]').onclick = () => closeTab(id);
    menu.querySelector('[data-action="close-others"]').onclick = () => closeUnpinnedTabs(id);
    menu.querySelector('[data-action="close-all"]').onclick = () => closeUnpinnedTabs();
    menu.querySelectorAll('[data-color]').forEach(swatch => swatch.onclick = async () => {
      const note = notes.find(item => item.id === id);
      if (!note) return;
      if (activeId === id && !await flushActive()) return;
      const oldColor = note.tabColor;
      note.tabColor = swatch.dataset.color || null;
      if (!await queueNoteSave(note)) {
        note.tabColor = oldColor;
        await queueNoteSave(note);
        toast('颜色保存失败');
        return;
      }
      renderTabs(); closeTabMenu();
    });
    menu.querySelector('button').focus();
  }

  function queueNoteSave(note) {
    const version = (noteSaveVersions.get(note.id) || 0) + 1;
    noteSaveVersions.set(note.id, version);
    const snapshot = structuredClone(note);
    snapshot.updatedAt = Date.now();
    note.updatedAt = snapshot.updatedAt;
    if (activeId === note.id) setSaveState('SAVING', 'saving');
    saveChain = saveChain.then(async () => {
      // An import or deletion may have replaced this object while the save was queued.
      if (!notes.includes(note)) return true;
      try {
        await idbPut(snapshot);
        failedNoteSaves.delete(note.id);
        if (activeId === note.id && noteSaveVersions.get(note.id) === version && !saveTimer && !textEditState?.conflict) { setSaveState('SAVED'); updateStats(); }
        if (!draggingCollection) renderList();
        return true;
      } catch (error) {
        console.error(error);
        failedNoteSaves.add(note.id);
        if (activeId === note.id) setSaveState('SAVE ERROR', 'error');
        if (!draggingCollection) renderTabs();
        toast(`“${note.title || '未命名'}”保存失败，请重试`);
        return false;
      }
    });
    return saveChain;
  }

  async function persistActive({ immediate = false } = {}) {
    const note = getActive();
    if (!note || note.isFilePreview) return true;
    if (textEditState?.id === note.id && textEditState.conflict) return false;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (immediate) return queueNoteSave(note);
    setSaveState('EDITING', 'saving');
    saveTimer = setTimeout(() => { saveTimer = null; queueNoteSave(note); }, SAVE_DELAY);
    return true;
  }

  async function flushActive() {
    const note = getActive();
    if (!note || note.isFilePreview) return true;
    if (textComposing || liveEditor.isComposing()) { toast('请先完成输入法选字'); return false; }
    if (textEditState?.id === note.id && textEditState.conflict) {
      toast('无法安全保存当前输入，请撤销该次修改后重试');
      return false;
    }
    while (true) {
      const revision = editRevision;
      const currentSave = saveTimer ? persistActive({ immediate: true }) : saveChain;
      await currentSave;
      if (failedNoteSaves.has(note.id)) return false;
      if (revision === editRevision && !saveTimer && currentSave === saveChain) return true;
    }
  }

  async function createNote({ format = 'md', collectionId = activeCollectionId !== 'all' ? activeCollectionId || null : null } = {}) {
    if (creatingNote) return;
    creatingNote = true;
    el.titleInput.disabled = true;
    el.editorText.disabled = true;
    try {
      if (!await flushActive()) return;
      const now = Date.now();
      const note = createEmptyNote({ id: uid(), now, title: defaultNoteTitle(new Date(now)), format, collectionId });
      await idbPut(note); // 新建瞬间入库，即便不输入也不会丢
      captureTabView();
      notes.push(note);
      openTab(note.id);
      viewMode = format === 'md' ? 'live' : 'edit';
      renderList();
      renderEditor();
      setSaveState('SAVED');
      if (viewMode === 'live') liveEditor.focus(); else el.editorText.focus();
      toast('NEW NOTE CREATED');
    } catch (err) {
      console.error(err);
      toast('新建失败');
    } finally {
      creatingNote = false;
      el.titleInput.disabled = !getActive() || Boolean(getActive()?.isFilePreview);
      el.editorText.disabled = !getActive();
    }
  }

  function selectNote(id) {
    const operation = navigationChain.then(() => selectNoteNow(id));
    navigationChain = operation.catch(error => { console.error(error); return false; });
    return operation;
  }

  async function selectNoteNow(id) {
    const target = notes.find(note => note.id === id) || filePreviews.get(id);
    if (!target) return false;
    if (id === activeId) return true;
    if (!await flushActive()) return false;
    captureTabView();
    openTab(id);
    renderList();
    restoreTabView(id);
    setSaveState(target.isFilePreview ? 'PREVIEW' : (failedNoteSaves.has(id) ? 'SAVE ERROR' : 'READY'), failedNoteSaves.has(id) ? 'error' : '');
    return true;
  }

  async function roamRandomNote() {
    const candidates = notes.filter(note => note.id !== activeId);
    if (!candidates.length) {
      toast('ONLY ONE NOTE');
      return;
    }
    const target = candidates[Math.floor(Math.random() * candidates.length)];
    if (!await selectNote(target.id)) return;
    activeCollectionId = target.collectionId || '';
    el.searchInput.value = '';
    filter = 'all';
    $$('.filter-btn').forEach(button => button.classList.toggle('active', button.dataset.filter === 'all'));
    renderList();
    toast('RANDOM NOTE');
  }

  async function togglePin() {
    const note = getActive();
    if (!note) return;
    note.pinned = !note.pinned;
    updatePinState();
    if (await persistActive({ immediate: true })) toast(note.pinned ? 'PINNED' : 'UNPINNED');
  }

  async function removeImage(imageId) {
    const note = getActive();
    if (!note) return;
    note.images = (note.images || []).filter(img => img.id !== imageId);
    renderImages();
    updateStats();
    await persistActive({ immediate: true });
  }

  function fileToDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  function insertAtSelection(text) {
    if (viewMode === 'live') { liveEditor.insertText(text); return true; }
    el.editorText.focus();
    // execCommand preserves native undo but may omit beforeinput.
    const hint = { start: el.editorText.selectionStart, end: el.editorText.selectionEnd, inputType: 'insertText' };
    if (textEditState) textEditState.hint = hint;
    const inserted = document.execCommand('insertText', false, text);
    if (textEditState?.hint === hint) textEditState.hint = null;
    if (!inserted) { toast('无法插入内容，请重试'); return false; }
    return true;
  }

  function closeEditorActions(restoreFocus = false) {
    if (el.editorActionsMenu.hidden) return;
    el.editorActionsMenu.hidden = true;
    el.editorActionsMenu.replaceChildren();
    el.editorActionsBtn.setAttribute('aria-expanded', 'false');
    const invoker = editorActionsInvoker;
    editorActionsInvoker = null;
    if (restoreFocus) invoker?.focus({ preventScroll: true });
  }

  function canEditTable() {
    if (textComposing || liveEditor.isComposing()) { toast('请先完成输入法选字'); return false; }
    if (viewMode === 'edit' && textEditState?.conflict) { toast('请先撤销无法安全保存的输入'); return false; }
    return true;
  }

  function isCurrentEditorContext({ note, mode, revision }) {
    return getActive() === note && viewMode === mode && editRevision === revision;
  }

  function openEditorActions(event) {
    const note = getActive(), mode = viewMode;
    if (!note || note.format !== 'md' || note.isFilePreview || mode === 'preview') return;
    const pointer = event.type === 'contextmenu' ? event : null;
    if (pointer) {
      // Let the browser handle selected text, links and images.
      const selection = window.getSelection();
      if (pointer.defaultPrevented || pointer.target.closest('a, img, button') ||
          (selection && !selection.isCollapsed && el.liveEditorView.contains(selection.anchorNode))) return;
    }
    if (!canEditTable()) return;

    const target = mode === 'live' ? liveEditor.tableActionTarget(pointer?.target) : null;
    const groups = [];
    let from = null;
    if (target) {
      groups.push([
        ['row-before', '上方插入行', target.row === 0], ['row-after', '下方插入行'],
        ['column-before', '左侧插入列'], ['column-after', '右侧插入列']
      ], [
        ['delete-row', '删除此行', target.row === 0 || target.rowCount <= 2],
        ['delete-column', '删除此列', target.columnCount <= 1]
      ], [['left', '列左对齐'], ['center', '列居中'], ['right', '列右对齐']]);
    } else {
      if (pointer && !pointer.target.closest('.cm-content')) return;
      if (mode === 'edit') liveEditor.syncSource(note.content || '', { start: el.editorText.selectionStart, end: el.editorText.selectionEnd });
      const position = mode === 'edit' ? el.editorText.selectionStart
        : pointer ? liveEditor.positionAtPointer(pointer) : liveEditor.selection().head;
      if (position != null) from = liveEditor.tableInsertionPoint(position);
      if (from == null) {
        if (!pointer) toast('请将光标移到普通正文中再新建表格');
        return;
      }
      groups.push([['insert-table', '新建表格…']]);
    }

    event.preventDefault();
    closeTabMenu();
    const menu = el.editorActionsMenu;
    const context = { note, mode, revision: editRevision, from };
    const fromButton = event.currentTarget === el.editorActionsBtn;
    editorActionsInvoker = fromButton ? el.editorActionsBtn : document.activeElement;
    menu.replaceChildren();
    menu.setAttribute('aria-label', target ? '表格操作' : '编辑操作');
    groups.forEach((items, index) => {
      if (index) {
        const separator = document.createElement('div');
        separator.setAttribute('role', 'separator');
        menu.append(separator);
      }
      for (const [action, label, disabled] of items) {
        const item = document.createElement('button');
        const alignment = ['left', 'center', 'right'].includes(action);
        item.type = 'button';
        item.tabIndex = -1;
        item.textContent = label;
        item.disabled = Boolean(disabled);
        item.setAttribute('role', alignment ? 'menuitemradio' : 'menuitem');
        if (alignment) item.setAttribute('aria-checked', String(target.alignment === action));
        item.addEventListener('click', () => {
          closeEditorActions(action === 'insert-table');
          if (!isCurrentEditorContext(context)) { toast('编辑状态已变化，请重新打开菜单'); return; }
          if (!canEditTable()) return;
          if (target) {
            liveEditor.tableCommand(action, target);
          } else {
            tableInsertion = context;
            el.tableError.textContent = '';
            el.insertTableDialog.showModal();
            el.tableRows.focus();
            el.tableRows.select();
          }
        });
        menu.append(item);
      }
    });
    menu.hidden = false;
    el.editorActionsBtn.setAttribute('aria-expanded', String(fromButton));
    const rect = el.editorActionsBtn.getBoundingClientRect();
    positionMenu(menu, pointer?.clientX ?? rect.right - menu.offsetWidth,
      pointer?.clientY ?? rect.top - menu.offsetHeight - 4);
    menu.querySelector('button:enabled').focus({ preventScroll: true });
  }

  async function addImageFiles(files) {
    const note = getActive();
    if (!note || note.isFilePreview || note.format !== 'md' || !files?.length) { toast('请在 Markdown 笔记中粘贴图片'); return; }
    if (textComposing || liveEditor.isComposing()) { toast('请先完成输入法选字'); return; }
    if (viewMode === 'edit') {
      liveEditor.syncSource(note.content || '', { start: el.editorText.selectionStart, end: el.editorText.selectionEnd });
      liveEditor.setSelection(el.editorText.selectionStart, el.editorText.selectionEnd);
    }
    const context = liveEditor.insertionContext();
    if (['table', 'Table', 'FencedCode', 'CodeBlock'].includes(context)) { toast('请将光标移到表格或代码块外再粘贴图片'); return; }
    const mode = viewMode, revision = editRevision;
    const selection = mode === 'live' ? liveEditor.selection() : { from: el.editorText.selectionStart, to: el.editorText.selectionEnd };
    const from = selection.from, to = selection.to;
    const imageFiles = Array.from(files).filter(file => file.type.startsWith('image/'));
    if (!imageFiles.length) return;
    const data = [];
    try {
      for (const file of imageFiles) {
        if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)) { toast('不支持此图片格式'); return; }
        if (file.size > MAX_IMAGE_BYTES) { toast('单张图片限制 20MB'); return; }
        data.push(await fileToDataURL(file));
      }
    } catch (error) { console.error(error); toast('读取图片失败'); return; }
    const current = mode === 'live' ? liveEditor.selection() : { from: el.editorText.selectionStart, to: el.editorText.selectionEnd };
    if (getActive() !== note || !notes.includes(note) || viewMode !== mode || editRevision !== revision || current.from !== from || current.to !== to) {
      toast('编辑位置已变化，请重新粘贴图片'); return;
    }
    const text = data.map(value => `![图片](${value})`).join('\n\n');
    if ((note.content || '').length - (to - from) + text.length > MAX_NOTE_CONTENT_LENGTH) { toast('图片插入后笔记超过大小限制'); return; }
    if (insertAtSelection(text)) toast('图片已插入正文');
  }

  async function deleteActive() {
    const note = getActive();
    if (!note || note.isFilePreview) return;
    if (!await flushActive()) return;

    const id = note.id;
    try {
      await idbDelete(id);
      failedNoteSaves.delete(id);
      noteSaveVersions.delete(id);
      notes = notes.filter(n => n.id !== id);
      const index = tabs.findIndex(tab => tab.id === id);
      tabs = tabs.filter(tab => tab.id !== id);
      delete tabViews[id];
      activeId = tabs[Math.min(Math.max(index, 0), tabs.length - 1)]?.id || null;
      saveWorkspace();
      el.deleteModal.classList.remove('show');
      renderList();
      restoreTabView(activeId);

      toast('NOTE DELETED');
    } catch (err) {
      console.error(err);
      toast('删除失败');
    }
  }

  async function openFilePreview(files) {
    if (files.length !== 1) { toast('请一次拖入一个 TXT 或 Markdown 文件'); return; }
    const file = files[0];
    if (file.size > MAX_PREVIEW_BYTES) { toast('文件过大：预览限制 64 MiB'); return; }
    try {
      const parsed = await parseTextFile(file);
      if (!await flushActive()) return;
      captureTabView();
      const id = `preview-${uid()}`;
      const preview = { id, title: parsed.sourceName, savedTitle: parsed.title, content: parsed.content,
        format: parsed.format, isFilePreview: true, images: [], pinned: false, updatedAt: Date.now() };
      filePreviews.set(id, preview);
      tabViews[id] = { mode: preview.format === 'md' ? 'preview' : 'edit' };
      openTab(id);
      renderList();
      restoreTabView(id);
      setSaveState('PREVIEW');
      closeSidebar();
    } catch (error) {
      if (error?.message !== '仅支持 .txt 和 .md 文件') console.error(error);
      toast(error?.message || '文件读取失败');
    }
  }

  async function saveFilePreview() {
    const preview = getActive();
    if (!preview?.isFilePreview || savingPreviews.has(preview.id)) return;
    if (preview.content.length > MAX_NOTE_CONTENT_LENGTH) { toast('正文过长，无法保存为笔记'); return; }
    if (libraryMutationInProgress) { toast('请等待备份导入或集合删除完成'); return; }
    savingPreviews.add(preview.id);
    el.savePreviewBtn.disabled = true;
    const collectionId = resolveCollectionId(activeCollectionId, collections);
    const note = normalizeNote({ id: uid(), title: preview.savedTitle, content: preview.content,
      format: preview.format, collectionId, createdAt: Date.now(), updatedAt: Date.now() });
    try {
      await idbPut(note);
      notes.push(note);
      const index = tabs.findIndex(tab => tab.id === preview.id);
      if (index >= 0) {
        tabs[index] = { id: note.id, pinned: false };
        if (tabViews[preview.id]) tabViews[note.id] = tabViews[preview.id];
      }
      delete tabViews[preview.id];
      filePreviews.delete(preview.id);
      if (activeId === preview.id) { activeId = note.id; lastPersistentId = note.id; }
      saveWorkspace();
      renderList();
      if (activeId === note.id) { renderEditor(); setSaveState('SAVED'); }
      toast('已保存为笔记');
    } catch (error) {
      console.error(error);
      toast('保存失败，预览仍保留');
    } finally {
      savingPreviews.delete(preview.id);
      el.savePreviewBtn.disabled = savingPreviews.has(activeId);
    }
  }

  async function exportCurrentFile() {
    const note = getActive();
    if (!note) return;
    if (textEditState?.id === note.id && textEditState.conflict) { toast('请先撤销无法安全保存的输入'); return; }
    const format = note.format === 'txt' ? 'txt' : 'md';
    const fileName = getExportName(note, format);
    const mime = format === 'txt' ? 'text/plain' : 'text/markdown';

    if ('showSaveFilePicker' in window) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: fileName,
          types: [{
            description: format === 'md' ? 'Markdown document' : 'Text document',
            accept: { [mime]: [`.${format}`] }
          }]
        });
        const writable = await handle.createWritable();
        await writable.write(note.content || '');
        await writable.close();
        toast(`${format.toUpperCase()} FILE SAVED`);
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
        console.error(error);
        toast('直接保存失败，已改用下载');
      }
    }

    downloadText(note.content || '', fileName, format);
    toast(`${format.toUpperCase()} FILE EXPORTED`);
  }

  async function exportBackup() {
    if (textEditState?.conflict) { toast('请先撤销无法安全保存的输入'); return; }
    if (htmlLibrary && !await htmlLibrary.flush()) { toast('HTML 页面数据尚未确认保存'); return; }
    let htmlDocuments;
    try { htmlDocuments = await htmlReadAll(); } catch (error) { console.error(error); toast('HTML 文档读取失败，未导出备份'); return; }
    const payload = {
      app: 'Portable Notes',
      version: 5,
      exportedAt: new Date().toISOString(),
      collections,
      notes,
      htmlDocuments
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    if (blob.size > MAX_BACKUP_BYTES) { toast('备份超过 100 MiB 导入限制，请先减少数据'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');

    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth()+1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    a.href = url;
    a.download = `portable-notes-backup-${stamp}.json`;

    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    toast('BACKUP EXPORTED');
  }

  async function readImportFile(file) {
    if (file.size > MAX_BACKUP_BYTES) throw new Error('Backup too large');
    const text = await file.text();
    const data = JSON.parse(text);

    if (!data || !Array.isArray(data.notes)) {
      throw new Error('Invalid backup');
    }
    if (data.notes.length > MAX_BACKUP_NOTES || (Array.isArray(data.collections) && data.collections.length > MAX_BACKUP_COLLECTIONS)) {
      throw new Error('Backup contains too many records');
    }

    const importedCollections = [];
    const collectionIds = new Set();
    const collectionNames = new Set();
    const collectionIdMap = new Map();
    for (const input of Array.isArray(data.collections) ? data.collections : []) {
      const sourceId = typeof input?.id === 'string' ? input.id : '';
      if (sourceId && collectionIdMap.has(sourceId)) continue;
      const normalizedName = typeof input?.name === 'string' ? input.name.trim() : '';
      const nameKey = normalizedName.toLocaleLowerCase();
      if (!normalizedName || normalizedName.length > 80) continue;
      const sameName = importedCollections.find(collection => collection.name.toLocaleLowerCase() === nameKey);
      if (sameName) {
        if (sourceId) collectionIdMap.set(sourceId, sameName.id);
        continue;
      }
      const safeId = isSafeCollectionId(sourceId) && !collectionIds.has(sourceId) ? sourceId : uid();
      const collection = normalizeCollection({ ...input, id: safeId, name: normalizedName });
      if (!collection.id || !collection.name || collectionIds.has(collection.id) || collectionNames.has(nameKey)) continue;
      collectionIds.add(collection.id);
      collectionNames.add(nameKey);
      if (sourceId) collectionIdMap.set(sourceId, collection.id);
      importedCollections.push(collection);
    }

    const importedNotes = data.notes.map(note => {
      const title = typeof note.title === 'string' ? note.title : '';
      const content = typeof note.content === 'string' ? note.content : '';
      if (title.length > MAX_NOTE_TITLE_LENGTH || content.length > MAX_NOTE_CONTENT_LENGTH) {
        throw new Error('Backup note is too large');
      }
      const images = Array.isArray(note.images) ? note.images : [];
      if (images.length > MAX_IMAGES_PER_NOTE) throw new Error('Backup has too many images');
      return normalizeNote({
        id: note.id || uid(),
        title: title.trim() ? title : defaultNoteTitle(new Date(note.createdAt || Date.now())),
        content,
        format: note.format,
        tabColor: note.tabColor,
        collectionId: collectionIdMap.get(note.collectionId) || null,
        pinned: !!note.pinned,
        images: images.filter(img => img && typeof img.data === 'string' && img.data.startsWith('data:image/') && img.data.length <= MAX_IMAGE_DATA_URL_LENGTH),
        createdAt: Number(note.createdAt) || Date.now(),
        updatedAt: Number(note.updatedAt) || Date.now()
      });
    });

    if (data.htmlDocuments !== undefined && !Array.isArray(data.htmlDocuments)) throw new Error('Invalid HTML documents');
    if ((data.htmlDocuments || []).length > MAX_BACKUP_NOTES) throw new Error('Backup contains too many HTML documents');
    const htmlDocuments = (data.htmlDocuments || []).map(normalizeHtmlDocument);
    if (new Set(htmlDocuments.map(doc => doc.id)).size !== htmlDocuments.length) throw new Error('Duplicate HTML document IDs');
    return { collections: importedCollections, notes: importedNotes, htmlDocuments };
  }

  async function importBackup(imported) {
    if (savingPreviews.size) { toast('请等待预览保存完成'); return; }
    if (libraryMutationInProgress) { toast('请等待备份导入或集合删除完成'); return; }
    libraryMutationInProgress = true;
    try {
      if (htmlLibrary && !await htmlLibrary.prepareImport()) { toast('HTML 页面数据尚未确认保存'); return; }
      if (!await flushActive()) return;
      const collectionMap = new Map(collections.map(collection => [collection.id, collection]));
      const collectionByName = new Map(collections.map(collection => [collection.name.toLocaleLowerCase(), collection]));
      const importedCollectionRemap = new Map();
      let nextOrder = collections.reduce((max, item) => Math.max(max, item.sortOrder ?? -1), -1) + 1;
      sortCollections(imported.collections).forEach(collection => {
        const sameName = collectionByName.get(collection.name.toLocaleLowerCase());
        if (sameName && sameName.id !== collection.id) {
          importedCollectionRemap.set(collection.id, sameName.id);
          return;
        }
        const existing = collectionMap.get(collection.id);
        const merged = { ...collection, sortOrder: existing?.sortOrder ?? nextOrder++ };
        collectionMap.set(collection.id, merged);
        collectionByName.set(collection.name.toLocaleLowerCase(), merged);
      });
      const mergedCollections = Array.from(collectionMap.values());
      const noteMap = new Map(notes.map(note => [note.id, note]));
      imported.notes.forEach(note => noteMap.set(note.id, {
        ...note,
        collectionId: resolveCollectionId(importedCollectionRemap.get(note.collectionId) || note.collectionId, mergedCollections)
      }));
      const mergedNotes = Array.from(noteMap.values());

      setSaveState('IMPORTING', 'saving');

      const tx = db.transaction([STORE, COLLECTIONS_STORE, HTML_STORE], 'readwrite');
      const noteStore = tx.objectStore(STORE);
      const collectionStore = tx.objectStore(COLLECTIONS_STORE);
      mergedCollections.forEach(collection => collectionStore.put(collection));
      mergedNotes.forEach(note => noteStore.put(note));
      imported.htmlDocuments.forEach(doc => {
        const store = tx.objectStore(HTML_STORE), request = store.get(doc.id);
        request.onsuccess = () => store.put({ ...doc, revision: (request.result?.revision ?? 0) + 1 });
      });

      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Import aborted'));
      });

      collections = mergedCollections;
      notes = mergedNotes;
      if (htmlLibrary) await htmlLibrary.reload();
      imported.notes.forEach(note => { failedNoteSaves.delete(note.id); noteSaveVersions.delete(note.id); });
      if (!activeId && notes.length) openTab(sortNotes(notes)[0].id);
      tabs = tabs.filter(tab => notes.some(note => note.id === tab.id) || filePreviews.has(tab.id));
      saveWorkspace();
      el.importModal.classList.remove('show');
      pendingImport = null;

      renderList();
      renderEditor();
      setSaveState(getActive()?.isFilePreview ? 'PREVIEW' : 'SAVED');
      toast(`${imported.notes.length} NOTES IMPORTED`);
    } catch (err) {
      console.error(err);
      setSaveState('IMPORT ERROR', 'error');
      toast('导入失败');
    } finally {
      libraryMutationInProgress = false;
    }
  }

  function openCollectionDialog(collectionId = null) {
    const collection = collections.find(item => item.id === collectionId) || null;
    editingCollectionId = collection?.id || null;
    el.collectionDialogTitle.textContent = collection ? 'RENAME COLLECTION' : 'NEW COLLECTION';
    el.collectionNameInput.value = collection?.name || '';
    el.collectionNameError.textContent = '';
    el.collectionModal.classList.add('show');
    requestAnimationFrame(() => el.collectionNameInput.focus());
  }

  function closeCollectionDialog() {
    editingCollectionId = null;
    el.collectionModal.classList.remove('show');
    el.collectionNameError.textContent = '';
  }

  async function saveCollection() {
    const name = el.collectionNameInput.value.trim();
    if (!name) {
      el.collectionNameError.textContent = '集合名称不能为空';
      return;
    }
    if (!isCollectionNameAvailable(collections, name, editingCollectionId)) {
      el.collectionNameError.textContent = '集合名称已存在';
      return;
    }

    const existing = collections.find(item => item.id === editingCollectionId);
    const now = Date.now();
    const collection = normalizeCollection({
      id: existing?.id || uid().replace(/^note-/, 'collection-'),
      name,
      sortOrder: existing?.sortOrder ?? collections.reduce((max, item) => Math.max(max, item.sortOrder ?? -1), -1) + 1,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    });

    try {
      await idbPutCollection(collection);
      if (existing) Object.assign(existing, collection);
      else collections.push(collection);
      activeCollectionId = collection.id;
      closeCollectionDialog();
      renderList();
      renderEditor();
      toast(existing ? 'COLLECTION RENAMED' : 'COLLECTION CREATED');
    } catch (error) {
      console.error(error);
      el.collectionNameError.textContent = '集合保存失败';
    }
  }

  async function moveNoteToCollection(noteId, collectionId) {
    const note = notes.find(item => item.id === noteId);
    if (!note) return;
    const targetId = resolveCollectionId(collectionId, collections);
    if (!await flushActive()) return;
    if (!notes.includes(note)) return;
    const previousId = note.collectionId;
    note.collectionId = targetId;
    const saved = await queueNoteSave(note);
    if (!notes.includes(note)) return;
    if (!saved) {
      note.collectionId = previousId;
      // A later edit might already be queued with the provisional collection.
      // Queue a rollback after it, retaining the latest text and attachments.
      await queueNoteSave(note);
      if (getActive() === note) el.moveCollectionSelect.value = previousId || '';
      renderList();
      toast('移动失败');
      return;
    }
    if (activeCollectionId !== 'all') activeCollectionId = targetId || '';
    if (getActive() === note) el.moveCollectionSelect.value = targetId || '';
    renderList();
    toast('NOTE MOVED');
  }

  function openCollectionDelete(collectionId) {
    const collection = collections.find(item => item.id === collectionId);
    if (!collection) return;
    pendingCollectionDeleteId = collection.id;
    const count = notes.filter(note => note.collectionId === collection.id).length;
    el.collectionDeleteMessage.textContent = `删除“${collection.name}”？其中 ${count} 条笔记会移到“未分类”，不会被删除。`;
    el.collectionDeleteModal.classList.add('show');
  }

  function closeCollectionDelete() {
    pendingCollectionDeleteId = null;
    el.collectionDeleteModal.classList.remove('show');
  }

  async function deleteCollection() {
    const collectionId = pendingCollectionDeleteId;
    if (!collectionId) return;
    if (savingPreviews.size) { toast('请等待预览保存完成'); return; }
    if (libraryMutationInProgress) { toast('请等待备份导入或集合删除完成'); return; }
    libraryMutationInProgress = true;
    try {
      if (!await flushActive()) return;
      const affected = notes.filter(note => note.collectionId === collectionId);
      await idbDeleteCollectionAndUnassignNotes(collectionId);
      const now = Date.now();
      affected.forEach(note => { note.collectionId = null; note.updatedAt = now; });
      collections = collections.filter(collection => collection.id !== collectionId);
      if (activeCollectionId === collectionId) activeCollectionId = '';
      closeCollectionDelete();
      renderList();
      renderEditor();
      toast(`COLLECTION DELETED · ${affected.length} NOTES MOVED`);
    } catch (error) {
      console.error(error);
      toast('集合删除失败');
    } finally {
      libraryMutationInProgress = false;
    }
  }

  let toastTimer = null;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 1500);
  }

  async function copyCurrentText() {
    const note = getActive();
    if (!note) return;
    if (textEditState?.id === note.id && textEditState.conflict) { toast('请先撤销无法安全保存的输入'); return; }
    const text = note.content || '';
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const fallback = document.createElement('textarea');
        fallback.value = text;
        fallback.setAttribute('readonly', '');
        fallback.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.append(fallback);
        fallback.select();
        let handled = false;
        const copyExact = event => {
          if (!event.clipboardData) return;
          event.clipboardData.setData('text/plain', text);
          event.preventDefault();
          handled = true;
        };
        document.addEventListener('copy', copyExact, true);
        try {
          const copied = document.execCommand('copy');
          if (!copied || !handled) throw new Error('Clipboard copy command did not preserve source text');
        } finally {
          document.removeEventListener('copy', copyExact, true);
          fallback.remove();
        }
      }
      toast('COPIED');
    } catch (error) {
      console.error('Copy failed', error);
      toast('COPY FAILED');
    }
  }

  function openSidebar() {
    el.sidebar.classList.add('open');
    el.mobileBackdrop.classList.add('show');
  }

  function closeSidebar() {
    el.sidebar.classList.remove('open');
    el.mobileBackdrop.classList.remove('show');
  }

  function setNewNoteMenu(open) {
    el.newNoteMenu.hidden = !open;
    el.newMenuBtn.setAttribute('aria-expanded', String(open));
    if (open) el.newMdBtn.focus();
  }

  function bindEvents() {
    el.newBtn.addEventListener('click', () => createNote());
    el.newMenuBtn.addEventListener('click', event => {
      event.stopPropagation();
      setNewNoteMenu(el.newNoteMenu.hidden);
    });
    el.newMdBtn.addEventListener('click', () => {
      setNewNoteMenu(false);
      createNote({ format: 'md' });
    });
    el.newTxtBtn.addEventListener('click', () => {
      setNewNoteMenu(false);
      createNote({ format: 'txt' });
    });
    document.addEventListener('click', event => {
      if (!event.target.closest('.new-note-controls')) setNewNoteMenu(false);
      if (!event.target.closest('.tab-menu-popover, .tab-menu')) closeTabMenu();
    });
    document.addEventListener('pointerdown', event => {
      if (!event.target.closest('#editorActionsBtn, #editorActionsMenu')) closeEditorActions();
    });
    el.addCollectionBtn.addEventListener('click', () => openCollectionDialog());
    el.cancelCollectionBtn.addEventListener('click', closeCollectionDialog);
    el.saveCollectionBtn.addEventListener('click', saveCollection);
    el.collectionNameInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') saveCollection();
    });
    el.moveCollectionSelect.addEventListener('change', () => {
      const note = getActive();
      if (note) moveNoteToCollection(note.id, el.moveCollectionSelect.value || null);
    });
    el.cancelCollectionDeleteBtn.addEventListener('click', closeCollectionDelete);
    el.confirmCollectionDeleteBtn.addEventListener('click', deleteCollection);
    el.menuBtn.addEventListener('click', openSidebar);
    el.collectionsBackBtn.addEventListener('click', () => { el.sidebar.dataset.pane = 'collections'; });
    el.mobileBackdrop.addEventListener('click', closeSidebar);
    el.liveModeBtn.addEventListener('click', () => setViewMode('live'));
    el.liveEditorView.addEventListener('contextmenu', openEditorActions);
    el.editorActionsBtn.addEventListener('click', event => {
      if (!el.editorActionsMenu.hidden && editorActionsInvoker === el.editorActionsBtn) closeEditorActions(true);
      else openEditorActions(event);
    });
    el.editorActionsMenu.addEventListener('keydown', event => {
      const { key } = event;
      if (key === 'Escape' || key === 'Tab') {
        closeEditorActions(true);
        if (key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      const items = [...el.editorActionsMenu.querySelectorAll('button:enabled')];
      const current = items.indexOf(document.activeElement);
      const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
        : (current + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    });
    el.cancelTableBtn.addEventListener('click', () => el.insertTableDialog.close());
    el.insertTableDialog.addEventListener('close', () => {
      if (!el.insertTableDialog.open) tableInsertion = null;
    });
    el.insertTableForm.addEventListener('submit', event => {
      event.preventDefault();
      const rows = Number(el.tableRows.value), columns = Number(el.tableColumns.value), insertion = tableInsertion;
      if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 2 || rows > 100 || columns < 1 || columns > 100 || rows * columns > 1000) {
        el.tableError.textContent = '请输入 2–100 行、1–100 列，总计不超过 1000 个单元格'; return;
      }
      if (!insertion || !isCurrentEditorContext(insertion)) {
        el.insertTableDialog.close(); toast('编辑状态已变化，请重新打开建表菜单'); return;
      }
      if (!canEditTable()) return;
      const header = `| ${Array.from({ length: columns }, (_, i) => `表头 ${i + 1}`).join(' | ')} |`;
      const divider = `| ${Array(columns).fill('---').join(' | ')} |`;
      const empty = `| ${Array(columns).fill('').join(' | ')} |`;
      const source = displayText(insertion.note.content || '');
      const before = source.slice(0, insertion.from);
      const after = source.slice(insertion.from);
      const prefix = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
      const suffix = after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';
      const text = prefix + [header, divider, ...Array(rows - 1).fill(empty)].join('\n') + suffix;
      el.insertTableDialog.close();
      if (insertion.mode === 'edit') el.editorText.setSelectionRange(insertion.from, insertion.from);
      else liveEditor.setSelection(insertion.from, insertion.from);
      if (insertAtSelection(text)) {
        if (insertion.mode === 'live') {
          const context = { ...insertion, revision: editRevision };
          requestAnimationFrame(() => {
            if (isCurrentEditorContext(context)) liveEditor.focusTableAt(insertion.from + prefix.length);
          });
        } else el.editorText.setSelectionRange(insertion.from + prefix.length + 2, insertion.from + prefix.length + 6);
      }
    });
    el.editModeBtn.addEventListener('click', () => setViewMode('edit'));
    el.previewModeBtn.addEventListener('click', () => setViewMode('preview'));
    el.savePreviewBtn.addEventListener('click', saveFilePreview);
    el.saveFileBtn.addEventListener('click', exportCurrentFile);
    el.copyTextBtn.addEventListener('click', copyCurrentText);
    el.randomNoteBtn.addEventListener('click', roamRandomNote);
    el.installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      await deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      el.installBtn.hidden = true;
    });

    el.searchInput.addEventListener('input', renderList);

    $$('.filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        filter = btn.dataset.filter;
        $$('.filter-btn').forEach(b => b.classList.toggle('active', b === btn));
        renderList();
      });
    });

    // 仅同步当前 note 数据，不重新渲染 textarea，彻底避免滚动位置跳回顶部。
    el.titleInput.addEventListener('input', () => {
      const note = getActive();
      if (!note) return;
      note.title = el.titleInput.value;
      editRevision++;
      renderTabs();
      persistActive();
    });

    el.editorText.addEventListener('scroll', () => { captureTabView(); saveWorkspace(); });
    el.markdownPreview.addEventListener('scroll', () => { captureTabView(); saveWorkspace(); });

    el.editorText.addEventListener('compositionstart', () => { textComposing = true; });
    el.editorText.addEventListener('compositionend', () => { textComposing = false; });
    el.editorText.addEventListener('beforeinput', event => {
      const note = getActive();
      if (!note || textEditState?.id !== note.id) return;
      textEditState.hint = { start: el.editorText.selectionStart, end: el.editorText.selectionEnd, inputType: event.inputType };
    });

    el.editorText.addEventListener('input', event => {
      const note = getActive();
      if (!note) return;
      if (!textEditState || textEditState.id !== note.id) resetTextEditState(note);
      const state = textEditState, after = el.editorText.value;
      if (state.conflict) {
        if (after !== displayText(note.content || '')) { setSaveState('EDIT ERROR', 'error'); return; }
        state.conflict = false;
        state.display = after;
        state.hint = null;
        persistActive();
        return;
      }
      try {
        const type = event.inputType || state.hint?.inputType || '';
        const history = type === 'historyUndo' || type === 'historyRedo';
        let next = history ? restoreTextHistory(state, note, after, type) : null;
        if (history && next === null && (note.content || '').includes('\r')) throw new Error('无法安全还原原始换行');
        if (next === null) next = applyTextareaChange(note.content || '', state.display, after, state.hint);
        if (!history && next !== note.content) {
          rememberTextState(state.undo, note.content || '', state.display);
          state.redo = [];
        }
        note.content = next;
        state.display = after;
        state.hint = null;
      } catch (error) {
        console.error(error);
        state.conflict = true;
        setSaveState('EDIT ERROR', 'error');
        toast('无法安全保存当前输入，请撤销该次修改');
        return;
      }
      if (note.format === 'md' && !note.isFilePreview) liveEditor.syncSource(note.content, { start: el.editorText.selectionStart, end: el.editorText.selectionEnd }, event.inputType);
      editRevision++;
      updateStats();
      if (viewMode === 'preview') schedulePreview();
      persistActive();
    });

    el.pinBtn.addEventListener('click', togglePin);

    el.exportBtn.addEventListener('click', exportBackup);

    el.importBtn.addEventListener('click', () => el.importInput.click());
    el.importInput.addEventListener('change', async () => {
      const file = el.importInput.files?.[0];
      el.importInput.value = '';
      if (!file) return;

      try {
        pendingImport = await readImportFile(file);
        el.importModal.classList.add('show');
      } catch (err) {
        console.error(err);
        toast('备份文件格式无效');
      }
    });

    el.cancelImportBtn.addEventListener('click', () => {
      pendingImport = null;
      el.importModal.classList.remove('show');
    });
    el.confirmImportBtn.addEventListener('click', () => {
      if (pendingImport) importBackup(pendingImport);
    });

    el.deleteBtn.addEventListener('click', () => {
      if (getActive()) el.deleteModal.classList.add('show');
    });
    el.cancelDeleteBtn.addEventListener('click', () => el.deleteModal.classList.remove('show'));
    el.confirmDeleteBtn.addEventListener('click', deleteActive);

    el.viewer.addEventListener('click', () => {
      el.viewer.classList.remove('show');
      el.viewerImg.removeAttribute('src');
    });
    el.markdownPreview.addEventListener('click', event => {
      const image = event.target.closest('img');
      if (image) { el.viewerImg.src = image.src; el.viewer.classList.add('show'); }
    });

    // 粘贴图片：仍保留文字粘贴的默认行为。
    el.editorText.addEventListener('paste', async (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imageFiles = items
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile())
        .filter(Boolean);

      if (imageFiles.length) {
        e.preventDefault();
        if (getActive()?.isFilePreview) { toast('请先保存为笔记，再粘贴图片'); return; }
        await addImageFiles(imageFiles);
      }
    });

    const hasDraggedFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
    const resetFileDrag = () => {
      draggingDepth = 0;
      el.fileDropOverlay.classList.remove('show');
    };

    document.addEventListener('dragenter', e => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      draggingDepth++;
      el.fileDropOverlay.classList.add('show');
    }, true);

    document.addEventListener('dragover', e => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    }, true);

    document.addEventListener('dragleave', e => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      draggingDepth = Math.max(0, draggingDepth - 1);
      if (!draggingDepth) resetFileDrag();
    }, true);

    document.addEventListener('drop', e => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const files = Array.from(e.dataTransfer?.files || []);
      resetFileDrag();
      if (htmlLibrary && (htmlLibrary.isOpen() || (files.length === 1 && /\.html?$/i.test(files[0].name)))) {
        if (files.length !== 1) { toast('请一次拖入一个 HTML 文件'); return; }
        htmlLibrary.openFile(files[0]);
        return;
      }
      openFilePreview(files);
    }, true);

    document.addEventListener('dragend', resetFileDrag);
    window.addEventListener('blur', resetFileDrag);

    document.addEventListener('keydown', async e => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        await createNote();
      }

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (getActive()?.isFilePreview) toast('请使用“保存为笔记”');
        else if (await persistActive({ immediate: true })) toast('SAVED');
      }

      if (e.key === 'F2') {
        e.preventDefault();
        await roamRandomNote();
      }

      if (e.key === 'Escape') {
        closeTabMenu();
        resetFileDrag();
        setNewNoteMenu(false);
        closeCollectionDialog();
        closeCollectionDelete();
        closeSidebar();
        el.deleteModal.classList.remove('show');
        el.importModal.classList.remove('show');
        el.viewer.classList.remove('show');
      }
    });

    // 切出页面时立即落盘未完成的编辑。
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        captureTabView(); saveWorkspace();
        resetFileDrag();
        if (getActive()) persistActive({ immediate: true });
      }
    });

    window.addEventListener('beforeunload', event => {
      captureTabView(); saveWorkspace();
      if (failedNoteSaves.size || textEditState?.conflict || textComposing || liveEditor.isComposing()) { event.preventDefault(); event.returnValue = ''; }
      const note = getActive();
      if (note && !note.isFilePreview && db) {
        try {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(note);
        } catch {}
      }
    });
  }

  async function setupPWA() {
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      deferredInstallPrompt = event;
      el.installBtn.hidden = false;
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      el.installBtn.hidden = true;
      toast('APP INSTALLED');
    });

    if (location.protocol === 'file:') {
      $('#dbInfo').textContent = 'LOCAL / FILE MODE / NO PWA';
      return;
    }
    if ('serviceWorker' in navigator) {
      try {
        await navigator.serviceWorker.register('./sw.js');
      } catch (error) {
        console.error('Service worker registration failed', error);
      }
    }
  }

  async function init() {
    setupPWA();
    try {
      db = await openDB();
      htmlLibrary = createHtmlLibrary({ readAll: htmlReadAll, write: htmlWrite, remove: htmlDelete, toast, uid, beforeOpen: flushActive, isLibraryMutating: () => libraryMutationInProgress });
      collections = await idbGetAllCollections();
      notes = (await idbGetAll()).map(note => {
        const normalized = normalizeNote(note);
        normalized.collectionId = resolveCollectionId(normalized.collectionId, collections);
        return normalized;
      });
      bindEvents();

      let restored = false;
      try {
        const raw = localStorage.getItem(WORKSPACE_KEY);
        if (raw !== null) {
          const workspace = JSON.parse(raw);
          const seen = new Set();
          tabs = (Array.isArray(workspace.tabs) ? workspace.tabs : []).filter(tab => {
            if (!tab || typeof tab.id !== 'string' || seen.has(tab.id) || !notes.some(note => note.id === tab.id)) return false;
            seen.add(tab.id); return true;
          }).map(tab => ({ id: tab.id, pinned: tab.pinned === true }));
          tabs = [...tabs.filter(tab => tab.pinned), ...tabs.filter(tab => !tab.pinned)];
          tabViews = workspace.views && typeof workspace.views === 'object' && !Array.isArray(workspace.views) ? Object.assign(Object.create(null), workspace.views) : Object.create(null);
          activeId = tabs.some(tab => tab.id === workspace.activeId) ? workspace.activeId : tabs[0]?.id || null;
          lastPersistentId = activeId;
          restored = true;
        }
      } catch (error) { console.error(error); }
      if (!notes.length && !restored) {
        await createNote();
      } else if (restored) {
        renderList();
        restoreTabView(activeId);
        setSaveState('READY');
      } else {
        openTab(sortNotes(notes)[0].id);
        renderList();
        renderEditor();
        setSaveState('READY');
      }
    } catch (err) {
      console.error(err);
      document.body.innerHTML = `
        <div style="padding:32px;font:14px/1.7 ui-monospace,monospace">
          <strong>IndexedDB 初始化失败</strong><br>
          当前浏览器或打开方式可能禁止本地数据库。请尝试使用现代浏览器普通窗口打开此 HTML。
        </div>`;
    }
  }

  init();
})();
