import fs from 'node:fs/promises';

// Keep the browser bundle derived from the same modules exercised by unit tests.
export async function buildBrowserCore() {
  const sources = [
    'src/note-model.js',
    'src/collection-model.js',
    'src/file-io.js',
    'src/text-edit.js',
    'src/markdown.js',
    'src/html-library.js'
  ];
  const modules = await Promise.all(sources.map(file => fs.readFile(file, 'utf8')));
  const body = modules.map(source => source.replace(/^export\s+/gm, '')).join('\n\n');
  return `/* Generated from src/ by scripts/build-browser-core.mjs. */\n(() => {\n'use strict';\n${body}\nwindow.PortableNotesCore = { normalizeNote, createEmptyNote, normalizeCollection, normalizeCollectionName, isCollectionNameAvailable, sortCollections, resolveCollectionId, isSafeCollectionId, parseTextFile, getExportName, downloadText, displayText, applyTextareaChange, renderMarkdown, normalizeHtmlStorage, normalizeHtmlDocument, htmlPreviewSource, createHtmlLibrary };\n})();\n`;
}
