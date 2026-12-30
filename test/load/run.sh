#!/bin/sh
# Run from any directory. Docker is the only host-side dependency.
set -eu
cd "$(dirname "$0")/../.."
project=${COMPOSE_PROJECT_NAME:-guoyuan-integrated}
image=guoyuan-platform-jmeter:5.6.3
mkdir -p data/load-test-reports
docker build -t "$image" test/load
envfile=/dev/null
if [ -f .env ]; then
    envfile=.env
fi
set -- "$image" "$@"
if [ "${GUOYUAN_AUTH_ADMIN_USERNAME+x}" = x ]; then
    set -- -e GUOYUAN_AUTH_ADMIN_USERNAME "$@"
fi
if [ "${GUOYUAN_AUTH_ADMIN_PASSWORD+x}" = x ]; then
    set -- -e GUOYUAN_AUTH_ADMIN_PASSWORD "$@"
fi
exec docker run --rm --network "${project}_warehouse" --env-file "$envfile" \
    -v "$PWD/test/load:/load:ro" -v "$PWD/data/load-test-reports:/reports" "$@"
