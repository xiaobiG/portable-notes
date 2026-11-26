import fs from 'node:fs/promises';

export async function pasteImage(page) {
  const bytes = Array.from(await fs.readFile('assets/icons/icon-192.png'));
  await page.locator('#editorText').evaluate((element, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(data)], 'icon-192.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
  }, bytes);
}

export async function dropFiles(page, files, selector = '#dropZone') {
  return page.locator(selector).evaluate((element, values) => {
    const transfer = new DataTransfer();
    for (const file of values) transfer.items.add(new File([file.content || ''], file.name, { type: file.type || '' }));
    element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    return element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, files);
}
