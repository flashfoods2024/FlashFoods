(function () {
  var roots = Array.prototype.slice.call(document.querySelectorAll("[data-shop-availability][data-shop-id]"));
  if (!roots.length || typeof window.io !== "function") return;

  var shopIds = Array.from(new Set(roots.map(function (root) {
    return root.getAttribute("data-shop-id");
  }).filter(Boolean)));
  var socket = window.__shopAvailabilitySocket || window.__menuSocket || io({ transports: ["websocket", "polling"] });
  window.__shopAvailabilitySocket = socket;
  var statusVersions = Object.create(null);

  function millis(value) {
    if (value == null) return null;
    var time = new Date(value).getTime();
    return Number.isFinite(time) ? time : null;
  }

  // Server HTML is the baseline: ignore socket snapshots evaluated before paint.
  roots.forEach(function (root) {
    var id = root.getAttribute("data-shop-id");
    var renderedAt = millis(root.getAttribute("data-shop-evaluated-at"));
    if (id && renderedAt !== null) {
      statusVersions[id] = { updatedAt: null, evaluatedAt: renderedAt, deleted: false };
    }
  });

  function applyStatus(status) {
    if (!status || !status.shopId || typeof status.available !== "boolean") return;
    var updatedAt = millis(status.updatedAt);
    var evaluatedAt = millis(status.evaluatedAt);
    var deleted = status.deleted === true;
    var previous = statusVersions[status.shopId];
    if (previous) {
      if (previous.deleted && !deleted) return;
      if (updatedAt !== null && previous.updatedAt !== null && updatedAt < previous.updatedAt) return;
      if ((updatedAt === previous.updatedAt || updatedAt === null || previous.updatedAt === null) &&
          evaluatedAt < previous.evaluatedAt) return;
    }
    statusVersions[status.shopId] = {
      updatedAt: updatedAt,
      evaluatedAt: evaluatedAt,
      deleted: deleted,
    };

    roots.forEach(function (root) {
      if (root.getAttribute("data-shop-id") !== status.shopId) return;
      root.setAttribute("data-shop-available", String(status.available));
      if (root.classList.contains("canteen-card")) {
        root.hidden = status.reason === "inactive";
      }

      var badge = root.querySelector("[data-shop-availability-label]");
      if (badge) {
        badge.textContent = status.label || (status.available ? "Open" : "Closed");
        badge.classList.toggle("portal-pill--ok", status.available);
        badge.classList.toggle("canteen-card__status--closed", !status.available);
        badge.classList.toggle("tag--ok", status.available);
        badge.classList.toggle("tag--warn", !status.available);
      }

      root.dispatchEvent(new CustomEvent("shopavailabilitychange", { detail: status }));
    });

    var count = document.querySelector("[data-open-shop-count]");
    if (count) {
      var open = document.querySelectorAll('[data-shop-availability][data-shop-available="true"]:not([hidden])').length;
      count.textContent = String(open);
      var label = document.querySelector("[data-open-shop-label]");
      if (label) label.textContent = "canteen" + (open === 1 ? "" : "s");
    }
  }

  function joinShops() {
    shopIds.forEach(function (shopId) {
      socket.emit("shop-availability:join", shopId);
    });
  }

  socket.on("connect", joinShops);
  socket.on("shop-availability", applyStatus);

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && socket.connected) joinShops();
  });
  window.addEventListener("pageshow", function () {
    if (socket.connected) joinShops();
  });
})();
