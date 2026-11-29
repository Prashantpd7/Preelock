#!/usr/bin/env bash
# Audit the single-application-identity invariant on a real Mac.
#
#   bash scripts/verify-macos-single-identity.sh                 # passive, safe
#   bash scripts/verify-macos-single-identity.sh --spawn         # active test
#   bash scripts/verify-macos-single-identity.sh /path/Preelock.app --spawn
#
# WHY THIS EXISTS
#
# LaunchServices identifies an application by bundle id, not by process. For a
# while this repo shipped one bundle with several process modes, and the
# headless modes created their own application identity by initialising
# AppKit. The result was the bug users reported:
#
#   * two or three "Preelock" icons in the Dock, one of them frozen;
#   * the frozen one answered neither a click nor right-click -> Quit, so only
#     Force Quit removed it;
#   * after a Force Quit of the GUI, `open -a Preelock.app` failed with
#     -600 (procNotFound) PERMANENTLY, because LaunchServices still held the
#     headless process's record as the bundle's running instance;
#   * macOS Automation (Apple Events) decisions became ambiguous because two
#     identities shared one bundle id, so the blocked-tab sweep was denied and
#     Preelock nagged about System Settings -> Privacy & Security -> Automation.
#
# The invariant: exactly ONE process may own the com.preelock.desktop
# application identity -- the GUI. Every headless process (bare executable with
# no window, i.e. one carrying --background or --attention) must own none.
#
# MODES
#   passive (default)  Reads the live LaunchServices state and the process
#                      table. Touches nothing, so it is safe to run while the
#                      user works and safe to ask a user to run for a report.
#   --spawn            Additionally starts a throwaway headless engine against
#                      an isolated PREELOCK_DATA_DIR and proves it registers no
#                      identity. Refuses to run with a live session, because
#                      `--background` performs startup network-state cleanup.
set -euo pipefail

SPAWN=0
APP="/Applications/Preelock.app"
for arg in "$@"; do
  case "$arg" in
    --spawn) SPAWN=1 ;;
    *) APP="$arg" ;;
  esac
done

BUNDLE_ID="com.preelock.desktop"
EXE="$APP/Contents/MacOS/preelock"
fail=0

if [ ! -x "$EXE" ]; then
  echo "SKIP: no executable at $EXE"
  echo "      build the bundle first: npm run desktop:build -- --bundles app"
  exit 0
fi

# One line per LaunchServices application identity for this bundle id whose
# process is alive right now. Parsed by record, because `lsappinfo list` puts
# the pid a variable number of lines after the bundleID.
identities() {
  lsappinfo list 2>/dev/null | awk -v bid="$BUNDLE_ID" '
    /^[0-9]+\) / {
      if (found == bid && pid != "") print pid
      found = ""; pid = ""; next
    }
    /^ *bundleID=/ {
      if (match($0, /"[^"]*"/)) found = substr($0, RSTART + 1, RLENGTH - 2)
      next
    }
    /^ *pid = [0-9]+/ {
      if (pid == "") { s = $0; sub(/^ *pid = /, "", s); sub(/[^0-9].*$/, "", s); pid = s }
      next
    }
    END { if (found == bid && pid != "") print pid }
  ' | while read -r pid; do
      ps -p "$pid" -o command= 2>/dev/null | grep -qi preelock && echo "$pid"
    done
}

# The GUI is the bare executable with no mode argument; it is the one process
# allowed to own the bundle identity.
gui_pids() {
  ps -axo pid=,args= | awk -v exe="$EXE" '$2 == exe && $3 == "" { print $1 }'
}

headless_pids() {
  ps -axo pid=,args= | awk -v exe="$EXE" '$2 == exe && $3 != "" { print $1 }'
}

echo "== Preelock macOS single-identity audit =="
echo "bundle: $APP"
echo

gui="$(gui_pids | tr '\n' ' ')"
headless="$(headless_pids | tr '\n' ' ')"
ids="$(identities | tr '\n' ' ')"
n_gui="$(printf '%s\n' ${gui:-} | grep -c . || true)"
n_ids="$(printf '%s\n' ${ids:-} | grep -c . || true)"

echo "GUI processes        : ${n_gui:-0}  (${gui:-none})"
echo "headless processes   : $(printf '%s\n' ${headless:-} | grep -c . || true)  (${headless:-none})"
echo "LS identities        : ${n_ids:-0}  (${ids:-none})"

if [ "$n_ids" -eq 0 ] && [ "$n_gui" -eq 0 ]; then
  echo "PASS: nothing is running; no identities to compare."
elif [ "$n_ids" -gt "$n_gui" ]; then
  echo "FAIL: $n_ids identities for $n_gui GUI process(es). A headless process"
  echo "      owns an application identity -- this is the duplicate/frozen Dock"
  echo "      icon defect. Expect 'open -a' to fail with -600 after a Force Quit."
  fail=1
elif [ "$n_ids" -eq "$n_gui" ]; then
  echo "PASS: one identity per GUI process; headless modes own none."
else
  echo "FAIL: $n_ids identities for $n_gui GUI process(es): the GUI lost its"
  echo "      identity, so nothing can activate or reopen the app."
  fail=1
fi

# The retired --tray mode must not come back: a second menu-bar process needs
# an NSApplication, and an NSApplication is a second identity.
if strings -a "$EXE" 2>/dev/null | grep -qx -- "--tray"; then
  echo "FAIL: the binary still recognises a --tray process mode"
  fail=1
else
  echo "PASS: no --tray process mode in the binary"
fi

# The engine must not ask LaunchServices for a new instance.
if grep -n '"-n"' src-tauri/src/background.rs >/dev/null 2>&1; then
  echo "FAIL: background.rs passes -n to /usr/bin/open (forces a second instance)"
  fail=1
else
  echo "PASS: the supervisor never forces a new LaunchServices instance"
fi

if [ "$SPAWN" -eq 1 ]; then
  echo
  echo "-- active check: does a throwaway --background register an identity? --"
  if [ -n "${gui:-}" ] && "$EXE" --status 2>/dev/null | grep -qv "Live session: none"; then
    if "$EXE" --status 2>/dev/null | grep -q "Live session: none"; then
      :
    else
      echo "SKIP: a session is live; --background performs startup network cleanup."
      echo "      End the session first, or run without --spawn."
      SPAWN=0
    fi
  fi
fi

if [ "$SPAWN" -eq 1 ]; then
  TMPD="$(mktemp -d)"
  cleanup() {
    [ -n "${BG:-}" ] && kill -9 "$BG" 2>/dev/null || true
    [ -n "${TMPD:-}" ] && rm -rf "$TMPD" || true
  }
  trap cleanup EXIT
  before="$(identities | grep -c . || true)"
  PREELOCK_DATA_DIR="$TMPD" "$EXE" --background >/dev/null 2>&1 &
  BG=$!
  sleep 3
  after="$(identities | grep -c . || true)"
  if ! ps -p "$BG" >/dev/null 2>&1; then
    echo "FAIL: --background exited immediately"
    fail=1
  elif lsappinfo list 2>/dev/null | grep -q "pid = $BG "; then
    echo "FAIL: --background (pid $BG) registered a LaunchServices identity"
    fail=1
  elif [ "${after:-0}" -gt "${before:-0}" ]; then
    echo "FAIL: --background added an identity ($before -> $after)"
    fail=1
  else
    echo "PASS: --background runs headless with no LaunchServices identity"
  fi
  kill -9 "$BG" 2>/dev/null || true
  wait "$BG" 2>/dev/null || true
  BG=""
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "OK: single-application-identity invariant holds."
else
  echo "PROBLEM: see the FAIL lines above. Collect full state with:"
  echo "  bash scripts/collect-macos-diagnostics.sh"
fi
exit "$fail"
