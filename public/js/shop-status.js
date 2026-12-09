(function () {
  function initShopStatus() {
    document.querySelectorAll("[data-shop-status]").forEach(function (root) {
      var form = root.querySelector("[data-shop-status-form]");
      var button = root.querySelector("[data-shop-status-toggle]");
      var action = root.querySelector("[data-shop-status-action]");
      var current = root.querySelector("[data-shop-status-current]");
      var feedback = root.querySelector("[data-shop-status-feedback]");
      if (!form || !button || !action || !current || !feedback) return;

      var confirmedManualOpen = root.dataset.shopOpen === "true";
      var effectiveOpen = root.dataset.shopAvailable === "true";
      var availabilityReason = root.dataset.shopReason || (effectiveOpen ? "open" : "manual");
      var active = root.dataset.shopActive !== "false";
      var inFlight = false;
      var confirmedVersion = null;
      var socket = window._notificationManager && window._notificationManager.socket;

      if (!socket && typeof io === "function") {
        socket = io({ transports: ["websocket", "polling"] });
        socket.on("connect", function () {
          socket.emit("vendor:join", root.dataset.shopId);
        });
      }

      function currentMessage() {
        if (availabilityReason === "inactive") return "Disabled by an admin";
        if (availabilityReason === "pending") return "Saving manual availability…";
        if (effectiveOpen) return "Currently accepting orders";
        if (availabilityReason === "hours") {
          return "Outside scheduled hours · Manual preference " + (confirmedManualOpen ? "on" : "off");
        }
        return "Manual availability is off";
      }

      function render(manualOpen, available) {
        confirmedManualOpen = manualOpen;
        effectiveOpen = available;
        root.dataset.shopOpen = String(manualOpen);
        root.dataset.shopAvailable = String(available);
        button.classList.toggle("shop-status__button--open", available);
        button.classList.toggle("shop-status__button--closed", !available);
        button.setAttribute("aria-pressed", String(available));
        button.setAttribute(
          "aria-label",
          (manualOpen ? "Disable" : "Enable") + " manual availability. Shop is currently " +
            (available ? "open" : "closed"),
        );
        action.textContent = available ? "SHOP IS OPEN" : "SHOP IS CLOSED";
        current.textContent = currentMessage();
      }

      function statusVersion(status) {
        var updatedAt = status.updatedAt == null ? null : new Date(status.updatedAt).getTime();
        var evaluatedAt = status.evaluatedAt == null ? null : new Date(status.evaluatedAt).getTime();
        return {
          updatedAt: Number.isFinite(updatedAt) ? updatedAt : null,
          evaluatedAt: Number.isFinite(evaluatedAt) ? evaluatedAt : null,
          deleted: status.deleted === true,
        };
      }

      function sameVersion(a, b) {
        return a === b || Boolean(a && b && a.updatedAt === b.updatedAt &&
          a.evaluatedAt === b.evaluatedAt && a.deleted === b.deleted);
      }

      function applyServerStatus(status) {
        if (!status || typeof status.isOpen !== "boolean") return;
        var incomingVersion = statusVersion(status);
        if (confirmedVersion) {
          if (confirmedVersion.deleted && !incomingVersion.deleted) return false;
          if (incomingVersion.updatedAt !== null && confirmedVersion.updatedAt !== null &&
              incomingVersion.updatedAt < confirmedVersion.updatedAt) return false;
          if ((incomingVersion.updatedAt === confirmedVersion.updatedAt ||
              incomingVersion.updatedAt === null || confirmedVersion.updatedAt === null) &&
              incomingVersion.evaluatedAt < confirmedVersion.evaluatedAt) return false;
        }
        if (status.updatedAt || status.evaluatedAt) confirmedVersion = incomingVersion;
        if (typeof status.isActive === "boolean") {
          active = status.isActive;
          root.dataset.shopActive = String(active);
        }
        confirmedManualOpen = status.isOpen;
        if (typeof status.available === "boolean") effectiveOpen = status.available;
        else effectiveOpen = active && confirmedManualOpen;
        availabilityReason = status.reason || (effectiveOpen ? "open" : "manual");
        root.dataset.shopReason = availabilityReason;
        if (!inFlight) {
          render(confirmedManualOpen, effectiveOpen);
          button.disabled = !active;
        }
        return true;
      }

      form.addEventListener("submit", async function (event) {
        event.preventDefault();
        if (inFlight || !active) return;

        inFlight = true;
        var previousManualOpen = confirmedManualOpen;
        var previousEffectiveOpen = effectiveOpen;
        var previousReason = availabilityReason;
        var previousVersion = confirmedVersion && { ...confirmedVersion };
        var intendedOpen = !confirmedManualOpen;
        availabilityReason = "pending";
        render(intendedOpen, effectiveOpen);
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
          applyServerStatus(status);
          render(confirmedManualOpen, effectiveOpen);
          feedback.textContent = "";
        } catch (error) {
          if (sameVersion(confirmedVersion, previousVersion)) {
            availabilityReason = previousReason;
            confirmedManualOpen = previousManualOpen;
            effectiveOpen = previousEffectiveOpen;
          }
          render(confirmedManualOpen, effectiveOpen);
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
      function refreshStatus() {
        if (socket && socket.connected) socket.emit("vendor:join", root.dataset.shopId);
      }
      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) refreshStatus();
      });
      window.addEventListener("pageshow", refreshStatus);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initShopStatus, { once: true });
  } else {
    initShopStatus();
  }
})();
