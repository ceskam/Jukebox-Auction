#!/usr/bin/env bash

set -euo pipefail

if [[ "${MAINNET_DEPLOY_CONFIRMED:-}" != "deploy-audited-escrow" ]]; then
  echo "Refusing mainnet deployment. Set MAINNET_DEPLOY_CONFIRMED=deploy-audited-escrow after final approval." >&2
  exit 1
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
upgrade_authority="${MAINNET_UPGRADE_AUTHORITY_KEYPAIR:-$repo_root/target/deploy/mainnet-upgrade-authority.json}"
program_keypair="${ESCROW_PROGRAM_KEYPAIR:-$repo_root/target/deploy/adbidcoin_escrow-keypair.json}"
buffer_keypair="${MAINNET_BUFFER_KEYPAIR:-$repo_root/target/deploy/mainnet-buffer.json}"
program_binary="$repo_root/target/deploy/adbidcoin_escrow.so"
expected_sha256="4c5248eb806049c55938ffd0932634db4447d69ae9980cfa546ea392a99e9e78"

for command_name in anchor solana solana-keygen shasum awk; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

for required_file in "$upgrade_authority" "$program_keypair"; do
  if [[ ! -f "$required_file" ]]; then
    echo "Missing required keypair: $required_file" >&2
    exit 1
  fi
done

if [[ ! -f "$buffer_keypair" ]]; then
  solana-keygen new --no-bip39-passphrase --silent --outfile "$buffer_keypair" >/dev/null
  chmod 600 "$buffer_keypair"
fi

program_id="$(solana address --keypair "$program_keypair")"
if ! grep -q "$program_id" "$repo_root/Anchor.toml" || \
   ! grep -q "$program_id" "$repo_root/programs/adbidcoin_escrow/src/lib.rs"; then
  echo "Program ID declarations do not match $program_id." >&2
  exit 1
fi

if solana program show --url mainnet-beta --keypair "$upgrade_authority" "$program_id" >/dev/null 2>&1; then
  echo "Program $program_id is already deployed on mainnet. Refusing an implicit upgrade." >&2
  exit 1
fi

cd "$repo_root"
anchor build --no-idl
actual_sha256="$(shasum -a 256 "$program_binary" | awk '{print $1}')"
if [[ "$actual_sha256" != "$expected_sha256" ]]; then
  echo "Audited binary mismatch: expected $expected_sha256, got $actual_sha256." >&2
  exit 1
fi

balance="$(solana balance --url mainnet-beta --keypair "$upgrade_authority" | awk '{print $1}')"
if ! awk -v balance="$balance" 'BEGIN { exit !(balance >= 1.10) }'; then
  echo "Mainnet upgrade authority needs at least 1.10 SOL; current balance is $balance SOL." >&2
  exit 1
fi

echo "Mainnet upgrade authority: $(solana address --keypair "$upgrade_authority") ($balance SOL)"
echo "Escrow program: $program_id"
echo "Audited SHA-256: $actual_sha256"
solana program deploy \
  --url mainnet-beta \
  --use-rpc \
  --keypair "$upgrade_authority" \
  --fee-payer "$upgrade_authority" \
  --upgrade-authority "$upgrade_authority" \
  --buffer "$buffer_keypair" \
  --program-id "$program_keypair" \
  "$program_binary"

solana program show --url mainnet-beta --keypair "$upgrade_authority" "$program_id"
deployed_binary="$(mktemp "${TMPDIR:-/tmp}/adbidcoin-mainnet-program.XXXXXX.so")"
trap 'rm -f "$deployed_binary"' EXIT
solana program dump --url mainnet-beta "$program_id" "$deployed_binary"
deployed_sha256="$(shasum -a 256 "$deployed_binary" | awk '{print $1}')"
if [[ "$deployed_sha256" != "$expected_sha256" ]]; then
  echo "Mainnet bytecode mismatch: expected $expected_sha256, got $deployed_sha256." >&2
  exit 1
fi
echo "Mainnet bytecode verified: $deployed_sha256"
