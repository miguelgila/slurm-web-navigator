# Test Slurm cluster

A throwaway, real Slurm cluster in Docker for developing and testing against
slurmrestd. Not for production: keys are generated per volume, passwords are fixed.

What you get:

- Slurm 25.11.9 built from the SchedMD tarball (`SLURM_VERSION` build arg), Debian bookworm.
- mariadb, slurmdbd, slurmctld, slurmrestd (JWT auth) on `localhost:6820`.
- 72 nodes, all `slurmd -N <name>` processes inside one `compute` container
  (Slurm built with `--enable-multiple-slurmd`). Jobs really run there (as `sleep`).
  - `nid[001000-001047]` CPU only, 64 cores, 256 GB
  - `nid[002000-002015]` GH200, 288 cores, 4 GPUs (`gpu:gh200:4`)
  - `nid[003000-003007]` A100, 128 CPUs, 8 GPUs (`gpu:a100:8`)
  - `nid002015` and `nid003007` never start a slurmd, so they show as not responding.
- GPUs are fake: `/dev/fakegpuN` are copies of `/dev/null`. Slurm schedules and accounts
  them (`gres_used`, `tres_used`, `gres/gpu:<type>` TRES) but nothing can use them.
- No cgroups (`CgroupPlugin=disabled`, `proctrack/linuxproc`): limits are tracked, not enforced.
- Partitions `normal` (default), `debug`, `gpu-gh200`, `gpu-a100`; tree topology in
  [etc/topology.conf](etc/topology.conf) (leaf switches under two spines).

## Start

```sh
cd dev/slurm
docker compose up -d --build     # first build takes about 2 minutes
docker compose exec slurmctld sinfo
```

Configuration lives in `etc/` and is copied into the containers at start, so after
editing it a `docker compose restart` is enough (no rebuild).
Another release: `SLURM_VERSION=25.05.9 docker compose up -d --build` (only 25.11.9 has been tested).

## Seed

```sh
./seed.sh
```

Creates QOS, a 3-level account tree with users (`alice` ... `heidi`, plus `swn`),
two reservations (one active, one tomorrow), drained/down nodes, and about 55 jobs:
whole-node, partial (MIXED nodes), 1 and 2 GPU jobs, arrays, and pending jobs with
reasons Resources, Priority, QOS limits, held, dependency and begin time.
Some jobs (`post-proc`, `ft-medium`, `sweep` array, `lattice-xl`, `quick-ok`) are submitted
from the batch scripts in `scripts/jobs/`; the rest use `--wrap`. `swn` gets
`AdminLevel=Operator` so it can read every stored job script.
Running it again only refreshes accounting objects; `./seed.sh --force` submits the
workload again. Jobs sleep for a day.

## Token and HS256 key

```sh
./token.sh                 # JWT for user swn, valid 24 h
./token.sh alice 3600      # other user, lifespan in seconds
./token.sh --key           # the HS256 key, base64 (decode to get the raw key file)
```

The raw key is `/etc/slurm/jwt_hs256.key` in the `slurmctld` container
(`docker compose cp slurmctld:/etc/slurm/jwt_hs256.key .`).

## Query slurmrestd

```sh
TOKEN=$(./token.sh)
curl -s -H "X-SLURM-USER-NAME: swn" -H "X-SLURM-USER-TOKEN: $TOKEN" \
    http://localhost:6820/slurm/v0.0.44/nodes | jq '.nodes[0]'
curl -s -H "X-SLURM-USER-NAME: swn" -H "X-SLURM-USER-TOKEN: $TOKEN" \
    http://localhost:6820/slurmdb/v0.0.44/associations | jq '.associations | length'
```

Job batch scripts are stored in accounting (`AccountingStoreFlags=job_script,job_comment`)
and only come back from the slurmdb jobs list with a job filter:

```sh
curl -s -H "X-SLURM-USER-NAME: swn" -H "X-SLURM-USER-TOKEN: $TOKEN" \
    "http://localhost:6820/slurmdb/v0.0.44/jobs?show_batch_script=true&step=4" | jq -r '.jobs[0].script'
```

Data parser versions offered by 25.11: v0.0.41 to v0.0.44. Set `SLURMRESTD_PORT` to
publish on another host port.

## Capture fixtures

```sh
./capture.sh
```

Writes `fixtures/slurmrestd/<release>/` (newest API) and `<release>-<oldest API>/`.
`slurmdb-job.json` there is the stored script of the `post-proc` job.
Needs `curl` and `jq` on the host.

## Stop and clean

```sh
docker compose down -v     # remove containers and keys; next start is a fresh, empty cluster
```

## Troubleshooting

- `docker compose logs slurmctld` (slurmctld, slurmdbd and slurmrestd log to stdout).
- slurmd logs: `docker compose exec compute tail /var/log/slurm/slurmd-nid001000.log`.
- slurmctld must start after `compute` exists, because it resolves every node address at
  start. Compose handles that; if you restart `compute` alone, restart `slurmctld` too.
