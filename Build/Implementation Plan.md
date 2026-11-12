# Implementation Plan

1. **Schema (additive).** `models/OtpChallenge.js`: export both purposes, enum widened,
   `googleId` conditionally required for `student-registration`, new optional
   `passwordHash` conditionally required for `manual-registration`. Indexes unchanged.
2. **Shared pipeline.** `routes/auth.js`:
   - parameterise `registrationOtpHash`, `issueRegistrationOtp`, `verifyRegistrationCode`
     by purpose;
   - flow descriptor per entry point (purpose + session key + endpoints);
   - generic session reader, phone handler, verify handler, resend handler, cancel handler;
   - `POST /signup/manual` performs step 1 and stores only the bcrypt hash.
3. **Account creation.** The shared verify handler re-checks email uniqueness, creates the
   `User` from challenge data with `role: "student"`, adds `googleId` for Google and
   `passwordHash` for manual, then calls `establishStudentSession` (regenerate).
4. **Views.** `signup.ejs` gains the manual form and keeps the Google button;
   `signup-phone.ejs` / `signup-verify.ejs` become flow-aware; `login.ejs` gains a static
   "created with Google?" hint (no per-email disclosure).
5. **Tests.** New `tests/unit/manual-signup.test.js`; update the two assertions that pinned
   "Google only"; run Google, redirect and full unit suites.
6. **Docs.** `.AI/Security.md`, `.AI/Business Rules.md`, `.AI/Status.md` corrected where the
   change made them stale; implementation report in `Build/Reports/`.
