#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
blood build --lto full -o blood-garden
export PATH="/opt/homebrew/opt/lld/bin:$PATH"
for package in wasm/blood_client engine-wasm/blood_engine; do
    name=${package#*/}
    (cd "${package%/*}" && blood build "$name" --target wasm32-unknown-unknown --emit cdylib --opt 3 -o "../web/$name.wasm")
done
