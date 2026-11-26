# Architecture

## Overview

One Node.js (Express) process serves the customer page, the owner dashboard and a JSON API, and stores everything in one SQLite database file.

```mermaid
flowchart LR
    subgraph Factory
        O[Owner browser<br/>/admin dashboard]
        PR[Box printer<br/>prints code + QR]
    end
    C[Customer phone<br/>scans QR or types code]

    subgraph Server["Node.js server (Express)"]
        API[JSON API<br/>JSON-only, session cookie]
        AUTH[auth.js<br/>scrypt passwords, sessions,<br/>login rate limit]
        LOY[loyalty.js<br/>claim, redeem, batches,<br/>adjust, dashboard]
        DB[(SQLite<br/>loyalty.db)]
    end

    O -->|create product / batch| API
    API -->|CSV of codes, shown once| O
    O -->|CSV| PR
    PR -->|code inside box| C
    C -->|sign up / log in| API
    C -->|claim code, redeem reward| API
    API --> AUTH
    API --> LOY
    AUTH --> DB
    LOY --> DB
    O -->|monitor, fulfil, reject,<br/>withdraw, suspend| API
```

## Stack choices

| Choice | Why | Alternatives considered |
| --- | --- | --- |
| **Node.js + Express 4** | Small, well known, and one language for server and pages. The app is a set of simple JSON endpoints. | Django or Rails come with admin pages and ORMs, but would add a lot of framework for about 20 endpoints. |
| **SQLite via `node:sqlite`** | Built into Node, so there is no server to run or native module to compile. Real transactions and constraints (UNIQUE, CHECK, foreign keys). Synchronous, so a transaction cannot be interleaved with another request: the property the anti-reuse and anti-overspend rules rely on. | PostgreSQL if several app servers were needed; then the same conditional `UPDATE` and transactions work unchanged. |
| **Node `crypto`** | `randomInt` for unguessable codes, SHA-256 to store codes and session tokens as hashes, scrypt for passwords. No extra packages. | bcrypt or argon2 need native modules; scrypt is built in and memory-hard. |
| **Server-side sessions** | A random token in an HttpOnly cookie, with its hash in the database. Logout and suspension take effect at once. | JWTs cannot be revoked before they expire without a server-side list anyway. |
| **Plain HTML/CSS/JS** | Two pages, no build step, works on any phone. Text is always inserted with `textContent`, so customer names cannot inject scripts. | A frontend framework would be more code than the pages. |

Express is the only runtime dependency.

## Data model

```mermaid
erDiagram
    PRODUCTS ||--o{ BATCHES : "printed in"
    BATCHES ||--o{ CODES : contains
    CUSTOMERS ||--o{ CODES : claims
    CUSTOMERS ||--o{ LEDGER : "points history"
    CUSTOMERS ||--o{ REDEMPTIONS : requests
    REWARDS ||--o{ REDEMPTIONS : "requested as"
    CODES ||--o| LEDGER : "earns"
    REDEMPTIONS ||--o{ LEDGER : "spends / refunds"
    CUSTOMERS ||--o{ CLAIM_ATTEMPTS : makes
    CUSTOMERS ||--o{ SESSIONS : "logged in as"

    PRODUCTS {
        int id PK
        text name
        text sku UK
        int points "points per box"
    }
    BATCHES {
        int id PK
        int product_id FK
        int quantity
        text note
        text status "active or void"
    }
    CODES {
        int id PK
        text code_hash UK "SHA-256; the code itself is never stored"
        int batch_id FK
        int claimed_by FK "NULL until claimed"
        text claimed_at
    }
    CUSTOMERS {
        int id PK
        text email UK
        text name
        text password_hash "scrypt"
        text status "active or suspended"
    }
    LEDGER {
        int id PK
        int customer_id FK
        int points "positive or negative"
        text kind "claim, redeem, refund, adjust"
        int code_id FK
        int redemption_id FK
        text note
    }
    REWARDS {
        int id PK
        text name
        int points_cost
        int stock "NULL = unlimited"
        int active
    }
    REDEMPTIONS {
        int id PK
        int customer_id FK
        int reward_id FK
        int points
        text status "pending, fulfilled, rejected"
        text admin_note
    }
    CLAIM_ATTEMPTS {
        int id PK
        int customer_id FK
        text ip
        text outcome "ok, invalid, already_claimed, void, rate_limited"
        text code_hint "last 4 characters only"
    }
    SESSIONS {
        text token_hash PK
        int customer_id FK "NULL for the owner"
        int is_admin
        text expires_at
    }
```

**Key decisions:**
- **The balance is the sum of the ledger.** There is no balance column that could drift out of step. Every point has a reason: a code, a redemption or a note from the owner.
- **Codes are stored as hashes.** A claim hashes what the customer typed and looks up the hash (with a UNIQUE index, so it is fast).
- **Claim attempts are a table, not just a log file.** The same rows drive the rate limit and the dashboard.

## Claiming a code

```mermaid
sequenceDiagram
    participant C as Customer
    participant API as Express API
    participant L as loyalty.claimCode
    participant DB as SQLite

    C->>API: POST /api/claim { code } (session cookie)
    API->>L: claimCode(customer, code, ip)
    L->>DB: customer suspended? (403)
    L->>DB: failed attempts in last hour, for this customer and this IP
    alt over the limit
        L->>DB: log attempt "rate_limited"
        L-->>C: 429 Too many attempts
    end
    L->>DB: find code by SHA-256(normalized code)
    alt not found / batch withdrawn
        L->>DB: log "invalid" / "void"
        L-->>C: 404 / 410
    end
    L->>DB: BEGIN
    L->>DB: UPDATE codes SET claimed_by = me WHERE id = ? AND claimed_by IS NULL
    alt 0 rows changed (someone else got it first)
        L->>DB: COMMIT (nothing written), then log "already_claimed"
        L-->>C: 409 Already used
    else 1 row changed
        L->>DB: INSERT ledger +points, log "ok", COMMIT
        L-->>C: 200 { points, balance }
    end
```

## Why reuse and overspending cannot happen

- **Claiming:** the `UPDATE … WHERE claimed_by IS NULL` either changes one row or none, and the ledger entry is written in the same transaction. Two customers can never both get the points, even if their requests arrive together. The SQLite transaction also makes the "read balance, then write" steps indivisible.
- **Redeeming:** checking the balance, checking stock, creating the request, writing the negative ledger entry and decreasing stock all happen in one transaction. Five simultaneous redemptions with points for two produce exactly two (tested).
- **Rejecting:** status change, refund and stock return happen in one transaction, and only from `pending`, so a request cannot be refunded twice or refunded after being sent.

## Security controls

| Threat | Control |
| --- | --- |
| Guessing codes | 60-bit random codes; per-account (10/hour) and per-IP (30/hour) failed-attempt limits |
| Reusing a code | Atomic conditional update; UNIQUE hash; tested with simultaneous claims |
| Leaked print run | Owner withdraws the batch; unclaimed codes stop working, claimed points stay |
| Stolen database or backup | Codes, session tokens and passwords are stored only as hashes |
| Password guessing | scrypt hashing; 10 failures per 15 minutes per IP and email (customers) or IP (owner) |
| Account enumeration at login | Same message and same hashing work for unknown email and wrong password (sign-up does say an email is taken, as most sites do) |
| Cross-site request forgery | SameSite=Lax cookie, and state-changing requests must be `application/json` |
| Script injection | All text rendered with `textContent` |
| Fraudulent customer | Dashboard flags; suspend blocks claiming and redeeming; adjustments with a reason |
| Bad numeric input | Strict integer parsing (`""`, `true`, `"abc"` rejected) and database CHECK constraints |
