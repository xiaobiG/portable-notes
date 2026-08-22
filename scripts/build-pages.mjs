import fs from 'node:fs/promises';
import path from 'node:path';

await import('./build-browser-core.mjs');

const root = process.cwd();
const dist = path.join(root, 'dist');

await fs.rm(dist, { recursive: true, force: true });
await fs.mkdir(dist, { recursive: true });

await Promise.all([
  fs.copyFile(path.join(root, 'portable-notes.html'), path.join(dist, 'index.html')),
  fs.copyFile(path.join(root, 'portable-notes.html'), path.join(dist, 'portable-notes.html')),
  fs.copyFile(path.join(root, 'manifest.webmanifest'), path.join(dist, 'manifest.webmanifest')),
  fs.copyFile(path.join(root, 'sw.js'), path.join(dist, 'sw.js')),
  fs.cp(path.join(root, 'assets'), path.join(dist, 'assets'), { recursive: true }),
  fs.writeFile(path.join(dist, '.nojekyll'), '', 'utf8')
]);

console.log('Built GitHub Pages artifact in dist/');
