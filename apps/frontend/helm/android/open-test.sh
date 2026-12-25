#!/usr/bin/env bash
# Installs the debug package on the running emulator, opens it and waits for the
# sign-in form (.github/workflows/app-packages.yml).
set -euo pipefail
cd "$(dirname "$0")/../../../.."
mkdir -p out
adb install apps/frontend/helm/android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -W -n dev.tropis.app/.MainActivity
for _ in $(seq 30); do
  # What the web page shows, as a screen reader is told it.
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  if grep -q 'Sign in' <<<"$(adb exec-out cat /sdcard/ui.xml)"; then
    adb exec-out screencap -p >out/android.png
    echo "the sign-in form is there"
    exit 0
  fi
  sleep 3
done
adb exec-out screencap -p >out/android.png
adb logcat -d -t 300 >out/logcat.txt
echo "no sign-in form after 90 seconds" >&2
exit 1
