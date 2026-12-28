(function () {
  "use strict";

  var DISMISS_KEY = "notif_prompt_dismissed_at";
  var DISMISS_MS = 7 * 24 * 60 * 60 * 1000;
  var INTENT_URI = "intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=in.flashfoods.app;end";
  var FALLBACK = "Settings → Apps → Flash Foods → Notifications → Allow";
  var FALLBACK_AFTER_INTENT = "If Settings didn't open: Settings → Apps → Flash Foods → Notifications → Allow";

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function storageRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }
  function hasFcmToken() {
    try {
      if (typeof localStorage.length === "number" && typeof localStorage.key === "function") {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf("fcm_token:") === 0 && localStorage.getItem(k)) return true;
        }
      }
      var id = String(window.__FCM_USER_ID__ || window.__FCM_VENDOR_ID__ || "");
      return !!(id && localStorage.getItem("fcm_token:" + id));
    } catch (e) {
      return false;
    }
  }
  function isDismissed() {
    var raw = storageGet(DISMISS_KEY);
    if (!raw) return false;
    var at = Number(raw);
    if (!isFinite(at) || at <= 0) return false;
    return (Date.now() - at) < DISMISS_MS;
  }
  function getPermission() {
    if (typeof Notification === "undefined") return "unsupported";
    return Notification.permission || "default";
  }

  function init() {
    var root = document.getElementById("notif-enable-prompt");
    if (!root) return;
    var role = root.getAttribute("data-role") || "";
    if (role !== "vendor" && role !== "student") return;
    var enableBtn = root.querySelector("[data-notif-enable]");
    var settingsLink = root.querySelector("[data-notif-settings]");
    var dismissBtn = root.querySelector("[data-notif-dismiss]");
    var helpBtn = root.querySelector("[data-notif-help]");
    var instructions = root.querySelector("[data-notif-instructions]");
    if (!enableBtn || !dismissBtn || !instructions) return;
    if (settingsLink) settingsLink.setAttribute("href", INTENT_URI);

    var registering = false;
    var lastPermission = getPermission();

    function hide() {
      root.hidden = true;
    }
    function showInstructions(text) {
      instructions.textContent = text || FALLBACK;
      instructions.hidden = false;
    }
    function registerAfterGrant() {
      if (registering || hasFcmToken()) return;
      registering = true;
      var retry = typeof window.__FCM_RETRY__ === "function" ? window.__FCM_RETRY__ : null;
      if (!retry) {
        registering = false;
        return;
      }
      Promise.resolve()
        .then(function () { return retry(); })
        .catch(function () {})
        .then(function () { registering = false; });
    }
    function refresh() {
      var current = getPermission();
      if (current === "granted") {
        storageRemove(DISMISS_KEY);
        hide();
        if (lastPermission !== "granted" || !hasFcmToken()) registerAfterGrant();
        lastPermission = current;
        return;
      }
      lastPermission = current;
      if (current !== "default" && current !== "denied") {
        hide();
        return;
      }
      if (hasFcmToken() || isDismissed()) {
        hide();
        return;
      }
      root.hidden = false;
      if (current === "denied") showInstructions(FALLBACK_AFTER_INTENT);
    }
    function deniedState(triggerIntent) {
      showInstructions(FALLBACK_AFTER_INTENT);
      if (!settingsLink) return;
      settingsLink.hidden = false;
      if (triggerIntent) {
        try { settingsLink.click(); } catch (e) {}
      }
    }

    enableBtn.addEventListener("click", function () {
      if (enableBtn.disabled) return;
      var current = getPermission();
      if (current === "granted") {
        refresh();
        return;
      }
      if (current === "denied") {
        deniedState(true);
        return;
      }
      if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") {
        showInstructions(FALLBACK);
        return;
      }
      enableBtn.disabled = true;
      var request;
      try { request = Notification.requestPermission(); } catch (e) { request = Promise.resolve(getPermission()); }
      Promise.resolve(request).then(function (outcome) {
        enableBtn.disabled = false;
        var next = outcome || getPermission();
        if (next === "granted") {
          storageRemove(DISMISS_KEY);
          hide();
          registerAfterGrant();
        } else {
          deniedState(false);
        }
      }).catch(function () {
        enableBtn.disabled = false;
        deniedState(false);
      });
    });

    if (settingsLink) {
      settingsLink.addEventListener("click", function () {
        showInstructions(FALLBACK_AFTER_INTENT);
      });
    }
    dismissBtn.addEventListener("click", function () {
      storageSet(DISMISS_KEY, String(Date.now()));
      hide();
    });
    if (helpBtn) {
      helpBtn.addEventListener("click", function () {
        if (!instructions.hidden) {
          instructions.hidden = true;
          return;
        }
        showInstructions(getPermission() === "denied" ? FALLBACK_AFTER_INTENT : FALLBACK);
      });
    }

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) refresh();
    });
    window.addEventListener("focus", refresh);

    refresh();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
