#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
authority="${DEVNET_AUTHORITY_KEYPAIR:-$repo_root/target/deploy/devnet-authority.json}"
program_keypair="${ESCROW_PROGRAM_KEYPAIR:-$repo_root/target/deploy/adbidcoin_escrow-keypair.json}"

for command_name in solana node; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

program_id="$(solana address --keypair "$program_keypair")"

for required_file in "$authority" "$program_keypair" "$repo_root/target/idl/adbidcoin_escrow.json"; do
  if [[ ! -f "$required_file" ]]; then
    echo "Missing required devnet test input: $required_file" >&2
    exit 1
  fi
done

if ! solana program show --url devnet --keypair "$authority" "$program_id" >/dev/null 2>&1; then
  echo "Escrow program $program_id is not deployed on devnet." >&2
  exit 1
fi

export ANCHOR_PROVIDER_URL="https://api.devnet.solana.com"
export ANCHOR_WALLET="$authority"
export ESCROW_PROGRAM_ID="$program_id"

cd "$repo_root/apps/web"
node --test tests/escrow-devnet.cjs
