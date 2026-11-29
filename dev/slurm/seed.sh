#!/bin/bash
# Seed the running test cluster: accounts, users, QOS, reservations, node states, jobs.
# Usage: ./seed.sh [--force]
set -euo pipefail
cd "$(dirname "$0")"
exec docker compose exec -T slurmctld bash /opt/swn/seed-cluster.sh "$@"
