#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
test_root="$(mktemp -d "${TMPDIR:-/tmp}/adbidcoin-escrow-test.XXXXXX")"
validator_pid=""

cleanup() {
  if [[ -n "$validator_pid" ]]; then
    kill "$validator_pid" 2>/dev/null || true
    wait "$validator_pid" 2>/dev/null || true
  fi
  if [[ "${KEEP_ESCROW_TEST_LEDGER:-0}" != "1" ]]; then
    rm -rf "$test_root"
  else
    echo "Preserved test ledger at $test_root"
  fi
}
trap cleanup EXIT

for command_name in curl node shasum solana solana-keygen solana-test-validator; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

escrow_program="$repo_root/target/deploy/adbidcoin_escrow.so"
escrow_keypair="$repo_root/target/deploy/adbidcoin_escrow-keypair.json"
if [[ ! -f "$escrow_program" ]]; then
  echo "Build the escrow program with 'anchor build' before running this test." >&2
  exit 1
fi
if [[ ! -f "$escrow_keypair" ]]; then
  echo "Missing escrow program keypair at $escrow_keypair." >&2
  exit 1
fi
escrow_program_id="$(cd "$repo_root/apps/web" && node -e '
  const fs = require("fs");
  const { Keypair } = require("@solana/web3.js");
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(process.argv[1], "utf8")));
  process.stdout.write(Keypair.fromSecretKey(secret).publicKey.toBase58());
' "$escrow_keypair")"

token_program="$test_root/spl_token.so"
associated_token_program="$test_root/spl_associated_token_account.so"

curl --fail --location --silent --show-error \
  "https://github.com/solana-program/token/releases/download/program%40v3.5.0/spl_token.so" \
  --output "$token_program"
curl --fail --location --silent --show-error \
  "https://github.com/solana-program/associated-token-account/releases/download/program%40v1.1.2/spl_associated_token_account.so" \
  --output "$associated_token_program"

printf '%s  %s\n' \
  "18264f491c7e0ad056dd36f42f8de6d1fedf9f044d1f521e714b4dc6b61594b6" \
  "$token_program" | shasum -a 256 --check
printf '%s  %s\n' \
  "9ba8d4dfec9ca6ba8480f7f4edcc1a90184271db44e238ea0f09bba47ad2d8a9" \
  "$associated_token_program" | shasum -a 256 --check

wallet="$test_root/test-wallet.json"
solana-keygen new --no-bip39-passphrase --silent --outfile "$wallet"

COPYFILE_DISABLE=1 solana-test-validator \
  --reset \
  --ledger "$test_root/ledger" \
  --bpf-program "$escrow_program_id" "$escrow_program" \
  --bpf-program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA "$token_program" \
  --bpf-program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL "$associated_token_program" \
  --quiet >"$test_root/validator.log" 2>&1 &
validator_pid=$!

validator_ready=0
for _ in {1..60}; do
  if solana cluster-version --url http://127.0.0.1:8899 >/dev/null 2>&1; then
    validator_ready=1
    break
  fi
  sleep 1
done
if [[ "$validator_ready" != "1" ]]; then
  echo "Local validator did not become ready." >&2
  tail -100 "$test_root/validator.log" >&2
  exit 1
fi

solana airdrop 100 "$wallet" --url http://127.0.0.1:8899 >/dev/null

export ANCHOR_PROVIDER_URL=http://127.0.0.1:8899
export ANCHOR_WALLET="$wallet"
export ESCROW_PROGRAM_ID="$escrow_program_id"
cd "$repo_root/apps/web"
node --test tests/escrow-local-validator.cjs
