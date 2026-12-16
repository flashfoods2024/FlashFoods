# Implementation report: Menu UI: hide native search clear X + 3-tier availability or

- Plan: `.AI/plans/active/menu-ui-hide-native-search-clear-x-3-tier-availa-2026-12-16.md`
- Task: T-20261216-07
- Status: in-progress
- Generated: 2026-12-16T13:08:12.587Z
- Last verification: 2026-12-16T13:08:07.381Z (fail, mode: full)

## Files changed (working tree, staged + unstaged vs HEAD)

```
.AI/History.md                                     |   42 +
 ...ndor-delivery-s-2026-12-15-2026-12-15-101217.md |   53 -
 ...elds-vendor-delivery-s-2026-12-15-2026-12-15.md |   61 -
 ...ess-module-order-creat-2026-12-15-2026-12-15.md |   74 -
 .AI/Reports/testing/verify-2026-12-15-095727.md    |   60 -
 .AI/Reports/testing/verify-2026-12-15-103148.md    |   66 -
 .AI/Reports/testing/verify-2026-12-15-103652.md    |   17 -
 .AI/Reports/testing/verify-2026-12-15-111341.md    |   17 -
 .AI/Reports/testing/verify-2026-12-15-111523.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-111711.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-111915.md    |   17 -
 .AI/Reports/testing/verify-2026-12-15-112315.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-112322.md    |   17 -
 .AI/Reports/testing/verify-2026-12-15-112652.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-113941.md    |   78 -
 .AI/Reports/testing/verify-2026-12-15-114348.md    |   78 -
 .AI/Reports/testing/verify-2026-12-15-114600.md    |   78 -
 .AI/Reports/testing/verify-2026-12-15-115008.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-120255.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-120435.md    |   42 -
 .AI/Reports/testing/verify-2026-12-15-143304.md    |   23 -
 .AI/Reports/testing/verify-2026-12-15-143503.md    |   48 -
 .AI/Reports/testing/verify-2026-12-15-152129.md    |   48 -
 .AI/Reports/testing/verify-2026-12-15-152135.md    |   23 -
 .AI/Reports/testing/verify-2026-12-15.md           |   17 -
 .AI/state/execution-history.json                   | 2552 ++++++++++++++++++++
 .AI/state/orchestrator-state.json                  |   55 +-
 models/Shop.js                                     |   12 +
 public/js/category-timings.js                      |    8 +-
 public/js/menu-table.js                            |   18 +-
 public/js/promo-carousel.js                        |   87 +-
 public/styles.css                                  |  122 +-
 routes/cart.js                                     |   79 +-
 routes/orders.js                                   |   31 +-
 routes/vendor.js                                   |   25 +
 tests/unit/category-timings.test.js                |  160 +-
 tests/unit/delivery-browser-flow.test.js           |   57 +
 tests/unit/delivery-checkout.test.js               |  223 ++
 tests/unit/delivery-settings.test.js               |  153 +-
 tests/unit/menu-availability-sort.test.js          |   81 +-
 tests/unit/menu-sort-dropdown.test.js              |   18 +
 tests/unit/pickup-slots.test.js                    |  363 +++
 utils/category-timings.js                          |   44 +-
 utils/delivery.js                                  |   93 +-
 utils/inventory.js                                 |   36 +-
 utils/menu-sort.js                                 |   38 +-
 utils/pickup-slots.js                              |  203 ++
 views/cart/index.ejs                               |   37 +-
 views/partials/menu-manager.ejs                    |   32 +-
 views/partials/menu-table.ejs                      |   57 +-
 views/partials/promo-carousel.ejs                  |   18 +-
 views/shops/menu.ejs                               |  118 +-
 52 files changed, 4583 insertions(+), 1248 deletions(-)
```

## Working-tree state (staged / unstaged / untracked / deleted)

- Staged (0):
- none

- Unstaged (52):
- `.AI/History.md`
- `.AI/Reports/implementation/phase-1-delivery-schema-fields-vendor-delivery-s-2026-12-15-2026-12-15-101217.md`
- `.AI/Reports/implementation/phase-1-delivery-schema-fields-vendor-delivery-s-2026-12-15-2026-12-15.md`
- `.AI/Reports/implementation/phase-2-delivery-cart-address-module-order-creat-2026-12-15-2026-12-15.md`
- `.AI/Reports/testing/verify-2026-12-15-095727.md`
- `.AI/Reports/testing/verify-2026-12-15-103148.md`
- `.AI/Reports/testing/verify-2026-12-15-103652.md`
- `.AI/Reports/testing/verify-2026-12-15-111341.md`
- `.AI/Reports/testing/verify-2026-12-15-111523.md`
- `.AI/Reports/testing/verify-2026-12-15-111711.md`
- `.AI/Reports/testing/verify-2026-12-15-111915.md`
- `.AI/Reports/testing/verify-2026-12-15-112315.md`
- `.AI/Reports/testing/verify-2026-12-15-112322.md`
- `.AI/Reports/testing/verify-2026-12-15-112652.md`
- `.AI/Reports/testing/verify-2026-12-15-113941.md`
- `.AI/Reports/testing/verify-2026-12-15-114348.md`
- `.AI/Reports/testing/verify-2026-12-15-114600.md`
- `.AI/Reports/testing/verify-2026-12-15-115008.md`
- `.AI/Reports/testing/verify-2026-12-15-120255.md`
- `.AI/Reports/testing/verify-2026-12-15-120435.md`
- `.AI/Reports/testing/verify-2026-12-15-143304.md`
- `.AI/Reports/testing/verify-2026-12-15-143503.md`
- `.AI/Reports/testing/verify-2026-12-15-152129.md`
- `.AI/Reports/testing/verify-2026-12-15-152135.md`
- `.AI/Reports/testing/verify-2026-12-15.md`
- `.AI/state/execution-history.json`
- `.AI/state/orchestrator-state.json`
- `models/Shop.js`
- `public/js/category-timings.js`
- `public/js/menu-table.js`
- … +22 more

- Untracked (54):
- `.AI/plans/active/category-timings-v2-pickup-window-rule-before-op-2026-12-16.handoff.md`
- `.AI/plans/active/category-timings-v2-pickup-window-rule-before-op-2026-12-16.md`
- `.AI/plans/active/delivery-timings-daily-delivery-window-on-shop-d-2026-12-16.handoff.md`
- `.AI/plans/active/delivery-timings-daily-delivery-window-on-shop-d-2026-12-16.md`
- `.AI/plans/active/fix-category-timings-browser-save-flow-cart-page-2026-12-16.handoff.md`
- `.AI/plans/active/fix-category-timings-browser-save-flow-cart-page-2026-12-16.md`
- `.AI/plans/active/menu-ui-hide-native-search-clear-x-3-tier-availa-2026-12-16.handoff.md`
- `.AI/plans/active/menu-ui-hide-native-search-clear-x-3-tier-availa-2026-12-16.md`
- `.AI/plans/active/read-only-diagnosis-of-promotional-carousel-on-s-2026-12-16.handoff.md`
- `.AI/plans/active/read-only-diagnosis-of-promotional-carousel-on-s-2026-12-16.md`
- `.AI/plans/active/redesign-promo-carousel-to-match-reference-auto--2026-12-16.handoff.md`
- `.AI/plans/active/redesign-promo-carousel-to-match-reference-auto--2026-12-16.md`
- `.AI/plans/active/switch-delivery-cart-map-tiles-to-keyless-esri-w-2026-12-16.handoff.md`
- `.AI/plans/active/switch-delivery-cart-map-tiles-to-keyless-esri-w-2026-12-16.md`
- `.AI/reports/implementation/category-timings-v2-pickup-window-rule-before-op-2026-12-16-2026-12-16.md`
- `.AI/reports/implementation/delivery-timings-daily-delivery-window-on-shop-d-2026-12-16-2026-12-16.md`
- `.AI/reports/implementation/emergency-flashfoods-data-integrity-and-refund-i-2026-12-11-2026-12-11.md`
- `.AI/reports/implementation/fix-category-timings-browser-save-flow-cart-page-2026-12-16-2026-12-16.md`
- `.AI/reports/implementation/read-only-diagnosis-of-promotional-carousel-on-s-2026-12-16-2026-12-16.md`
- `.AI/reports/implementation/redesign-promo-carousel-to-match-reference-auto--2026-12-16-2026-12-16.md`
- `.AI/reports/implementation/switch-delivery-cart-map-tiles-to-keyless-esri-w-2026-12-16-2026-12-16-103613.md`
- `.AI/reports/implementation/switch-delivery-cart-map-tiles-to-keyless-esri-w-2026-12-16-2026-12-16.md`
- `.AI/reports/testing/verify-2026-12-11-233654.md`
- `.AI/reports/testing/verify-2026-12-11-233840.md`
- `.AI/reports/testing/verify-2026-12-11-235602.md`
- `.AI/reports/testing/verify-2026-12-16-103021.md`
- `.AI/reports/testing/verify-2026-12-16-103224.md`
- `.AI/reports/testing/verify-2026-12-16-103753.md`
- `.AI/reports/testing/verify-2026-12-16-104647.md`
- `.AI/reports/testing/verify-2026-12-16-104848.md`
- … +24 more

- Deleted (24):
- `.AI/Reports/implementation/phase-1-delivery-schema-fields-vendor-delivery-s-2026-12-15-2026-12-15-101217.md`
- `.AI/Reports/implementation/phase-1-delivery-schema-fields-vendor-delivery-s-2026-12-15-2026-12-15.md`
- `.AI/Reports/implementation/phase-2-delivery-cart-address-module-order-creat-2026-12-15-2026-12-15.md`
- `.AI/Reports/testing/verify-2026-12-15-095727.md`
- `.AI/Reports/testing/verify-2026-12-15-103148.md`
- `.AI/Reports/testing/verify-2026-12-15-103652.md`
- `.AI/Reports/testing/verify-2026-12-15-111341.md`
- `.AI/Reports/testing/verify-2026-12-15-111523.md`
- `.AI/Reports/testing/verify-2026-12-15-111711.md`
- `.AI/Reports/testing/verify-2026-12-15-111915.md`
- `.AI/Reports/testing/verify-2026-12-15-112315.md`
- `.AI/Reports/testing/verify-2026-12-15-112322.md`
- `.AI/Reports/testing/verify-2026-12-15-112652.md`
- `.AI/Reports/testing/verify-2026-12-15-113941.md`
- `.AI/Reports/testing/verify-2026-12-15-114348.md`
- `.AI/Reports/testing/verify-2026-12-15-114600.md`
- `.AI/Reports/testing/verify-2026-12-15-115008.md`
- `.AI/Reports/testing/verify-2026-12-15-120255.md`
- `.AI/Reports/testing/verify-2026-12-15-120435.md`
- `.AI/Reports/testing/verify-2026-12-15-143304.md`
- `.AI/Reports/testing/verify-2026-12-15-143503.md`
- `.AI/Reports/testing/verify-2026-12-15-152129.md`
- `.AI/Reports/testing/verify-2026-12-15-152135.md`
- `.AI/Reports/testing/verify-2026-12-15.md`


## Outstanding issues

- none recorded
