#!/bin/bash
# Runs the app in the iOS Simulator on films that stand in for the camera (ios/AirGapQR/Capture/FilmedCamera.swift), and
# checks that the file in each of them arrives bit for bit. The readers, the screens and the saved file are the app's own.
# Needs macOS with Xcode.
#
#   tools/sim/simulator-check.sh AirGapQR.app SCREENSHOT_DIR FILM NAME SHA256 [FILM NAME SHA256 ...] [LAST_FILM]
#
# FILM is a folder, NAME the file in it, and the screenshots are named after the folder. A Lux picture:
#   node still/sim/draw.mjs --test-file picture                                 # test-100KiB.bin
#   python3 still/sim/shoot.py picture.png picture --preset quad --shots 3 --frame 4032x3024
# A moving code:
#   node tools/sim/render-frames.mjs --out screens --name sample-100KiB.bin --count 140
#   python3 tools/sim/camera.py screens --record moving-code --sensor 1920x1080 --late-ms 700 --limit-seconds 10 --no-read
# LAST_FILM is for screenshots of the scanner at work with its details, so it should be one that is found but cannot be read:
#   python3 still/sim/shoot.py picture.png too-small --scale 1.8 --frame 4032x3024
#
# In the Simulator, revisions 3 and 4 of Vision's barcode request report success and never find a code (seen with
# iOS 26.5). The app copes: its reader notices and changes to a revision that sees the code, as it would on a phone.
set -euo pipefail

if [ $# -lt 5 ] || [ $(( ($# - 2) % 3 )) -eq 2 ]; then
  sed -n '2,18p' "$0"
  exit 2
fi
app=$1
shots=$2
shift 2
limit=180 # seconds until a file must be there, also on a slow Mac

mkdir -p "$shots"
shot() { xcrun simctl io "$device" screenshot "$shots/$1.png" >/dev/null 2>&1 || echo "no screenshot: $1"; }

bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
# The first iPhone of the newest iOS that is installed.
device=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
found = []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    version = re.search(r"iOS-(\d+)-(\d+)", runtime)
    if version:
        found += [((int(version[1]), int(version[2])), -i, d["udid"], d["name"]) for i, d in enumerate(devices) if d["name"].startswith("iPhone")]
if not found:
    sys.exit("no iPhone simulator is installed")
best = max(found)
print("using", best[3], "with iOS %d.%d" % best[0], file=sys.stderr)
print(best[2])')

log=$(mktemp)
quit() { xcrun simctl terminate "$device" "$bundle" >/dev/null 2>&1 || true; }
trap 'quit; xcrun simctl shutdown "$device" >/dev/null 2>&1 || true' EXIT
xcrun simctl boot "$device" 2>/dev/null || true
xcrun simctl bootstatus "$device" -b >/dev/null
xcrun simctl ui "$device" appearance light
xcrun simctl ui "$device" content_size large
xcrun simctl uninstall "$device" "$bundle" 2>/dev/null || true
xcrun simctl install "$device" "$app"

# Starts the app afresh with a film. What the app prints goes to the log until it ends.
launch() {
  quit
  SIMCTL_CHILD_AIRGAPQR_FILM="$1" xcrun simctl launch --console-pty "$device" "$bundle" >"$log" 2>&1 &
  launched=$!
}

fail() {
  cat "$log"
  echo "FAILED: $1"
  exit 1
}

receive() {
  local film name=$2 expected=$3 kind started received actual second
  film=$(cd "$1" && pwd)
  kind=$(basename "$film")
  started=$(date +%s)
  launch "$film"

  received=$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/Received/$name
  for second in $(seq "$limit"); do
    [ ! -f "$received" ] || break
    kill -0 "$launched" 2>/dev/null || fail "the app ended by itself before $name was there"
    case $second in 3 | 5 | 7) shot "$kind-scanning-$second" ;; esac
    sleep 1
  done
  if [ ! -f "$received" ]; then
    shot "$kind-failed"
    fail "$name did not arrive within $limit s"
  fi
  echo "$kind: $name was there $(($(date +%s) - started)) s after the launch"

  sleep 3
  shot "$kind-result"
  actual=$(shasum -a 256 "$received" | cut -d ' ' -f 1)
  [ "$actual" = "$expected" ] || fail "the SHA-256 of $name is $actual instead of $expected"
  kill -0 "$launched" 2>/dev/null || fail "the app ended by itself after $name was there"
  cat "$log"
  echo "ok: the app read $name exactly, SHA-256 $actual"
}

while [ $# -ge 3 ]; do
  receive "$1" "$2" "$3"
  shift 3
done

# The rest is for whoever looks at the screenshots: the result in the dark and with very large text, then the scanner with
# its details, also with very large text.
xcrun simctl ui "$device" appearance dark
sleep 1
shot result-dark
xcrun simctl ui "$device" appearance light
xcrun simctl ui "$device" content_size accessibility-extra-large
sleep 1
shot result-large-text
if [ $# -gt 0 ]; then
  xcrun simctl ui "$device" content_size large
  last=$(cd "$1" && pwd)
  export SIMCTL_CHILD_AIRGAPQR_DETAILS=1
  launch "$last"
  sleep 8
  shot details
  xcrun simctl ui "$device" content_size accessibility-extra-large
  sleep 1
  shot details-large-text
fi
xcrun simctl ui "$device" content_size large
