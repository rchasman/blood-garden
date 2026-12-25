#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
blood build --lto full -o blood-garden
cd wasm
PATH="/opt/homebrew/opt/lld/bin:$PATH" blood build blood_client --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ../web/blood_client.wasm
