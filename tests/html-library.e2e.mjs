import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { findBrowser } from './helpers/browser.mjs';
import { startTestServer } from './helpers/http-server.mjs';
import { dropFiles } from './helpers/files.mjs';

const chrome = findBrowser();
let browser, server;
test.before(async () => { server = await startTestServer('dist/pages'); browser = await chromium.launch({executablePath:chrome, headless:true}); });
test.after(async () => { if (browser) await browser.close(); if (server) await server.close(); });

async function openLibrary(page) { await page.locator('#htmlLibraryOpenBtn').click(); await page.locator('#htmlLibrary').waitFor({state:'visible'}); }
async function create(page, title, source) { await page.locator('#htmlCreateBtn').click(); await page.locator('#htmlTitle').fill(title); await page.locator('#htmlSource').fill(source); }
async function run(page) { await page.locator('#htmlRunBtn').click(); await page.locator('#htmlFrameHost iframe').waitFor({state:'visible'}); }
async function waitForHtmlRecord(page, title, source, storage) {
  await page.waitForFunction(({ title, source, storage }) => new Promise(resolve => {
    const open = indexedDB.open('portable-notes-db');
    open.onerror = () => resolve(false);
    open.onsuccess = () => {
      const db = open.result, request = db.transaction('html-documents').objectStore('html-documents').getAll();
      request.onsuccess = () => {
        const found = request.result.some(doc => doc.title === title && doc.source === source &&
          (storage === undefined || JSON.stringify(doc.storage) === JSON.stringify(storage)));
        db.close();
        resolve(found);
      };
      request.onerror = () => { db.close(); resolve(false); };
    };
  }), { title, source, storage });
}
async function backup(page) {
  const pending = page.waitForEvent('download');
  await page.locator('#htmlLibraryCloseBtn').click();
  await page.locator('#exportBtn').click();
  const download = await pending;
  return JSON.parse(await fs.readFile(await download.path(), 'utf8'));
}
const source = `<!doctype html><html><body><button id="save">保存</button><output id="value"></output><output id="parent"></output><script>
const output=document.querySelector('#value');
output.textContent=localStorage.getItem('value')||'空';
try { document.querySelector('#parent').textContent=parent.document.title } catch(e) { document.querySelector('#parent').textContent=e.name }
document.querySelector('#save').onclick=()=>{localStorage.setItem('value','已保存');sessionStorage.setItem('session','临时');output.textContent=localStorage.value};
</script></body></html>`;

test('HTML 独立库隔离预览、持久数据、备份和跨刷新恢复', async () => {
 const context=await browser.newContext({acceptDownloads:true}); const page=await context.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'}); await openLibrary(page); await create(page,'交互页面',source); await run(page);
  let child=page.frameLocator('#htmlFrameHost iframe'); await child.locator('#save').click();
  assert.equal(await child.locator('#value').textContent(),'已保存'); assert.equal(await child.locator('#parent').textContent(),'SecurityError');
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await page.locator('#htmlSourceBtn').click(); assert.equal(await page.locator('#htmlSource').inputValue(), source);
  await run(page); child=page.frameLocator('#htmlFrameHost iframe'); assert.equal(await child.locator('#value').textContent(),'已保存');
  const data=await backup(page); assert.equal(data.version,5); assert.equal(data.htmlDocuments.length,1); assert.equal(data.htmlDocuments[0].source,source); assert.deepEqual(data.htmlDocuments[0].storage,[['value','已保存']]);
  await page.reload({waitUntil:'networkidle'}); await openLibrary(page); await page.getByRole('button',{name:'交互页面',exact:true}).click(); await run(page);
  assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#value').textContent(),'已保存');
  assert.deepEqual(errors,[]);
  const restored=await browser.newContext(); const restoredPage=await restored.newPage();
  try {
   await restoredPage.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});
   await restoredPage.locator('#importInput').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
   await restoredPage.locator('#confirmImportBtn').click();
   await restoredPage.getByText(/NOTES IMPORTED/).waitFor();
   await openLibrary(restoredPage); await restoredPage.getByRole('button',{name:'交互页面',exact:true}).click(); await run(restoredPage);
   assert.equal(await restoredPage.frameLocator('#htmlFrameHost iframe').locator('#value').textContent(),'已保存');
  } finally {await restored.close();}
 } finally {await context.close();}
});

test('隔离页面可以加载远程脚本和允许跨域的 API', async () => {
 const api=http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin','*'); if(req.url==='/script.js'){res.setHeader('Content-Type','application/javascript');res.end('window.externalLibraryLoaded = true;');}else {res.setHeader('Content-Type','application/json');res.end('{"value":"网络可用"}');}});
 await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
 const origin=`http://127.0.0.1:${api.address().port}`;
 const context=await browser.newContext(); const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'}); await openLibrary(page);
  await create(page,'远程资源',`<!doctype html><script src="${origin}/script.js"></script><div id="result">等待</div><script>fetch('${origin}/data').then(r=>r.json()).then(d=>document.querySelector('#result').textContent=(window.externalLibraryLoaded?'脚本可用 ':'')+d.value)</script>`);
  await run(page); await page.frameLocator('#htmlFrameHost iframe').locator('#result').getByText('脚本可用 网络可用').waitFor({timeout:5000});
 } finally {await context.close();await new Promise(resolve=>api.close(resolve));}
});

test('离线单文件可预览和保存 HTML 页面数据', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await context.setOffline(true); await page.goto(pathToFileURL(process.cwd()+'/dist/standalone/portable-notes.html').href,{waitUntil:'load'});
  await openLibrary(page);await create(page,'离线页面',source);await run(page);
  const frame = page.locator('#htmlFrameHost iframe');
  const child = page.frameLocator('#htmlFrameHost iframe');
  const value = child.locator('#value');
  await value.filter({ hasText: '空' }).waitFor({ timeout: 5000 });
  await child.locator('#save').click();
  await waitForHtmlRecord(page, '离线页面', source, [['value', '已保存']]);
  await page.locator('#htmlSourceBtn').click();
  await frame.waitFor({ state: 'detached', timeout: 5000 });
  await run(page);
  await value.filter({ hasText: '已保存' }).waitFor({ timeout: 5000 });
  assert.equal(await value.textContent(), '已保存');
 } finally {await context.close();}
});

test('同一文档在其他页面修改后，旧页面不会覆盖并可导出草稿', async () => {
 const context=await browser.newContext({acceptDownloads:true});const first=await context.newPage();const second=await context.newPage();
 try {
  await first.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(first);await create(first,'并发样本','<p>初始</p>');
  await first.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await second.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(second);await second.getByRole('button',{name:'并发样本',exact:true}).click();
  await first.locator('#htmlSource').fill('<p>第一页面</p>');await first.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await second.locator('#htmlSource').fill('<p>第二页面草稿</p>');await second.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent.includes('其他页面更改'));
  const pending=second.waitForEvent('download');await second.locator('#htmlExportBtn').click();const download=await pending;
  assert.equal(await fs.readFile(await download.path(),'utf8'),'<p>第二页面草稿</p>');
  await first.locator('#htmlLibraryCloseBtn').click();await openLibrary(first);await first.getByRole('button',{name:'并发样本',exact:true}).click();
  assert.equal(await first.locator('#htmlSource').inputValue(),'<p>第一页面</p>');
 } finally {await context.close();}
});

test('HTML 保存失败时保留草稿并可重试', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);await create(page,'失败样本','<p>原文</p>');
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await waitForHtmlRecord(page, '失败样本', '<p>原文</p>');
  await page.evaluate(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='html-documents'){IDBObjectStore.prototype.put=put;throw new DOMException('模拟配额失败','QuotaExceededError')} return put.apply(this,args)}});
  await page.locator('#htmlSource').fill('<p>保留的草稿</p>');
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent.includes('保存失败'));
  assert.equal(await page.locator('#htmlSource').inputValue(),'<p>保留的草稿</p>');
  await page.locator('#htmlRetryBtn').click(); await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await waitForHtmlRecord(page, '失败样本', '<p>保留的草稿</p>');
  await page.locator('#htmlLibraryCloseBtn').click();await page.locator('#htmlLibrary').waitFor({state:'hidden'});await page.reload({waitUntil:'networkidle'});await openLibrary(page);await page.getByRole('button',{name:'失败样本',exact:true}).click();
  assert.equal(await page.locator('#htmlSource').inputValue(),'<p>保留的草稿</p>');
 } finally {await context.close();}
});

test('导入和导出独立 HTML 原文，sessionStorage 仅维持当前会话', async () => {
 const context=await browser.newContext({acceptDownloads:true});const page=await context.newPage();
 const html='<!doctype html><button id="save" onclick="sessionStorage.setItem(\'x\',\'yes\')">设置</button><span id="value"></span><script>document.querySelector(\'#value\').textContent=sessionStorage.getItem(\'x\')||\'empty\'</script>';
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);
  await page.locator('#htmlImportInput').setInputFiles({name:'example.html',mimeType:'text/html',buffer:Buffer.from(html)});
  await page.locator('#htmlSavePreviewBtn').waitFor({state:'visible'});
  assert.equal(await page.locator('#htmlSource').getAttribute('readonly'),'');
  await page.locator('#htmlSavePreviewBtn').click();
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  assert.equal(await page.locator('#htmlTitle').inputValue(),'example');assert.equal(await page.locator('#htmlSource').inputValue(),html);
  const pending=page.waitForEvent('download');await page.locator('#htmlExportBtn').click();const download=await pending;
  assert.equal(download.suggestedFilename(),'example.html');assert.equal(await fs.readFile(await download.path(),'utf8'),html);
  await run(page);await page.frameLocator('#htmlFrameHost iframe').locator('#save').click();await page.locator('#htmlSourceBtn').click();await run(page);
  assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#value').textContent(),'yes');
  await page.locator('#htmlLibraryCloseBtn').click();await page.reload({waitUntil:'networkidle'});await openLibrary(page);await page.getByRole('button',{name:'example',exact:true}).click();await run(page);
  assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#value').textContent(),'empty');
 } finally {await context.close();}
});

test('拖入 HTML 为临时只读预览，不写入备份，刷新后消失', async () => {
 const context=await browser.newContext({acceptDownloads:true}); const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});
  await dropFiles(page,[{name:'sample.html',type:'text/html',content:'<!doctype html><p>临时页面</p>'}]);
  await page.locator('#htmlSavePreviewBtn').waitFor({state:'visible'});
  assert.equal(await page.locator('#htmlSource').getAttribute('readonly'),'');
  await run(page); assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('p').textContent(),'临时页面');
  const data=await backup(page); assert.equal(data.htmlDocuments.length,0);
  await page.reload({waitUntil:'networkidle'});await openLibrary(page);
  assert.equal(await page.getByRole('button',{name:'预览 · sample',exact:true}).count(),0);
 } finally {await context.close();}
});

test('隔离预览清楚标明不支持的原生存储，且不读取宿主 IndexedDB', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);
  assert.match(await page.locator('#htmlRuntimeInfo').textContent(), /新建或导入/);
  await create(page,'能力检查',`<!doctype html><div id="result"></div><script>try{indexedDB.open('portable-notes-db');document.querySelector('#result').textContent='unexpected'}catch(e){document.querySelector('#result').textContent=e.name}</script>`);
  assert.match(await page.locator('#htmlRuntimeInfo').textContent(), /IndexedDB、Cookie、Cache Storage、OPFS/);
  await run(page);assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#result').textContent(),'SecurityError');
 } finally {await context.close();}
});

test('不同 HTML 文档的 localStorage 数据互相隔离', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);
  await create(page,'页面甲',source);await run(page);await page.frameLocator('#htmlFrameHost iframe').locator('#save').click();
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await page.locator('#htmlCreateBtn').click();await page.locator('#htmlTitle').fill('页面乙');await page.locator('#htmlSource').fill(source);await run(page);
  assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#value').textContent(),'空');
  await page.getByRole('button',{name:'页面甲',exact:true}).click();await run(page);
  assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#value').textContent(),'已保存');
 } finally {await context.close();}
});

test('远程资源长时间不结束加载时仍可保存并退出预览', async () => {
 const hanging=http.createServer((_req,res)=>{res.writeHead(200,{'Content-Type':'image/png'});res.write('partial');});
 await new Promise(resolve=>hanging.listen(0,'127.0.0.1',resolve));
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);
  const url=`http://127.0.0.1:${hanging.address().port}/slow`;
  await create(page,'缓慢资源',`<!doctype html><script>localStorage.setItem('k','v')</script><img src="${url}">`);
  await run(page);await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await page.locator('#htmlSourceBtn').click({timeout:5000});await page.locator('#htmlSource').waitFor({state:'visible',timeout:5000});
 } finally {await context.close();hanging.closeAllConnections();await new Promise(resolve=>hanging.close(resolve));}
});

test('临时预览的数据只在保存为 HTML 文档后进入备份', async () => {
 const context=await browser.newContext({acceptDownloads:true});const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});
  await dropFiles(page,[{name:'temporary.html',type:'text/html',content:'<!doctype html><script>localStorage.setItem("answer","42")</script><p>示例</p>'}]);
  await page.locator('#htmlSavePreviewBtn').waitFor({state:'visible'});await run(page);
  await page.frameLocator('#htmlFrameHost iframe').locator('p').waitFor();
  await page.locator('#htmlSavePreviewBtn').click();await page.waitForFunction(()=>document.querySelector('#htmlSavePreviewBtn').hidden);
  const data=await backup(page);assert.equal(data.htmlDocuments.length,1);assert.deepEqual(data.htmlDocuments[0].storage,[['answer','42']]);
 } finally {await context.close();}
});

test('旧数据库连接阻塞升级时提示，关闭旧连接后保留笔记并继续', async () => {
 const context=await browser.newContext();const oldPage=await context.newPage();const newPage=await context.newPage();
 try {
  await oldPage.goto(server.origin+'/assets/vendor/marked.js');
  await oldPage.evaluate(()=>new Promise((resolve,reject)=>{const req=indexedDB.open('portable-notes-db',2);req.onupgradeneeded=()=>{const db=req.result;db.createObjectStore('notes',{keyPath:'id'});db.createObjectStore('collections',{keyPath:'id'});};req.onsuccess=()=>{window.__oldDatabase=req.result;const tx=req.result.transaction('notes','readwrite');tx.objectStore('notes').put({id:'legacy',title:'旧版笔记',content:'保留原文',format:'md',createdAt:1,updatedAt:1});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)};req.onerror=()=>reject(req.error)}));
  await newPage.goto(server.origin+'/portable-notes.html',{waitUntil:'domcontentloaded'});
  await newPage.getByText('数据库升级被其他页面阻塞，请关闭其他旧版 Portable Notes 页面',{exact:true}).waitFor();
  await oldPage.evaluate(()=>window.__oldDatabase.close());
  await newPage.locator('#noteList .note-item',{hasText:'旧版笔记'}).waitFor();
  await openLibrary(newPage);await create(newPage,'升级后 HTML','<p>正常</p>');await newPage.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
 } finally {await context.close();}
});

test('localStorage 常见属性、枚举、删除和容量限制在隔离页可用', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);
  await create(page,'Storage 兼容',`<!doctype html><pre id="result"></pre><script>localStorage.setItem('a','一');localStorage.b='二';const before=[localStorage.length,localStorage.key(0),localStorage.getItem('b'),Object.keys(localStorage).join(','),'a' in localStorage];delete localStorage.b;let quota='';try{localStorage.setItem('large','x'.repeat(5*1024*1024))}catch(e){quota=e.name}document.querySelector('#result').textContent=JSON.stringify({before,after:localStorage.length,quota})</script>`);
  await run(page);const output=page.frameLocator('#htmlFrameHost iframe').locator('#result');await output.filter({hasText:'QuotaExceededError'}).waitFor();const result=JSON.parse(await output.textContent());
  assert.deepEqual(result,{before:[2,'a','二','a,b',true],after:1,quota:'QuotaExceededError'});
 } finally {await context.close();}
});

test('HTML 库中的提示和拖入遮罩位于库界面之上', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);
  const layers=await page.evaluate(()=>['#htmlLibrary','#toast','#fileDropOverlay'].map(selector=>Number(getComputedStyle(document.querySelector(selector)).zIndex)));
  assert.ok(layers[1]>layers[0]);assert.ok(layers[2]>layers[0]);
 } finally {await context.close();}
});

test('HTML 库的快捷键作用于 HTML 文档，不触发后台笔记操作', async () => {
 const context=await browser.newContext();const page=await context.newPage();
 try {
  await page.goto(server.origin+'/portable-notes.html',{waitUntil:'networkidle'});await openLibrary(page);await create(page,'快捷键','<p>初始</p>');
  const before=await page.evaluate(()=>new Promise((resolve,reject)=>{const req=indexedDB.open('portable-notes-db');req.onsuccess=()=>{const db=req.result,r=db.transaction('notes').objectStore('notes').count();r.onsuccess=()=>{db.close();resolve(r.result)};r.onerror=()=>reject(r.error)};req.onerror=()=>reject(req.error)}));
  await page.locator('#htmlSource').fill('<p>快捷保存</p>');await page.keyboard.press(process.platform==='darwin'?'Meta+s':'Control+s');
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus')?.textContent==='已保存');
  await page.keyboard.press(process.platform==='darwin'?'Meta+n':'Control+n');await page.waitForFunction(()=>document.querySelectorAll('.html-doc-item').length===2);
  const after=await page.evaluate(()=>new Promise((resolve,reject)=>{const req=indexedDB.open('portable-notes-db');req.onsuccess=()=>{const db=req.result,r=db.transaction('notes').objectStore('notes').count();r.onsuccess=()=>{db.close();resolve(r.result)};r.onerror=()=>reject(r.error)};req.onerror=()=>reject(req.error)}));
  assert.equal(after,before);
 } finally {await context.close();}
});

async function installTemporarySaveHook(page, replacement) {
 await page.route('**/assets/vendor/portable-notes-core.js*', async route => {
  const response = await route.fetch(); const body = await response.text();
  const marker = 'const next = await write(saved, 0);';
  assert.equal(body.split(marker).length, 2, '未找到临时保存测试注入点');
  await route.fulfill({response, body:body.replace(marker, replacement + '\n      ' + marker)});
 });
}

async function htmlRecords(page) {
 return page.evaluate(() => new Promise((resolve, reject) => {
  const request = indexedDB.open('portable-notes-db'); request.onerror = () => reject(request.error);
  request.onsuccess = () => { const db = request.result, r = db.transaction('html-documents').objectStore('html-documents').getAll(); r.onsuccess = () => { db.close(); resolve(r.result); }; r.onerror = () => { db.close(); reject(r.error); }; };
 }));
}

for (const mode of ['http', 'offline-file']) test(`同一页面连续保存临时 HTML 且无未捕获异常 (${mode})`, async () => {
 const context=await browser.newContext(); const page=await context.newPage(); const errors=[];page.on('pageerror', e=>errors.push(e.message));
 try {
  if (mode==='offline-file') { await context.setOffline(true); await page.goto(pathToFileURL(process.cwd()+'/dist/standalone/portable-notes.html').href); }
  else await page.goto(server.origin+'/portable-notes.html');
  for (const [name,content] of [['first.html','<!doctype html><p>first</p>'],['second.html','<!doctype html><p>second</p>']]) {
   await dropFiles(page,[{name,type:'text/html',content}]);
   const button=page.locator('#htmlSavePreviewBtn'); await button.waitFor({state:'visible'}); assert.equal(await button.isEnabled(),true);
   if(name==='second.html') {await run(page);await page.frameLocator('#htmlFrameHost iframe').locator('p').waitFor();}
   await button.click();await button.waitFor({state:'hidden'});await page.waitForFunction(()=>!document.querySelector('#htmlSavePreviewBtn').disabled);
  }
  const records=await htmlRecords(page); assert.deepEqual(records.map(r=>[r.title,r.source]).sort(),[['first','<!doctype html><p>first</p>'],['second','<!doctype html><p>second</p>']]);
  assert.deepEqual(errors,[]);
 } finally {await context.close();}
});

test('临时 HTML 保存失败保留预览数据，可重试且不会重复创建', async () => {
 const context=await browser.newContext();const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try {
  await page.goto(server.origin+'/portable-notes.html');
  const html='<!doctype html><button onclick="localStorage.setItem(\'k\',\'v\')">写入</button>';
  await dropFiles(page,[{name:'retry.html',type:'text/html',content:html}]);await run(page);await page.frameLocator('#htmlFrameHost iframe').locator('button').click();
  await page.evaluate(()=>{const original=IDBObjectStore.prototype.put; IDBObjectStore.prototype.put=function(...args) { if (this.name==='html-documents') { IDBObjectStore.prototype.put=original; this.transaction.abort(); return; } return original.apply(this,args); };});await page.locator('#htmlSavePreviewBtn').click();
  await page.getByText('保存失败，临时预览仍保留').waitFor();assert.equal(await page.locator('#htmlSavePreviewBtn').isEnabled(),true);
  assert.match(await page.locator('#htmlSaveStatus').textContent(),/保存失败/);
  assert.equal(await page.locator('#htmlFrameHost iframe').isVisible(),true);assert.equal((await htmlRecords(page)).length,0);
  await page.locator('#htmlSavePreviewBtn').click();await page.locator('#htmlSavePreviewBtn').waitFor({state:'hidden'});await page.waitForFunction(()=>!document.querySelector('#htmlSavePreviewBtn').disabled);
  const records=await htmlRecords(page);assert.equal(records.length,1);assert.equal(records[0].source,html);assert.deepEqual(records[0].storage,[['k','v']]);assert.deepEqual(errors,[]);
 } finally {await context.close();}
});

test('预览握手超时时临时保存可重试', async () => {
 const context=await browser.newContext();const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try {
  await page.route('**/assets/vendor/portable-notes-core.js*',async route=>{
   const response=await route.fetch(), body=await response.text();
   const marker="if (event.source === parent && event.data?.portableNotesHtml === 'flush'";
   assert.equal(body.split(marker).length,2);
   await route.fulfill({response,body:body.replace(marker,"if (!window.__blockFlush && event.source === parent && event.data?.portableNotesHtml === 'flush'")});
  });
  await page.goto(server.origin+'/portable-notes.html');
  await dropFiles(page,[{name:'timeout.html',type:'text/html',content:'<!doctype html><script>window.__blockFlush=true</script><p>运行中</p>'}]);await run(page);
  await page.frameLocator('#htmlFrameHost iframe').locator('p').waitFor();await page.locator('#htmlSavePreviewBtn').click();
  await page.getByText('保存未完成，临时预览仍保留').waitFor({timeout:6000});assert.match(await page.locator('#htmlSaveStatus').textContent(),/页面无响应/);
  assert.equal(await page.locator('#htmlSavePreviewBtn').isEnabled(),true);assert.equal((await htmlRecords(page)).length,0);
  await page.frameLocator('#htmlFrameHost iframe').locator('p').evaluate(()=>{window.__blockFlush=false});
  await page.locator('#htmlSavePreviewBtn').click();await page.locator('#htmlSavePreviewBtn').waitFor({state:'hidden'});assert.equal((await htmlRecords(page)).length,1);assert.deepEqual(errors,[]);
 } finally {await context.close();}
});

test('临时保存期间阻止切换关闭和重复保存，并保留期间收到的页面数据', async () => {
 const context=await browser.newContext();const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try {
  await installTemporarySaveHook(page, 'if (window.__saveGate) { window.__saveWaiting = true; await window.__saveGate; }');
  await page.goto(server.origin+'/portable-notes.html');
  await dropFiles(page,[{name:'first.html',type:'text/html',content:'<p>first</p>'}]);await page.locator('#htmlSavePreviewBtn').click();await page.locator('#htmlSavePreviewBtn').waitFor({state:'hidden'});await page.waitForFunction(()=>!document.querySelector('#htmlSavePreviewBtn').disabled);
  const html=`<!doctype html><button id="local" onclick="localStorage.setItem('k','later')">local</button><button id="session" onclick="sessionStorage.setItem('s','current');parent.postMessage({testMarker:'session-sent'},'*')">session</button><span id="result"></span><script>document.querySelector('#result').textContent=(localStorage.getItem('k')||'none')+'/'+(sessionStorage.getItem('s')||'none')</script>`;
  await dropFiles(page,[{name:'later.html',type:'text/html',content:html}]);await run(page);await page.frameLocator('#htmlFrameHost iframe').locator('#result').waitFor();
  await page.evaluate(()=>{window.__saveGate=new Promise(resolve=>{window.__releaseSave=resolve})});await page.locator('#htmlSavePreviewBtn').click();await page.waitForFunction(()=>window.__saveWaiting);
  assert.equal(await page.locator('#htmlSavePreviewBtn').isDisabled(),true);
  await page.locator('#htmlSavePreviewBtn').evaluate(button=>button.click());await page.getByRole('button',{name:'first',exact:true}).click();
  await page.locator('#htmlLibraryCloseBtn').click();await dropFiles(page,[{name:'ignored.html',type:'text/html',content:'ignored'}]);
  assert.equal(await page.locator('#htmlLibrary').isVisible(),true);assert.equal(await page.locator('#htmlTitle').inputValue(),'later');assert.equal(await page.locator('#htmlFrameHost iframe').isVisible(),true);
  await page.evaluate(()=>window.addEventListener('message', event=>{if(event.data?.testMarker==='session-sent') window.__sessionAck=true;}));
  await page.frameLocator('#htmlFrameHost iframe').locator('#local').click();await page.frameLocator('#htmlFrameHost iframe').locator('#session').click();
  await page.waitForFunction(()=>window.__sessionAck);
  await page.evaluate(()=>window.__releaseSave());await page.locator('#htmlSavePreviewBtn').waitFor({state:'hidden'});await page.waitForFunction(()=>!document.querySelector('#htmlSavePreviewBtn').disabled && document.querySelector('#htmlSaveStatus').textContent==='已保存');
  let records=await htmlRecords(page);assert.equal(records.length,2);assert.deepEqual(records.find(r=>r.title==='later').storage,[['k','later']]);
  await run(page);assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#result').textContent(),'later/current');
  await page.locator('#htmlLibraryCloseBtn').click();await page.reload();await openLibrary(page);await page.getByRole('button',{name:'later',exact:true}).click();await run(page);
  assert.equal(await page.frameLocator('#htmlFrameHost iframe').locator('#result').textContent(),'later/none');records=await htmlRecords(page);assert.equal(records.length,2);assert.deepEqual(errors,[]);
 } finally {await context.close();}
});

test('保存期间追加的页面数据写入失败后可重试，不重复创建文档', async () => {
 const context=await browser.newContext();const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try {
  await installTemporarySaveHook(page, 'if (window.__saveGate) { window.__saveWaiting = true; await window.__saveGate; }');
  await page.goto(server.origin+'/portable-notes.html');
  await dropFiles(page,[{name:'late-error.html',type:'text/html',content:`<!doctype html><button onclick="localStorage.setItem('k','later')">write</button>`}]);await run(page);await page.frameLocator('#htmlFrameHost iframe').locator('button').waitFor();
  await page.evaluate(()=>{window.__saveGate=new Promise(resolve=>{window.__releaseSave=resolve});const put=IDBObjectStore.prototype.put;let count=0;IDBObjectStore.prototype.put=function(...args){if(this.name==='html-documents' && ++count===2){IDBObjectStore.prototype.put=put;this.transaction.abort();return;}return put.apply(this,args);};});
  await page.locator('#htmlSavePreviewBtn').click();await page.waitForFunction(()=>window.__saveWaiting);await page.frameLocator('#htmlFrameHost iframe').locator('button').click();
  await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus').textContent.includes('临时预览'));await page.evaluate(()=>window.__releaseSave());
  await page.getByText('HTML 已创建，页面数据保存失败，请重试').waitFor();await page.waitForFunction(()=>!document.querySelector('#htmlSavePreviewBtn').disabled);
  let records=await htmlRecords(page);assert.equal(records.length,1);assert.deepEqual(records[0].storage,[]);assert.equal(await page.locator('#htmlRetryBtn').isVisible(),true);
  await page.locator('#htmlRetryBtn').click();await page.waitForFunction(()=>document.querySelector('#htmlSaveStatus').textContent==='已保存');
  records=await htmlRecords(page);assert.equal(records.length,1);assert.deepEqual(records[0].storage,[['k','later']]);assert.deepEqual(errors,[]);
 } finally {await context.close();}
});
