(function () {
  "use strict";

  var card = document.getElementById("vendor-notifications-card");
  var btn = document.getElementById("vendor-notifications-btn");
  var statusEl = document.getElementById("vendor-notifications-status");
  if (!card || !btn || !statusEl) return;

  function supported() {
    return typeof Notification !== "undefined";
  }

  function permission() {
    return supported() ? Notification.permission : "unsupported";
  }

  function cachedToken() {
    try {
      var id = String((window.__FCM_USER_ID__ || window.__FCM_VENDOR_ID__) || "unknown");
      return localStorage.getItem("fcm_token:" + id);
    } catch (e) {
      return null;
    }
  }

  function blockedMessage() {
    return "Notifications are blocked. Allow them for Flash Foods in Android or Chrome settings, then tap again.";
  }

  function refresh() {
    if (!supported()) {
      card.hidden = true;
      return;
    }
    var state = permission();
    if (state === "granted" && cachedToken()) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    if (state === "granted") {
      btn.textContent = "Retry order notifications";
      statusEl.textContent = "If alerts stopped, tap to register this device again.";
    } else if (state === "denied") {
      btn.textContent = "Retry notifications";
      statusEl.textContent = blockedMessage();
    } else {
      btn.textContent = "Turn on order notifications";
      statusEl.textContent = "Get an alert when a new order arrives, even when the app is closed.";
    }
  }

  function setDone() {
    btn.disabled = false;
    var state = permission();
    if (state === "granted" && cachedToken()) {
      statusEl.textContent = "Order notifications are on.";
      setTimeout(function () { card.hidden = true; }, 3000);
      return;
    }
    if (state === "denied") {
      statusEl.textContent = blockedMessage();
    } else if (state === "granted") {
      statusEl.textContent = "Still off. Check your connection and tap again.";
    } else {
      statusEl.textContent = "Notifications were not enabled. Tap again to allow them.";
    }
  }

  btn.addEventListener("click", function () {
    btn.disabled = true;
    statusEl.textContent = "Working… keep this page open.";
    var request = supported() && typeof Notification.requestPermission === "function"
      ? Notification.requestPermission()
      : Promise.resolve(permission());
    Promise.resolve(request)
      .then(function (result) {
        var state = result || permission();
        if (state !== "granted") return null;
        if (typeof window.__FCM_RETRY__ === "function") return window.__FCM_RETRY__();
        return null;
      })
      .then(function () { setDone(); })
      .catch(function () { setDone(); });
  });

  refresh();
  if (permission() === "granted" && !cachedToken()) {
    setTimeout(refresh, 1500);
  }
  // Auto-registration can finish after this script runs; keep checking while
  // the card is visible, then stop once it hides (or token is cached).
  var refreshTimer = card.hidden ? null : setInterval(function () {
    refresh();
    if (card.hidden && refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }, 1500);
})();
