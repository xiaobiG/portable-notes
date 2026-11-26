const { normalizeNote, createEmptyNote, normalizeCollection, isCollectionNameAvailable, sortCollections, resolveCollectionId, isSafeCollectionId, parseTextFile, getExportName, downloadText, renderMarkdown } = window.PortableNotesCore;

(() => {
  'use strict';

  const DB_NAME = 'portable-notes-db';
  const DB_VERSION = 2;
  const STORE = 'notes';
  const COLLECTIONS_STORE = 'collections';
  const SAVE_DELAY = 260;
  const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 单张 20MB 上限，避免误操作撑爆数据库
  const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
  const MAX_BACKUP_NOTES = 10000;
  const MAX_BACKUP_COLLECTIONS = 2000;
  const MAX_NOTE_TITLE_LENGTH = 1000;
  const MAX_NOTE_CONTENT_LENGTH = 10 * 1024 * 1024;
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
    noteList: $('#noteList'),
    noteCount: $('#noteCount'),
    addCollectionBtn: $('#addCollectionBtn'),
    titleInput: $('#titleInput'),
    editorText: $('#editorText'),
    markdownPreview: $('#markdownPreview'),
    formatBadge: $('#formatBadge'),
    moveCollectionSelect: $('#moveCollectionSelect'),
    editModeBtn: $('#editModeBtn'),
    previewModeBtn: $('#previewModeBtn'),
    openTextBtn: $('#openTextBtn'),
    saveFileBtn: $('#saveFileBtn'),
    copyTextBtn: $('#copyTextBtn'),
    randomNoteBtn: $('#randomNoteBtn'),
    installBtn: $('#installBtn'),
    textFileInput: $('#textFileInput'),
    editorMain: $('#editorMain'),
    dropZone: $('#dropZone'),
    saveState: $('#saveState'),
    pinBtn: $('#pinBtn'),
    imageBtn: $('#imageBtn'),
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
    imageInput: $('#imageInput'),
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
  let collections = [];
  let activeId = null;
  let activeCollectionId = 'all';
  let expandedCollectionIds = new Set();
  let editingCollectionId = null;
  let pendingCollectionDeleteId = null;
  let filter = 'all';
  let saveTimer = null;
  let pendingImport = null;
  let draggingDepth = 0;
  let viewMode = 'edit';
  let deferredInstallPrompt = null;
  let previewTimer = null;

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
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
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
      const tx = db.transaction(COLLECTIONS_STORE, 'readonly');
      const req = tx.objectStore(COLLECTIONS_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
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
    return notes.find(n => n.id === activeId) || null;
  }

  function syncActiveCollectionContext(note = getActive()) {
    activeCollectionId = note?.collectionId || '';
    if (note?.collectionId) expandedCollectionIds.add(note.collectionId);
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
      if (filter === 'images' && !(note.images?.length)) return false;

      if (!q) return true;

      const title = (note.title || '').toLowerCase();
      const content = (note.content || '').toLowerCase();
      return title.includes(q) || content.includes(q);
    });
  }

  function saveExpandedCollections() {
    localStorage.setItem('portable-notes-expanded-collections-v1', JSON.stringify([...expandedCollectionIds]));
  }

  function renderNoteItem(note) {
    const preview = (note.content || '').replace(/\s+/g, ' ').trim() || (note.images?.length ? `[${note.images.length} image${note.images.length > 1 ? 's' : ''}]` : 'empty note');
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
          ${note.images?.length ? `<span>${note.images.length} IMG</span>` : ''}
        </div>
      </div>`;
  }

  function collectionGroup({ id, name, list, virtual = false, className = '' }) {
    const expanded = virtual || Boolean(el.searchInput.value.trim()) || expandedCollectionIds.has(id);
    const actions = virtual ? '' : `
      <button class="collection-action collection-rename" type="button" title="重命名集合" aria-label="重命名 ${escapeHtml(name)}">✎</button>
      <button class="collection-action collection-delete" type="button" title="删除集合" aria-label="删除 ${escapeHtml(name)}">×</button>`;
    return `
      <section class="collection-row ${className}" data-collection-id="${escapeHtml(id)}">
        <div class="collection-header">
          <button class="collection-toggle" type="button" aria-expanded="${expanded}">
            <span class="collection-chevron">${expanded ? '▾' : '▸'}</span>
            <span class="collection-name">${escapeHtml(name)}</span>
            <span class="collection-count">${list.length}</span>
          </button>
          ${actions}
        </div>
        <div class="collection-notes" ${expanded ? '' : 'hidden'}>
          ${list.length ? list.map(renderNoteItem).join('') : '<div class="collection-empty">EMPTY</div>'}
        </div>
      </section>`;
  }

  function renderList() {
    const list = filteredNotes();
    const groups = sortCollections(collections).map(collection => collectionGroup({
      id: collection.id,
      name: collection.name,
      list: list.filter(note => note.collectionId === collection.id)
    }));
    const uncategorized = list.filter(note => !note.collectionId);

    el.noteList.innerHTML = [
      `<section class="collection-row all-notes-row" data-collection-id="all">
        <div class="collection-header"><button class="collection-toggle" type="button" aria-expanded="false">
          <span class="collection-chevron">•</span><span class="collection-name">ALL NOTES</span><span class="collection-count">${list.length}</span>
        </button></div>
      </section>`,
      ...groups,
      collectionGroup({ id: '', name: 'UNCATEGORIZED', list: uncategorized, virtual: true, className: 'uncategorized-row' })
    ].join('');

    el.noteCount.textContent = `${notes.length} NOTE${notes.length === 1 ? '' : 'S'}`;

    el.noteList.querySelectorAll('.note-item').forEach(item => {
      item.addEventListener('click', () => {
        selectNote(item.dataset.id);
        closeSidebar();
      });
      item.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', item.dataset.id));
    });

    el.noteList.querySelectorAll('.collection-row').forEach(row => {
      const collectionId = row.dataset.collectionId;
      row.querySelector('.collection-toggle')?.addEventListener('click', () => {
        activeCollectionId = collectionId === 'all' ? 'all' : collectionId;
        if (collectionId && collectionId !== 'all') {
          if (expandedCollectionIds.has(collectionId)) expandedCollectionIds.delete(collectionId);
          else expandedCollectionIds.add(collectionId);
          saveExpandedCollections();
          renderList();
        }
      });
      row.querySelector('.collection-rename')?.addEventListener('click', () => openCollectionDialog(collectionId));
      row.querySelector('.collection-delete')?.addEventListener('click', () => openCollectionDelete(collectionId));
      if (collectionId !== 'all') {
        row.addEventListener('dragover', event => { event.preventDefault(); row.classList.add('drag-over'); });
        row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
        row.addEventListener('drop', event => {
          event.preventDefault();
          row.classList.remove('drag-over');
          moveNoteToCollection(event.dataTransfer.getData('text/plain'), collectionId || null);
        });
      }
    });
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

  function setViewMode(mode) {
    const note = getActive();
    viewMode = mode === 'preview' && note?.format === 'md' ? 'preview' : 'edit';
    const previewing = viewMode === 'preview';
    el.editorText.classList.toggle('hidden', previewing);
    el.markdownPreview.classList.toggle('hidden', !previewing);
    el.editModeBtn.classList.toggle('active', !previewing);
    el.previewModeBtn.classList.toggle('active', previewing);
    if (previewing) renderPreview();
  }

  function renderEditor() {
    const note = getActive();

    if (!note) {
      el.titleInput.value = '';
      el.editorText.value = '';
      el.markdownPreview.textContent = '';
      el.titleInput.disabled = true;
      el.editorText.disabled = true;
      el.previewModeBtn.disabled = true;
      el.moveCollectionSelect.disabled = true;
      el.moveCollectionSelect.innerHTML = '<option value="">UNCATEGORIZED</option>';
      el.formatBadge.textContent = '—';
      el.attachments.classList.add('hidden');
      setViewMode('edit');
      updateStats();
      return;
    }

    el.titleInput.disabled = false;
    el.editorText.disabled = false;
    el.previewModeBtn.disabled = note.format !== 'md';
    el.moveCollectionSelect.disabled = false;
    el.moveCollectionSelect.innerHTML = [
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
    el.editorText.value = note.content || '';

    if (note.format !== 'md') viewMode = 'edit';
    setViewMode(viewMode);
    renderImages();
    updateStats();
    updatePinState();
  }

  function renderImages() {
    const note = getActive();
    const images = note?.images || [];

    el.imageGrid.innerHTML = images.map(img => `
      <div class="image-card" data-image-id="${escapeHtml(img.id)}">
        <img src="${escapeHtml(img.data)}" alt="${escapeHtml(img.name || 'image')}" loading="lazy" />
        <div class="image-card-foot">
          <span class="image-name" title="${escapeHtml(img.name || 'image')}">${escapeHtml(img.name || 'image')}</span>
          <button class="image-remove" title="删除图片" aria-label="删除图片">×</button>
        </div>
      </div>
    `).join('');

    el.attachments.classList.toggle('hidden', images.length === 0);
    el.imageCountLabel.textContent = `ATTACHMENTS / ${images.length}`;

    el.imageGrid.querySelectorAll('.image-card').forEach(card => {
      const img = card.querySelector('img');
      const remove = card.querySelector('.image-remove');

      img.addEventListener('click', () => {
        el.viewerImg.src = img.src;
        el.viewer.classList.add('show');
      });

      remove.addEventListener('click', (e) => {
        e.stopPropagation();
        removeImage(card.dataset.imageId);
      });
    });
  }

  function updateStats() {
    const note = getActive();
    const text = note?.content || '';
    const lines = text ? text.split('\n').length : 1;
    const imageCount = note?.images?.length || 0;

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

  async function persistActive({ immediate = false } = {}) {
    const note = getActive();
    if (!note) return;

    if (saveTimer) clearTimeout(saveTimer);

    const save = async () => {
      const current = getActive();
      if (!current) return;

      current.updatedAt = Date.now();
      setSaveState('SAVING', 'saving');

      try {
        await idbPut(current);
        setSaveState('SAVED');
        renderList();
        updateStats();
      } catch (err) {
        console.error(err);
        setSaveState('SAVE ERROR', 'error');
        toast('保存失败：浏览器存储空间可能不足');
      }
    };

    if (immediate) {
      await save();
    } else {
      setSaveState('EDITING', 'saving');
      saveTimer = setTimeout(save, SAVE_DELAY);
    }
  }

  async function createNote({ format = 'md', collectionId = activeCollectionId !== 'all' ? activeCollectionId || null : null } = {}) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistActive({ immediate: true });
    }
    const now = Date.now();
    const note = createEmptyNote({
      id: uid(),
      now,
      title: defaultNoteTitle(new Date(now)),
      format,
      collectionId
    });

    notes.push(note);
    activeId = note.id;
    syncActiveCollectionContext(note);

    try {
      await idbPut(note); // 新建瞬间入库，即便不输入也不会丢
      renderList();
      renderEditor();
      setSaveState('SAVED');
      el.editorText.focus();
      toast('NEW NOTE CREATED');
    } catch (err) {
      console.error(err);
      toast('新建失败');
    }
  }

  async function selectNote(id) {
    const target = notes.find(note => note.id === id);
    if (!target) return;
    syncActiveCollectionContext(target);
    if (id === activeId) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistActive({ immediate: true });
    }
    activeId = id;
    renderList();
    renderEditor();
    setSaveState('READY');
  }

  async function roamRandomNote() {
    const candidates = notes.filter(note => note.id !== activeId);
    if (!candidates.length) {
      toast('ONLY ONE NOTE');
      return;
    }
    const target = candidates[Math.floor(Math.random() * candidates.length)];
    await selectNote(target.id);
    toast('RANDOM NOTE');
  }

  async function togglePin() {
    const note = getActive();
    if (!note) return;
    note.pinned = !note.pinned;
    updatePinState();
    await persistActive({ immediate: true });
    toast(note.pinned ? 'PINNED' : 'UNPINNED');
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

  async function addImageFiles(files) {
    const note = getActive();
    if (!note || !files?.length) return;

    const imageFiles = Array.from(files).filter(file => file.type.startsWith('image/'));
    if (!imageFiles.length) return;

    setSaveState('IMPORTING', 'saving');

    let added = 0;

    for (const file of imageFiles) {
      if (file.size > MAX_IMAGE_BYTES) {
        toast(`跳过 ${file.name}：单张图片限制 20MB`);
        continue;
      }

      try {
        const data = await fileToDataURL(file);
        note.images ||= [];
        note.images.push({
          id: uid(),
          name: file.name || `image-${Date.now()}`,
          type: file.type || 'image/*',
          size: file.size || 0,
          data,
          createdAt: Date.now()
        });
        added++;
      } catch (err) {
        console.error(err);
      }
    }

    if (added) {
      renderImages();
      updateStats();
      await persistActive({ immediate: true });
      toast(`${added} IMAGE${added > 1 ? 'S' : ''} ADDED`);
    } else {
      setSaveState('READY');
    }
  }

  async function deleteActive() {
    const note = getActive();
    if (!note) return;

    const id = note.id;
    try {
      await idbDelete(id);
      notes = notes.filter(n => n.id !== id);
      activeId = sortNotes(notes)[0]?.id || null;
      syncActiveCollectionContext();
      el.deleteModal.classList.remove('show');

      if (!activeId) {
        await createNote();
      } else {
        renderList();
        renderEditor();
      }

      toast('NOTE DELETED');
    } catch (err) {
      console.error(err);
      toast('删除失败');
    }
  }

  async function importTextFile(file) {
    if (!file) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistActive({ immediate: true });
    }
    try {
      const imported = await parseTextFile(file);
      const now = Date.now();
      const note = normalizeNote({
        ...imported,
        id: uid(),
        pinned: false,
        images: [],
        createdAt: now,
        updatedAt: now
      });
      await idbPut(note);
      notes.push(note);
      activeId = note.id;
      syncActiveCollectionContext(note);
      viewMode = 'edit';
      renderList();
      renderEditor();
      setSaveState('SAVED');
      toast(`${note.format.toUpperCase()} FILE OPENED`);
    } catch (error) {
      console.error(error);
      toast(error?.message || '文件打开失败');
    }
  }

  async function exportCurrentFile() {
    const note = getActive();
    if (!note) return;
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

  function exportBackup() {
    const payload = {
      app: 'Portable Notes',
      version: 4,
      exportedAt: new Date().toISOString(),
      collections,
      notes
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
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
        collectionId: collectionIdMap.get(note.collectionId) || null,
        pinned: !!note.pinned,
        images: images.filter(img => img && typeof img.data === 'string' && img.data.startsWith('data:image/') && img.data.length <= MAX_IMAGE_DATA_URL_LENGTH),
        createdAt: Number(note.createdAt) || Date.now(),
        updatedAt: Number(note.updatedAt) || Date.now()
      });
    });

    return { collections: importedCollections, notes: importedNotes };
  }

  async function importBackup(imported) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistActive({ immediate: true });
    }
    const collectionMap = new Map(collections.map(collection => [collection.id, collection]));
    const collectionByName = new Map(collections.map(collection => [collection.name.toLocaleLowerCase(), collection]));
    const importedCollectionRemap = new Map();
    imported.collections.forEach(collection => {
      const sameName = collectionByName.get(collection.name.toLocaleLowerCase());
      if (sameName && sameName.id !== collection.id) {
        importedCollectionRemap.set(collection.id, sameName.id);
        return;
      }
      collectionMap.set(collection.id, collection);
      collectionByName.set(collection.name.toLocaleLowerCase(), collection);
    });
    const mergedCollections = Array.from(collectionMap.values());
    const noteMap = new Map(notes.map(note => [note.id, note]));
    imported.notes.forEach(note => noteMap.set(note.id, {
      ...note,
      collectionId: resolveCollectionId(importedCollectionRemap.get(note.collectionId) || note.collectionId, mergedCollections)
    }));
    const mergedNotes = Array.from(noteMap.values());

    setSaveState('IMPORTING', 'saving');

    try {
      const tx = db.transaction([STORE, COLLECTIONS_STORE], 'readwrite');
      const noteStore = tx.objectStore(STORE);
      const collectionStore = tx.objectStore(COLLECTIONS_STORE);
      mergedCollections.forEach(collection => collectionStore.put(collection));
      mergedNotes.forEach(note => noteStore.put(note));

      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Import aborted'));
      });

      collections = mergedCollections;
      notes = mergedNotes;
      activeId = sortNotes(notes)[0]?.id || null;
      syncActiveCollectionContext();
      el.importModal.classList.remove('show');
      pendingImport = null;

      renderList();
      renderEditor();
      setSaveState('SAVED');
      toast(`${imported.notes.length} NOTES IMPORTED`);
    } catch (err) {
      console.error(err);
      setSaveState('IMPORT ERROR', 'error');
      toast('导入失败');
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
      createdAt: existing?.createdAt || now,
      updatedAt: now
    });

    try {
      await idbPutCollection(collection);
      if (existing) Object.assign(existing, collection);
      else collections.push(collection);
      expandedCollectionIds.add(collection.id);
      activeCollectionId = collection.id;
      saveExpandedCollections();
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
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistActive({ immediate: true });
    }
    const movedNote = { ...note, collectionId: targetId, updatedAt: Date.now() };
    try {
      await idbPut(movedNote);
      Object.assign(note, movedNote);
      activeCollectionId = targetId || '';
      if (targetId) expandedCollectionIds.add(targetId);
      saveExpandedCollections();
      renderList();
      renderEditor();
      toast('NOTE MOVED');
    } catch (error) {
      console.error(error);
      renderList();
      renderEditor();
      toast('移动失败');
    }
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
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await persistActive({ immediate: true });
    }
    const affected = notes.filter(note => note.collectionId === collectionId);
    try {
      await idbDeleteCollectionAndUnassignNotes(collectionId);
      const now = Date.now();
      affected.forEach(note => { note.collectionId = null; note.updatedAt = now; });
      collections = collections.filter(collection => collection.id !== collectionId);
      expandedCollectionIds.delete(collectionId);
      activeCollectionId = '';
      saveExpandedCollections();
      closeCollectionDelete();
      renderList();
      renderEditor();
      toast(`COLLECTION DELETED · ${affected.length} NOTES MOVED`);
    } catch (error) {
      console.error(error);
      toast('集合删除失败');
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
    const text = el.editorText.value;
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
        const copied = document.execCommand('copy');
        fallback.remove();
        if (!copied) throw new Error('Clipboard copy command failed');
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
    el.mobileBackdrop.addEventListener('click', closeSidebar);
    el.editModeBtn.addEventListener('click', () => setViewMode('edit'));
    el.previewModeBtn.addEventListener('click', () => setViewMode('preview'));
    el.openTextBtn.addEventListener('click', () => el.textFileInput.click());
    el.textFileInput.addEventListener('change', async () => {
      const file = el.textFileInput.files?.[0];
      el.textFileInput.value = '';
      await importTextFile(file);
    });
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
      persistActive();
    });

    el.editorText.addEventListener('input', () => {
      const note = getActive();
      if (!note) return;
      note.content = el.editorText.value;
      updateStats();
      if (viewMode === 'preview') schedulePreview();
      persistActive();
    });

    el.pinBtn.addEventListener('click', togglePin);

    el.imageBtn.addEventListener('click', () => {
      if (getActive()) el.imageInput.click();
    });

    el.imageInput.addEventListener('change', async () => {
      await addImageFiles(el.imageInput.files);
      el.imageInput.value = '';
    });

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

    // 粘贴图片：仍保留文字粘贴的默认行为。
    el.editorText.addEventListener('paste', async (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imageFiles = items
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile())
        .filter(Boolean);

      if (imageFiles.length) {
        e.preventDefault();
        await addImageFiles(imageFiles);
      }
    });

    const prevent = e => {
      e.preventDefault();
      e.stopPropagation();
    };

    const hasDraggedFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
    const resetImageDrag = () => {
      draggingDepth = 0;
      el.dropZone.classList.remove('dragging');
    };

    el.dropZone.addEventListener('dragenter', e => {
      if (!hasDraggedFiles(e)) return;
      prevent(e);
      draggingDepth++;
      el.dropZone.classList.add('dragging');
    });

    el.dropZone.addEventListener('dragover', e => {
      if (!hasDraggedFiles(e)) return;
      prevent(e);
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    el.dropZone.addEventListener('dragleave', e => {
      if (!hasDraggedFiles(e)) return;
      prevent(e);
      draggingDepth = Math.max(0, draggingDepth - 1);
      if (!draggingDepth) resetImageDrag();
    });

    el.dropZone.addEventListener('drop', async e => {
      prevent(e);
      resetImageDrag();
      await addImageFiles(e.dataTransfer?.files);
    });

    document.addEventListener('dragend', resetImageDrag);
    window.addEventListener('blur', resetImageDrag);

    document.addEventListener('keydown', async e => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        await createNote();
      }

      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        await persistActive({ immediate: true });
        toast('SAVED');
      }

      if (e.key === 'F2') {
        e.preventDefault();
        await roamRandomNote();
      }

      if (e.key === 'Escape') {
        resetImageDrag();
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
        resetImageDrag();
        if (getActive()) persistActive({ immediate: true });
      }
    });

    window.addEventListener('beforeunload', () => {
      const note = getActive();
      if (note && db) {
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
      collections = (await idbGetAllCollections()).map(normalizeCollection).filter(collection => collection.id && collection.name);
      notes = (await idbGetAll()).map(note => {
        const normalized = normalizeNote(note);
        normalized.collectionId = resolveCollectionId(normalized.collectionId, collections);
        return normalized;
      });
      try {
        const saved = JSON.parse(localStorage.getItem('portable-notes-expanded-collections-v1') || '[]');
        expandedCollectionIds = new Set(Array.isArray(saved) ? saved.filter(id => resolveCollectionId(id, collections)) : []);
      } catch {
        expandedCollectionIds = new Set();
      }
      bindEvents();

      if (!notes.length) {
        await createNote();
      } else {
        activeId = sortNotes(notes)[0].id;
        syncActiveCollectionContext();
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
