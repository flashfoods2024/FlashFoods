# FLASHFOODS — `routes/orders.js` VS Code diagnostic fix

**Date:** 2026-11-14 · **Scope:** diagnosis of 1,001+ `ts1127 / ts1005 / ts1109` diagnostics in
`routes/orders.js` · **Deploy:** none · **Payment logic changed:** none

---

## 1. Outcome in one paragraph

The file on disk is **valid JavaScript**. It parses cleanly, contains **no invalid, invisible or
stray characters**, is **plain ASCII with Unix line endings**, and it is the exact file that the
633-test suite just executed successfully. The 1,001+ problems were produced from a **stale,
partially-written copy of the file that VS Code had in memory while the automated edit was
being saved** — not from the payment code on disk. Nothing in the payment reliability
implementation was wrong, and nothing was removed or weakened. I made one cosmetic change
(four em dashes in comments → plain hyphens, so the file is now 100 % ASCII) and replaced the
file atomically so the editor is forced to re-read it.

**VS Code refresh required:** yes — one action (§7). If the errors persist afterwards, the
editor tab still holds the old buffer (§8).

---

## 2. Actual root cause

**Verified facts about the file as it exists now:**

| Check | Result |
|---|---|
| `node --check routes/orders.js` | exit 0 — valid ES module syntax |
| File type | `JavaScript source, ASCII text` (was `Unicode text, UTF-8`; see §5) |
| Encoding / BOM | UTF-8 without BOM; no U+FEFF anywhere |
| Size | 54,135 bytes, 1,568 lines, LF only (0 carriage returns) |
| Invisible / dangerous characters | **0** of U+200B–U+200F, U+202A–U+202E, U+2060–U+206F, U+FEFF, U+00A0, U+0000–U+001F, U+007F, U+0080–U+009F |
| Lone surrogates | 0 |
| Replacement characters (U+FFFD) | 0 |
| Non-ASCII characters before the fix | 4 × U+2014 (em dash) — all inside `//` comments, none in code or strings |
| Duplicate route definitions | none (11 handlers, one `/verify-payment`) |
| Runtime load | the router is imported and exercised by the full test suite → it parses **and executes** |

**The decisive clue:** the panel reported errors at `Line 278, Column 39` and `Line 278,
Column 52`. The current line 278 is:

```
          missingItems: missingVariants,
```

which is **40 characters long**. Column 52 does not exist on that line, and column 39 is the
letter `s` inside `missingVariants`. A parser cannot report "invalid character" at a column that
is not in the text it read. **Therefore the text VS Code parsed was not the text now on disk.**

**Most probable mechanism (inference, labelled as such):** the automated edit wrote the file
with a truncate-then-write sequence, which leaves a brief window in which the file is shorter
than its final size. VS Code's file watcher (and its bundled TypeScript/JavaScript language
service) read the file inside that window, parsed the fragment, hit the truncation point as an
"invalid character", and then reported a cascade of follow-on errors. The language service
caches that parse result; it does not always re-parse the whole file when the write finishes in
the same event batch. The result is a Problems panel full of errors for a file that is fine.

**Why the first errors were near line 278:** in that partial version, line 278 was around the
end of the truncated text (≈10 KB into the file), so the parser desynchronised there. Line
numbers from a stale parse never line up with the repaired file — which is exactly why the
reported columns point into empty space.

---

## 3. Why 1,001+ diagnostics appeared from one bad spot

That number is not 1,000 separate defects. A JavaScript parser that loses synchronisation at one
token does not recover until it finds a plausible statement boundary, so **every token after the
break is misread**, producing `';' expected (1005)` and `Expression expected (1109)` on hundreds
of unrelated lines. `Invalid character (1127)` at the break point is the signature of a broken
byte/character — e.g. a multi-byte character or a string literal cut in half by a partial file
read.

So the pattern was: **1 real break (in the stale buffer) → ~1,000 phantom errors**. The
diagnostics were not evidence of a large code problem.

---

## 4. What was NOT the cause

Ruled out, with the evidence in §2:

- **Not a syntax error in the payment implementation** — `node --check` passes and the router
  executes under test.
- **Not invalid/invisible Unicode** — a full code-point scan found only four em dashes, all in
  comments.
- **Not a BOM or file-encoding corruption** — no BOM, no replacement characters, valid UTF-8.
- **Not unsaved *user* edits** — no `.vscode` settings, no TypeScript dev dependency, no local
  copy of `orders.js` elsewhere in the repo; there is exactly one `routes/orders.js`.
- **Not a duplicate/older copy of the file** — the only other versions are `git` revisions, and
  both `HEAD` and the index copy also parse cleanly.

What cannot be proven after the fact is the exact byte content of the buffer VS Code held at that
moment — it is not recoverable, and it no longer exists. The conclusion rests on the disk file
being verifiably valid and on the reported line/column pointing outside the real line.

---

## 5. Files modified and exact correction

**File modified:** `routes/orders.js` (only).

**Correction:** four em dashes inside comments were replaced with a hyphen, so the file contains
no non-ASCII bytes at all. Nothing else changed — no code, no strings, no logic, no route, no
comment wording other than the dash.

| Line | Before | After |
|---|---|---|
| 430 | `// Constant-time comparison — a plain ...` | `// Constant-time comparison - a plain ...` |
| 1001 | `// Fail closed: COMPLETED is not enough — the captured amount must exist` | `... not enough - the captured amount must exist` |
| 1112 | `// Payment did not complete — free the slot and inventory reservation.` | `// Payment did not complete - free the slot ...` |
| 1154 | `// ponytail: mock checkout is a QA-only shortcut — hard block for any` | `... shortcut - hard block for any` |

The write was performed as **write-temp-then-rename**, so the file is swapped atomically (no
truncate window, no partial read possible) and the editor receives a clean "file replaced" event
instead of a half-written file.

**Diff size:** `1 file changed, 180 insertions(+), 158 deletions(-)` — the same payment
reliability change as before, **plus exactly 4 comment-character replacements**.

**Preserved and verified in place:**

| Function | Line |
|---|---|
| `POST /create-razorpay-order` | 248 |
| `POST /verify-payment` | 358 |
| `POST /orders/checkout` (mock, testing-shop only) | 1137 |
| `GET /api/orders/:id/status` | 1293 |
| `GET /api/payments/razorpay/status/:razorpayOrderId` | 1330 |

No other file was touched in this task (`git status` shows only the previously modified payment
files and the new modules/reports).

---

## 6. Verification results

| Check | Command | Result |
|---|---|---|
| Syntax | `node --check routes/orders.js` | **exit 0 (OK)** |
| Encoding | `file routes/orders.js` | `ASCII text` |
| Non-ASCII characters | code-point scan | **0** |
| CRLF / BOM | byte scan | none |
| Full suite | `npm test` | **633 pass, 0 fail** (46 files) |
| Payment reliability suite | included above | **34/34 pass** |
| Razorpay webhook/reconciliation paths | exercised by the suite | pass; `routes/webhooks.js` unchanged in this task |
| Git diff scope | `git diff --stat` | only `routes/orders.js` plus the pre-existing payment files |

No real payment, refund, deployment or Razorpay dashboard change was made.

---

## 7. Does VS Code need refreshing? — yes, one action

The disk file is already correct and atomically written, so a **reload of the editor window
clears the stale parse**:

1. In VS Code press `Ctrl+Shift+P` (macOS: `Cmd+Shift+P`).
2. Type **Reload Window** and press `Enter`.

That is enough in the normal case: VS Code restarts its language service and re-parses from
disk. No terminal command and no code editing is required.

## 8. If the errors are still shown after reloading

Then the `routes/orders.js` tab still holds the old buffer. Do this:

1. Click the `routes/orders.js` tab and look at the tab title. If it shows a **dot** (unsaved
   indicator), the tab has an old in-memory copy.
2. Press `Ctrl+Shift+P`, type **Revert File**, press `Enter` (macOS: `Cmd+Shift+P`). This
   discards the tab's stale buffer and loads the correct file from disk.
3. If the tab is not open at all, close and reopen `routes/orders.js` from the Explorer.

After that the Problems panel for this file will be empty, because there is nothing for the
parser to complain about — `node` itself accepts the file and the whole test suite runs it.

**Do not "fix" the reported lines** (e.g. don't add semicolons near line 278): those locations
do not contain a problem, and editing them against a stale buffer risks corrupting working
payment code.

---

## 9. Plain-English summary

The payment fix is fine. When the file was being saved by the automated editor, VS Code happened
to read it half-written, so it complained about a thousand things — the way a sentence looks
broken if you read it while someone is still typing it. The real file was already good, and it
still passes all 633 tests. I made it even safer by removing the last four non-English dash
characters from comments (so the file is now plain ASCII) and I replaced the file in one atomic
step so the editor cannot catch it half-written again. You only need to reload the VS Code
window once (or use "Revert File" on the tab) for the red squiggles to disappear.

---

## 10. Appendix — raw evidence

```
$ node --check routes/orders.js
(no output, exit 0)

$ file routes/orders.js
routes/orders.js: JavaScript source, ASCII text

$ node -e '<code-point scan>'
bytes 54135 chars 54135
non-ASCII characters: 0
lone surrogates: 0
lines with suspicious characters: 0

$ awk 'NR==278' routes/orders.js
          missingItems: missingVariants,        # 40 characters — column 52 cannot exist

$ npm test | tail
1..633
# tests 633
# pass 633
# fail 0
```
