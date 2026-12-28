(function () {
  "use strict";

  var DISMISS_KEY = "notif_prompt_dismissed_at";
  var DISMISS_MS = 7 * 24 * 60 * 60 * 1000;
  var INSTRUCTIONS = "If the prompt doesn't appear again: Settings → Apps → Flash Foods → Notifications → Allow";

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
    var root = document.getElementById("notif-enable-modal");
    if (!root) return;
    var role = root.getAttribute("data-role") || "";
    if (role !== "vendor" && role !== "student") return;
    var enableBtn = root.querySelector("[data-notif-enable]");
    var dismissBtn = root.querySelector("[data-notif-dismiss]");
    var helpBtn = root.querySelector("[data-notif-help]");
    var instructions = root.querySelector("[data-notif-instructions]");
    var settingsWrap = root.querySelector("[data-notif-settings-wrap]");
    if (!enableBtn || !dismissBtn || !instructions) return;

    var dismissedThisSession = false;
    var registering = false;
    var lastPermission = getPermission();

    function hide() {
      root.hidden = true;
    }
    function showInstructions() {
      instructions.textContent = INSTRUCTIONS;
      instructions.hidden = false;
    }
    function showDeniedState() {
      showInstructions();
      if (settingsWrap) settingsWrap.hidden = false;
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
      if (dismissedThisSession || hasFcmToken() || isDismissed()) {
        hide();
        return;
      }
      root.hidden = false;
      if (current === "denied") showDeniedState();
    }

    enableBtn.addEventListener("click", function () {
      if (enableBtn.disabled) return;
      var current = getPermission();
      if (current === "granted") {
        refresh();
        return;
      }
      if (typeof Notification === "undefined" ||
          (current === "denied" && typeof Notification.requestPermission !== "function")) {
        showDeniedState();
        return;
      }
      if (typeof Notification.requestPermission !== "function") {
        showInstructions();
        return;
      }
      enableBtn.disabled = true;
      var request;
      try {
        request = Notification.requestPermission();
      } catch (e) {
        request = Promise.resolve(getPermission());
      }
      Promise.resolve(request).then(function (outcome) {
        enableBtn.disabled = false;
        var next = outcome || getPermission();
        if (next === "granted") {
          storageRemove(DISMISS_KEY);
          hide();
          registerAfterGrant();
        } else {
          showDeniedState();
        }
      }).catch(function () {
        enableBtn.disabled = false;
        showDeniedState();
      });
    });

    dismissBtn.addEventListener("click", function () {
      dismissedThisSession = true;
      storageSet(DISMISS_KEY, String(Date.now()));
      hide();
    });

    if (helpBtn) {
      helpBtn.addEventListener("click", function () {
        if (!instructions.hidden) {
          instructions.hidden = true;
          return;
        }
        showInstructions();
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
