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
# A problem with these settings, or a token pitwall's own check refuses, exits 0, after saying what's
# wrong on stderr (the log): the plist's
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

if ! [[ $port =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then fail "PITWALL_LA_PORT isn't a port from 1 to 65535: $port"; fi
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
export PITWALL_TOKEN="$token"
unset token
# pitwall's own check, resolveToken in dist/cli.js, before the exec: a token it refuses would make it
# exit 1, and launchd retry it every 10 seconds. Importing cli.js doesn't start pitwall, since
# process.argv[1] isn't cli.js. Its messages never quote the token.
check='const { pathToFileURL } = await import("node:url");
const { resolveToken } = await import(pathToFileURL(process.env.PITWALL_LA_CLI).href);
try { resolveToken(process.env); } catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exit(3); }'
if ! problem="$(PITWALL_LA_CLI="$checkout/dist/cli.js" node --input-type=module -e "$check" 2>&1)"; then
  fail "pitwall refused the token in $token_file: ${problem:-no reason given}"
fi

cd "$checkout"
echo "pitwall LaunchAgent: starting on port $port at $(date '+%Y-%m-%d %H:%M:%S') with node $(node --version)"
# ${@+"$@"}: macOS's bash 3.2 treats an empty "$@" as unset under set -u.
exec node dist/cli.js ${@+"$@"} --port "$port" --no-open
