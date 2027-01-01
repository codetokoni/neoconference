#!/usr/bin/env bash
# The presenter's camera while another app covers the meeting, as it does the
# moment one app is shared. On an EMULATOR (Android 14 or later) that is
# already running and has a camera; about a minute.
#
#   tool/share_camera_check.sh [emulator-5554]
#
# Android takes the camera from a covered app five seconds later, unless its
# service says it uses the camera. The first case, with no share, must lose
# the camera: that shows the check can see it happen.
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
device=${1:-emulator-5554}
case $device in
  emulator-*) ;;
  *) echo "Only an emulator: this installs over the app." >&2; exit 2 ;;
esac
app=app.neoconference
a() { adb -s "$device" "$@" | tr -d '\r'; }

( unset MSYS_NO_PATHCONV; cd android; ./gradlew -q :app:assembleDebug )
a install -r -d -g build/app/outputs/apk/debug/app-debug.apk | tail -1
# Stands in for the person agreeing to Android's question.
a shell appops set "$app" PROJECT_MEDIA allow
trap 'a shell "am force-stop $app; appops set $app PROJECT_MEDIA default"' EXIT

failed=0
# name, what the last three seconds should have, extras for the page
run() {
  a shell "am force-stop $app; input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; input keyevent KEYCODE_HOME"
  a logcat -c
  a shell "am start -n $app/.ShareCameraCheck $3" > /dev/null
  sleep 6
  local before; before=$(a logcat -d -v raw -s ShareCameraCheck | grep '^pictures' | tail -2 | awk '{s+=$2} END {print s+0}')
  a shell "am start -a android.settings.SETTINGS" > /dev/null
  sleep 13
  local said; said=$(a logcat -d -v raw -s ShareCameraCheck)
  local after; after=$(grep '^pictures' <<< "$said" | tail -3 | awk '{s+=$2} END {print s+0}')
  local ok=no
  if [ "$before" -gt 0 ]; then
    if [ "$2" = pictures ]; then [ "$after" -gt 0 ] && ok=yes; else [ "$after" -eq 0 ] && ok=yes; fi
  fi
  [ $ok = yes ] || failed=1
  echo "$([ $ok = yes ] && echo PASS || echo FAIL)  $1: in front $before, covered $after (service types: $(grep '^type' <<< "$said" | cut -d' ' -f2 | tr '\n' ' '))"
}
run "no share, the camera is taken away" none ""
run "sharing, the camera goes on" pictures "--ez share true"
run "the share ended, the camera is taken away" none "--ez share true --ei endAfter 8"

# Camera never allowed: Android refuses a service that claims it, and the
# share with it. 130 is playback and microphone, 162 adds the screen.
a shell "am force-stop $app; pm revoke $app android.permission.CAMERA"
a logcat -c
a shell "am start -n $app/.ShareCameraCheck --ez share true" > /dev/null
sleep 6
types=$(a logcat -d -v raw -s ShareCameraCheck | grep '^type' | cut -d' ' -f2 | tr '\n' ' ')
a shell pm grant "$app" android.permission.CAMERA
if [ "$types" = "130 162 " ]; then echo "PASS  camera not allowed, the share starts"; else echo "FAIL  camera not allowed: service types $types"; failed=1; fi
exit $failed
