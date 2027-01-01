#!/usr/bin/env bash
# Video Effects on a real drawing chain: the tests in
# android/app/src/androidTest, on an EMULATOR that is already running.
#
#   tool/effects_device_test.sh [emulator-5554] [Test,Other#oneCase]
#
# They push known pictures through WebRTC and look at what would be sent.
# The faces are MediaPipe's own published test pictures. They are fetched to
# a temporary folder and checked, and are not part of this repository.
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1

device=${1:-emulator-5554}
tests=${2:-OutlineTest,BackgroundProtectionTest,FaceEffectsTest,PicturesTest,EffectsPrivacyTest,StillScreenTest}
case $device in
  emulator-*) ;;
  *) echo "Only an emulator: this installs over the app and writes into it." >&2; exit 2 ;;
esac

app=app.neoconference
adb=$(command -v adb || true)
[ -n "$adb" ] || adb="${ANDROID_HOME:?set ANDROID_HOME, or put adb on the PATH}/platform-tools/adb"
adb() { "$adb" -s "$device" "$@"; }

# In a shell of its own: gradlew needs the path rewriting that adb does not.
( unset MSYS_NO_PATHCONV; cd android; ./gradlew -q :app:assembleDebug :app:assembleDebugAndroidTest )
adb install -r -d -g build/app/outputs/apk/debug/app-debug.apk
adb install -r -t build/app/outputs/apk/androidTest/debug/app-debug-androidTest.apk

faces=build/effects-test
mkdir -p "$faces"
picture() { # name, sha-256, address
  [ -f "$faces/$1" ] || { curl -fsSL --retry 4 --retry-all-errors "$3" -o "$faces/$1.part"; mv "$faces/$1.part" "$faces/$1"; }
  echo "$2 *$faces/$1" | sha256sum -c --quiet
  adb push "$faces/$1" "/data/local/tmp/$1" > /dev/null
  adb shell "chmod 644 /data/local/tmp/$1; run-as $app mkdir -p files/effects-test; run-as $app cp /data/local/tmp/$1 files/effects-test/$1; rm /data/local/tmp/$1"
}
picture portrait.jpg a6f11efaa834706db23f275b6115058fa87fc7f14362681e6abe14e82749de3e \
  https://storage.googleapis.com/mediapipe-assets/portrait.jpg
picture business-person.png 1f61cf0603cef77ffca4e24848ddf8290b5651d03b957e93b742c9ef963b5c11 \
  https://storage.googleapis.com/mediapipe-assets/business-person.png

# One class at a time, so that one that ends the app does not take the rest with it.
failed=0
for t in ${tests//,/ }; do
  out=$(adb shell am instrument -w -e class "$app.effects.$t" "$app.test/androidx.test.runner.AndroidJUnitRunner")
  echo "$out"
  grep -q '^OK (' <<< "$out" || failed=1
done

# What came out, to be looked at: build/effects-test/effects-out/*.png
adb exec-out run-as "$app" tar c -C files effects-out | tar x -C "$faces" || true
exit $failed
