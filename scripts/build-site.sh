#!/usr/bin/env bash
# Build the static, browser-only version of the workbench into _site/.
# The engine and the exact solver are compiled to WebAssembly; no server needed.
#   pip install ziglang     (once)
#   scripts/build-site.sh
#   python3 -m http.server -d _site 8080   → http://127.0.0.1:8080
set -euo pipefail
cd "$(dirname "$0")/.."

# ZIGCXX overrides the WebAssembly compiler (default: python3 -m ziglang c++)
if [ -n "${ZIGCXX:-}" ]; then make -C engine wasm ZIGCXX="$ZIGCXX"; else make -C engine wasm; fi

rm -rf _site
mkdir -p _site/static
cp web/index.html _site/
cp web/*.js web/*.css web/*.wasm _site/static/
touch _site/.nojekyll
echo "Site built in _site/"
