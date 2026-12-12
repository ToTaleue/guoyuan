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
exec weed mini -dir=/data -ip=seaweedfs -ip.bind=0.0.0.0 -admin.allowInsecureBind=false \
  -s3.config=/run/iam/identities.json -bucket=guoyuan-state,guoyuan-archive
