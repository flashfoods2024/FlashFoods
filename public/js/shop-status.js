(function () {
  function initShopStatus() {
    document.querySelectorAll("[data-shop-status]").forEach(function (root) {
      var form = root.querySelector("[data-shop-status-form]");
      var button = root.querySelector("[data-shop-status-toggle]");
      var action = root.querySelector("[data-shop-status-action]");
      var current = root.querySelector("[data-shop-status-current]");
      var feedback = root.querySelector("[data-shop-status-feedback]");
      if (!form || !button || !action || !current || !feedback) return;

      var confirmedOpen = root.dataset.shopOpen === "true";
      var active = root.dataset.shopActive !== "false";
      var inFlight = false;
      var socket = window._notificationManager && window._notificationManager.socket;

      if (!socket && typeof io === "function") {
        socket = io({ transports: ["websocket", "polling"] });
        socket.on("connect", function () {
          socket.emit("vendor:join", root.dataset.shopId);
        });
      }

      function render(open) {
        root.dataset.shopOpen = String(open);
        button.classList.toggle("shop-status__button--open", open);
        button.classList.toggle("shop-status__button--closed", !open);
        button.setAttribute("aria-pressed", String(open));
        button.setAttribute("aria-label", (open ? "Close shop. Currently open" : "Open shop. Currently closed"));
        action.textContent = open ? "SHOP IS OPEN" : "SHOP IS CLOSED";
        current.textContent = open ? "Currently accepting orders" : "Not accepting new orders";
      }

      function applyServerStatus(status) {
        if (!status || typeof status.isOpen !== "boolean") return;
        if (typeof status.isActive === "boolean") {
          active = status.isActive;
          root.dataset.shopActive = String(active);
        }
        confirmedOpen = active && status.isOpen;
        if (!inFlight) {
          render(confirmedOpen);
          button.disabled = !active;
        }
      }

      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        if (inFlight || !active) return;

        inFlight = true;
        var intendedOpen = !confirmedOpen;
        render(intendedOpen);
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
        feedback.setAttribute("role", "status");
        feedback.classList.remove("shop-status__feedback--error");
        feedback.textContent = "Saving shop status…";

        try {
          var response = await fetch(form.action, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ isOpen: intendedOpen }),
          });
          var status = await response.json().catch(function () {
            throw new Error("The server did not confirm the shop status.");
          });
          if (!response.ok || !status.success || typeof status.isOpen !== "boolean") {
            throw new Error(status.error || "Failed to update shop status.");
          }
          confirmedOpen = status.isActive !== false && status.isOpen;
          render(confirmedOpen);
          feedback.textContent = "";
        } catch (error) {
          render(confirmedOpen);
          feedback.setAttribute("role", "alert");
          feedback.classList.add("shop-status__feedback--error");
          feedback.textContent = error.message || "Failed to update shop status. Please try again.";
        } finally {
          inFlight = false;
          button.disabled = !active;
          button.removeAttribute("aria-busy");
        }
      });

      if (socket) socket.on("shop-status", applyServerStatus);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initShopStatus, { once: true });
  } else {
    initShopStatus();
  }
})();
