// Debounce client-side search inputs: filter 250ms after the last keystroke;
// Enter or blur flushes a pending filter immediately.
(function () {
  function bindDebouncedInput(input, run, options) {
    if (!input || typeof run !== "function") return null;
    var delay = options && Number(options.delay) >= 0 ? Number(options.delay) : 250;
    var timer = null;
    var pending = false;

    function flush() {
      if (!pending) return;
      pending = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      run();
    }

    input.addEventListener("input", function () {
      pending = true;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        pending = false;
        run();
      }, delay);
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        flush();
      }
    });
    input.addEventListener("blur", flush);
    input.addEventListener("search", flush);
    return { flush: flush };
  }

  window.bindDebouncedInput = bindDebouncedInput;
})();
