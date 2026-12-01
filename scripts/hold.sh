#!/bin/sh
# Holds the Mac awake for as long as this script lives.
#   hold.sh hold <lid 0|1> <screen 0|1> <claude pid>
#   hold.sh sweep      (undo a lid hold a crashed session left behind)
# Lid-closed mode turns the system "disablesleep" switch on, and always turns
# it back off when the last holder ends.

HOLDS="$HOME/.claude/stay-awake/lid-holds"
PMSET=/usr/bin/pmset

# Removes hold files whose process is gone. Prints how many it removed.
sweep_stale() {
  removed=0
  for f in "$HOLDS"/*; do
    [ -e "$f" ] || continue
    pid=${f##*/}
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$f"
      removed=$((removed + 1))
    fi
  done
  echo "$removed"
}

holds_left() {
  ls -A "$HOLDS" 2>/dev/null | wc -l | tr -d ' '
}

if [ "$1" = "sweep" ]; then
  [ -d "$HOLDS" ] || exit 0
  removed=$(sweep_stale)
  if [ "$removed" -gt 0 ] && [ "$(holds_left)" = "0" ]; then
    /usr/bin/sudo -n "$PMSET" -a disablesleep 0 >/dev/null 2>&1
  fi
  exit 0
fi

LID=$2
SCREEN=$3
CLAUDE_PID=$4
CAF=""

cleanup() {
  trap - EXIT TERM INT HUP PIPE
  [ -n "$CAF" ] && kill "$CAF" 2>/dev/null
  if [ "$LID" = "1" ]; then
    rm -f "$HOLDS/$$"
    sweep_stale >/dev/null
    if [ "$(holds_left)" = "0" ]; then
      /usr/bin/sudo -n "$PMSET" -a disablesleep 0 >/dev/null 2>&1
    fi
  fi
  exit 0
}
trap cleanup EXIT TERM INT HUP PIPE

if [ "$LID" = "1" ]; then
  mkdir -p "$HOLDS"
  sweep_stale >/dev/null
  : > "$HOLDS/$$"
  /usr/bin/sudo -n "$PMSET" -a disablesleep 1 >/dev/null 2>&1
fi

FLAGS="-i -s"
[ "$SCREEN" = "1" ] && FLAGS="$FLAGS -d"
if [ -n "$CLAUDE_PID" ]; then
  # shellcheck disable=SC2086
  /usr/bin/caffeinate $FLAGS -w "$CLAUDE_PID" &
else
  # shellcheck disable=SC2086
  /usr/bin/caffeinate $FLAGS &
fi
CAF=$!

# A heartbeat, so the mod can end this script within a few seconds.
while kill -0 "$CAF" 2>/dev/null; do
  echo .
  sleep 5
done
