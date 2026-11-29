/* eslint-disable no-restricted-globals, no-underscore-dangle */
import { clientsClaim } from 'workbox-core';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import { CacheFirst, StaleWhileRevalidate } from 'workbox-strategies';

// A new version of the app takes over on the next visit.
self.skipWaiting();
clientsClaim();

// The app itself (HTML, scripts, styles, fonts): available offline.
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// The speech recogniser for "Recite": its engine (pinned versions that never
// change) is kept once, and is not fetched again in the background. The
// model files themselves are kept by the engine (cache "transformers-cache").
const ENGINE = /^\/npm\/(@huggingface\/transformers|onnxruntime-web)@/;
registerRoute(
  ({ url }) => url.origin === 'https://cdn.jsdelivr.net' && ENGINE.test(url.pathname),
  new CacheFirst({
    cacheName: 'recite-engine',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 20 }),
    ],
  }),
);
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.endsWith('/recite-worker.js'),
  new StaleWhileRevalidate({ cacheName: 'recite-engine' }),
);

// Quran text: answer from the saved copy straight away and refresh it in the
// background, so surahs that were opened before can be read offline.
// Downloads (marked `bb-download`) are kept by the app in its own cache.
registerRoute(
  ({ url }) => [
    'https://api.alquran.cloud',
    'https://api.quran.com',
    'https://cdn.jsdelivr.net',
    'https://raw.githubusercontent.com',
  ].includes(url.origin) && !url.searchParams.has('bb-download')
    && !ENGINE.test(url.pathname),
  new StaleWhileRevalidate({
    cacheName: 'quran-text',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 800 }),
    ],
  }),
);
