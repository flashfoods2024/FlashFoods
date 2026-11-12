# Test Plan

## Automated (run)

| Command | Result |
|---|---|
| `node --test tests/unit/manual-signup.test.js` | 17/17 pass |
| `node --test tests/unit/google-auth.test.js` | 44/44 pass |
| `node --test tests/unit/auth-redirect.test.js` | 5/5 pass |
| `npm test` | 572/582 pass; 10 pre-existing UI failures |
| `node --check routes/auth.js models/OtpChallenge.js` | clean |
| EJS compile of the four auth views | clean |
| `git diff --check` | clean |

Manual-flow cases: page surface, step-1 validation, duplicate email (password and Google-only),
challenge shape/hash/purpose/no `googleId`, invalid phone, delivery failure, wrong/expired/used
code, attempt cap, resend cooldown + old-code invalidation, duplicate account after challenge,
injected role/email/name/googleId ignored, session rotation, pre-registration cookie replay,
cancel, unstarted flow, login after registration, Google-only password reset regression.

## Not run (blocked)

- Playwright `tests/login.spec.js`: `global-setup.mjs` writes to the configured `MONGO_URI`
  QA fixture (shop/vendor) and requires a seeded `testing` shop; config is `headless: false`
  and no display is available. Running it could mutate a non-test database.
- Live Google OAuth and Resend delivery: requires production credentials and a real inbox.
- iPhone Safari / installed PWA / in-app webview: no device access.
- Migration scripts: none required (additive schema only).
