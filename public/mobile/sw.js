/* SF Stock – เก็บไฟล์หน้าแอปสำหรับออฟไลน์ โดยให้ API เชื่อมต่อเซิร์ฟเวอร์เสมอ */
const CACHE_PREFIX = 'sf-stock-next-';
const VERSION = CACHE_PREFIX + 'v5';
const SHELL = ['/mobile', '/mobile/index.html', '/mobile/mobile.js', '/mobile/mobile.css', '/sf-theme.css', '/mobile/manifest.webmanifest', '/mobile/icon-192.png', '/mobile/icon-512.png', '/icon.jpg',
               '/dashboard.css', '/dashboard-data.js', '/dashboard-view.js', '/dashboard.js',
               'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js'];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(VERSION).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
    e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(CACHE_PREFIX) && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
    const req = e.request;
    const url = new URL(req.url);
    if (req.method !== 'GET' || url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
    if (url.origin === self.location.origin) {
        // ไฟล์ของแอป: เอาของใหม่จากเซิร์ฟเวอร์ก่อน ถ้าเน็ตหลุดใช้ของใน cache
        e.respondWith(fetch(req).then(res => {
            if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
            return res;
        }).catch(async () => {
            const cached = await caches.match(req, { cacheName: VERSION, ignoreSearch: true });
            if (cached) return cached;
            if (req.mode === 'navigate' && (url.pathname === '/mobile' || url.pathname === '/mobile/index.html')) {
                return await caches.match('/mobile/index.html', { cacheName: VERSION }) || Response.error();
            }
            return Response.error();
        }));
    } else {
        // ไลบรารี/ฟอนต์จาก CDN: ใช้ของใน cache ก่อน
        e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
            const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); return res;
        })));
    }
});
