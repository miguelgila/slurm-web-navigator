#!/bin/bash
# Print a JWT for slurmrestd.
#   ./token.sh [user] [lifespan-seconds]   default: swn 86400
#   ./token.sh --key                       print the HS256 key, base64 encoded
set -euo pipefail
cd "$(dirname "$0")"

if [ "${1:-}" = "--key" ]; then
    docker compose exec -T slurmctld base64 -w0 /etc/slurm/jwt_hs256.key
    echo
    exit 0
fi

user="${1:-swn}"
lifespan="${2:-86400}"
docker compose exec -T slurmctld scontrol token username="$user" lifespan="$lifespan" \
    | sed -n 's/^SLURM_JWT=//p'
