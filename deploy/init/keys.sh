#!/bin/sh
set -eu
# Random credentials persist across container recreation. The two services receive separate volumes.
for name in /write/ch_writer /read/ch_reader /read/redis /write/s3; do
  if [ ! -s "$name" ]; then
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$name.tmp"
    test "$(wc -c < "$name.tmp")" -eq 64
    chmod 0444 "$name.tmp"
    mv "$name.tmp" "$name"
  fi
done
