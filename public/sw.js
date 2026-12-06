// Service worker minimo: necessario para a PWA ser instalavel. Nao faz cache (a API precisa estar sempre ao vivo).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
