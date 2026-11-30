# Box Rewards: Customer Loyalty Rewards System

A loyalty system for a factory whose products are sold in boxes. Each box contains a printed one-time code (with a QR code linking to it). Customers create an account, claim codes for points, and spend points on rewards. The factory owner manages products, code print runs, rewards and reward requests, and watches for fraud from a dashboard.

**Deployed link:** not deployed yet. See [Deploying](#deploying).

| Customer page (phone) | Owner dashboard |
| --- | --- |
| ![Customer page: QR landing and signed-in view](docs/login.png) (docs/display.png) | ![Owner dashboard](docs/adlog.png) (docs/ad.png) |

## How it answers the brief

**How a customer proves they bought a product.** Each box has a unique, random, single-use code printed inside it (for example `ACT5-7TDB-JCR2`), plus a QR code of its claim link. You only see the code once the box is opened, so holding it shows the customer had the product in hand. The customer scans the QR code or types the code into their account.

**How fraud and code reuse are prevented.**
- **Unguessable codes:** 60 bits of randomness from a cryptographic generator, which is about a billion billion possible codes. They are not sequential.
- **One use only:** a code is marked claimed in a single atomic database update. If several people claim the same code at once, only one gets the points (tested with 6 simultaneous claims).
- **Guessing is blocked:** every attempt is logged. After 10 failed attempts in an hour from one account, or 30 from one IP address, claiming is blocked for that account or address.
- **Leaked codes are worthless:** the database stores only SHA-256 hashes of codes, so a stolen copy of the database cannot be used to claim points. The plain codes exist only in the one-time CSV file sent to the printer.
- **The owner can respond:** withdraw a whole print run if its codes leak, suspend a customer, reverse points with a recorded reason, or reject a reward request (refunding points).
- **Points are tamper-evident:** every change is a row in an append-only ledger, so balances can always be traced back to the codes and decisions behind them.

**How the owner views, manages and monitors rewards.** The `/admin` dashboard shows:
- **Totals:** codes printed and claimed, points outstanding and spent, reward requests waiting, and claims and failed claims in the last 24 hours.
- **Reward requests,** which the owner marks as sent or rejects.
- **Suspicious activity:** failed attempts with customer, IP address, result and the last 4 characters of the code.
- **Customers,** sorted with the most failed attempts first, with point adjustment and suspension.
- **Code batches,** with each batch's claim rate. The owner generates batches (downloaded as CSV for printing) and can withdraw one.
- **Products,** with the points each box is worth.
- **The rewards catalogue,** with cost, stock, and whether each reward is shown to customers.

Every gap I filled is listed in [ASSUMPTIONS.md](ASSUMPTIONS.md). Design and data model are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Tech stack

- **Node.js 22.13+** with **Express 4**
- **SQLite** through Node's built-in `node:sqlite` (no database server to install)
- Node's built-in `crypto`: scrypt password hashing, SHA-256 code hashing, secure random codes
- Plain HTML, CSS and JavaScript pages (no build step)
- Tests: `node:test` and **supertest**

Express is the only runtime dependency.

## Setup and run

Requires Node.js 22.13 or newer (`node --version`).

```bash
git clone <this repo>
cd loyalty-rewards
npm install
cp .env.example .env      # set ADMIN_PASSWORD (12+ characters) and BASE_URL
npm start
```

```
Customer page: http://localhost:3000/
Admin page:    http://localhost:3000/admin
```

### Try it

1. Open `/admin` and log in with `ADMIN_PASSWORD`.
2. Add a product (for example "Ceramic Mug", SKU `MUG-01`, 10 points per box) and a reward (for example "Tote bag", 20 points).
3. Under **Code batches**, generate 5 codes. A CSV file downloads with each code and its claim link. In production this file goes to the box printer, and the link is printed as a QR code.
4. Open one of the claim links (or `/` and type a code), create an account, and the code is claimed automatically.
5. Claim another code, redeem the reward, then go back to the dashboard to see the request, stats and any failed attempts.

All settings are listed in [.env.example](.env.example).

## Tests

```bash
npm test
```

36 automated tests (`test/`), running in about 3 seconds:

| File | What is checked |
| --- | --- |
| `claims.test.js` | Valid claim adds the product's points; sloppy typing accepted; reuse by the same or another customer refused; **6 simultaneous claims of one code give points exactly once**; unknown codes; withdrawn batch; guessing limit per customer and **per IP across accounts**; suspended customers; login required; every attempt logged with only the last 4 characters; **no plain codes in the database** |
| `redemptions.test.js` | Redeeming deducts points; not enough points; **5 simultaneous redemptions cannot overspend**; stock limit; rejection refunds points and stock; a request is decided only once; hidden rewards; suspended customers; manual adjustments need a reason and cannot go below zero |
| `accounts.test.js` | Sign-up validation and duplicate emails; passwords hashed and cookies HttpOnly/SameSite; same error for wrong password and unknown email; login lockout (customer and admin); logout; admin pages refuse customers; JSON-only requests (CSRF); batch generation and limits; reward stock editing; exact dashboard figures |
| `codes.test.js` | Code format and alphabet, 20,000 codes without repeats, normalisation, malformed input |

To check that the tests really guard the important rules, I broke each rule in the code on purpose and confirmed that tests failed:

| Rule removed | Tests that failed |
| --- | --- |
| Claim is atomic (`AND claimed_by IS NULL`) | 4 |
| Balance check before redeeming | 2 |
| Stock refund on rejection | 1 |
| JSON-only guard (CSRF) | 1 |
| Per-IP guessing limit | 1 |

### Manual browser test (headless Chrome, 26 Nov 2026)

Owner on a 1280 px screen, customer on a 390 px phone screen, against a real server.

| Step | Expected | Result |
| --- | --- | --- |
| Admin login with wrong password | "Wrong password." | Pass |
| Add product, add reward (stock 2), generate 5 codes | CSV `codes-batch-1-MUG-01.csv` with 5 codes and claim links | Pass |
| Open a claim link while signed out | "Log in or create an account to claim code …" | Pass |
| Create account | Code claimed automatically, +10 points, code removed from the address bar | Pass |
| Claim the same code again | "That code has already been used…" | Pass |
| Claim a made-up code | "That code is not valid…" | Pass |
| Claim a code typed in lower case without dashes | +10 points, balance 20 | Pass |
| Redeem the 20-point reward | Balance 0, request "pending" | Pass |
| Dashboard | 2 of 5 codes claimed (40%), 1 request, 2 failed attempts listed | Pass |
| Reject the request with a reason | Customer balance back to 20, reason shown in their history, stock back to 2 | Pass |
| Withdraw the batch, claim an unused code | "That code has been withdrawn…" | Pass |
| Adjust points with "abc", then with 5 | Error, then balance 25 | Pass |
| Suspend customer, customer claims | Banner on customer page; claim refused | Pass |
| Browser JavaScript errors | None | Pass |

## Deploying

Any host that runs a long-lived Node process with a persistent disk works (for example Railway or Render with a volume, or a small VM). Set `ADMIN_PASSWORD`, `BASE_URL` (the public address, used in the printed QR links), `DATA_DIR` (on the persistent volume), `COOKIE_SECURE=true` (with HTTPS) and `TRUST_PROXY=true` (behind the platform's proxy, so rate limiting sees real customer IPs).

## Project files

```
server.js            starts the server
src/app.js           HTTP routes, input validation, CSRF guard
src/loyalty.js       claiming, redemptions, batches, adjustments, dashboard queries
src/auth.js          password hashing, sessions, login rate limiting
src/codes.js         code generation, normalisation, hashing
src/db.js            SQLite schema
src/config.js        settings from environment variables
public/              customer page (index.html) and owner dashboard (admin.html)
test/                automated tests
```
