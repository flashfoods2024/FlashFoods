// =============================================================================
// Flash Foods — Service Worker
// Purpose: PWA caching + Firebase Cloud Messaging background notifications
// =============================================================================

// ---- Firebase Messaging ----------------------------------------------------
importScripts("/js/firebase/firebase-app-compat.js");
importScripts("/js/firebase/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "__FIREBASE_API_KEY__",
  authDomain: "__FIREBASE_AUTH_DOMAIN__",
  projectId: "__FIREBASE_PROJECT_ID__",
  storageBucket: "__FIREBASE_STORAGE_BUCKET__",
  messagingSenderId: "__FIREBASE_MESSAGING_SENDER_ID__",
  appId: "__FIREBASE_APP_ID__",
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage(function (payload) {
  // FCM SDK already shows payload.notification via showNotification; skip
  // here so the same push never produces two alerts.
  if (payload.notification) return;
  var data = payload.data || {};
  var notification = payload.notification || {};
  var tag = data.tag || "flashfoods-order-" + (data.orderId || Date.now());
  // Student order-ready is a normal sound+popup (no persistent alert/ringing).
  // Vendor new-order stays prominent until tapped.
  var isStudentOrderReady = data.type === "order_ready";

  self.registration.showNotification(notification.title || (isStudentOrderReady ? "Order Ready" : "New Order"), {
    body: notification.body || (isStudentOrderReady
      ? "Your order is ready for pickup."
      : "A new order has been placed."),
    icon: "/icons/icon-notification-192.png",
    badge: "/icons/badge-72.png",
    tag: tag,
    renotify: false,
    requireInteraction: !isStudentOrderReady,
    silent: false,
    vibrate: isStudentOrderReady ? [200] : [400, 200, 400, 200, 400],
    data: {
      click_action: data.click_action || "/vendor/orders/pending",
      vendorId: data.vendorId || null,
      orderId: data.orderId || null,
      timestamp: data.timestamp || Date.now(),
    },
  });
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();

  var clickAction = event.notification.data.click_action || "/vendor/orders/pending";
  var urlToOpen = new URL(clickAction, self.location.origin).href;

  event.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(function (windowClients) {
        for (var i = 0; i < windowClients.length; i++) {
          var client = windowClients[i];
          if (client.url.indexOf(self.location.origin) === 0) {
            return client.focus().then(function (c) {
              return c.navigate(urlToOpen);
            });
          }
        }
        return clients.openWindow(urlToOpen);
      }),
  );
});

// ---- PWA Caching -----------------------------------------------------------
const BUILD_ID = "__BUILD_ID__";
const CACHE_VERSION = "v-" + BUILD_ID;
const STATIC_CACHE = "flashfoods-static-" + CACHE_VERSION;

const PRECACHE = [
  "/food-placeholder.svg",
  "/background-image.png",
  "/images/canteen-bg.png",
  "/fonts/Transcity-DEMO.otf",
  "/icon.png?v=2",
  "/icons/icon-192x192.png?v=2",
  "/manifest.json",
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then(function (c) { return c.addAll(PRECACHE); })
      .then(function () { return self.skipWaiting(); }),
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (k) { return k !== STATIC_CACHE; })
            .map(function (k) { return caches.delete(k); }),
        );
      })
      .then(function () { return clients.claim(); }),
  );
});

self.addEventListener("message", function (e) {
  if (e.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  // Navigations are server-authoritative: never serve a cached HTML document.
  if (req.mode === "navigate" || req.destination === "document") {
    e.respondWith(fetch(req, { cache: "no-store" }));
    return;
  }
  var url = new URL(req.url);
  if (url.pathname.startsWith("/socket.io/")) return;
  if (url.pathname === "/version.json") return;
  // Notification clients must never be stale after a deploy.
  if (
    url.pathname === "/js/firebase-client.js" ||
    url.pathname === "/js/vendor-notifications-prompt.js" ||
    url.pathname === "/js/notif-enable-modal.js" ||
    url.pathname === "/js/firebase/firebase-app-compat.js" ||
    url.pathname === "/js/firebase/firebase-messaging-compat.js"
  ) {
    e.respondWith(fetch(req, { cache: "no-store" }));
    return;
  }
  // Unfingerprinted CSS changes without a name change: network-first so style
  // edits land on normal refresh. Cache the fresh copy for offline fallback.
  if (url.pathname.endsWith(".css")) {
    e.respondWith(
      fetch(req, { cache: "no-store" }).then(function (res) {
        var copy = res.clone();
        caches.open(STATIC_CACHE).then(function (c) { return c.put(req, copy); });
        return res;
      }).catch(function () { return caches.match(req); }),
    );
    return;
  }
  e.respondWith(caches.match(req).then(function (hit) { return hit || fetch(req); }));
});
