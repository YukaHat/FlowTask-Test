/* TaskFlow Pro — service worker: offline shell + nhắc hạn nền */
const CACHE = "tf-shell-v1";
const SHELL = ["./", "index.html", "style.css", "script.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
    e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
    e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// stale-while-revalidate cho file cùng nguồn
self.addEventListener("fetch", e => {
    const r = e.request;
    if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
    e.respondWith(caches.open(CACHE).then(async c => {
        const hit = await c.match(r, { ignoreSearch: true });
        const net = fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }).catch(() => hit);
        return hit || net;
    }));
});

// ---- IndexedDB: trang ghi danh sách hạn, SW đọc ----
const idb = () => new Promise((ok, no) => {
    const q = indexedDB.open("tf-sw", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("kv");
    q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error);
});
const idbGet = async k => { const d = await idb(); return new Promise(ok => { const q = d.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => ok(q.result); q.onerror = () => ok(undefined); }); };
const idbSet = async (k, v) => { const d = await idb(); return new Promise(ok => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => ok(); }); };

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

async function checkDeadlines() {
    const data = await idbGet("deadlines");
    if (!data || !data.tasks) return;
    const today = new Date(ymd(new Date()) + "T00:00:00");
    const sent = new Set(data.swSent || []);
    for (const t of data.tasks) {
        const days = Math.round((new Date(t.due + "T00:00:00") - today) / 86400000);
        const type = days < 0 ? "overdue" : days <= 2 ? "soon" : null;
        if (!type) continue;
        const key = `deadline-${t.id}-${type}-${t.due}`;
        if (sent.has(key)) continue;
        sent.add(key);
        await self.registration.showNotification(type === "overdue" ? "Công việc quá hạn" : "Sắp đến hạn", {
            body: `${t.title} — ${days < 0 ? "Quá hạn " + Math.abs(days) + " ngày" : days === 0 ? "Hết hạn hôm nay" : "Còn " + days + " ngày"}`,
            tag: key, icon: "icon-192.png", badge: "icon-192.png", data: { taskId: t.id }
        });
    }
    data.swSent = [...sent].slice(-200);
    await idbSet("deadlines", data);
}
self.addEventListener("periodicsync", e => { if (e.tag === "tf-deadlines") e.waitUntil(checkDeadlines()); });
self.addEventListener("message", e => { if (e.data === "check-deadlines") e.waitUntil(checkDeadlines()); });

self.addEventListener("notificationclick", e => {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(cs => {
        const c = cs[0];
        if (c) { c.postMessage({ openTask: e.notification.data && e.notification.data.taskId }); return c.focus(); }
        return self.clients.openWindow("./");
    }));
});
