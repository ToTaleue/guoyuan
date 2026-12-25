#!/bin/bash
set -euo pipefail
if [ "$1" = replay ]; then
  shift
  exec java -cp '/opt/flink/usrlib/*:/opt/flink/lib/*' org.guoyuan.stream.Replay "$@"
fi
export AWS_ACCESS_KEY_ID=guoyuan-state
export AWS_SECRET_ACCESS_KEY="$(cat /run/guoyuan/s3)"
export AWS_REGION=us-east-1
if [ "$1" = standalone-job ]; then
  set -- "$@" --job-classname org.guoyuan.stream.DailyJob
  if [ -n "${RESTORE_FROM:-}" ]; then
    case "$RESTORE_FROM" in
      s3://guoyuan-state/*) set -- "$@" --fromSavepoint "$RESTORE_FROM" ;;
      *) echo "Invalid state bucket" >&2; exit 1 ;;
    esac
  fi
fi
exec /docker-entrypoint.sh "$@"
