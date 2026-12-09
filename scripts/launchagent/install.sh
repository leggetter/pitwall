#!/bin/bash
# Writes pitwall's LaunchAgent, ~/Library/LaunchAgents/<label>.plist, from pitwall.plist.template
# (W248, docs/usage.md). It loads nothing unless you pass --load: without it, it prints the
# launchctl commands to run.
#
#   scripts/launchagent/install.sh [options] [root...]
#
#   root...            the directories to watch. None: the config file's roots
#   --port <n>         default 4517
#   --label <label>    default dev.pitwall.<port>
#   --checkout <dir>   the pitwall clone, built. Default: the clone this script is in
#   --node-bin <dir>   a directory with the node to run, such as ~/.asdf/installs/nodejs/25.1.0/bin.
#                      Default: node on PATH
#   --token-file <f>   default ~/.pitwall/token-<port>. Made, mode 0600, if it isn't there
#   --log <file>       default ~/.pitwall/pitwall-<port>.log
#   --path <PATH>      the job's PATH, for node, claude and gh. Default: this shell's PATH, so
#                      run it from a login terminal, or pass --path "$(zsh -lc 'echo $PATH')"
#   --print            print the plist and do nothing else
#   --load             also load it now (bootout of the old one, then bootstrap)

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
port=4517
label=''
checkout="$(cd "$here/../.." && pwd)"
node_bin=''
token_file=''
log=''
job_path="$PATH"
print=0
load=0
roots=()

die() {
  echo "install.sh: $*" >&2
  exit 1
}
need() { [[ $# -ge 2 && -n $2 ]] || die "$1 needs a value"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) need "$@"; port="$2"; shift 2 ;;
    --label) need "$@"; label="$2"; shift 2 ;;
    --checkout) need "$@"; checkout="$2"; shift 2 ;;
    --node-bin) need "$@"; node_bin="$2"; shift 2 ;;
    --token-file) need "$@"; token_file="$2"; shift 2 ;;
    --log) need "$@"; log="$2"; shift 2 ;;
    --path) need "$@"; job_path="$2"; shift 2 ;;
    --print) print=1; shift ;;
    --load) load=1; shift ;;
    -h | --help) sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --) shift; roots+=("$@"); break ;;
    -*) die "unknown option $1" ;;
    *) roots+=("$1"); shift ;;
  esac
done

# No leading 0: bash reads 08 as octal and fails, and pitwall would read it as 8.
if ! [[ $port =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then die "--port must be 1 to 65535"; fi
label="${label:-dev.pitwall.$port}"
[[ $label =~ ^[A-Za-z0-9._-]+$ ]] || die "--label may have only A-Z, a-z, 0-9, ., _ and -"
token_file="${token_file:-$HOME/.pitwall/token-$port}"
log="${log:-$HOME/.pitwall/pitwall-$port.log}"

# Absolute paths, since launchd starts the job from /.
absolute() { (cd "$1" 2> /dev/null && pwd -P) || die "$2 isn't a directory: $1"; }
checkout="$(absolute "$checkout" 'the checkout')"
[[ -f $checkout/scripts/launchagent/run.sh ]] || die "$checkout isn't a pitwall clone with scripts/launchagent/run.sh"
[[ -z $node_bin ]] || node_bin="$(absolute "$node_bin" '--node-bin')"
[[ $token_file == /* ]] || die "--token-file must be an absolute path"
[[ $log == /* ]] || die "--log must be an absolute path"
abs_roots=()
for root in ${roots[@]+"${roots[@]}"}; do abs_roots+=("$(absolute "$root" 'a root')"); done

# XML-escapes a value for a <string>, and writes @ as &#64;, so no value can hold a placeholder
# that a later substitution would fill.
xml() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  s="${s//@/&#64;}"
  printf '%s' "$s"
}

# bash 5.2 makes & in a ${var//pattern/replacement} stand for the match; macOS's bash 3.2 has no such option.
shopt -u patsub_replacement 2> /dev/null || true
root_args=''
for root in ${abs_roots[@]+"${abs_roots[@]}"}; do root_args+=$'\t\t'"<string>$(xml "$root")</string>"$'\n'; done
plist="$(< "$here/pitwall.plist.template")"
plist="${plist//@LABEL@/$(xml "$label")}"
plist="${plist//@RUN_SH@/$(xml "$checkout/scripts/launchagent/run.sh")}"
plist="${plist//@CHECKOUT@/$(xml "$checkout")}"
plist="${plist//@PATH@/$(xml "$job_path")}"
plist="${plist//@PORT@/$port}"
plist="${plist//@TOKEN_FILE@/$(xml "$token_file")}"
plist="${plist//@NODE_BIN@/$(xml "$node_bin")}"
plist="${plist//@LOG@/$(xml "$log")}"
# The roots last, as well as escaped: they're the only values that are several lines of XML.
plist="${plist//@ROOT_ARGS@/$root_args}"

if ((print)); then
  printf '%s\n' "$plist"
  exit 0
fi

[[ $(uname -s) == Darwin ]] || die "LaunchAgents are macOS only"
[[ -f $checkout/dist/cli.js ]] || echo "install.sh: there's no $checkout/dist/cli.js yet; run npm run build there before loading it" >&2

# The log's folder must exist before launchd opens the log. Folders and files made here are 0700 and
# 0600: pitwall refuses a ~/.pitwall that others can read (src/server/launch.ts), and launchd would
# make the log 0644. A folder that's already there keeps its mode.
(umask 077 && mkdir -p "$(dirname "$log")" && : >> "$log")
# The job runs without PITWALL_HOME, so its pitwall uses ~/.pitwall.
home_dir="$HOME/.pitwall"
if [[ -d $home_dir ]]; then
  if [[ $(uname -s) == Darwin ]]; then mode="$(stat -f '%Lp' "$home_dir")"; else mode="$(stat -c '%a' "$home_dir")"; fi
  (((8#$mode & 8#077) == 0)) || echo "install.sh: $home_dir can be read by others (mode $mode), and pitwall won't start with it; run chmod 700 $home_dir" >&2
fi
if [[ ! -e $token_file ]]; then
  (umask 077 && mkdir -p "$(dirname "$token_file")")
  # 43 characters of base64url, which pitwall's PITWALL_TOKEN check accepts. Written 0600, never printed.
  (umask 077 && openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$token_file")
  echo "Made the token file $token_file (mode 0600)."
fi

agents="$HOME/Library/LaunchAgents"
file="$agents/$label.plist"
mkdir -p "$agents"
printf '%s\n' "$plist" > "$file.tmp"
plutil -lint "$file.tmp" > /dev/null || { rm -f "$file.tmp"; die "the plist didn't pass plutil -lint"; }
chmod 644 "$file.tmp"
mv "$file.tmp" "$file"
echo "Wrote $file."

domain="gui/$(id -u)"
if ((load)); then
  if launchctl bootout "$domain/$label" 2> /dev/null; then
    # bootout returns before the job is gone, and bootstrap fails while it's still there. Up to 10 seconds.
    for _ in {1..20}; do
      launchctl print "$domain/$label" > /dev/null 2>&1 || break
      sleep 0.5
    done
    ! launchctl print "$domain/$label" > /dev/null 2>&1 || die "$label was still loaded 10 seconds after launchctl bootout; run install.sh --load again"
  fi
  launchctl bootstrap "$domain" "$file"
  echo "Loaded $label; it's starting. Its log: $log"
else
  echo
  echo "To load it, which starts pitwall now and at every login:"
  echo "  launchctl bootstrap $domain $file"
  echo "If an older copy of it is loaded, first:"
  echo "  launchctl bootout $domain/$label"
fi
echo
echo "After a build, restart it with:"
echo "  launchctl kickstart -k $domain/$label"
echo "Open it, with the token from the file, so the token stays out of your shell history:"
echo "  open \"http://127.0.0.1:$port/#token=\$(cat $token_file)\""
