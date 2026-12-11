#!/usr/bin/env bash
set -euo pipefail

export APP_STORE_CONNECT_KEY_ID="${APP_STORE_CONNECT_KEY_ID:-${APP_STORE_CONNECT_KEY_IDENTIFIER:-}}"
for name in APP_STORE_CONNECT_ISSUER_ID APP_STORE_CONNECT_KEY_ID APP_STORE_CONNECT_PRIVATE_KEY; do
  if [ -z "${!name:-}" ]; then
    echo "ERROR: Set $name in Codemagic's app_store_credentials environment group."
    exit 1
  fi
done

shopt -s nullglob
ipas=(build/ios/ipa/*.ipa)
if [ "${#ipas[@]}" -ne 1 ]; then
  echo "ERROR: Expected exactly one IPA in build/ios/ipa; found ${#ipas[@]}."
  exit 1
fi

# Codemagic's preinstalled tools may use a different Python than python3.
APP_STORE_CONNECT_BIN=$(command -v app-store-connect || true)
if [ -z "$APP_STORE_CONNECT_BIN" ]; then
  echo "--- Installing Codemagic upload tools ---"
  python3 -m pip install --upgrade codemagic-cli-tools
  hash -r
  APP_STORE_CONNECT_BIN=$(command -v app-store-connect || true)
  if [ -z "$APP_STORE_CONNECT_BIN" ]; then
    APP_STORE_CONNECT_BIN=$(python3 -c 'import os, sysconfig; print(os.path.join(sysconfig.get_path("scripts"), "app-store-connect"))')
  fi
fi
if [ ! -x "$APP_STORE_CONNECT_BIN" ]; then
  echo "ERROR: app-store-connect is unavailable after installing codemagic-cli-tools."
  exit 1
fi

# Accept both multiline secrets and keys stored with literal backslash-n escapes.
export APP_STORE_CONNECT_PRIVATE_KEY="${APP_STORE_CONNECT_PRIVATE_KEY//\\n/$'\n'}"
echo "--- Submitting to App Store Connect ---"
"$APP_STORE_CONNECT_BIN" publish \
  --issuer-id "$APP_STORE_CONNECT_ISSUER_ID" \
  --key-id "$APP_STORE_CONNECT_KEY_ID" \
  --private-key @env:APP_STORE_CONNECT_PRIVATE_KEY \
  --path "${ipas[0]}" \
  --testflight \
  --expire-build-submitted-for-review
