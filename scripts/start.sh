#!/usr/bin/env bash
# Starts the Gloss web app on macOS or Linux: installs dependencies on first
# run, builds, starts the local server in the background and opens the browser.
# Usage: scripts/start.sh [--no-browser]
set -euo pipefail

open_browser=1
for arg in "$@"; do
  case "$arg" in
    --no-browser) open_browser=0 ;;
    *) echo "Unknown option: $arg (use --no-browser)" >&2; exit 2 ;;
  esac
done

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

port=3210
if [ -f .env ]; then
  match="$(grep -E '^PORT=[0-9]+[[:space:]]*$' .env | head -n 1 || true)"
  if [ -n "$match" ]; then port="$(printf '%s' "${match#PORT=}" | tr -d '[:space:]')"; fi
fi
url="http://127.0.0.1:$port"

if ! command -v node >/dev/null 2>&1; then
  echo "Install Node.js 22 or newer, then run scripts/start.sh again." >&2
  exit 1
fi
major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$major" -lt 22 ]; then
  echo "Install Node.js 22 or newer, then run scripts/start.sh again (found $(node --version))." >&2
  exit 1
fi

healthy() {
  node -e '
    fetch(process.argv[1] + "/api/health", { signal: AbortSignal.timeout(Number(process.argv[2])) })
      .then((r) => r.json())
      .then((j) => process.exit(j.app === "gloss-local" ? 0 : 1), () => process.exit(1));
  ' "$url" "$1"
}

ready() {
  if [ "$open_browser" -eq 1 ]; then
    if command -v open >/dev/null 2>&1 && [ "$(uname)" = "Darwin" ]; then open "$url"
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 || true
    fi
  fi
  echo "Gloss is ready: $url"
  exit 0
}

if healthy 2000; then ready; fi

if [ ! -d node_modules ]; then
  npm ci --no-audit --no-fund || { echo "Dependency installation failed." >&2; exit 1; }
fi
npm run build || { echo "Build failed. See the output above." >&2; exit 1; }

mkdir -p data
nohup node "$root/server/index.mjs" >"data/server.log" 2>"data/server-error.log" </dev/null &
pid=$!
echo "$pid" >data/server.pid

for _ in $(seq 1 30); do
  sleep 0.3
  if healthy 1000; then ready; fi
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
done
echo "Gloss did not start. See data/server-error.log. Another app may be using port $port." >&2
exit 1
