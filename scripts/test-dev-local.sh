#!/usr/bin/env bash
# Offline checks for scripts/dev-local.sh pid handling. Runs the script's
# functions against a temporary copy with fake `sleep` services on unused high
# ports, so it never touches the real stack or ports 8000/8001/5173.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/dev-local.sh"
TMP="$(mktemp -d)"
STRAY=()
cleanup() {
  for pid in "${STRAY[@]}"; do kill -TERM "$pid" -- "-$pid" 2>/dev/null || true; done
  rm -rf "$TMP"
}
trap cleanup EXIT

mkdir -p "$TMP/scripts"
cp "$SRC" "$TMP/scripts/dev-local.sh"
# shellcheck disable=SC1091
source "$TMP/scripts/dev-local.sh"
mkdir -p "$RUN_DIR"
PORTS=([dynamodb]=18001 [api]=18000 [frontend]=15173)

fail() { echo "FAIL: $*" >&2; exit 1; }
alive() { kill -0 "$1" 2>/dev/null; }

# 1. A stale pid file pointing at an unrelated live group leader is rejected and not signalled.
setsid sleep 300 </dev/null >/dev/null 2>&1 &
unrelated=$!
STRAY+=("$unrelated")
echo "$unrelated 1" >"$(pid_file api)"                # wrong start time
! is_up api || fail "wrong start time accepted"
echo "$unrelated" >"$(pid_file api)"                  # old format, no start time
! is_up api || fail "pid without start time accepted"
stop_services >/dev/null
alive "$unrelated" || fail "down signalled an unrelated process"
[[ ! -f "$(pid_file api)" ]] || fail "stale pid file not removed"

# 2. A genuine record is accepted and stopped by name.
start api "$TMP" sleep 300
is_up api || fail "started service not up"
api_pid="$(service_pid api)"
stop_services api >/dev/null
! alive "$api_pid" || fail "service not stopped"

# 3. A reused service survives rollback of a later failed start; one started here does not.
start dynamodb "$TMP" sleep 300
db_pid="$(service_pid dynamodb)"
STARTED=()                                            # a new `up` invocation
start dynamodb "$TMP" sleep 300 >/dev/null            # reused
python3 -m http.server 18000 --bind 127.0.0.1 >/dev/null 2>&1 &
blocker=$!
STRAY+=("$blocker")
sleep 1
! start api "$TMP" sleep 300 2>/dev/null || fail "start succeeded on a busy port"
start frontend "$TMP" sleep 300
fe_pid="$(service_pid frontend)"
rollback >/dev/null
alive "$db_pid" || fail "rollback stopped a reused service"
! alive "$fe_pid" || fail "rollback left a service started by this run"
stop_services >/dev/null
! alive "$db_pid" || fail "down left a service running"
kill "$blocker" 2>/dev/null || true

echo "dev-local.sh pid handling: ok"
