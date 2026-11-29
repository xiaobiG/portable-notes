const CACHE_NAME = 'portable-notes-v21';
const APP_SHELL = [
  './',
  './portable-notes.html',
  './manifest.webmanifest',
  './assets/vendor/marked.js',
  './assets/vendor/purify.min.js',
  './assets/vendor/katex.min.js',
  './assets/vendor/katex.min.css',
  './assets/vendor/portable-notes-core.js?v=8',
  './assets/vendor/portable-notes-live.js?v=3',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/fonts/KaTeX_AMS-Regular.woff2',
  './assets/fonts/KaTeX_Caligraphic-Bold.woff2',
  './assets/fonts/KaTeX_Caligraphic-Regular.woff2',
  './assets/fonts/KaTeX_Fraktur-Bold.woff2',
  './assets/fonts/KaTeX_Fraktur-Regular.woff2',
  './assets/fonts/KaTeX_Main-Bold.woff2',
  './assets/fonts/KaTeX_Main-BoldItalic.woff2',
  './assets/fonts/KaTeX_Main-Italic.woff2',
  './assets/fonts/KaTeX_Main-Regular.woff2',
  './assets/fonts/KaTeX_Math-BoldItalic.woff2',
  './assets/fonts/KaTeX_Math-Italic.woff2',
  './assets/fonts/KaTeX_SansSerif-Bold.woff2',
  './assets/fonts/KaTeX_SansSerif-Italic.woff2',
  './assets/fonts/KaTeX_SansSerif-Regular.woff2',
  './assets/fonts/KaTeX_Script-Regular.woff2',
  './assets/fonts/KaTeX_Size1-Regular.woff2',
  './assets/fonts/KaTeX_Size2-Regular.woff2',
  './assets/fonts/KaTeX_Size3-Regular.woff2',
  './assets/fonts/KaTeX_Size4-Regular.woff2',
  './assets/fonts/KaTeX_Typewriter-Regular.woff2'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('portable-notes-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put('./portable-notes.html', copy));
          return response;
        })
        .catch(() => caches.match('./portable-notes.html'))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
      }
      return response;
    }))
  );
});
