#!/bin/bash
# Runs the app in the iOS Simulator on a filmed transfer and checks that it rebuilds the file, bit for bit.
# Needs macOS with Xcode. The film stands in for the camera (ios/AirGapQR/Capture/FilmedCamera.swift);
# Apple's QR reader, the decoder, the screens and the saved file are the app's own.
#
# In the Simulator, revisions 3 and 4 of Vision's barcode request report success and never find a code (seen with
# iOS 26.5). The app copes: its reader notices and changes to a revision that sees the code, as it would on a phone.
#
#   node tools/sim/render-frames.mjs --out screens --name sample-100KiB.bin --count 140
#   python3 tools/sim/camera.py screens --record film --sensor 1920x1080 --late-ms 700 --limit-seconds 10 --no-read
#   tools/sim/simulator-check.sh AirGapQR.app film sample-100KiB.bin SHA256 [SCREENSHOT_DIR]
set -euo pipefail

if [ $# -lt 4 ]; then
  sed -n '2,11p' "$0"
  exit 2
fi
app=$1
film=$(cd "$2" && pwd)
name=$3
expected=$4
shots=${5:-}
limit=60 # seconds until the file must be there

[ -z "$shots" ] || mkdir -p "$shots"
shot() { [ -z "$shots" ] || xcrun simctl io "$device" screenshot "$shots/$1.png" >/dev/null 2>&1 || echo "no screenshot: $1"; }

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
trap 'xcrun simctl terminate "$device" "$bundle" >/dev/null 2>&1 || true; xcrun simctl shutdown "$device" >/dev/null 2>&1 || true' EXIT
xcrun simctl boot "$device" 2>/dev/null || true
xcrun simctl bootstatus "$device" -b >/dev/null
xcrun simctl ui "$device" appearance light
xcrun simctl uninstall "$device" "$bundle" 2>/dev/null || true
xcrun simctl install "$device" "$app"

started=$(date +%s)
SIMCTL_CHILD_AIRGAPQR_FILM="$film" xcrun simctl launch --console-pty "$device" "$bundle" >"$log" 2>&1 &

received=$(xcrun simctl get_app_container "$device" "$bundle" data)/Documents/Received/$name
for second in $(seq "$limit"); do
  [ ! -f "$received" ] || break
  case $second in 3 | 5 | 7) shot "scanning-$second" ;; esac
  sleep 1
done
if [ ! -f "$received" ]; then
  shot failed
  cat "$log"
  echo "FAILED: $name did not arrive within $limit s"
  exit 1
fi
echo "$name was there $(($(date +%s) - started)) s after the launch"

sleep 3
shot result
xcrun simctl ui "$device" appearance dark
sleep 1
shot result-dark
xcrun simctl ui "$device" appearance light
xcrun simctl ui "$device" content_size accessibility-extra-large
sleep 1
shot result-large-text
xcrun simctl ui "$device" content_size large
cat "$log"

actual=$(shasum -a 256 "$received" | cut -d ' ' -f 1)
if [ "$actual" != "$expected" ]; then
  echo "FAILED: SHA-256 is $actual instead of $expected"
  exit 1
fi
echo "ok: the app rebuilt $name exactly, SHA-256 $actual"
