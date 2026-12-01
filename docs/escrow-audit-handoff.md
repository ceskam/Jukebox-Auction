# AdBidCoin escrow audit handoff

## Release status

The candidate program ID is
`zz6dE77gtt9mGu5XsUhF6k1MbWK4JHL2h56u6CaSAd1`. The verified program is
deployed on mainnet. Its low-value mainnet canary passed on November 30, 2026;
the production web release was enabled later that day with the exact program,
config, authority, mint, and treasury identities recorded below. Vercel
production deployment `GPMxqjXswoFRpJzhUVC6xtFB7j16` reached `Ready`, was
assigned to `adbidcoin.com`, and was checked through both its immutable
deployment URL and the custom domain. The live page exposed all four wallet-bid
presets without an escrow-configuration warning. No real user bid was placed as
part of that release check.

On November 30, 2026, the project operator stated that they are a Solana auditor,
reviewed the candidate, and approved it for the remaining launch process. This
records the operator's attestation exactly; it does not describe the review as
independent or claim an affiliation or certification that was not supplied.

## Devnet verification

The candidate was deployed to Solana devnet on November 30, 2026:

- program: `zz6dE77gtt9mGu5XsUhF6k1MbWK4JHL2h56u6CaSAd1`;
- program-data account: `6sB8V7mMLiwaicuYrAvaFf6Y7Ls1mdThLoLC7yf3Wyw8`;
- upgrade authority: `2j7bQjCC899Fbf1Du1aNaobMmWYvXw84ChBw2cdeugt6`;
- deployment transaction: `4uMMqAuqJ4RxSMd7QVhMaypfrUB42WKJn5ovvFohXJfHRBGTfAT9H6deRZC2BjHsDbzES2t3ge9tQrTGKWzDwYtD`;
- deployment slot: `528124485`; and
- deployed data length: 366,152 bytes.

The program dumped from devnet and the local `anchor build --no-idl` output are
byte-for-byte identical. Both have SHA-256 digest
`4c5248eb806049c55938ffd0932634db4447d69ae9980cfa546ea392a99e9e78`.

`scripts/test-escrow-devnet.sh` passed against that deployment. The test creates
two independently signed wallet bids, pays the highest wallet bid to a devnet
treasury, returns the losing escrow through the permissionless refund path, and
also verifies a mixed card/wallet outcome where the wallet escrow is returned.
Production remained gated by `SOLANA_ESCROW_RELEASE_ENABLED=false` until the
low-value mainnet canary was complete and its receipts were reviewed. After
that review, `SOLANA_ESCROW_RELEASE_ENABLED` and `WALLET_ESCROW_ENABLED` were
enabled only for Production and the production deployment was rebuilt.

## Mainnet deployment verification

The reviewed binary was deployed to Solana mainnet on November 30, 2026:

- program: `zz6dE77gtt9mGu5XsUhF6k1MbWK4JHL2h56u6CaSAd1`;
- program-data account: `6sB8V7mMLiwaicuYrAvaFf6Y7Ls1mdThLoLC7yf3Wyw8`;
- upgrade authority: `D89aKdQY5uqxYG6cXCcJaifw5wCwD2BLNyvndqsQnBdR`;
- deployment transaction: `4ktAfDaAvnt4isW148tb9QcmB4v43NxWSEUH4dBH8YCirGSov1s5c4QNSntXsfNq1m3xL89AjVdypcQB8QErgx4K`;
- deployment slot: `475975533`; and
- deployed data length: 366,152 bytes.

The program dumped independently through Helius and PublicNode matches the
release build with SHA-256 digest
`4c5248eb806049c55938ffd0932634db4447d69ae9980cfa546ea392a99e9e78`.
The temporary deployment buffer was closed after verification and its rent was
returned. Vercel has the program address, a server-only mainnet RPC secret, and
the dedicated settlement authority secret. The settlement key was transferred
without displaying it, and temporary transfer material was removed.

The mainnet config PDA `49WU8vvJTPq35HrXG97btC9CdGypLt52LxD9KjD6TFdd`
was initialized and read back successfully in transaction
`5Zt6CLpjrA39TMWwxpYYshqDz5xEjGoUAtSm1b7Xcuc1Vhw6M8e57aeQRhERNNkiAYPejiiMepRic6Xessy5VnRj`.
It fixes the settlement authority to
`6o9De7zZx2nwA8mHouEhBbb4QGbNhPEFbk9nDwwwchX`, the mint to mainnet USDC, and
the treasury token account to `Acu4hgWMSp2LsQs4KWBC4apPQriWcutz6xSJAu1kttEk`.

## Low-value mainnet canary

The guarded `scripts/canary-escrow-mainnet.cjs` test passed against the deployed
mainnet program on November 30, 2026. It used a dedicated 0.01 USDC losing bid
and a dedicated 0.02 USDC winning bid in auction escrow
`BMZCP3tpoitU2ts4r16XBNTP5G8q3358h7vQ76yzuiuk`.

- low-bid deposit: `3RvBNZgCAoUDBP1esdyR7tzH59w84QQtybTGWNagHJ3VpzU9NUUTHL1BmQW1WbpGL91jP76bbdWwpxRKmwY6PGrv`;
- high-bid deposit: `4ex5gG5e3kmCCCDmArYonDYm26N5d5Eog7fHi4uoySMFC3Mpws6JyiDdDz58kwAqnWp9z4vMXnKwBBzRuFxmPh2Y`;
- finalization: `5XVZfBonvPcxk4qC2fFLMZEVhcQxNkLXFrExyUcCM2YCd6iYbQGa6CifWvyyKEuSmcEz6KE4MEEDFfz3ZDitGvwo`;
- losing-bid refund: `3YgTKqHaNjhxZizrmQ47hcecE1MaphbJ5Q7Yqe7KCKNy2Wj9UrmYLNjAFgTLyhXtDQEyAVLmzBRmKG1MDxaAyDS3`;
- winning-bid settlement: `2Egv4gaRVSpTgEkrTesPhQLBRDEa8iFJNwB7iCbXB7AAgpPsYhYn7MWoKX6cU9bxfYn6N5GZPZGCsVVrWeALtBEb`.

The test read back the following invariants before returning the refunded test
funds to the configured treasury:

- the loser received exactly 10,000 base units (0.01 USDC);
- the winner retained zero USDC from the funded canary amount;
- the treasury increased by exactly 20,000 base units (0.02 USDC);
- the auction selected the high wallet bid as its wallet-funded winner;
- the losing bid status was `refunded`; and
- the winning bid status was `settled`.

The canary used the same immutable mainnet identities and settlement authority
configured for production. Its bidder keypairs are excluded from Git and stored
with owner-only filesystem permissions.

## Mainnet key custody

The mainnet release uses separate program-upgrade and settlement authorities:

- program upgrade authority: `D89aKdQY5uqxYG6cXCcJaifw5wCwD2BLNyvndqsQnBdR`;
- settlement authority: `6o9De7zZx2nwA8mHouEhBbb4QGbNhPEFbk9nDwwwchX`; and
- program address: `zz6dE77gtt9mGu5XsUhF6k1MbWK4JHL2h56u6CaSAd1`.

The three corresponding keypair files were archived together in an encrypted,
owner-readable backup. A restore test confirmed that the archive contains
exactly those three keypair files. The temporary local password note was removed
after the operator confirmed that its recovery password was saved separately.
No secret-key material is committed to Git or recorded in this document.

## Intended invariant

For every wallet-funded auction bid, exactly one terminal result is permitted:

- the winning wallet bid transfers its full deposited USDC amount to the
  configured treasury token account; or
- a losing wallet bid returns its full deposited USDC amount to the token
  account owned by the original bidder.

No instruction may redirect a refund, refund a wallet-funded winner, pay more
than the deposited amount, reuse a settled escrow, or accept a different mint.

## Components in scope

- `programs/adbidcoin_escrow/src/lib.rs`
- `apps/web/lib/solana-payment.ts`
- `apps/web/lib/solana-escrow-server.ts`
- `apps/web/lib/settlements.ts`
- `apps/web/lib/auction.ts`
- `apps/web/app/api/bid/prepare/route.ts`
- `apps/web/app/api/bid/route.ts`
- `database/winner-only-auctions.sql`
- `scripts/test-escrow-local.sh`
- `scripts/test-escrow-devnet.sh`
- `scripts/canary-escrow-mainnet.cjs`
- `apps/web/tests/escrow-local-validator.cjs`
- `apps/web/tests/escrow-devnet.cjs`

The review must include the mixed card/wallet winner-selection boundary. Card
authorizations are off-chain and the configured Solana authority finalizes the
on-chain auction as wallet-winner, card-winner, or no-winner.

## Settlement and recovery design

The normal settlement worker finalizes an auction, sends a wallet winner to the
treasury, refunds every losing wallet escrow, and releases losing card holds.
It uses database and processor/on-chain idempotency checks before marking the
auction settled.

The `claim_refund` instruction provides a fallback that does not require the
configured settlement authority:

- after finalization, any signer may trigger a losing refund;
- a wallet-funded winner can never use the refund instruction;
- if finalization never occurs, the first refund claim two hours after the
  on-chain close time atomically aborts the auction with no wallet winner, and
  any signer may then trigger the remaining refunds;
- the destination token account must be owned by the original bidder and use
  the configured mint; and
- rent from the closed escrow vault is returned to the original bidder.

The web settlement worker reconciles a fallback refund from the bid account's
terminal on-chain status before selecting or capturing a winner.

## Required adversarial review

At minimum, attempt:

- config initialization/front-running and authority substitution;
- fake mints, token accounts, auctions, bid PDAs, nonces, and destinations;
- deposits at or after close and finalization before close;
- incorrect highest-wallet-winner selection and mixed card/wallet ordering;
- winner refund, double settlement, double refund, and replayed receipts;
- emergency refund immediately before/after the timeout;
- settlement worker crashes between chain transactions and database updates;
- missing bidder associated token accounts and hostile third-party callers;
- integer overflow, precision mismatch, and USDC decimal assumptions;
- compromised authority and upgrade-authority blast radius; and
- RPC reorg, delayed confirmation, dropped transaction, and retry behavior.

## Existing automated evidence

Run:

```bash
anchor build --no-idl
anchor run test
cd apps/web && npm run build
```

The local-validator suite covers wallet-winner treasury payment, automatic
loser refunds, permissionless losing refunds, rejection of winner refunds,
card-winner wallet refunds, invalid destination and invalid winner rejection,
duplicate settlement rejection, and premature emergency-refund rejection.

## Required release evidence

- audit report and resolved findings;
- devnet program address and transaction set for every release-check scenario;
- reproducible build hash matched to the deployed program;
- recorded program and upgrade authorities;
- production RPC and monitoring/alerting configuration;
- low-value mainnet canary receipts proving one winner payment and all losing
  refunds; and
- confirmation that `SOLANA_ESCROW_RELEASE_ENABLED` remained `false` until the
  mainnet canary evidence was reviewed.
