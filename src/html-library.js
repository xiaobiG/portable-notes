// HTML documents live in a separate store. The source is never reconstructed
// from the preview DOM, and iframe messages are bound to the originating view.
const HTML_STORAGE_LIMIT = 5 * 1024 * 1024;
const HTML_SOURCE_LIMIT = 60 * 1024 * 1024;

export function normalizeHtmlStorage(input) {
  if (!Array.isArray(input)) throw new Error('页面存储格式无效');
  const map = new Map(); let size = 0;
  for (const entry of input) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string' || map.has(entry[0])) throw new Error('页面存储格式无效');
    size += entry[0].length + entry[1].length;
    if (size > HTML_STORAGE_LIMIT || map.size >= 10000) throw new Error('页面存储超过限制');
    map.set(entry[0], entry[1]);
  }
  return [...map];
}

export function normalizeHtmlDocument(input) {
  if (!input || typeof input !== 'object' || typeof input.id !== 'string' || !input.id || input.id.length > 200 || typeof input.title !== 'string' || input.title.length > 1000 || typeof input.source !== 'string' || input.source.length > HTML_SOURCE_LIMIT) throw new Error('HTML 文档格式无效或过大');
  return { id: input.id, title: input.title, source: input.source, storage: normalizeHtmlStorage(input.storage ?? []), revision: Number.isSafeInteger(input.revision) && input.revision >= 0 ? input.revision : 0, updatedAt: Number(input.updatedAt) || Date.now() };
}

function htmlSandboxBootstrap(initialLocal, initialSession, limit) {
  const send = (type, value) => parent.postMessage({ portableNotesHtml: type, value }, '*');
  function makeStorage(entries, type) {
    const values = new Map(entries);
    const api = {
      get length() { return values.size; },
      key(index) { return [...values.keys()][Number(index)] ?? null; },
      getItem(key) { key = String(key); return values.has(key) ? values.get(key) : null; },
      setItem(key, value) {
        key = String(key); value = String(value);
        let size = key.length + value.length;
        for (const [k, v] of values) if (k !== key) size += k.length + v.length;
        if (size > limit || (!values.has(key) && values.size >= 10000)) throw new DOMException('页面存储超过限制', 'QuotaExceededError');
        values.set(key, value); send(type, [...values]);
      },
      removeItem(key) { if (values.delete(String(key))) send(type, [...values]); },
      clear() { if (values.size) { values.clear(); send(type, []); } }
    };
    return new Proxy(api, {
      get(target, prop, receiver) { return typeof prop === 'string' && values.has(prop) ? values.get(prop) : Reflect.get(target, prop, receiver); },
      has(target, prop) { return values.has(prop) || Reflect.has(target, prop); },
      set(target, prop, value) { if (typeof prop !== 'string') return false; api.setItem(prop, value); return true; },
      deleteProperty(target, prop) { if (typeof prop === 'string') api.removeItem(prop); return true; },
      ownKeys() { return [...values.keys()]; },
      getOwnPropertyDescriptor(target, prop) { if (values.has(prop)) return { configurable: true, enumerable: true, writable: true, value: values.get(prop) }; return Reflect.getOwnPropertyDescriptor(target, prop); }
    });
  }
  try {
    Object.defineProperty(window, 'localStorage', { configurable: false, value: makeStorage(initialLocal, 'local') });
    Object.defineProperty(window, 'sessionStorage', { configurable: false, value: makeStorage(initialSession, 'session') });
  } catch (error) { send('error', '无法启用页面存储：' + error.message); }
  addEventListener('message', event => {
    if (event.source === parent && event.data?.portableNotesHtml === 'flush' && typeof event.data.token === 'string') send('flushed', event.data.token);
  });
  addEventListener('error', event => send('error', String(event.message || '页面脚本出错').slice(0, 300)));
  addEventListener('unhandledrejection', event => send('error', String(event.reason?.message || event.reason || '页面运行失败').slice(0, 300)));
  send('ready', true);
}

export function htmlPreviewSource(source, storage, session = []) {
  const serialize = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const bootstrap = `<script>(${htmlSandboxBootstrap.toString()})(${serialize(storage)},${serialize(session)},${HTML_STORAGE_LIMIT});<\/script>`;
  const original = String(source ?? '');
  // Comments before a doctype are legal. Keep the bootstrap after that doctype
  // so it cannot accidentally switch a standards-mode document into quirks.
  let index = original.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (index < original.length) {
    if (/\s/.test(original[index])) { index++; continue; }
    if (original.startsWith('<!--', index)) { const end = original.indexOf('-->', index + 4); if (end < 0) break; index = end + 3; continue; }
    break;
  }
  if (/^<!doctype\s/i.test(original.slice(index))) {
    let quote = '';
    for (let position = index + 9; position < original.length; position++) {
      const char = original[position];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') return original.slice(0, position + 1) + bootstrap + original.slice(position + 1);
    }
  }
  return bootstrap + original;
}

export function createHtmlLibrary({ readAll, write, remove, toast, uid, beforeOpen, isLibraryMutating = () => false }) {
  const $ = selector => document.querySelector(selector);
  const panel = $('#htmlLibrary'), list = $('#htmlDocumentList'), title = $('#htmlTitle'), source = $('#htmlSource');
  const frameHost = $('#htmlFrameHost'), status = $('#htmlSaveStatus'), info = $('#htmlRuntimeInfo'), search = $('#htmlSearch');
  let docs = [], activeId = null, frame = null, frameReady = null, frameReadyResolve = null, timer = null, storageTimer = null, chain = Promise.resolve(), dirty = false;
  let savingTemporary = null;
  const failedIds = new Set();
  const pendingStorage = new Set();
  let sourceRevision = 0;
  const revisions = new Map();
  const sessions = new Map(), frameOwners = new WeakMap(), flushWaiters = new Map();
  const active = () => docs.find(doc => doc.id === activeId);
  const setStatus = (text, bad = false) => { status.textContent = text; status.classList.toggle('error', bad); $('#htmlRetryBtn').hidden = !bad; };
  const queueSave = doc => {
    if (doc.temporary) { setStatus('临时预览 · 未保存'); return Promise.resolve(true); }
    const snapshot = structuredClone(doc); snapshot.updatedAt = Date.now(); doc.updatedAt = snapshot.updatedAt;
    const revision = ++sourceRevision; dirty = true; setStatus('保存中');
    chain = chain.then(async () => {
      try { const next = await write(snapshot, revisions.get(snapshot.id) ?? 0); revisions.set(snapshot.id, next); doc.revision = next; failedIds.delete(snapshot.id); if (revision === sourceRevision && !timer && !pendingStorage.size) { dirty = false; setStatus(failedIds.size ? '部分文档保存失败，请重试' : '已保存', failedIds.size > 0); } return true; }
      catch (error) { console.error(error); failedIds.add(snapshot.id); setStatus(error?.name === 'HtmlConflictError' ? '文档已在其他页面更改，请保留源码并重新打开' : '保存失败，请重试', true); return false; }
    });
    return chain;
  };
  function scheduleSave() { clearTimeout(timer); dirty = true; setStatus('待保存'); timer = setTimeout(() => { timer = null; const doc = active(); if (doc) queueSave(doc); }, 260); }
  function flushStorage() {
    if (storageTimer) { clearTimeout(storageTimer); storageTimer = null; }
    for (const id of pendingStorage) { const doc = docs.find(item => item.id === id); if (doc) queueSave(doc); }
    pendingStorage.clear();
  }
  function scheduleStorage(doc) {
    if (doc.temporary) { setStatus('临时预览 · 未保存'); return; }
    pendingStorage.add(doc.id); dirty = true; setStatus('页面数据待保存');
    if (!storageTimer) storageTimer = setTimeout(flushStorage, 260);
  }
  async function flushFrame() {
    if (!frame?.contentWindow) return true;
    if (frameReady && !await frameReady) return false;
    const target = frame.contentWindow, token = uid();
    return new Promise(resolve => {
      const timeout = setTimeout(() => { flushWaiters.delete(token); resolve(false); }, 2500);
      flushWaiters.set(token, { target, resolve: () => { clearTimeout(timeout); resolve(true); } });
      target.postMessage({ portableNotesHtml: 'flush', token }, '*');
    });
  }
  function savingBlocked() {
    if (!savingTemporary) return false;
    toast('请等待临时 HTML 保存完成');
    return true;
  }
  async function flush(forTemporarySave = false) {
    if (!forTemporarySave && savingBlocked()) return false;
    if (!await flushFrame()) { setStatus('页面无响应，未确认数据保存', true); return false; }
    if (!forTemporarySave && savingBlocked()) return false;
    if (timer) { clearTimeout(timer); timer = null; const doc = active(); if (doc) queueSave(doc); }
    flushStorage();
    await chain;
    return !failedIds.size && !dirty;
  }
  function stopPreview() { if (frame) { frameOwners.delete(frame.contentWindow); frame.remove(); frame = null; frameReady = null; frameReadyResolve = null; } frameHost.hidden = true; $('#htmlStopBtn').hidden = true; }
  function renderList() {
    list.replaceChildren(); const q = search.value.trim().toLowerCase();
    for (const doc of [...docs].sort((a,b) => b.updatedAt-a.updatedAt)) {
      if (q && !doc.title.toLowerCase().includes(q) && !doc.source.toLowerCase().includes(q)) continue;
      const button = document.createElement('button'); button.type = 'button'; button.className = 'html-doc-item' + (doc.id === activeId ? ' active' : '');
      button.textContent = (doc.temporary ? '预览 · ' : '') + (doc.title || '未命名 HTML'); button.addEventListener('click', () => select(doc.id)); list.append(button);
    }
    if (!list.children.length) { const empty = document.createElement('p'); empty.textContent = '暂无 HTML 文档'; list.append(empty); }
  }
  function renderEditor() {
    const doc = active(); title.disabled = source.disabled = !doc; title.readOnly = source.readOnly = Boolean(doc?.temporary); title.value = doc?.title || ''; source.value = doc?.source || '';
    $('#htmlSavePreviewBtn').hidden = !doc?.temporary;
    for (const id of ['htmlRunBtn','htmlDeleteBtn','htmlExportBtn','htmlClearDataBtn','htmlSourceBtn']) $('#'+id).disabled = !doc;
    source.hidden = false; stopPreview(); info.textContent = doc ? '隔离预览可运行脚本和访问网络；兼容常见 localStorage（持久保存）与 sessionStorage（仅当前会话）用法。IndexedDB、Cookie、Cache Storage、OPFS、Service Worker 等其他本地存储暂不支持。' : '新建或导入 HTML 文件';
    setStatus(doc ? (doc.temporary ? '临时预览 · 未保存' : '已保存') : ''); renderList();
  }
  async function select(id) { if (id === activeId) return; if (!await flush() || savingBlocked()) return; stopPreview(); activeId = id; renderEditor(); }
  async function create(sourceText = '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<title>HTML 文档</title>\n</head>\n<body>\n\n</body>\n</html>\n', name = '未命名 HTML') {
    if (!await flush() || savingBlocked()) return;
    const doc = normalizeHtmlDocument({ id:uid(), title:name, source:sourceText, storage:[], updatedAt:Date.now() });
    docs.push(doc); activeId = doc.id; renderEditor();
    if (!await queueSave(doc)) { toast('HTML 保存失败，请重试'); return; }
    source.focus();
  }
  function runPreview() {
    const doc = active(); if (!doc) return;
    stopPreview(); const newFrame = document.createElement('iframe'); newFrame.setAttribute('sandbox','allow-scripts'); newFrame.title = 'HTML 预览'; newFrame.className = 'html-preview-frame';
    frameReady = new Promise(resolve => { const timeout = setTimeout(() => resolve(false), 2500); frameReadyResolve = () => { clearTimeout(timeout); resolve(true); }; });
    newFrame.srcdoc = htmlPreviewSource(doc.source, doc.storage, sessions.get(doc.id) || []); frameHost.replaceChildren(newFrame); frame = newFrame; frameOwners.set(newFrame.contentWindow, doc.id); source.hidden = true; frameHost.hidden = false; $('#htmlStopBtn').hidden = false;
  }
  window.addEventListener('message', event => {
    const id = frameOwners.get(event.source); if (!id || !event.data || typeof event.data !== 'object') return;
    const kind = event.data.portableNotesHtml;
    if (kind === 'ready' && event.source === frame?.contentWindow) { frameReadyResolve?.(); frameReadyResolve = null; return; }
    if (kind === 'flushed') { const item = flushWaiters.get(event.data.value); if (item?.target === event.source) { flushWaiters.delete(event.data.value); item.resolve(); } return; }
    const doc = docs.find(item => item.id === id); if (!doc) return;
    if (kind === 'local' || kind === 'session') {
      try { const entries = normalizeHtmlStorage(event.data.value); if (kind === 'session') sessions.set(id, entries); else { doc.storage = entries; scheduleStorage(doc); } }
      catch (error) { setStatus(error.message, true); failedIds.add(id); }
    } else if (kind === 'error' && typeof event.data.value === 'string') info.textContent = '页面运行错误：' + event.data.value.slice(0, 300);
  });
  function adoptDocuments(records) { const temporary = docs.filter(doc => doc.temporary); docs = [...records.map(normalizeHtmlDocument), ...temporary]; revisions.clear(); docs.filter(doc => !doc.temporary).forEach(doc => revisions.set(doc.id, doc.revision)); }
  async function open() { if (!panel.hidden) return true; if (beforeOpen && !await beforeOpen()) return false; adoptDocuments(await readAll()); panel.hidden = false; if (activeId && !active()) activeId = null; renderEditor(); return true; }
  $('#htmlLibraryOpenBtn').addEventListener('click', async () => { try { await open(); } catch (error) { console.error(error); toast('HTML 文档读取失败'); } });
  $('#htmlLibraryCloseBtn').addEventListener('click', async () => { if (!await flush()) { if (!savingTemporary) toast('HTML 页面数据尚未确认保存'); return; } if (savingBlocked()) return; stopPreview(); panel.hidden = true; });
  panel.addEventListener('keydown', event => {
    const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
    if (mod && key === 'n') { event.preventDefault(); event.stopPropagation(); create(); }
    else if (mod && key === 's') { event.preventDefault(); event.stopPropagation(); if (active()?.temporary) toast('请先保存为 HTML 文档'); else flush().then(ok => toast(ok ? 'HTML 已保存' : 'HTML 保存失败，请重试')); }
    else if (event.key === 'F2') { event.preventDefault(); event.stopPropagation(); }
  }, true);
  $('#htmlCreateBtn').addEventListener('click', () => create());
  $('#htmlRunBtn').addEventListener('click', async () => { if (!await flush() || savingBlocked()) return; runPreview(); });
  $('#htmlSourceBtn').addEventListener('click', async () => { if (!await flush() || savingBlocked()) return; stopPreview(); source.hidden = false; });
  $('#htmlStopBtn').addEventListener('click', () => { if (savingBlocked() || !frame || !confirm('强制停止可能丢失页面尚未发送或保存的数据，继续吗？')) return; stopPreview(); source.hidden = false; toast('预览已停止，未确认的数据可能丢失'); });
  $('#htmlRetryBtn').addEventListener('click', async () => { for (const id of [...failedIds]) { const doc = docs.find(item => item.id === id); if (doc) await queueSave(doc); } });
  title.addEventListener('input', () => { if (active()) { active().title = title.value; scheduleSave(); renderList(); } });
  source.addEventListener('input', () => { if (active()) { active().source = source.value; scheduleSave(); } });
  search.addEventListener('input', renderList);
  $('#htmlDeleteBtn').addEventListener('click', async () => { const doc = active(); if (savingBlocked() || !doc || !confirm(`删除“${doc.title || '未命名 HTML'}”及其页面数据？`)) return; if (!await flush() || savingBlocked()) return; stopPreview(); try { if (!doc.temporary) await remove(doc.id, revisions.get(doc.id)); docs = docs.filter(item => item.id !== doc.id); sessions.delete(doc.id); revisions.delete(doc.id); activeId = null; renderEditor(); } catch (error) { console.error(error); toast('删除失败，文档可能已在其他页面更改'); } });
  $('#htmlClearDataBtn').addEventListener('click', async () => { const doc = active(); if (savingBlocked() || !doc || !confirm('清除此 HTML 文档保存的页面数据？')) return; if (!await flush() || savingBlocked()) return; stopPreview(); source.hidden = false; doc.storage = []; sessions.delete(doc.id); await queueSave(doc); });
  // Source export remains available even after a failed database write, so the
  // user's draft can be recovered without overwriting a concurrent version.
  $('#htmlExportBtn').addEventListener('click', () => { const doc = active(); if (!doc) return; const blob = new Blob([doc.source], {type:'text/html;charset=utf-8'}), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = (doc.title.replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').trim() || 'untitled') + '.html'; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000); });
  $('#htmlImportBtn').addEventListener('click', () => $('#htmlImportInput').click());
  async function openFile(file) {
    if (savingBlocked()) return;
    if (!/\.html?$/i.test(file.name) || file.size > 64*1024*1024) { toast('请选择不超过 64 MiB 的 HTML 文件'); return; }
    try {
      const text = await file.text();
      if (!await open() || !await flush() || savingBlocked()) return;
      const doc = normalizeHtmlDocument({ id:'preview-' + uid(), title:file.name.replace(/\.html?$/i,''), source:text.replace(/^\uFEFF/,''), storage:[], updatedAt:Date.now() });
      doc.temporary = true; docs.push(doc); activeId = doc.id; renderEditor();
    } catch (error) { console.error(error); toast('HTML 文件读取失败'); }
  }
  $('#htmlImportInput').addEventListener('change', event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) openFile(file); });
  $('#htmlSavePreviewBtn').addEventListener('click', async event => {
    const button = event.currentTarget, temp = active(); if (!temp?.temporary || button.disabled || savingBlocked()) return;
    if (isLibraryMutating()) { toast('请等待备份导入或集合删除完成'); return; }
    savingTemporary = temp.id; button.disabled = true; setStatus('正在保存临时 HTML');
    try {
      if (!await flush(true)) { if (!status.classList.contains('error')) setStatus('保存未完成 · 临时预览未保存'); toast('保存未完成，临时预览仍保留'); return; }
      if (active() !== temp) { setStatus('保存未完成 · 文档已变化'); toast('临时文档已变化，请重试'); return; }
      const saved = normalizeHtmlDocument({ ...temp, id:uid(), revision:0 });
      const next = await write(saved, 0); saved.revision = next; revisions.set(saved.id, next);
      // The preview may have sent more storage updates while the first write was
      // in flight. Stop it only after that write succeeds and retain updates
      // already received by the host as a follow-up save.
      stopPreview();
      const laterStorage = JSON.stringify(saved.storage) !== JSON.stringify(temp.storage);
      if (laterStorage) saved.storage = structuredClone(temp.storage);
      if (sessions.has(temp.id)) sessions.set(saved.id, sessions.get(temp.id)); sessions.delete(temp.id);
      docs = docs.filter(item => item.id !== temp.id); docs.push(saved); activeId = saved.id; renderEditor();
      if (laterStorage && !await queueSave(saved)) { toast('HTML 已创建，页面数据保存失败，请重试'); return; }
      toast('已保存为 HTML 文档');
    } catch (error) { console.error(error); setStatus('保存失败 · 临时预览未保存'); toast('保存失败，临时预览仍保留'); }
    finally { savingTemporary = null; button.disabled = false; }
  });
  return { flush, openFile, isOpen: () => !panel.hidden, async prepareImport() { if (!await flush() || savingBlocked()) return false; stopPreview(); source.hidden = false; return true; }, async reload() { adoptDocuments(await readAll()); if (activeId && !active()) activeId = null; if (!panel.hidden) renderEditor(); } };
}
