#!/bin/sh
set -eu
# Keep app, storage and MySQL administration credentials in separate named volumes.
for name in /write/ch_writer /read/ch_reader /read/redis /write/s3 /alerts/alerts_mysql /admin/mysql_root /archive/s3; do
  if [ ! -s "$name" ]; then
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$name.tmp"
    test "$(wc -c < "$name.tmp")" -eq 64
    chmod 0444 "$name.tmp"
    mv "$name.tmp" "$name"
  fi
done
