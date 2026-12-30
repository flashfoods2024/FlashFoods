(function () {
  var SAVE_DELAY = 800;
  var SAVED_NOTICE_MS = 2000;
  var forms = Array.prototype.slice.call(
    document.querySelectorAll("form[data-autosave-url]"),
  );
  if (!forms.length) return;

  function isAllowedMapsUrl(rawUrl) {
    var url;
    try {
      url = new URL(rawUrl);
    } catch (err) {
      return false;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port) {
      return false;
    }
    var host = url.hostname.toLowerCase();
    var isMapsPath =
      url.pathname === "/maps" || url.pathname.indexOf("/maps/") === 0;
    return (
      (host === "www.google.com" && isMapsPath) ||
      host === "maps.google.com" ||
      host === "maps.app.goo.gl" ||
      (host === "goo.gl" && isMapsPath)
    );
  }

  function extractMapLinkInput(rawValue) {
    var value = String(rawValue || "").trim();
    if (!/<iframe/i.test(value)) return { ok: true, url: value };
    var match = value.match(/<iframe[^>]+src\s*=\s*["']([^"']+)["']/i);
    if (!match) {
      return {
        ok: false,
        error: "Could not read iframe src — paste a Google Maps link instead.",
      };
    }
    var src = match[1].replace(/&amp;/gi, "&").trim();
    if (!isAllowedMapsUrl(src)) {
      return { ok: false, error: "iframe src is not a Google Maps URL" };
    }
    return { ok: true, url: src };
  }

  function fieldKey(field) {
    return field.name || field.id;
  }

  function isCheckbox(field) {
    return field.type === "checkbox";
  }

  function serializeField(field) {
    if (isCheckbox(field)) return field.checked ? "true" : "false";
    return String(field.value == null ? "" : field.value);
  }

  function payloadValue(field) {
    return isCheckbox(field) ? field.checked : field.value;
  }

  function setFieldError(field, on) {
    if (!field) return;
    if (on) {
      field.classList.add("autosave-field-error");
      field.setAttribute("aria-invalid", "true");
    } else {
      field.classList.remove("autosave-field-error");
      field.removeAttribute("aria-invalid");
    }
  }

  function statusElement(form, name) {
    return form.querySelector('[data-status-for="' + name + '"]');
  }

  function setStatus(form, name, text, state, fade) {
    var el = statusElement(form, name);
    if (!el) return;
    if (el._autosaveFadeTimer) {
      clearTimeout(el._autosaveFadeTimer);
      el._autosaveFadeTimer = null;
    }
    el.textContent = text || "";
    el.className = "autosave-status" + (state ? " is-" + state : "");
    if (fade && text) {
      el._autosaveFadeTimer = setTimeout(function () {
        el._autosaveFadeTimer = null;
        if (el.textContent === text) {
          el.textContent = "";
          el.className = "autosave-status";
        }
      }, SAVED_NOTICE_MS);
    }
  }

  forms.forEach(function (form) {
    var fields = Array.prototype.slice.call(
      form.querySelectorAll("[data-autosave]"),
    );
    if (!fields.length) return;

    var byName = {};
    var lastSaved = {};
    var timers = {};
    var queued = {};
    var inFlight = false;

    fields.forEach(function (field) {
      var name = fieldKey(field);
      if (!name) return;
      byName[name] = field;
      lastSaved[name] = serializeField(field);
    });

    function dirtyPayload(field, force) {
      var group = field.getAttribute("data-autosave-group");
      var names = group
        ? fields
            .filter(function (f) {
              return f.getAttribute("data-autosave-group") === group;
            })
            .map(fieldKey)
        : [fieldKey(field)];
      var payload = {};
      var changedNames = [];
      names.forEach(function (name) {
        var f = byName[name];
        if (!f) return;
        var key = fieldKey(field);
        if (force && name === key) {
          payload[name] = payloadValue(f);
          changedNames.push(name);
          return;
        }
        if (serializeField(f) !== lastSaved[name]) {
          payload[name] = payloadValue(f);
          changedNames.push(name);
        }
      });
      if (!changedNames.length && force) {
        var key = fieldKey(field);
        payload[key] = payloadValue(field);
        changedNames.push(key);
      }
      return { payload: payload, names: changedNames, group: group };
    }

    function markAllFields(names, on) {
      names.forEach(function (name) {
        setFieldError(byName[name], on);
      });
    }

    function restoreStandalone(names) {
      names.forEach(function (name) {
        var f = byName[name];
        if (!f) return;
        if (isCheckbox(f)) f.checked = lastSaved[name] === "true";
        else f.value = lastSaved[name];
      });
    }

    function handleFailure(field, built, message, body) {
      var hasGroup = built.names.some(function (name) {
        var f = byName[name];
        return f && f.getAttribute("data-autosave-group");
      });
      if (built.isLocation) {
        var key = fieldKey(field);
        field.value = lastSaved[key] || "";
      } else if (!hasGroup) {
        restoreStandalone(built.names);
      }
      markAllFields(built.names, true);
      var errorName =
        body && body.field && byName[body.field]
          ? body.field
          : fieldKey(field);
      setStatus(form, errorName, message || "Could not save.", "error");
    }

    function handleSuccess(field, built, body) {
      var saved =
        body && body.saved && typeof body.saved === "object" ? body.saved : {};

      if (built.isLocation) {
        var key = fieldKey(field);
        lastSaved[key] = serializeField(field);
        setFieldError(field, false);
        setStatus(form, key, "Saved ✓", "success", true);
        var latField = byName.shopLocationLat;
        var lngField = byName.shopLocationLng;
        if (latField && Number.isFinite(body && body.lat)) {
          latField.value = String(body.lat);
          lastSaved.shopLocationLat = serializeField(latField);
          setFieldError(latField, false);
          setStatus(form, "shopLocationLat", "Saved ✓", "success", true);
        }
        if (lngField && Number.isFinite(body && body.lng)) {
          lngField.value = String(body.lng);
          lastSaved.shopLocationLng = serializeField(lngField);
          setFieldError(lngField, false);
          setStatus(form, "shopLocationLng", "Saved ✓", "success", true);
        }
        return;
      }

      built.names.forEach(function (name) {
        var f = byName[name];
        if (!f) return;
        var savedVal = Object.prototype.hasOwnProperty.call(saved, name)
          ? saved[name]
          : built.payload[name];
        if (savedVal !== undefined && savedVal !== null) {
          if (isCheckbox(f)) {
            lastSaved[name] =
              savedVal === true || savedVal === "true" ? "true" : "false";
          } else {
            var sent = built.sentSerialized[name];
            if (sent === serializeField(f)) {
              f.value = String(savedVal);
            }
            lastSaved[name] = String(savedVal);
          }
        }
        setFieldError(f, false);
        setStatus(form, name, "Saved ✓", "success", true);
      });
    }

    function flushField(field, force) {
      if (!field || field.disabled) return;
      var name = fieldKey(field);
      if (!name) return;
      if (inFlight) {
        queued[name] = { field: field, force: !!force };
        return;
      }

      var kind = field.getAttribute("data-autosave-kind");
      var built;
      var url;
      if (kind === "location-link" || name === "shopLocationUrl") {
        var linkInput = String(field.value || "").trim();
        if (!linkInput) {
          setStatus(form, name, "Paste a Google Maps link first.", "error");
          return;
        }
        var extracted = extractMapLinkInput(linkInput);
        if (!extracted.ok) {
          setFieldError(field, true);
          setStatus(form, name, extracted.error, "error");
          return;
        }
        var rawUrl = extracted.url;
        url =
          form.getAttribute("data-location-url") ||
          "/api/shop/location-from-url";
        var locationPayload = { url: rawUrl };
        var shopId = form.getAttribute("data-shop-id");
        if (shopId) locationPayload.shopId = shopId;
        built = {
          payload: locationPayload,
          names: [name],
          group: null,
          isLocation: true,
          sentSerialized: {},
        };
        built.sentSerialized[name] = serializeField(field);
      } else {
        built = dirtyPayload(field, force);
        if (!built.names.length) return;
        if (!built.sentSerialized) built.sentSerialized = {};
        built.names.forEach(function (n) {
          if (byName[n]) built.sentSerialized[n] = serializeField(byName[n]);
        });
        url =
          form.getAttribute("data-autosave-url") || form.getAttribute("action");
      }

      inFlight = true;
      built.names.forEach(function (n) {
        setStatus(form, n, "Saving…", "saving");
        setFieldError(byName[n], false);
      });

      fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(built.payload),
      })
        .then(function (res) {
          return res
            .json()
            .catch(function () {
              return {};
            })
            .then(function (body) {
              return { res: res, body: body };
            });
        })
        .then(function (result) {
          if (
            !result.res.ok ||
            (result.body && result.body.error) ||
            (result.body && result.body.ok === false)
          ) {
            handleFailure(
              field,
              built,
              (result.body && result.body.error) || "Could not save.",
              result.body,
            );
            return;
          }
          handleSuccess(field, built, result.body);
        })
        .catch(function () {
          handleFailure(field, built, "Could not save. Try again.", null);
        })
        .then(function () {
          inFlight = false;
          var pending = queued;
          queued = {};
          Object.keys(pending).forEach(function (key) {
            flushField(pending[key].field, pending[key].force);
          });
        });
    }

    fields.forEach(function (field) {
      var name = fieldKey(field);
      if (!name) return;
      function onChange() {
        if (field.disabled) return;
        setFieldError(field, false);
        if (timers[name]) {
          clearTimeout(timers[name]);
          timers[name] = null;
        }
        if (serializeField(field) === lastSaved[name]) {
          setStatus(form, name, "", "");
          return;
        }
        setStatus(form, name, "Saving…", "saving");
        timers[name] = setTimeout(function () {
          timers[name] = null;
          flushField(field, false);
        }, SAVE_DELAY);
      }
      field.addEventListener("input", onChange);
      field.addEventListener("change", onChange);
    });

    Array.prototype.slice
      .call(form.querySelectorAll("[data-autosave-now]"))
      .forEach(function (button) {
        button.addEventListener("click", function () {
          var targetName = button.getAttribute("data-autosave-now");
          var target = byName[targetName];
          if (!target) return;
          if (timers[targetName]) {
            clearTimeout(timers[targetName]);
            timers[targetName] = null;
          }
          flushField(target, true);
        });
      });
  });
})();
