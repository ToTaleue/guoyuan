#!/bin/sh
set -eu
umask 077
# Only the object store receives both identities. The config stays in an in-memory mount.
cat > /run/iam/identities.json <<EOF
{"identities":[
 {"name":"flink","credentials":[{"accessKey":"guoyuan-state","secretKey":"$(cat /write/s3)"}],
  "actions":["Read:guoyuan-state","List:guoyuan-state","Write:guoyuan-state","Tagging:guoyuan-state"]},
 {"name":"archive","credentials":[{"accessKey":"guoyuan-archive","secretKey":"$(cat /archive/s3)"}],
  "actions":["Read:guoyuan-archive","List:guoyuan-archive","Write:guoyuan-archive","Tagging:guoyuan-archive"]}
]}
EOF
# mini can attempt its initial bucket create before the filer accepts gRPC.
weed mini -dir=/data -ip=seaweedfs -ip.bind=0.0.0.0 -admin.allowInsecureBind=false \
  -s3.config=/run/iam/identities.json &
server=$!
trap 'kill -TERM "$server"; wait "$server"' TERM INT

create_bucket() {
  bucket=$1
  owner=$2
  while kill -0 "$server" 2>/dev/null; do
    if wget -qO /dev/null "http://127.0.0.1:8888/buckets/$bucket/"; then
      return
    fi
    printf 's3.bucket.create -name %s -owner %s\n' "$bucket" "$owner" | \
      weed shell -master=127.0.0.1:9333 -filer=127.0.0.1:8888 -connectTimeout=3s || true
    sleep 2
  done
  wait "$server"
  exit 1
}
create_bucket guoyuan-state flink
create_bucket guoyuan-archive archive
wait "$server"
