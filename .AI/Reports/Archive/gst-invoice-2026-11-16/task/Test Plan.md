# Test Plan — GST-inclusive invoice breakdown

1. `node --test tests/unit/invoice-data.test.js` — values, reconciliation, no-tax templates,
   invalid totals.
2. `node --test tests/unit/invoice-render.test.js` — PDF text contains ₹752.38 / ₹18.81 ×2 /
   ₹790.00.
3. Focused invoice/billing set: `invoice-data`, `invoice-render`, `invoice-flow`,
   `invoice-reset`, `invoice-mapping`, `invoice-field-fit`, `invoice-columns`,
   `billing-access`, `billing-draft`.
4. `npm test`.
5. `npm run test:e2e:invoice-view`.
6. `npm run test:e2e:billing` — expected pre-existing failure at spec line 458; confirm the
   failure line did not move.
7. `git diff --check`.
