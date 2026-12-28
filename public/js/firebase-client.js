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
  var PUSH_VERSION_KEY = "fcm_push_subscription_version";
  var PUSH_VERSION = "sdk-default-v2";
  var MIGRATION_FAILURES_KEY = "fcm_migration_failures";
  var MAX_MIGRATION_FAILURES = 3;
  var REPAIR_PENDING_KEY = "fcm_repair_pending";
  var migrationPending = false;
  var migrationResultPromise = null;

  function deleteFirebaseDatabase(name) {
    return new Promise(function (resolve) {
      if (typeof indexedDB === "undefined" || typeof indexedDB.deleteDatabase !== "function") {
        resolve();
        return;
      }
      var settled = false;
      var timer = setTimeout(finish, 1000);
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      }
      try {
        var req = indexedDB.deleteDatabase(name);
        req.onsuccess = finish;
        req.onerror = finish;
        req.onblocked = finish;
      } catch (e) {
        finish();
      }
    });
  }

  var FIREBASE_DATABASES = [
    "firebase-messaging-database",
    "firebase-installations-database",
    "firebase-heartbeat-database",
    "fcm_token_details_db",
    "fcm_vapid_details_db",
  ];

  function clearFirebaseCaches() {
    return Promise.all(FIREBASE_DATABASES.map(deleteFirebaseDatabase)).catch(function () {});
  }

  function clearStaleFcmMarkers() {
    try {
      var keys = [];
      if (typeof localStorage.length === "number" && typeof localStorage.key === "function") {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && (k === VENDOR_KEY || k.indexOf("fcm_token:") === 0)) keys.push(k);
        }
      }
      for (var j = 0; j < keys.length; j++) localStorage.removeItem(keys[j]);
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(VENDOR_KEY);
    } catch (e) {}
  }

  function migrationFailureCount() {
    try {
      var n = parseInt(localStorage.getItem(MIGRATION_FAILURES_KEY) || "0", 10);
      return isFinite(n) && n > 0 ? n : 0;
    } catch (e) {
      return 0;
    }
  }

  function clearMigrationFailures() {
    try { localStorage.removeItem(MIGRATION_FAILURES_KEY); } catch (e) {}
  }

  function noteMigrationFailure(err) {
    if (!migrationPending) return;
    var n = migrationFailureCount() + 1;
    try { localStorage.setItem(MIGRATION_FAILURES_KEY, String(n)); } catch (e) {}
    console.error(
      "[FCM] push migration failed (" + n + "/" + MAX_MIGRATION_FAILURES + "):",
      (err && err.message) || err,
    );
    if (n >= MAX_MIGRATION_FAILURES) {
      migrationPending = false;
      migrationResultPromise = null;
      showRepairHint();
    }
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
      /token-subscribe-failed|authentication credential|UNAUTHENTICATED|invalid-vapid-key|401|object store.*not found|specified object stores was not found|IDBDatabase/i.test(message);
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
    return clearStalePushSubscription(registration)
      .then(function () { return clearFirebaseCaches(); })
      .then(function () {
        clearStaleFcmMarkers();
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
    if (!token) return Promise.resolve(false);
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
          localStorage.setItem(VENDOR_KEY, userId);
          clearRecoveryMarker();
          if (migrationPending) {
            try { localStorage.setItem(PUSH_VERSION_KEY, PUSH_VERSION); } catch (e) {}
            clearMigrationFailures();
            migrationPending = false;
            migrationResultPromise = null;
            console.log("[FCM] push migration complete version=" + PUSH_VERSION);
            var repairPending = false;
            try {
              repairPending = sessionStorage.getItem(REPAIR_PENDING_KEY) === "1";
              sessionStorage.removeItem(REPAIR_PENDING_KEY);
            } catch (e) {}
            if (repairPending) showRepairToast("Notifications repaired");
          }
          console.log(
            "[FCM] auto-register role=" + role + " token=" + tokenPrefix(token),
          );
          hideOffBanner();
          return true;
        } else if (attempt < 1) {
          return new Promise(function (resolve) {
            setTimeout(function () {
              resolve(registerToken(token, attempt + 1));
            }, REGISTER_RETRY_MS);
          });
        } else {
          showOffBanner();
          return false;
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
        return false;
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

  function getTokenWithSW(forceMigration) {
    return ensureServiceWorker().then(function (registration) {
      return migratePushSubscription(registration, !!forceMigration).then(function (migration) {
        if (migration && migration.blocked) return null;
        if (migration && migration.migrated) migrationPending = true;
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
            return recoverStalePushState(registration).then(function () {
              throw err;
            });
          });
      });
    });
  }

  function migratePushSubscription(registration, force) {
    var stored = null;
    try { stored = localStorage.getItem(PUSH_VERSION_KEY); } catch (e) {}
    if (!force && stored === PUSH_VERSION) {
      return Promise.resolve({ migrated: false, blocked: false });
    }
    if (!force && migrationFailureCount() >= MAX_MIGRATION_FAILURES) {
      console.warn("[FCM] push migration stopped after 3 failures — Repair notifications required");
      showRepairHint();
      return Promise.resolve({ migrated: false, blocked: true });
    }
    if (force) {
      migrationResultPromise = null;
    } else if (migrationResultPromise) {
      return migrationResultPromise;
    }
    console.log("[FCM] push migration start " + (stored || "none") + " -> " + PUSH_VERSION);
    migrationPending = true;
    migrationResultPromise = clearStalePushSubscription(registration)
      .then(function () { return clearFirebaseCaches(); })
      .then(function () {
        clearStaleFcmMarkers();
        return { migrated: true, blocked: false };
      });
    return migrationResultPromise;
  }

  if (typeof window !== "undefined") {
    window.__FCM_PREPARE_PUSH__ = function () {
      return ensureServiceWorker().then(function (registration) {
        return migratePushSubscription(registration);
      });
    };
  }

  function showRepairToast(text) {
    if (typeof document === "undefined" || !document.body ||
        typeof document.createElement !== "function") return;
    try {
      var el = document.getElementById("fcm-repair-toast");
      if (!el) {
        el = document.createElement("div");
        el.id = "fcm-repair-toast";
        el.setAttribute("role", "status");
        el.style.position = "fixed";
        el.style.left = "50%";
        el.style.bottom = "24px";
        el.style.transform = "translateX(-50%)";
        el.style.zIndex = "9999";
        el.style.background = "rgba(31,31,31,.92)";
        el.style.color = "#fff";
        el.style.padding = "10px 16px";
        el.style.borderRadius = "999px";
        el.style.fontSize = "14px";
        el.style.maxWidth = "90vw";
        el.style.textAlign = "center";
        el.style.boxShadow = "0 6px 20px rgba(0,0,0,.2)";
        document.body.appendChild(el);
      }
      el.textContent = text;
      el.hidden = false;
      clearTimeout(el._fcmTimer);
      el._fcmTimer = setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 3500);
    } catch (e) {}
  }

  function showRepairHint() {
    if (typeof window !== "undefined") window.__FCM_NEEDS_REPAIR__ = true;
    var message = "Notifications need repair — tap Repair notifications.";
    console.warn("[FCM] " + message);
    if (typeof document !== "undefined") {
      if (document.body) {
        showRepairToast(message);
      } else if (typeof document.addEventListener === "function") {
        document.addEventListener("DOMContentLoaded", function () {
          showRepairToast(message);
        });
      }
    }
  }

  function waitForPermission() {
    if (Notification.permission === "granted") return Promise.resolve("granted");
    if (Notification.permission === "denied") return Promise.resolve("denied");
    if (typeof Notification.requestPermission !== "function") {
      return Promise.resolve(Notification.permission || "denied");
    }
    return Promise.resolve(Notification.requestPermission()).catch(function () {
      return Notification.permission;
    });
  }

  function repairNotifications() {
    return waitForPermission().then(function (permission) {
      if (permission !== "granted") {
        return {
          ok: false,
          status: "permission-blocked",
          message: "Permission blocked — enable in Settings",
        };
      }
      try {
        localStorage.removeItem(PUSH_VERSION_KEY);
        localStorage.removeItem(MIGRATION_FAILURES_KEY);
      } catch (e) {}
      clearRecoveryMarker();
      migrationPending = false;
      migrationResultPromise = null;
      var chain = Promise.resolve();
      if (messaging && typeof messaging.deleteToken === "function") {
        chain = chain.then(function () {
          return Promise.resolve().then(function () {
            return messaging.deleteToken();
          }).catch(function () {});
        });
      }
      return chain
        .then(function () { return ensureServiceWorker(); })
        .then(function () { return getTokenWithSW(true); })
        .then(function (token) {
          if (!token) {
            return {
              ok: false,
              status: "failed",
              message: "Could not get a fresh notification token. Try again.",
            };
          }
          return registerToken(token).then(function (ok) {
            if (!ok) {
              noteMigrationFailure(new Error("repair registration failed"));
              return {
                ok: false,
                status: "failed",
                message: "Could not register notifications. Try again.",
              };
            }
            return { ok: true, status: "repaired", message: "Notifications repaired" };
          });
        })
        .catch(function (err) {
          noteMigrationFailure(err);
          if (isRecoverableTokenError(err)) {
            try { sessionStorage.setItem(REPAIR_PENDING_KEY, "1"); } catch (e) {}
            if (typeof window !== "undefined" && window.location &&
                typeof window.location.reload === "function") {
              window.location.reload();
              return { ok: false, status: "reloading", message: "Repairing notifications…" };
            }
          }
          return {
            ok: false,
            status: "failed",
            message: "Could not repair notifications. Check your connection and try again.",
          };
        });
    });
  }

  function initRepairButtons() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
    var buttons = document.querySelectorAll("[data-repair-notifications]");
    for (var i = 0; i < buttons.length; i++) {
      (function (btn) {
        if (btn.getAttribute("data-repair-bound") === "1") return;
        btn.setAttribute("data-repair-bound", "1");
        btn.addEventListener("click", function () {
          if (btn.disabled) return;
          btn.disabled = true;
          var status = null;
          try {
            var scope = btn.closest ? btn.closest("section, .card") : null;
            status = scope && scope.querySelector
              ? scope.querySelector("[data-repair-status]")
              : document.querySelector("[data-repair-status]");
          } catch (e) {}
          function setStatus(text) { if (status) status.textContent = text || ""; }
          setStatus("Repairing notifications…");
          Promise.resolve(window.__FCM_REPAIR__()).then(function (result) {
            btn.disabled = false;
            var message = (result && result.message) || "Notifications repaired";
            setStatus(message);
            if (result && result.status !== "reloading") showRepairToast(message);
          }).catch(function () {
            btn.disabled = false;
            setStatus("Could not repair notifications. Try again.");
            showRepairToast("Could not repair notifications. Try again.");
          });
        });
      })(buttons[i]);
    }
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
        return registerToken(token).then(function (ok) {
          if (!ok) noteMigrationFailure(new Error("token registration failed"));
          return ok;
        });
      })
      .then(hideOffBanner)
      .catch(function (err) {
        noteMigrationFailure(err);
        showOffBanner(true);
      });
  }

  if (typeof window !== "undefined") {
    window.__FCM_RETRY__ = retryRegistration;
    window.__FCM_REPAIR__ = repairNotifications;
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

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initRepairButtons);
    } else {
      initRepairButtons();
    }
  }

  // Auto-register on every app open while permission is granted: silent and
  // idempotent (the server upsert refreshes lastSeenAt), so a rotated or
  // server-pruned token heals itself with zero taps. Permission is never
  // requested unasked here — the in-page opt-in cards own the ask.
  if (Notification.permission === "granted") {
    getTokenWithSW()
      .then(function (token) {
        if (!token) return null;
        return registerToken(token).then(function (ok) {
          if (!ok) noteMigrationFailure(new Error("token registration failed"));
          return ok;
        });
      })
      .catch(function (err) {
        noteMigrationFailure(err);
        console.error("[FCM] Token registration failed:", err && err.message);
        showOffBanner(true);
      });
  } else {
    // Clear stale FCM state for signed-in users even before permission is
    // granted; fresh token registration happens once permission is enabled.
    ensureServiceWorker()
      .then(function (registration) {
        return migratePushSubscription(registration);
      })
      .then(function (migration) {
        if (migration && migration.migrated) {
          try { localStorage.setItem(PUSH_VERSION_KEY, PUSH_VERSION); } catch (e) {}
          clearMigrationFailures();
          migrationPending = false;
          migrationResultPromise = null;
        }
      })
      .catch(function () {});
    showOffBanner();
  }
})();
