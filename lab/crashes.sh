#!/bin/bash
# lab/crashes.sh <run> : keeps the crash reports the Mac wrote since /tmp/lab-start (simulators' too).
D=~/Library/Logs/DiagnosticReports; N=0
for f in $(find "$D" /Library/Logs/DiagnosticReports -name '*.ips' -newer /tmp/lab-start 2>/dev/null | head -20); do
  case "$(basename "$f")" in *WebKit*|*MobileSafari*|*Safari*|*Robot*|*photo*|*Photo*) N=$((N+1)); [ $N -le 4 ] && cp "$f" "/tmp/lab/$1.crash$N.ips";; esac
done
[ $N -gt 0 ] && echo "::warning::$1: $N crash reports"; true
