#!/bin/bash
# A UI test (ios/AirGapQRUITests) taps its way through the app in the iOS Simulator: with a film in the camera's place, with pictures from the photo
# library, and without any camera. It does so on two iPhones: on the largest with the newest iOS that is installed, and on an iPhone SE, which has the
# smallest screen, with the oldest. Both are made for this and deleted afterwards. Needs macOS with Xcode, set to English.
#
#   tools/sim/walk.sh BUILD SCREENSHOT_DIR FILM "NAME SHA256" LIBRARY "NAME SHA256"
#
# BUILD is the -derivedDataPath of an `xcodebuild build-for-testing`. FILM is a folder as for simulator-check.sh, and LIBRARY one with the pictures of
# tools/sim/photo-library.py. After each stands the name of the file in its picture, and the SHA-256 of that file. What xcodebuild said, and its record
# of the tests, are in BUILD/Logs/Test.
set -euo pipefail

if [ $# -ne 6 ]; then
  sed -n '2,10p' "$0"
  exit 2
fi
build=$(cd "$1" && pwd)
mkdir -p "$2" "$build/Logs/Test"
TEST_RUNNER_WALK_SCREENSHOTS=$(cd "$2" && pwd)
TEST_RUNNER_WALK_FILM=$(cd "$3" && pwd)
TEST_RUNNER_WALK_FILM_FILE=$4
library=$5
TEST_RUNNER_WALK_NOTES=$6
# xcodebuild hands these to the test, without the first part of their names.
export TEST_RUNNER_WALK_SCREENSHOTS TEST_RUNNER_WALK_FILM TEST_RUNNER_WALK_FILM_FILE TEST_RUNNER_WALK_NOTES TEST_RUNNER_WALK_PHONE
tests=("$build"/Build/Products/*.xctestrun)
if [ ! -f "${tests[0]}" ]; then
  echo "there is no test in $build"
  exit 2
fi

# What to make: "NAME TYPE IOS" of the two iPhones.
phones=$(python3 -c '
import json, subprocess
oldest = 17  # what the app needs

def simctl_list(what):
    answer = subprocess.run(["xcrun", "simctl", "list", what, "available", "-j"], check=True, stdout=subprocess.PIPE).stdout
    return json.loads(answer)[what]

found = [([int(n) for n in one["version"].split(".")], one["identifier"]) for one in simctl_list("runtimes") if one["platform"] == "iOS"]
systems = [identifier for version, identifier in sorted(found) if version[0] >= oldest]
if not systems:
    raise SystemExit("no iOS is installed on which the app runs")
types = [device["deviceTypeIdentifier"] for device in simctl_list("devices")[systems[-1]] if device["name"].startswith("iPhone")]
print("large", next((one for one in types if one.endswith("Pro-Max")), types[0]), systems[-1])
print("small com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation", systems[0])')

# limited SECONDS COMMAND: macOS has no `timeout`. A command that is stopped has a minute to finish its files.
limited() {
  python3 -c '
import signal, subprocess, sys
command = subprocess.Popen(sys.argv[2:])
try:
    sys.exit(command.wait(int(sys.argv[1])))
except subprocess.TimeoutExpired:
    print("stopped after", sys.argv[1], "s:", *sys.argv[2:5], flush=True)
command.send_signal(signal.SIGINT)
try:
    command.wait(60)
except subprocess.TimeoutExpired:
    command.kill()
sys.exit(124)' "$@"
}

# patiently SECONDS COMMAND: again and again, until it works or the time is up.
patiently() {
  local end=$((SECONDS + $1))
  shift
  until limited 120 "$@"; do
    if [ $SECONDS -ge $end ]; then return 1; fi
    sleep 10
  done
}

# A new phone can hang while it starts. After that it is busy with itself for some minutes and opens no app, not even for xcodebuild, which may then
# wait for ever. One that stays like this is started again.
start() {
  local try
  for try in 1 2; do
    if limited 300 xcrun simctl bootstatus "$device" -b >/dev/null && patiently 420 xcrun simctl launch "$device" com.apple.Preferences; then return 0; fi
    limited 60 xcrun simctl shutdown "$device" || true
  done
  echo "the phone does not start"
  return 1
}

# The photo library can take as long until it accepts a picture. Without them only one of the tests fails, so the others are run all the same.
fill_library() {
  local picture
  for picture in "$library"/*; do
    if ! patiently 420 xcrun simctl addmedia "$device" "$picture"; then
      echo "the photo library does not take $picture"
      return
    fi
  done
}

# When the phone is still too slow, the first test does not begin, or it does not get the app started. Only then are the tests run again: whatever
# else goes wrong counts. All tries together have half an hour.
run_tests() {
  local try log end=$((SECONDS + 1800))
  for try in 1 2 3; do
    log=$build/Logs/Test/$phone-$try.log
    rm -f "$TEST_RUNNER_WALK_SCREENSHOTS/$phone"-*.png
    if limited $((end - SECONDS)) xcodebuild test-without-building -xctestrun "${tests[0]}" -destination "platform=iOS Simulator,id=$device" \
      -derivedDataPath "$build" -parallel-testing-enabled NO -test-timeouts-enabled YES -default-test-execution-time-allowance 900 \
      -collect-test-diagnostics never 2>&1 | tee "$log"; then return 0; fi
    if [ $SECONDS -ge $end ]; then return 1; fi
    if grep -q "^Test Case .* started" "$log" && ! grep -qE "Timed out while launching|Failed to get background assertion|Failed to terminate" "$log"; then
      return 1
    fi
    echo "xcodebuild did not get the app started, try $try"
  done
  return 1
}

# xcodebuild also calls it a success when it has run no test at all. Each of the three ends with a screenshot.
came_to_the_end() {
  local walk
  for walk in camera photos no-camera; do
    if ! ls "$TEST_RUNNER_WALK_SCREENSHOTS/$phone-$walk"-*-end.png >/dev/null; then return 1; fi
  done
}

device=
remove_phone() {
  [ -n "$device" ] || return 0
  limited 60 xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
  limited 60 xcrun simctl delete "$device" || true
  device=
}
trap remove_phone EXIT

failed=
while read -r phone type ios <&3; do
  TEST_RUNNER_WALK_PHONE=$phone
  device=$(xcrun simctl create "Lux walk, $phone" "$type" "$ios")
  echo "== the $phone iPhone: ${type##*.}, ${ios##*.}"
  data=$HOME/Library/Developer/CoreSimulator/Devices/$device/data
  # A new one comes with sample photos, among them a HEIC file. On GitHub's Macs the photo library can wait for ever for that to be decoded.
  rm -rf "$data/Media/DCIM" "$data/Media/PhotoData"
  # Some minutes after its first start, iOS 26 lays a banner about Apple Intelligence over the top of the screen, unless it has done so before.
  mkdir -p "$data/Library/Preferences"
  python3 -c 'import datetime, plistlib, sys
plistlib.dump({"DateOfLastAppleIntelligenceReadinessCFU": datetime.datetime(2020, 1, 1)}, open(sys.argv[1], "wb"))' \
    "$data/Library/Preferences/com.apple.generativeexperiences.corefollowup.plist"
  if ! start || ! { fill_library; run_tests; } || ! came_to_the_end; then failed="$failed $phone"; fi
  remove_phone
done 3<<<"$phones"

if [ -n "$failed" ]; then
  echo "FAILED on:$failed"
  exit 1
fi
echo "ok: came through on both iPhones"
