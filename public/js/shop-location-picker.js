(function () {
  var latInput = document.querySelector('input[name="shopLocationLat"]');
  var lngInput = document.querySelector('input[name="shopLocationLng"]');
  var button = document.getElementById("use-my-location-shop");
  var status = document.getElementById("shop-location-status");
  if (!latInput || !lngInput || !button || !status) return;

  function setStatus(text) {
    status.textContent = text || "";
  }

  function notifyInput(input) {
    if (typeof input.dispatchEvent !== "function" || typeof Event !== "function") {
      return;
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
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
        setStatus("Location filled.");
        notifyInput(latInput);
        notifyInput(lngInput);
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
})();
