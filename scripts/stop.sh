#!/usr/bin/env bash
# Stops the Gloss server started by scripts/start.sh.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pid_file="$root/data/server.pid"
if [ ! -f "$pid_file" ]; then
  echo "Gloss is not running."
  exit 0
fi
pid="$(tr -d '[:space:]' <"$pid_file")"
case "$pid" in
  '' | *[!0-9]*) rm -f "$pid_file"; echo "Gloss is not running."; exit 0 ;;
esac

if command_line="$(ps -p "$pid" -o command= 2>/dev/null)"; then
  case "$command_line" in
    *node*"$root/server/index.mjs"*)
      kill "$pid"
      for _ in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.1
      done
      echo "Gloss stopped."
      ;;
    *)
      echo "The PID belongs to another process. It was not stopped." >&2
      exit 1
      ;;
  esac
fi
rm -f "$pid_file"
