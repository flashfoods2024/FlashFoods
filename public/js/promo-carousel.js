// Promotional carousel: dots scroll the scroll-snap track and the active dot
// follows the slide in view. Progressive enhancement only — the track is
// swipeable and every slide is a normal link without this script. Light
// auto-rotate advances every 5 seconds and pauses on interaction, when the
// page is hidden, or entirely for users who prefer reduced motion.
(function () {
  var root = document.querySelector("[data-promo-carousel]");
  if (!root) return;

  var track = root.querySelector("[data-promo-track]");
  var dots = Array.prototype.slice.call(root.querySelectorAll("[data-promo-dot]"));
  if (!track || !dots.length) return;

  var slides = Array.prototype.slice.call(track.children);
  if (slides.length < 2) return;

  var prefersReducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var AUTO_ROTATE_MS = 5000;
  var current = 0;
  var timer = null;
  var pausedByUser = false;

  function setActive(index) {
    dots.forEach(function (dot, dotIndex) {
      dot.classList.toggle("is-active", dotIndex === index);
    });
  }

  function nearestSlide() {
    var best = 0;
    var bestDistance = Infinity;
    slides.forEach(function (slide, index) {
      var distance = Math.abs(slide.offsetLeft - track.scrollLeft);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
    return best;
  }

  function clearTimer() {
    if (timer) {
      window.clearTimeout(timer);
      timer = null;
    }
  }

  function scheduleNext() {
    clearTimer();
    if (prefersReducedMotion || pausedByUser || document.hidden) return;
    timer = window.setTimeout(function () {
      timer = null;
      var next = (current + 1) % slides.length;
      goTo(next);
      scheduleNext();
    }, AUTO_ROTATE_MS);
  }

  function goTo(index) {
    var slide = slides[index];
    if (!slide) return;
    current = index;
    track.scrollTo({
      left: slide.offsetLeft,
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
    setActive(index);
  }

  dots.forEach(function (dot, index) {
    dot.addEventListener("click", function () {
      goTo(index);
      scheduleNext();
    });
  });

  var frame = null;
  track.addEventListener(
    "scroll",
    function () {
      if (frame) return;
      frame = window.requestAnimationFrame(function () {
        frame = null;
        current = nearestSlide();
        setActive(current);
      });
    },
    { passive: true },
  );

  // Desktop hover pauses while the pointer is over the carousel.
  root.addEventListener("mouseenter", function () {
    pausedByUser = true;
    clearTimer();
  });
  root.addEventListener("mouseleave", function () {
    pausedByUser = false;
    scheduleNext();
  });

  // Touch interaction pauses auto-rotate for the session.
  root.addEventListener(
    "touchstart",
    function () {
      pausedByUser = true;
      clearTimer();
    },
    { passive: true },
  );
  root.addEventListener(
    "touchmove",
    function () {
      pausedByUser = true;
      clearTimer();
    },
    { passive: true },
  );

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) clearTimer();
    else scheduleNext();
  });

  scheduleNext();
})();
