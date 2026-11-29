/* 1-2Task service worker: offline app shell for the hosted web build.
 * The build (vite.config.ts, plugin "sw-precache") writes BUILD_ID and PRECACHE below, so every
 * deploy gets its own cache holding a shell and the exact hashed assets it references.
 * - Install: precache the shell and assets of this build.
 * - Page loads: network first. The fallback (offline, or a 5xx on '/') is the precached shell,
 *   never a page cached at runtime (so a 404, an error page or a newer shell without its assets is never served).
 * - Shell files and /assets/*: cache first; only good same-origin responses are stored.
 * - Other origins (Google) are never touched. Old caches are deleted on activate. */
const BUILD_ID = 'dev';
const PRECACHE = [];
const CACHE = `1-2task-${BUILD_ID}`;
const SHELL = ['/', '/manifest.webmanifest', '/icon.svg', '/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) =>
        c.addAll([...SHELL, ...PRECACHE].map((u) => new Request(u, { cache: 'reload' }))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('1-2task-') && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// ignoreVary: page requests carry headers (e.g. Origin) that the install-time requests didn't.
const shell = () => caches.open(CACHE).then((c) => c.match('/', { ignoreVary: true }));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          // Only a server error on the app page falls back to the shell. Redirects (an opaque
          // status 0 here), 4xx and everything else pass through, so a domain move or a login
          // in front of the app is never hidden by an old cached build.
          if (res.status < 500 || url.pathname !== '/') return res;
          return (await shell()) || res;
        })
        .catch(async () => (await shell()) || Response.error()),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (c) => {
        const hit = await c.match(req, { ignoreVary: true });
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok && res.type === 'basic') event.waitUntil(c.put(req, res.clone()));
        return res;
      }),
    );
  }
});
