#!/bin/bash
# Stops and removes pitwall's LaunchAgent (W248, docs/usage.md). Leaves the token file and the log.
#
#   scripts/launchagent/uninstall.sh [--port <n> | --label <label>]
#
#   --port <n>         the port it was installed with; the label is dev.pitwall.<port>. Default 4517
#   --label <label>    the label it was installed with, if not the default

set -euo pipefail

port=4517
label=''
die() {
  echo "uninstall.sh: $*" >&2
  exit 1
}
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) [[ $# -ge 2 ]] || die "--port needs a value"; port="$2"; shift 2 ;;
    --label) [[ $# -ge 2 ]] || die "--label needs a value"; label="$2"; shift 2 ;;
    -h | --help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument $1" ;;
  esac
done
label="${label:-dev.pitwall.$port}"
[[ $label =~ ^[A-Za-z0-9._-]+$ ]] || die "--label may have only A-Z, a-z, 0-9, ., _ and -"

domain="gui/$(id -u)"
file="$HOME/Library/LaunchAgents/$label.plist"
if launchctl print "$domain/$label" > /dev/null 2>&1; then
  # bootout sends SIGTERM, so pitwall shuts down as it does on Ctrl+C, and unloads it, so KeepAlive doesn't restart it.
  launchctl bootout "$domain/$label"
  echo "Stopped and unloaded $label."
else
  echo "$label isn't loaded."
fi
if [[ -f $file ]]; then
  rm "$file"
  echo "Removed $file."
else
  echo "There's no $file."
fi
echo "The token file and the log, in ~/.pitwall unless you chose others, are still there."
