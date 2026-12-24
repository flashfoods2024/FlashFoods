(function () {
  "use strict";

  if (typeof firebase === "undefined") return;
  if (!("Notification" in window)) return;
  if (!("serviceWorker" in navigator)) return;

  var config = window.__FIREBASE_CONFIG__;
  if (!config) return;
  // Use the FCM SDK default VAPID key. The Render FIREBASE_VAPID_KEY has
  // belonged to a different Firebase project, which made FCM reject web-token
  // registration with 401; the SDK default key delivers for flashfoods-production.
  var initConfig = Object.assign({}, config);
  delete initConfig.vapidKey;
  var vapidKey = null;

  // Token ownership is keyed per user so switching accounts on the same
  // browser cannot leave a stale token bound to the previous user.
  // Vendors use __FCM_VENDOR_ID__ (kept for compatibility); students set
  // __FCM_USER_ID__ with role-specific register URLs from the header.
  var userId = String(window.__FCM_USER_ID__ || window.__FCM_VENDOR_ID__ || "unknown");
  var TOKEN_KEY = "fcm_token:" + userId;
  var VENDOR_KEY = "fcm_vendor";
  var REGISTER_URL = window.__FCM_REGISTER_URL__ || "/api/fcm/register";
  var UNREGISTER_URL = window.__FCM_UNREGISTER_URL__ || "/api/fcm/unregister";
  var DEFAULT_DASHBOARD = window.__FCM_DEFAULT_PAGE__ || "/vendor/orders/pending";
  var role = REGISTER_URL.indexOf("/student/") !== -1 ? "student" : "vendor";

  if (firebase.apps.length === 0) {
    try {
      firebase.initializeApp(initConfig);
    } catch (e) {
      console.error("[FCM] Firebase init failed:", e.message);
      return;
    }
  }

  function jsonPost(path, body) {
    return fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  // If a different user previously registered here, release that binding.
  var previousVendor = localStorage.getItem(VENDOR_KEY);
  if (previousVendor && previousVendor !== userId) {
    var staleToken = localStorage.getItem("fcm_token:" + previousVendor);
    if (staleToken) {
      jsonPost(UNREGISTER_URL, { token: staleToken }).catch(function () {});
    }
    localStorage.removeItem("fcm_token:" + previousVendor);
  }
  localStorage.setItem(VENDOR_KEY, userId);

  // Retry delay for a failed register POST (test override, else 10s).
  var REGISTER_RETRY_MS =
    typeof window !== "undefined" && window.__FCM_REGISTER_RETRY_MS__ != null
      ? window.__FCM_REGISTER_RETRY_MS__
      : 10000;

  function tokenPrefix(value) {
    return String(value || "").slice(0, 8);
  }

  var RECOVERY_KEY = "fcm_subscription_recovery:" + userId;

  function clearFirebaseCaches() {
    if (typeof indexedDB === "undefined" || typeof indexedDB.open !== "function") {
      return Promise.resolve();
    }
    var stores = [
      ["firebase-installations-database", "firebase-installations-store"],
      ["firebase-messaging-database", "firebase-messaging-store"],
    ];
    return Promise.all(stores.map(function (pair) {
      return new Promise(function (resolve) {
        try {
          var req = indexedDB.open(pair[0]);
          req.onerror = function () { resolve(); };
          req.onblocked = function () { resolve(); };
          req.onsuccess = function () {
            var db = req.result;
            try {
              if (!db.objectStoreNames.contains(pair[1])) {
                db.close();
                resolve();
                return;
              }
              var tx = db.transaction(pair[1], "readwrite");
              tx.objectStore(pair[1]).clear();
              tx.oncomplete = tx.onerror = tx.onabort = function () {
                try { db.close(); } catch (e) {}
                resolve();
              };
            } catch (e) {
              try { db.close(); } catch (closeErr) {}
              resolve();
            }
          };
        } catch (e) {
          resolve();
        }
      });
    })).catch(function () {});
  }

  function clearStalePushSubscription(registration) {
    if (!registration || !registration.pushManager ||
        typeof registration.pushManager.getSubscription !== "function") {
      return Promise.resolve();
    }
    return Promise.resolve(registration.pushManager.getSubscription())
      .then(function (sub) {
        if (sub && typeof sub.unsubscribe === "function") {
          return sub.unsubscribe().catch(function () {});
        }
        return null;
      })
      .catch(function () {});
  }

  function isRecoverableTokenError(err) {
    var code = String((err && err.code) || "");
    var message = String((err && err.message) || "");
    return code === "messaging/token-subscribe-failed" ||
      /token-subscribe-failed|authentication credential|UNAUTHENTICATED|invalid-vapid-key|401/i.test(message);
  }

  function clearRecoveryMarker() {
    try { sessionStorage.removeItem(RECOVERY_KEY); } catch (e) {}
  }

  function recoverStalePushState(registration) {
    try {
      if (sessionStorage.getItem(RECOVERY_KEY) === "1") return Promise.resolve(false);
      sessionStorage.setItem(RECOVERY_KEY, "1");
    } catch (e) {
      /* storage unavailable; continue best-effort recovery */
    }
    return clearFirebaseCaches()
      .then(function () { return clearStalePushSubscription(registration); })
      .then(function () {
        if (typeof window !== "undefined" && window.location &&
            typeof window.location.reload === "function") {
          window.location.reload();
        }
        return true;
      });
  }

  // Persist a (possibly refreshed) token, releasing the previous one first.
  // Registration POSTs on EVERY app open (idempotent server upsert that
  // refreshes lastSeenAt), so a rotated token heals itself without the user
  // tapping anything. A failed POST retries once, then surfaces the banner.
  function registerToken(token, attempt) {
    if (!token) return Promise.resolve();
    attempt = attempt || 0;
    var previous = localStorage.getItem(TOKEN_KEY);
    var chain = Promise.resolve();
    if (previous && previous !== token) {
      chain = jsonPost(UNREGISTER_URL, { token: previous }).catch(function () {});
    }
    return chain
      .then(function () {
        return jsonPost(REGISTER_URL, {
          token: token,
          deviceInfo: navigator.userAgent,
        });
      })
      .then(function (response) {
        if (response && response.ok) {
          localStorage.setItem(TOKEN_KEY, token);
          clearRecoveryMarker();
          console.log(
            "[FCM] auto-register role=" + role + " token=" + tokenPrefix(token),
          );
          hideOffBanner();
        } else if (attempt < 1) {
          return new Promise(function (resolve) {
            setTimeout(function () {
              resolve(registerToken(token, attempt + 1));
            }, REGISTER_RETRY_MS);
          });
        } else {
          showOffBanner();
        }
      })
      .catch(function () {
        if (attempt < 1) {
          return new Promise(function (resolve) {
            setTimeout(function () {
              resolve(registerToken(token, attempt + 1));
            }, REGISTER_RETRY_MS);
          });
        }
        showOffBanner();
      });
  }

  var messaging = firebase.messaging();

  // Push subscribe fails with "no active Service Worker" when getToken()
  // runs before a worker has activated (fresh profile, worker still
  // installing/waiting, or registrations just cleared). Every subscribe path
  // below goes through here first. The app's single worker is /sw.js
  // (registered by update-manager.js); no second worker is introduced so
  // update/version management keeps working.
  function ensureServiceWorker() {
    if (!("serviceWorker" in navigator)) {
      return Promise.reject(new Error("no-sw"));
    }
    var container = navigator.serviceWorker;
    function withRegistration(reg) {
      if (!reg) {
        return container.register("/sw.js", { scope: "/" }).then(withRegistration);
      }
      console.log("[FCM] SW registered scope=" + reg.scope);
      var pending = reg.active ? null : reg.installing || reg.waiting;
      if (!pending) {
        console.log("[FCM] SW active");
        return Promise.resolve(reg);
      }
      return new Promise(function (resolve) {
        pending.addEventListener("statechange", function (e) {
          if (e.target.state === "activated") {
            console.log("[FCM] SW active");
            resolve(reg);
          }
        });
      });
    }
    try {
      var lookup = typeof container.getRegistration === "function"
        ? container.getRegistration("/")
        : Promise.resolve(null);
      return Promise.resolve(lookup).then(withRegistration).then(function (reg) {
        // Belt-and-braces: ready only fulfills with an active worker.
        return container.ready.then(function () {
          return reg;
        });
      });
    } catch (err) {
      return container.ready;
    }
  }

  function getTokenWithSW() {
    return ensureServiceWorker().then(function (registration) {
      return migratePushSubscription(registration).then(function () {
        console.log("[FCM] getToken called");
        return Promise.resolve()
          .then(function () {
            return messaging.getToken({
              serviceWorkerRegistration: registration,
            });
          })
          .catch(function (err) {
            if (!isRecoverableTokenError(err)) throw err;
            console.log("[FCM] token subscribe failed — recovering stale push state");
            return recoverStalePushState(registration).then(function (recovering) {
              if (recovering) return new Promise(function () {});
              throw err;
            });
          });
      });
    });
  }

  var PUSH_VERSION_KEY = "fcm_push_subscription_version";
  var PUSH_VERSION = "sdk-default-v1";

  function migratePushSubscription(registration) {
    try {
      if (localStorage.getItem(PUSH_VERSION_KEY) === PUSH_VERSION) return Promise.resolve();
    } catch (e) {}
    return clearFirebaseCaches()
      .then(function () { return clearStalePushSubscription(registration); })
      .then(function () {
        try { localStorage.setItem(PUSH_VERSION_KEY, PUSH_VERSION); } catch (e) {}
      });
  }

  if (typeof window !== "undefined") {
    window.__FCM_PREPARE_PUSH__ = function () {
      return ensureServiceWorker().then(migratePushSubscription);
    };
  }

  // Manual retry used by the banner and by in-page opt-in cards
  // (e.g. student home "Turn on order updates"). Re-runs the full
  // permission → subscribe → register chain on demand.
  function retryRegistration() {
    clearRecoveryMarker();
    return ensureServiceWorker()
      .then(function () {
        return Notification.requestPermission();
      })
      .then(function (permission) {
        if (permission !== "granted") {
          hideOffBanner();
          return null;
        }
        return getTokenWithSW();
      })
      .then(function (token) {
        if (!token) {
          showOffBanner(true);
          return null;
        }
        return registerToken(token);
      })
      .then(hideOffBanner)
      .catch(function () {
        showOffBanner(true);
      });
  }

  if (typeof window !== "undefined") {
    window.__FCM_RETRY__ = retryRegistration;
  }

  // Release this device's push token before a logout form submits, so a
  // logged-out vendor/student cannot keep receiving alerts on a shared device.
  function releaseTokenOnLogout(token) {
    return new Promise(function (resolve) {
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      }
      var timer = setTimeout(finish, 1500);
      if (!token) {
        finish();
        return;
      }
      jsonPost(UNREGISTER_URL, { token: token }).then(finish, finish);
    });
  }

  function clearStoredToken() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      if (localStorage.getItem(VENDOR_KEY) === userId) {
        localStorage.removeItem(VENDOR_KEY);
      }
    } catch (e) {}
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "submit",
      function (event) {
        var form = event && event.target;
        if (!form || typeof form.getAttribute !== "function") return;
        if (form.getAttribute("action") !== "/logout") return;
        if (form.getAttribute("data-fcm-logout-pending") === "1") return;
        event.preventDefault();
        if (typeof form.setAttribute === "function") {
          form.setAttribute("data-fcm-logout-pending", "1");
        }
        var token = null;
        try {
          token = localStorage.getItem(TOKEN_KEY);
        } catch (e) {}
        clearStoredToken();
        releaseTokenOnLogout(token).then(function () {
          if (typeof form.submit === "function") form.submit();
        });
      },
      true,
    );
  }

  // Removes a previously mounted banner, if any (e.g. rendered by an older
  // cached copy of this script). The banner itself is permanently retired.
  function hideOffBanner() {
    if (typeof document === "undefined") return;
    var el = document.getElementById("fcm-off-banner");
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  // The in-app "Notifications off" banner was permanently removed — it
  // overlapped the bottom navigation. This is a no-op kept so the existing
  // call sites stay valid; permission is requested via native flows
  // (in-page opt-in cards through window.__FCM_RETRY__).
  function showOffBanner() {
    return;
  }

  // Foreground delivery: the browser does not auto-display FCM messages while
  // the tab is focused. Show the same notification the background worker would,
  // reusing the payload tag so it never duplicates the socket-driven alert.
  messaging.onMessage(function (payload) {
    try {
      var data = payload.data || {};
      var notification = payload.notification || {};
      var isStudentOrderReady = data.type === "order_ready";
      navigator.serviceWorker.ready.then(function (registration) {
        registration.showNotification(notification.title || (isStudentOrderReady ? "Order Ready" : "New Order"), {
          body: notification.body || (isStudentOrderReady
            ? "Your order is ready for pickup."
            : "A new order has been placed."),
          icon: notification.icon || "/icons/icon-notification-192.png",
          badge: "/icons/badge-72.png",
          tag: data.tag || "flashfoods-order-" + (data.orderId || Date.now()),
          renotify: false,
          requireInteraction: !isStudentOrderReady,
          silent: false,
          vibrate: isStudentOrderReady ? [200] : [400, 200, 400, 200, 400],
          data: {
            click_action: data.click_action || DEFAULT_DASHBOARD,
            orderId: data.orderId || null,
          },
        });
      });
    } catch (e) {
      console.error("[FCM] foreground notification failed:", e.message);
    }
  });

  // NOTE: no onTokenRefresh handler. The bundled Firebase Messaging SDK
  // (v9+ compat) removed that callback; token rotation is handled
  // internally and getToken() below always resolves the current token, so
  // every fresh registration re-registers the live value. Calling the
  // removed method throws and would abort registration entirely.

  // Auto-register on every app open while permission is granted: silent and
  // idempotent (the server upsert refreshes lastSeenAt), so a rotated or
  // server-pruned token heals itself with zero taps. Permission is never
  // requested unasked here — the in-page opt-in cards own the ask.
  if (Notification.permission === "granted") {
    getTokenWithSW()
      .then(function (token) {
        if (!token) return null;
        return registerToken(token);
      })
      .catch(function (err) {
        console.error("[FCM] Token registration failed:", err && err.message);
        showOffBanner(true);
      });
  } else {
    showOffBanner();
  }
})();
