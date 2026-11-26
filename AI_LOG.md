# AI Log

Tool used: Claude (Claude Opus 5.5) as a coding agent with a shell, which wrote the code, ran the tests and checked the pages in a headless browser. This project was built straight after a similar one (Assignment 1), in the same session.

Entries 4 to 6 are the cases where the AI was wrong, with how each was noticed and how it was fixed.

---

### 1. Initial brief

**Prompt:** The assignment PDF and "Same way do this", which referred back to the earlier instructions: "no overengineering, just do as this requirement says. No extra stuff, quality stuff only. Give me repo zip at the end after testing."

**What the AI did:** Reused the stack from Assignment 1 (Node.js, Express, built-in SQLite, plain HTML), dropping anything this project did not need. Express is the only runtime dependency. It also carried over a lesson from Assignment 1: Express 4 does not catch errors from `async` handlers, which there would have crashed the server. So every async route here goes through an `asyncRoute` wrapper from the start.

### 2. How a customer proves they bought a product

**Interaction:** The AI compared receipt uploads, serial numbers on the outside of the box, retailer integration, and a unique code printed inside the box.

**Decision:** A random single-use code inside the box, plus a QR code of its claim link. Receipts can be faked or reused and the factory never sees them. An outside serial can be copied in a shop. The factory controls its own printing but not the retailers. Full reasoning is in ASSUMPTIONS.md (items 1 to 6).

### 3. How to store the codes

**Interaction:** The AI's first plan was to store each code as an HMAC with a secret key from `.env`.

**Change:** On reflection it simplified this to a plain SHA-256 hash. The codes have 60 random bits, so nobody can work backwards from a hash to the code even without a key. A key would add a secret to manage and back up without adding protection. The trade-off: plain codes are shown only once, as a CSV download for the printer.

### 4. AI was wrong: a typo in an admin form could silently remove a stock limit

**What happened:** In the dashboard's "Set stock" prompt, the AI wrote `Number(v)` and sent the result as JSON. If the owner typed something like `abc`, `Number("abc")` is `NaN`, and `JSON.stringify(NaN)` is `null`. The server treats `null` as "unlimited stock". So a typo would have silently turned a limited reward into an unlimited one.

**How it was noticed:** Re-reading `admin.js` before running it, and asking "what happens with bad input?" for each prompt.

**Fix:** The page now sends exactly what was typed, and the server validates it. The test `reward stock can be set and cleared, and bad values are rejected` checks that `"abc"` and `-1` are refused and the stock is left unchanged. The browser test confirmed that typing `abc` into "Adjust points" shows an error.

### 5. AI was wrong: the first fix only patched one endpoint

**What happened:** For the same problem in "Adjust points", the AI first wrote a special regular expression inside that one route. On a second look, the shared `wholeNumber()` validator, used by every numeric field, had the same weakness: `Number("")` is `0`, `Number(true)` is `1` and `Number([5])` is `5`, so values that are not really numbers could pass validation.

**How it was noticed:** Looking for other places that called `Number()` on user input, instead of stopping at the first fix.

**Fix:** One strict `toInt()` that accepts only real numbers or digit strings, used by every numeric field. Tests send `""`, `true` and `"abc"` and expect 400. Committed separately as "Parse integers strictly in the API".

### 6. AI was wrong: documentation that did not match the code

**What happened:** The AI's sequence diagram in ARCHITECTURE.md said a claim that loses the race to another customer does a `ROLLBACK`. The code actually commits a transaction in which nothing was written, then logs the attempt. The difference matters to a reviewer who reads the diagram to understand the reuse protection.

**How it was noticed:** Checking each step of the diagram against `claimCode()` in `src/loyalty.js` before committing the docs.

**Fix:** Corrected the diagram. The same check added a note that sign-up does reveal whether an email is already registered, which the security table had glossed over.

### 7. Not trusting a test run that passed first time

**Interaction:** All 36 tests passed on the first run. Because the AI had written both the code and the tests, a first-time pass might only mean the tests were too weak.

**What the AI did:** Deliberately broke each key rule in the code, one at a time, ran the tests, and then restored the code (confirmed with `diff`):

| Rule removed | Tests that failed |
| --- | --- |
| Atomic claim (`AND claimed_by IS NULL`) | 4 |
| Balance check before redeeming | 2 |
| Stock refund on rejection | 1 |
| JSON-only CSRF guard | 1 |
| Per-IP guessing limit | 1 |

Every rule is guarded by at least one test. The suite was then run 5 times in a row with no failures.

### 8. Final testing before hand-over

**Prompt:** "Give me repo zip at the end after testing."

**What the AI did:** Ran the complete owner and customer journey in headless Chrome against a real server (results table in the README). It created a product, reward and batch, checked the downloaded CSV, and opened a QR claim link while signed out. It then tested sign-up with automatic claim, a reused code, a made-up code, a sloppily typed code, redemption, rejection with refund, a withdrawn batch, a bad and a good point adjustment, and a suspension. There were no browser JavaScript errors. A fresh clone was also installed, tested and started from `.env.example` before zipping.
