#!/usr/bin/env bash
# Android part of .github/workflows/app-update-test.yml, run on an emulator with dist/old and
# dist/new APKs signed with the same key. Installs the old APK, connects it to the stand-in
# server (desktop/test/update-harness.mjs) through the first-run screen, and lets it update:
# AppUpdater downloads the new APK, checks it, and opens Android's installer, where this
# script taps Update as a person would. Then it opens the app again (Android closes an app it
# updates) and the harness checks the new version still has the old sign-in.
set -uo pipefail
PKG=app.alexandria.desktop
old="$(ls dist/old/*.apk)"; new="$(ls dist/new/*.apk)"

shot() { adb exec-out screencap -p > "android-$1.png" 2>/dev/null || true; }
ui() { adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb shell cat /sdcard/ui.xml 2>/dev/null; }
# Tap the first node whose attributes match the regex.
tap() {
  local xml b
  xml="$(ui)"
  b="$(echo "$xml" | grep -oE "<node [^>]*>" | grep -iE "$1" | head -n1 | grep -oE 'bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | grep -oE '[0-9]+' | tr '\n' ' ')"
  [ -z "$b" ] && return 1
  set -- $b
  adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))
}
version() { adb shell dumpsys package "$PKG" | grep -m1 versionName | sed 's/.*versionName=//' | tr -d '\r'; }

adb reverse tcp:8877 tcp:8877
node desktop/test/update-harness.mjs --build "$new" --want "$NEW" --out update-result.json --timeout 1200 --stall 360 &
H=$!
sleep 2

adb install "$old" || exit 1
echo "installed: $(version)"
# A person allows "Install unknown apps" for Alexandria once; the test does it up front.
adb shell appops set "$PKG" REQUEST_INSTALL_PACKAGES allow
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb logcat -c
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null
sleep 20
shot 1-first-run
ui > android-1-first-run.xml
# The first-run screen: type the server's address and press Enter.
tap 'class="android.widget.EditText"' || true
sleep 1
adb shell input text "http://127.0.0.1:8877"
adb shell input keyevent 66
sleep 5
shot 2-after-connect

relaunched=0
for i in $(seq 1 200); do
  kill -0 $H 2>/dev/null || break
  # Android's installer asks; tap Update (or Install) like a person.
  if tap 'text="(Update|Install|UPDATE|INSTALL)"' ; then echo "tapped the installer's button"; shot 3-installer; sleep 8; fi
  if [ "$relaunched" = 0 ] && [ "$(version)" = "$NEW" ]; then
    echo "installed: $(version); opening the app again"
    sleep 3
    shot 4-after-install
    tap 'text="(Open|OPEN)"' || adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null
    relaunched=1
  fi
  sleep 3
done
wait $H; code=$?
shot 5-end
adb logcat -d > logcat.txt 2>/dev/null || true
grep -E "AlexUpdate|alexandria update" logcat.txt | tail -40 || true
echo "version at the end: $(version)"
exit $code
