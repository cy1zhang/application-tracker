#!/usr/bin/env bash
# Local stack without Docker: moto DynamoDB (8001), API (8000), Vite (5173).
# Uses the fake values in .env.example. Usage: scripts/dev-local.sh up [--seed]|down|status
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="$ROOT/.local/dev"
SERVICES=(dynamodb api frontend)
declare -A PORTS=([dynamodb]=8001 [api]=8000 [frontend]=5173)

pid_file() { echo "$RUN_DIR/$1.pid"; }
log_file() { echo "$RUN_DIR/$1.log"; }

STARTED=() # services launched by this invocation; failure cleanup is limited to these

# Fields of /proc/<pid>/stat after "pid (comm) ": index 0 is field 3 (state),
# so field 5 (pgrp) is index 2 and field 22 (starttime, in clock ticks since
# boot) is index 19. Prints "pgrp starttime"; fails if the process is gone.
proc_identity() {
  local stat fields
  stat="$(<"/proc/$1/stat")" 2>/dev/null || return 1
  read -ra fields <<<"${stat##*) }"
  echo "${fields[2]} ${fields[19]}"
}

# The pid file holds "<pid> <starttime>". A service is up only if that pid is
# alive, started at the recorded time (so a pid reused after a crash or reboot
# is not ours), and still leads its own process group (we start each with setsid).
is_up() {
  local pid recorded identity
  [[ -f "$(pid_file "$1")" ]] || return 1
  read -r pid recorded <"$(pid_file "$1")" || true
  [[ "$pid" =~ ^[0-9]+$ && "$recorded" =~ ^[0-9]+$ ]] || return 1
  identity="$(proc_identity "$pid")" || return 1
  [[ "$identity" == "$pid $recorded" ]]
}

service_pid() { local pid; read -r pid _ <"$(pid_file "$1")"; echo "$pid"; }

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

wait_for() { # name url
  local i
  for ((i = 0; i < 120; i++)); do
    if ! is_up "$1"; then
      echo "$1 exited early; see $(log_file "$1")" >&2
      return 1
    fi
    if curl -fsS -o /dev/null "$2" 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "$1 did not become ready; see $(log_file "$1")" >&2
  return 1
}

start() { # name dir command...
  local name="$1" dir="$2" pid
  shift 2
  if is_up "$name"; then
    echo "$name already running (pid $(service_pid "$name"))"
    return 0
  fi
  if port_busy "${PORTS[$name]}"; then
    echo "port ${PORTS[$name]} is already in use by another process; not starting $name" >&2
    return 1
  fi
  # setsid makes the service its own process-group leader; `down` signals that group.
  (
    cd "$dir"
    setsid "$@" >"$(log_file "$name")" 2>&1 </dev/null &
    pid=$!
    echo "$pid $(proc_identity "$pid" | cut -d' ' -f2)" >"$(pid_file "$name")"
  )
  STARTED+=("$name")
}

# Stop services in reverse start order; with arguments, only those named.
stop_services() {
  local name pid i n
  for ((n = ${#SERVICES[@]} - 1; n >= 0; n--)); do
    name="${SERVICES[n]}"
    if (($# > 0)) && [[ " $* " != *" $name "* ]]; then continue; fi
    if is_up "$name"; then
      pid="$(service_pid "$name")"
      kill -TERM -- "-$pid" 2>/dev/null || true
      for ((i = 0; i < 40; i++)); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.25
      done
      kill -KILL -- "-$pid" 2>/dev/null || true
      echo "stopped $name"
    fi
    # Also clears a stale pid file whose process is gone or was replaced.
    rm -f "$(pid_file "$name")"
  done
}

# Failure cleanup: never touch a service this invocation merely reused.
rollback() {
  if ((${#STARTED[@]} > 0)); then stop_services "${STARTED[@]}"; fi
}

cmd_up() {
  local seed=0
  case "${1:-}" in
    "") ;;
    --seed) seed=1 ;;
    *) echo "usage: ${0##*/} up [--seed]" >&2; return 2 ;;
  esac
  mkdir -p "$RUN_DIR"
  # If a step fails, stop what this run started (not services it reused).
  trap 'echo "up failed; stopping services started by this run" >&2; rollback' ERR

  start dynamodb "$ROOT" uvx --from "moto[server]" moto_server -H 127.0.0.1 -p 8001
  wait_for dynamodb http://127.0.0.1:8001/moto-api/

  (cd "$ROOT/backend" && uv run --env-file ../.env.example python -m scripts.create_local_tables)
  if ((seed)); then
    (cd "$ROOT/backend" && uv run --env-file ../.env.example python -m scripts.seed_synthetic)
  fi

  start api "$ROOT/backend" uv run --env-file ../.env.example uvicorn app.main:app --port 8000
  wait_for api http://127.0.0.1:8000/health

  start frontend "$ROOT/frontend" bash -c \
    'source "${NVM_DIR:-$HOME/.nvm}/nvm.sh" && cd .. && nvm use >/dev/null && cd frontend && exec npm run dev -- --host 127.0.0.1 --strictPort'
  wait_for frontend http://127.0.0.1:5173/
  trap - ERR

  echo "Frontend: http://127.0.0.1:5173"
  echo "API:      http://127.0.0.1:8000 (health: /health)"
  echo "DynamoDB: http://127.0.0.1:8001 (moto, in memory; data is lost on down)"
  echo "Logs:     $RUN_DIR"
}

cmd_status() {
  local name
  for name in "${SERVICES[@]}"; do
    if is_up "$name"; then
      echo "$name: up (pid $(service_pid "$name"), port ${PORTS[$name]})"
    else
      echo "$name: down"
    fi
  done
}

main() {
  case "${1:-}" in
    up) shift; cmd_up "$@" ;;
    down) stop_services ;;
    status) cmd_status ;;
    *) echo "usage: ${0##*/} up [--seed]|down|status" >&2; exit 2 ;;
  esac
}

# Allow tests to source the functions without running a command.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
