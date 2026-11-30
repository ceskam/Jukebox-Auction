#!/usr/bin/env bash

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
authority="${DEVNET_AUTHORITY_KEYPAIR:-$repo_root/target/deploy/devnet-authority.json}"
program_keypair="${ESCROW_PROGRAM_KEYPAIR:-$repo_root/target/deploy/adbidcoin_escrow-keypair.json}"
program_binary="$repo_root/target/deploy/adbidcoin_escrow.so"

for command_name in anchor solana; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: $command_name" >&2
    exit 1
  fi
done

for required_file in "$authority" "$program_keypair"; do
  if [[ ! -f "$required_file" ]]; then
    echo "Missing required keypair: $required_file" >&2
    exit 1
  fi
done

program_id="$(solana address --keypair "$program_keypair")"
if ! grep -q "$program_id" "$repo_root/Anchor.toml" || \
   ! grep -q "$program_id" "$repo_root/programs/adbidcoin_escrow/src/lib.rs"; then
  echo "Program ID declarations do not match $program_id. Run 'anchor keys sync'." >&2
  exit 1
fi

cd "$repo_root"
anchor build --no-idl
balance="$(solana balance --url devnet --keypair "$authority")"
echo "Devnet deploy authority: $(solana address --keypair "$authority") ($balance)"
echo "Escrow program: $program_id"
solana program deploy \
  --url devnet \
  --keypair "$authority" \
  --fee-payer "$authority" \
  --upgrade-authority "$authority" \
  --program-id "$program_keypair" \
  "$program_binary"
solana program show --url devnet --keypair "$authority" "$program_id"
