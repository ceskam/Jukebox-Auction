# AdBidCoin Art Drops launch runbook

Art Drops are operator-funded, first-valid-claim USDC rewards. A public branded
image contains a one-time code. The actual treasury private key is never sent to
the browser, stored in Supabase, included in an image, or written to application
logs.

## Safety model

- The feature is disabled by `ART_DROPS_ENABLED=false` and paused in the database
  by default.
- A signed Phantom login proves control of the receiving wallet.
- Cloudflare Turnstile adds a human-verification step.
- `reserve_art_drop` uses a PostgreSQL row lock so only one wallet can reserve a code.
- One paid reward per wallet or associated viewer session is allowed in a rolling 24-hour period.
- A dedicated, low-balance hot wallet funds rewards and token-account creation
  fees. Do not reuse the auction treasury, company treasury, or house bot.
- The 10 USDC UTC-day ceiling is enforced again inside the atomic reservation
  function, so concurrent claims cannot overspend it.
- A payout with uncertain state becomes `payout_review`; it is never retried automatically.

## 1. Apply the database migration

Open the production Supabase SQL editor and run
`database/credits-reports-and-art-drop-limits.sql` after the original
`database/art-drops.sql` migration. Confirm `art_drop_control`, `art_drops`,
the hashed claimant fields, and the five-argument `reserve_art_drop` exist. Leave the
initial `art_drop_control.paused` value set to `true` during setup.

For an existing installation, then run
`database/art-drop-2-50-ten-daily.sql`. This upgrades the server-enforced
reservation ceiling to 10 USDC per UTC day without weakening the rolling
24-hour wallet, viewer-session, or risk-signal checks.

## 2. Create the dedicated reward wallet

Generate the wallet on a trusted local computer. From `apps/web`, this command
prints its public address and a one-time base64 secret for Vercel:

```bash
node -e 'const {Keypair}=require("@solana/web3.js");const k=Keypair.generate();console.log("ADDRESS="+k.publicKey.toBase58());console.log("SECRET_BASE64="+Buffer.from(k.secretKey).toString("base64"))'
```

Immediately save `SECRET_BASE64` as the sensitive Vercel value
`ART_DROP_TREASURY_SECRET_KEY_BASE64`. Do not paste it into chat, GitHub,
Supabase, screenshots, or support tickets. Record the public `ADDRESS` in the
company wallet inventory and recovery procedure.

Send only the operating amount to this address: enough mainnet USDC for the
planned budget and a small amount of SOL for fees and recipient token-account
creation. Refill this one address as needed rather than keeping the full company
treasury online.

## 3. Configure Cloudflare Turnstile

Create a Turnstile widget restricted to `adbidcoin.com`, then copy:

- `NEXT_PUBLIC_TURNSTILE_SITE_KEY` — public site key;
- `TURNSTILE_SECRET_KEY` — sensitive server-only key.

Claims fail closed if either key is missing.

## 4. Add Vercel production variables

```text
ART_DROPS_ENABLED=false
ART_DROP_TREASURY_SECRET_KEY_BASE64=<base64 64-byte keypair>
ART_DROP_REWARD_USDC=2
ART_DROP_DAILY_LIMIT_USDC=10
ART_DROP_EXPIRY_MINUTES=30
NEXT_PUBLIC_TURNSTILE_SITE_KEY=<Turnstile site key>
TURNSTILE_SECRET_KEY=<Turnstile secret key>
```

The application schedules one opportunity into each of five randomized UTC-day
windows. The database enforces the separate 10 USDC daily payout ceiling.

The existing `SOLANA_RPC_URL`, `USDC_MINT_ADDRESS`, `CRON_SECRET`, Supabase
variables, and wallet-authentication secret are also required. All Solana values
must refer to the same network. Redeploy after changing variables.

## 5. Controlled production test

1. Keep `ART_DROPS_ENABLED=false` and the database control paused.
2. Open `/admin` and confirm Art Drops reports the signer as `Ready` and shows
   the expected shortened reward-wallet address.
3. Set `ART_DROPS_ENABLED=true` in Vercel and redeploy.
4. In `/admin`, click **Resume drops**.
5. Click **Publish drop now** with only the minimum test balance funded.
6. Open the homepage separately, confirm the branded image, and open `/claim`.
7. Authenticate a test wallet, complete Turnstile, enter the graphic code, and
   verify exactly one 2 USDC transfer.
8. Confirm a second wallet receives an already-claimed response and no transfer.
9. Confirm `/admin` shows `paid`, the recipient, and the Solscan receipt.
10. Pause Art Drops again until the company has approved the public rules.

## 6. Operations

- Use `/admin` to pause/resume, create an immediate drop, cancel an unclaimed
  drop, inspect failures, and open payment receipts.
- Vercel calls `/api/cron/art-drops` every five minutes. The 1.5–3.3 hour
  randomized cadence averages five opportunities per day, and expired drops
  still count toward the strict ten-opportunity UTC-day limit.
- Active drops expire after `ART_DROP_EXPIRY_MINUTES`. The next cron marks them
  expired and schedules another.
- Never retry a `payout_review` row. When it has a signature, use **Verify
  on-chain** in `/admin`; the app marks it paid only after Solana reports a
  confirmed or finalized successful transaction. Rows without a signature remain
  audit records for manual review.
- Pause in `/admin` to stop immediately. For a second kill switch, set
  `ART_DROPS_ENABLED=false` and redeploy.

## 7. Before public promotion

Have qualified counsel review `/art-drop-rules` for promotion, sweepstakes,
geographic eligibility, sanctions, privacy, and tax requirements. The included
page is an operational starting point, not legal advice.

## Claim eligibility audit rollout

Apply `database/sponsor-engagement.sql` first if it has not already been applied.
For both fresh installs and upgrades, run
`database/credits-reports-and-art-drop-limits.sql` **after** the earlier
migrations and **before** deploying the matching app. This migration supersedes
the older `art-drop-claim-evidence.sql` RPC, removes every legacy reservation
signature, and adds the rolling cooldown and daily limit atomically. Schedule
the migration and deployment together during a quiet period.

New reservations save `art_drops.claim_engagement` atomically with the wallet.
This contains the hashed session identifier (never the cookie), server check
time, first/last session timestamps, elapsed seconds, and the hashed claimant
risk signal. It survives later session activity and payout errors.
The database rechecks five minutes elapsed, a heartbeat within two minutes,
the rolling 24-hour wallet/viewer cooldown, and the UTC-day budget before
accepting the reservation. A sponsored-post click is not required.
Historical payouts remain NULL; do not infer or backfill their session identity.

In `/admin`, expand **Claim eligibility evidence** for a winner. These are
server-recorded session and risk signals, not proof of human identity. The
session is associated with the authenticated wallet at claim time, and the
snapshot is absent from public reward and eligibility APIs.

Run the isolated PostgreSQL regression suite with:

```bash
npm install --prefix /tmp/art-drop-db-test @electric-sql/pglite
NODE_PATH=/tmp/art-drop-db-test/node_modules node tests/art-drop-claim-evidence.cjs
```

Rollback: keep the new snapshot column/data, pause claims, and roll forward with
corrected code. Restoring the old RPC enables reservations without audit evidence.
