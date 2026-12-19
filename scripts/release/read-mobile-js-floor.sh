#!/usr/bin/env bash
set -euo pipefail

# Reads MOBILE_MIN_SUPPORTED_JS_API_VERSION from a file or stdin ("-").
# Fails loudly if missing or malformed so release workflows never silently skip floor checks.
source_path="${1:-packages/api-contract/src/mobileFloor.ts}"
if [ "$source_path" = "-" ]; then
  floor="$(sed -nE 's/^export const MOBILE_MIN_SUPPORTED_JS_API_VERSION = ([1-9][0-9]*);$/\1/p' | head -n 1)"
else
  floor="$(sed -nE 's/^export const MOBILE_MIN_SUPPORTED_JS_API_VERSION = ([1-9][0-9]*);$/\1/p' "$source_path" | head -n 1)"
fi
if ! [[ "$floor" =~ ^[1-9][0-9]*$ ]]; then
  echo "Failed to parse MOBILE_MIN_SUPPORTED_JS_API_VERSION from ${source_path}" >&2
  exit 1
fi
printf '%s\n' "$floor"
