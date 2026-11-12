# Goal — Manual email/password student signup

## Request (verbatim, abridged)

Restore manual Email + Password registration as an additional alternative to Google signup.
Google signup/login, OTP verification, phone collection, email delivery, account creation and
sessions must keep working. This is an extension, not an authentication rewrite. The account
must still be created only after the emailed code is verified.

## Problem

iPhone users reported difficulty creating accounts through Google. The diagnostic report
(`Build/Reports/FLASHFOODS_AUTHENTICATION_DIAGNOSTIC_REPORT.md`) could not prove the cause, so
a second, non-OAuth entry point is the requested fallback.

## Desired outcome

`/signup` offers "Continue with Google" and a manual email + password form. Both flows collect
a phone number, use the same emailed 6-digit code, and create the same student account only
after verification.

## In scope

- Manual step 1 (email + password validation, bcrypt hash, no `User`).
- Existing shared phone page, code issuance, verification, resend, cancel.
- Additive `OtpChallenge` extension.
- Signup/login view updates inside the existing auth card.
- Unit/integration tests, docs, implementation report.

## Out of scope

- Google OAuth mechanics, callback, state/PKCE, redirect guard.
- Vendor/admin auth, roles, payments, orders, inventory, invoices.
- New collections, new OTP implementation, new dependencies, rate limiting.
- Account linking changes, password-reset behaviour changes, migrations.

## Acceptance criteria

1. Google registration still creates a student exactly as before.
2. Manual email/password registration creates a student after OTP verification.
3. Both collect a phone number and use the existing HMAC OTP + Resend transport.
4. No `User` exists before verification; no plaintext password is stored anywhere.
5. A manual user can log in with email/password immediately; Google-only users still use Google.
6. Existing auth suites pass; duplicates, expiry, replay, caps and concurrency are covered.
