import fs from 'node:fs/promises';
import path from 'node:path';
import { buildBrowserCore } from './build-browser-core.mjs';
import { build } from 'esbuild';

const pages = path.resolve('dist/pages');
const standalone = path.resolve('dist/standalone');
const read = file => fs.readFile(file, 'utf8');
const [template, styles, app, core, katexCss, liveBundle] = await Promise.all([
  read('src/index.html'), read('src/styles.css'), read('src/app.js'),
  buildBrowserCore(), read('assets/vendor/katex.min.css'),
  build({ entryPoints: ['src/live-editor/editor.js'], bundle: true, write: false, metafile: true, format: 'iife', minify: true })
]);
// Ship the license text of every package actually present in the browser bundle,
// including transitive dependencies, in both Pages and standalone outputs.
const bundledPackages = [...new Set(Object.keys(liveBundle.metafile.inputs)
  .filter(name => name.startsWith('node_modules/')).map(name => {
    const parts = name.split('/');
    return parts[1].startsWith('@') ? parts.slice(1, 3).join('/') : parts[1];
  }))].sort();
const notices = await Promise.all(bundledPackages.map(async name => {
  const directory = path.join('node_modules', name);
  const filename = (await fs.readdir(directory)).find(item => /^licen[sc]e(?:\.|$)/i.test(item));
  if (!filename) throw new Error(`Missing license for bundled dependency ${name}`);
  return `// ${name}\n` + (await read(path.join(directory, filename))).split('\n').map(line => `// ${line}`).join('\n');
}));
const live = notices.join('\n') + '\n' + liveBundle.outputFiles[0].text;

function replaceOnce(source, marker, value) {
  if (source.split(marker).length !== 2) throw new Error(`Expected exactly one ${marker}`);
  return source.replace(marker, () => value);
}
function script(content) {
  if (/<\/script/i.test(content)) throw new Error('Inline script contains a closing script tag');
  return `<script>\n${content}\n</script>`;
}
function style(content) {
  if (/<\/style/i.test(content)) throw new Error('Inline CSS contains a closing style tag');
  return `<style>\n${content}\n</style>`;
}
let pageHtml = replaceOnce(template, '<!-- APP_STYLES -->', style(styles));
pageHtml = replaceOnce(pageHtml, '<!-- APP_SCRIPT -->', script(app));

// Rebuild only the two declared output directories; neither is an input directory.
await fs.rm(pages, { recursive: true, force: true });
await fs.rm(standalone, { recursive: true, force: true });
await fs.mkdir(path.join(pages, 'assets/vendor'), { recursive: true });
await fs.mkdir(standalone, { recursive: true });
await Promise.all([
  fs.cp('assets', path.join(pages, 'assets'), { recursive: true }),
  fs.copyFile('manifest.webmanifest', path.join(pages, 'manifest.webmanifest')),
  fs.copyFile('sw.js', path.join(pages, 'sw.js')),
  fs.writeFile(path.join(pages, 'index.html'), pageHtml),
  fs.writeFile(path.join(pages, 'portable-notes.html'), pageHtml),
  fs.writeFile(path.join(pages, '.nojekyll'), '')
]);
await fs.writeFile(path.join(pages, 'assets/vendor/portable-notes-core.js'), core);
await fs.writeFile(path.join(pages, 'assets/vendor/portable-notes-live.js'), live);

let inlineCss = katexCss.replace(/,url\(\.\.\/fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '');
const fontUrls = [...new Set([...inlineCss.matchAll(/url\(\.\.\/fonts\/([^)]+\.woff2)\)/g)].map(match => match[1]))];
if (!fontUrls.length) throw new Error('No KaTeX woff2 fonts found');
for (const name of fontUrls) {
  const font = await fs.readFile(path.join('assets/fonts', name));
  inlineCss = inlineCss.replaceAll(`url(../fonts/${name})`, `url(data:font/woff2;base64,${font.toString('base64')})`);
}
if (/url\(\.\.\/fonts\//.test(inlineCss)) throw new Error('Unresolved KaTeX font URL');
const icon = (await fs.readFile('assets/icons/icon-192.png')).toString('base64');
let singleHtml = pageHtml;
singleHtml = replaceOnce(singleHtml, '<link rel="manifest" href="manifest.webmanifest" />\n', '');
singleHtml = singleHtml.replaceAll('href="assets/icons/icon-192.png"', `href="data:image/png;base64,${icon}"`);
singleHtml = replaceOnce(singleHtml, '<link rel="stylesheet" href="assets/vendor/katex.min.css" />', style(inlineCss));
for (const name of ['marked.js', 'purify.min.js', 'katex.min.js']) {
  singleHtml = replaceOnce(singleHtml, `<script src="assets/vendor/${name}"></script>`, script(await read(`assets/vendor/${name}`)));
}
singleHtml = replaceOnce(singleHtml, '<script src="assets/vendor/portable-notes-core.js?v=7"></script>', script(core));
singleHtml = replaceOnce(singleHtml, '<script src="assets/vendor/portable-notes-live.js?v=3"></script>', script(live.replace(/<\/script/gi, '<\\/script')));
await fs.writeFile(path.join(standalone, 'portable-notes.html'), singleHtml);
console.log('Built dist/pages/ and dist/standalone/portable-notes.html');
