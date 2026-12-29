#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -f "$tmp/check"; rmdir "$tmp"' EXIT
suite="test.reminder.$(uuidgen)"
xcrun swiftc native/reminder-notifications/ReminderBridge.swift tests/native/ReminderRegistration.swift -o "$tmp/check"
"$tmp/check" "$suite" write
YISHAN_REMINDER_PROFILE=secondary "$tmp/check" "$suite" isolated
"$tmp/check" "$suite" read
