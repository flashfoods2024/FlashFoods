# Goal — 1px black outline on the header logo square

## Request

Add a thin (1–1.5px) clean black outline around the orange rounded-square logo,
following its exact shape/radius, uniform on all sides. Keep illustration scale,
position, orange fill, transparency outside, wordmark and header layout unchanged.
CSS-only; no image edits.

## Findings

- The orange rounded square is CSS, not baked into the PNG: `.brand::before` is a
  transparent-background pseudo-element with `background-color`/image and
  `border-radius: 8px`. The PNG only supplies the transparent illustration.
- Therefore the outline belongs on the pseudo-element's own rounded boundary.
- A real `border` would either change the 34px outer box or shrink the background
  positioning area/illustration (tested: introduced a 0.75px artwork shift).
- Chosen technique: an **inset box-shadow** ring (`inset 0 0 0 1px #000`) — it
  follows `border-radius`, adds no layout, does not affect background sizing, and
  leaves everything outside the radius transparent. Existing drop shadows are
  preserved by prepending the inset ring.

## In scope

- `public/styles.css`: the three `.brand::before` rules that declare a
  `box-shadow` (base, ≤768, student shell). The ≤480 rule inherits the ≤768 ring.

## Out of scope

Logo asset, illustration, container size/radius/colour, background URL/scale,
wordmark, header spacing, other components.

## Acceptance criteria

1. 1px black ring follows the 8px rounded-square silhouette on desktop and mobile.
2. Outside the radius stays transparent; no rectangular black frame.
3. Illustration pixels unchanged (antialias-only diff); size/position unchanged.
4. Container dimensions and wordmark/header geometry unchanged.
5. Only `public/styles.css` changed by this task; `git diff --check` clean.
