#!/bin/bash
# Runs pitwall for its macOS LaunchAgent (W248): the plist that install.sh writes starts this
# script, which reads the fixed token from a file, so the token is never in the plist, and execs
# `node dist/cli.js <root...> --port <port> --no-open`. exec, so launchd's job is node itself and
# launchd's SIGTERM reaches pitwall's own shutdown handler.
#
# Settings come from the environment, which the plist sets (docs/usage.md):
#   PITWALL_LA_CHECKOUT    the pitwall clone, with dist/ built. Default: the clone this script is in
#   PITWALL_LA_PORT        the port. Default 4517
#   PITWALL_LA_TOKEN_FILE  the file with the fixed token, mode 0600. Default ~/.pitwall/token-<port>
#   PITWALL_LA_NODE_BIN    a directory to put first on PATH for node. Default: node on PATH
# The arguments are the roots. None: the config file's roots.
#
# A problem with these settings exits 0, after saying what's wrong on stderr (the log): the plist's
# KeepAlive restarts only an unsuccessful exit, so a setting that can't work isn't retried every
# 10 seconds. A crash in pitwall exits non-zero and is restarted.

set -euo pipefail

fail() {
  echo "pitwall LaunchAgent: $*. Not starting; fix it, then run launchctl kickstart." >&2
  exit 0
}

checkout="${PITWALL_LA_CHECKOUT:-$(cd "$(dirname "$0")/../.." && pwd)}"
port="${PITWALL_LA_PORT:-4517}"
token_file="${PITWALL_LA_TOKEN_FILE:-$HOME/.pitwall/token-$port}"
node_bin="${PITWALL_LA_NODE_BIN:-}"

[[ $port =~ ^[0-9]+$ ]] || fail "PITWALL_LA_PORT isn't a port: $port"
if [[ -n $node_bin ]]; then
  [[ -x $node_bin/node ]] || fail "there's no node in PITWALL_LA_NODE_BIN, $node_bin"
  PATH="$node_bin:$PATH"
fi
command -v node > /dev/null || fail "node isn't on PATH ($PATH)"
[[ -f $checkout/dist/cli.js ]] || fail "there's no $checkout/dist/cli.js; run npm run build in $checkout"

# The token: a file only the user can read, as ~/.pitwall/token-4518 is (D7).
[[ -f $token_file && -r $token_file ]] || fail "can't read the token file $token_file"
if [[ $(uname -s) == Darwin ]]; then mode="$(stat -f '%Lp' "$token_file")"; else mode="$(stat -c '%a' "$token_file")"; fi
(((8#$mode & 8#077) == 0)) || fail "the token file $token_file can be read by others (mode $mode); chmod 600 it"
token="$(< "$token_file")"
# pitwall checks the rest; a bad token would make it exit 1, and launchd retry it every 10 seconds.
[[ $token =~ ^[A-Za-z0-9_-]{32,}$ ]] || fail "the token in $token_file isn't 32 or more of A-Z, a-z, 0-9, - and _"
export PITWALL_TOKEN="$token"
unset token

cd "$checkout"
echo "pitwall LaunchAgent: starting on port $port at $(date '+%Y-%m-%d %H:%M:%S') with node $(node --version)"
# ${@+"$@"}: macOS's bash 3.2 treats an empty "$@" as unset under set -u.
exec node dist/cli.js ${@+"$@"} --port "$port" --no-open
