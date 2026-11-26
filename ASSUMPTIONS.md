# Assumptions

Every gap in the brief that I had to fill, the option I chose, and why.

## Proof of purchase

1. **Each box contains a unique printed code, which is the proof of purchase.** The factory already prints and packs the boxes, so printing one more item costs very little. I rejected these alternatives:
   - *Receipt upload:* needs manual or OCR checking, receipts can be reused or faked, and the factory does not see retailers' receipts.
   - *Serial number on the outside of the box:* anyone in a shop could copy it without buying.
   - *Retailer integration:* the factory does not control the shops' tills.
2. **The code is printed inside the box** (inside the lid or on an insert), so you can only see it once the box is opened. Codes printed on the outside could be photographed in shops. If the boxes are sealed, that is enough. If they are not, the factory can use a scratch-off panel; the software is the same either way.
3. **Each code is printed with a QR code of its claim link** (`BASE_URL/?code=…`). Scanning it opens the site with the code filled in. Customers without a camera can type the code. The software produces the CSV of codes and links; turning links into QR codes is done by the printing system, which already handles variable data.
4. **One code per box, and one claim per code.** A box is worth the points set for its product (for example, a mug is worth 10 points). The points are fixed when the code is claimed. Changing a product's points later does not change past claims.
5. **Codes are generated in batches (print runs) for one product.** The batch is the unit the owner can withdraw if something goes wrong at a printer or in a warehouse. Batches are capped at 10,000 codes per request to keep requests quick. Larger runs are several batches.
6. **Plain codes are shown only once, as a CSV download, when a batch is created.** The database keeps only a SHA-256 hash of each code. If the CSV is lost before printing, the owner withdraws that batch and generates a new one. That is a small cost for codes never being readable from the database (for example, in a backup or by a staff member).

## Fraud and code reuse

7. **Codes are 12 characters from a 32-character alphabet** (60 random bits, from Node's cryptographic random generator). They avoid I, L, O and U, so they are hard to misread. Typing is forgiving: lower case, spaces, missing dashes, and O typed for 0 are all accepted. With at most millions of real codes among about 10^18 possible ones, a random guess is correct about one time in a trillion.
8. **Guessing is limited:** after 10 failed claims in an hour from one account, or 30 from one IP address, further claims are refused for the rest of the hour, even with a valid code. The IP limit stops someone from creating many accounts to get around the account limit. The IP limit is higher because a household or office shares one address. Both limits are configurable.
9. **A customer must be logged in to claim.** Claims are tied to an account, so limits, history and suspension apply to a person, not just a browser.
10. **"Already claimed" is reported as such, not hidden behind "invalid".** A genuine customer whose code was used by someone else (for example, a box opened in the shop) needs to know to contact support. The extra information is no use to a guesser, who cannot reach real codes. Every such attempt appears on the dashboard.
11. **Accounts are email and password.** Email is not verified and there are no phone numbers or one-time passcodes, because those need an email or SMS provider. Fraud controls work per account and per IP whether or not the email is real. Email verification is the next step if fake accounts become a problem.
12. **The owner is the judge of fraud.** The system flags failed attempts and lists customers with the most failures first (highlighted at 5 or more in 24 hours). It does not suspend anyone automatically, because one family or office sharing an IP could otherwise be locked out by mistake.
13. **Points cannot be transferred between customers**, which removes a common way to cash out stolen codes.

## Rewards

14. **Rewards are physical items from a catalogue the owner manages**: name, description, points cost, optional stock, and whether customers can see it. Hiding a reward removes it from the catalogue without deleting its history.
15. **A redemption is a request the owner fulfils by hand.** Points are taken immediately (so they cannot be spent twice). The owner marks the request "sent" or rejects it with a reason, which refunds the points and the stock. Once marked sent, it cannot be rejected, so a sent item cannot also be refunded.
16. **Delivery is arranged outside the system:** the owner contacts the customer by the email on the request. I did not collect postal addresses, because many rewards (vouchers, pick-up) do not need one, and storing addresses adds personal data to protect.
17. **Points do not expire.** Expiry is a business policy the client did not mention. The append-only ledger would make it straightforward to add.
18. **Manual adjustments** (for example, compensation, or reversing a fraudulent claim) need a written reason. They are shown in the customer's history and cannot take a balance below zero.

## Owner access

19. **There is one owner account**, protected by `ADMIN_PASSWORD` from the environment, with a 12-hour session. The brief mentions only the factory owner, so staff roles and multiple admin users are out of scope. After 10 wrong passwords from one IP address, admin login is blocked for 15 minutes.
20. **Monitoring means a live dashboard, not alerts.** It shows totals, claim rate per batch, reward requests, failed attempts and per-customer activity. Email or SMS alerts would need a provider and were not requested.

## Technical

21. **One server with a SQLite database file** is enough for a single factory's customer base. Claims and redemptions are single, short transactions. Moving to PostgreSQL would be needed only to run several servers.
22. **Login rate-limit counters are kept in memory** and reset when the server restarts. Claim attempts are stored in the database, because the owner needs them for monitoring.
23. **Sessions are server-side** (a random token in an HttpOnly, SameSite=Lax cookie; only its hash is stored). Customer sessions last 7 days. State-changing requests must be JSON, which, together with SameSite cookies, blocks cross-site request forgery.
24. **HTTPS is provided by the hosting platform.** Set `COOKIE_SECURE=true` when deployed over HTTPS and `TRUST_PROXY=true` behind a proxy, so rate limits see the customer's real IP address.
25. **Single language (English) and no email sending.** Neither was requested.
