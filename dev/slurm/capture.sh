#!/bin/bash
# Capture slurmrestd responses from the running test cluster into
# fixtures/slurmrestd/<slurm-version>/ (newest data parser) and
# fixtures/slurmrestd/<slurm-version>-<oldest-api>/ (oldest data parser).
# Requires: curl, jq. Run after ./seed.sh.
set -euo pipefail
cd "$(dirname "$0")"

URL="${SLURMRESTD_URL:-http://localhost:${SLURMRESTD_PORT:-6820}}"
USER_NAME="${SWN_USER:-swn}"
OUT_ROOT="$(cd ../.. && pwd)/fixtures/slurmrestd"
TOKEN="$(./token.sh "$USER_NAME" 3600)"
[ -n "$TOKEN" ] || { echo "could not get a token" >&2; exit 1; }

get() { # path
    curl -fsS -H "X-SLURM-USER-NAME: $USER_NAME" -H "X-SLURM-USER-TOKEN: $TOKEN" "$URL$1"
}

openapi="$(mktemp)"; trap 'rm -f "$openapi"' EXIT
get /openapi/v3 > "$openapi"
versions="$(jq -r '.paths | keys[]' "$openapi" | sed -n 's#^/slurm/\(v[0-9.]*\)/.*#\1#p' | sort -uV)"
newest="$(echo "$versions" | tail -1)"
oldest="$(echo "$versions" | head -1)"
release="$(get "/slurm/$newest/ping" | jq -r '.meta.slurm.release')"
echo "slurm $release, data parsers: ${versions//$'\n'/ }"

capture() { # api-version dir
    local v=$1 dir=$2
    mkdir -p "$dir"
    jq '.paths | keys' "$openapi" > "$dir/openapi-paths.json"
    for ep in ping diag nodes jobs partitions reservations; do
        get "/slurm/$v/$ep" | jq . > "$dir/$ep.json"
    done
    for ep in qos accounts associations; do
        get "/slurmdb/$v/$ep" | jq . > "$dir/$ep.json"
    done
    # Stored batch script of one job (needs AccountingStoreFlags=job_script and an
    # operator/admin token or the job owner). /slurmdb/{v}/job/{id} never fills "script".
    local script_job
    script_job="$(jq -r '[.jobs[] | select(.name == "post-proc") | .job_id] | first // empty' "$dir/jobs.json")"
    if [ -n "$script_job" ]; then
        get "/slurmdb/$v/jobs?show_batch_script=true&step=$script_job" | jq . > "$dir/slurmdb-job.json"
    fi
    docker compose exec -T slurmctld scontrol show topology > "$dir/scontrol-show-topology.txt"
    cp etc/topology.conf "$dir/topology.conf"
    echo "wrote $dir"
}

capture "$newest" "$OUT_ROOT/$release"
if [ "$oldest" != "$newest" ]; then
    capture "$oldest" "$OUT_ROOT/$release-$oldest"
fi
