(function () {
  var latInput = document.querySelector('input[name="shopLocationLat"]');
  var lngInput = document.querySelector('input[name="shopLocationLng"]');
  var button = document.getElementById("use-my-location-shop");
  var status = document.getElementById("shop-location-status");
  var urlInput = document.getElementById("shopLocationUrl");
  var resolveButton = document.getElementById("resolve-maps-link");
  if (!latInput || !lngInput || !button || !status) return;

  function setStatus(text) {
    status.textContent = text || "";
  }

  button.addEventListener("click", function () {
    if (!navigator.geolocation) {
      setStatus("Location is not available in this browser.");
      return;
    }
    setStatus("Getting your location…");
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        latInput.value = pos.coords.latitude.toFixed(6);
        lngInput.value = pos.coords.longitude.toFixed(6);
        setStatus("Location filled. Save to apply.");
      },
      function (err) {
        if (err && err.code === 1) {
          setStatus("Location permission denied.");
        } else {
          setStatus("Could not get your location. Try again.");
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  });

  var resolveTimer = null;
  var resolveSeq = 0;
  var lastResolvedUrl = "";

  function resolveLink() {
    var rawUrl = urlInput ? String(urlInput.value || "").trim() : "";
    if (!rawUrl) {
      setStatus("Paste a Google Maps link first.");
      return;
    }
    var seq = ++resolveSeq;
    setStatus("Resolving link…");
    fetch("/api/resolve-maps-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: rawUrl }),
    })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            return { response: response, data: data };
          });
      })
      .then(function (result) {
        if (seq !== resolveSeq) return;
        var data = result.data;
        var ok =
          result.response.ok &&
          data &&
          Number.isFinite(data.lat) &&
          Number.isFinite(data.lng);
        if (!ok) {
          latInput.value = "";
          lngInput.value = "";
          lastResolvedUrl = "";
          setStatus(
            (data && data.error) || "Could not resolve link. Check the URL.",
          );
          return;
        }
        latInput.value = String(data.lat);
        lngInput.value = String(data.lng);
        lastResolvedUrl = rawUrl;
        setStatus("Location resolved — click Save to apply");
      })
      .catch(function () {
        if (seq !== resolveSeq) return;
        latInput.value = "";
        lngInput.value = "";
        lastResolvedUrl = "";
        setStatus(
          "Could not resolve link. Check your connection and try again.",
        );
      });
  }

  function scheduleResolve() {
    if (!urlInput) return;
    if (resolveTimer) clearTimeout(resolveTimer);
    resolveTimer = setTimeout(function () {
      resolveTimer = null;
      var rawUrl = String(urlInput.value || "").trim();
      if (!rawUrl || rawUrl === lastResolvedUrl) return;
      resolveLink();
    }, 500);
  }

  if (urlInput && resolveButton) {
    urlInput.addEventListener("input", scheduleResolve);
    urlInput.addEventListener("paste", scheduleResolve);
    urlInput.addEventListener("change", scheduleResolve);
    resolveButton.addEventListener("click", function () {
      if (resolveTimer) {
        clearTimeout(resolveTimer);
        resolveTimer = null;
      }
      resolveLink();
    });
  }
})();
