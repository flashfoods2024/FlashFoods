// Promotional carousel: dots scroll the scroll-snap track and the active dot
// follows the slide in view. Progressive enhancement only — the track is
// swipeable and every slide is a normal link without this script.
(function () {
  var root = document.querySelector("[data-promo-carousel]");
  if (!root) return;

  var track = root.querySelector("[data-promo-track]");
  var dots = Array.prototype.slice.call(root.querySelectorAll("[data-promo-dot]"));
  if (!track || !dots.length) return;

  var slides = Array.prototype.slice.call(track.children);
  var prefersReducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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

  dots.forEach(function (dot, index) {
    dot.addEventListener("click", function () {
      var slide = slides[index];
      if (!slide) return;
      track.scrollTo({
        left: slide.offsetLeft,
        behavior: prefersReducedMotion ? "auto" : "smooth",
      });
      setActive(index);
    });
  });

  var frame = null;
  track.addEventListener(
    "scroll",
    function () {
      if (frame) return;
      frame = window.requestAnimationFrame(function () {
        frame = null;
        setActive(nearestSlide());
      });
    },
    { passive: true },
  );
})();
