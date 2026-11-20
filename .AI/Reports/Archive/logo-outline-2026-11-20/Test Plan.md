# Test Plan — logo outline

- Confirm orange square is CSS (transparent PNG artwork), so the outline targets
  `.brand::before`, not the image canvas.
- Render real `styles.css` + header markup in Chromium, DPR 4, at 1280×800,
  768×900, 390×844, 360×800, plus student shell at 800×900.
- Inspect computed `box-shadow` per breakpoint (inset ring + original drop
  shadow) and capture the icon/header.
- Pixel-compare the inner illustration against the pre-outline render: only
  antialias-level differences allowed.
- Check outer corners are page background (transparent element), no rectangle.
- Confirm brand box dimensions unchanged.
- `git diff --check`, `git status --short`, `git diff -- public/styles.css`.
- No unit/JS suite applies to this CSS-only change.

## Result

- Computed ring `rgb(0,0,0) 0 0 0 1px inset` at 34×34, 28×28 and 24×24 boxes;
  drop shadows retained.
- Illustration diff vs pre-outline: 6 px desktop, 4 px mobile (edge antialias),
  no shift.
- Corners render page background; no black box; brand dimensions unchanged.
