# Decision Log

1. **Hold the pending bcrypt hash on `OtpChallenge`, not on a `User`.**
   Chosen: additive `passwordHash` on the existing challenge. Rejected: `isActive:false` user
   (would be login-capable/email-squatting before verification) and a new pending collection
   (second pipeline, duplicate indexes).

2. **Password minimum 6 characters.**
   Matches the existing reset rule (`POST /reset-password/:token`); no silent policy change.
   No maximum added (not requested; bcrypt's 72-byte truncation is pre-existing behaviour).

3. **No password-confirmation field.**
   The brief names email + password + visibility toggle only. Rejected: mirroring
   `reset-password.ejs`'s confirmation field.

4. **Duplicate email is refused at step 1 with the same message the Google flow uses.**
   The brief requires rejecting duplicate registration; login errors stay generic. This does
   create a signup-time enumeration signal, identical to the existing Google behaviour and
   recorded as a limitation.

5. **Name derived from the email local part.**
   `User.name` is required and manual signup collects no name. The Google flow already falls
   back to the local part when Google supplies no display name.

6. **Phone duplicates remain allowed.**
   No unique phone index exists and the audit explicitly recommends not adding one. "Duplicate
   phone handling" therefore means: accepted, exactly as before, for both flows.

7. **One registration implementation, two mount points.**
   The phone/verify/resend/cancel handlers are factories parameterised by flow; Google and
   manual routes mount the same functions. No second OTP implementation.

8. **Keep the `{purpose, email}` unique index.**
   No index migration. Consequence: one live code per email *per flow*; uniqueness of the
   account is still enforced by `User.email` and the re-check + E11000 path.

9. **Login UX hint is static copy.**
   "Created your account with Google? Use Continue with Google above." reveals nothing about
   whether a submitted address exists, so the per-response anti-enumeration rule holds.
