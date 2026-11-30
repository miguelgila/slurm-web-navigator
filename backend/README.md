# Slurm Web Navigator backend

FastAPI service that polls slurmrestd for each configured cluster, keeps an
in-memory snapshot and serves it read-only under `/api`. It also serves the
built frontend from `SWN_STATIC_DIR` (default `/app/static`).

## Run locally

Python 3.12 or newer.

```sh
cd backend
python3.12 -m venv .venv            # or: uv venv -p 3.12 .venv
.venv/bin/pip install -e '.[dev]'   # or: uv pip install -p .venv/bin/python -e '.[dev]'
.venv/bin/swn                       # http://localhost:8080
```

With no configuration it starts a synthetic 5000 node demo cluster.
Try `curl localhost:8080/api/clusters`. Interactive API docs are under
`/api/docs` when started with `SWN_API_DOCS=1`.

Configuration is picked in this order:

1. `SWN_DEMO=1`: demo cluster only.
2. The YAML file at `SWN_CONFIG` (default `/etc/swn/config.yaml`, used if it exists).
3. `SWN_SLURMRESTD_URL` (+ `SWN_SLURMRESTD_TOKEN`, `SWN_SLURMRESTD_USER`,
   `SWN_CLUSTER_NAME`): a single cluster.
4. Otherwise the demo cluster.

Other environment variables: `SWN_PORT` (default 8080), `SWN_STATIC_DIR`,
`SWN_VERSION` (reported by `/api/version`, set in the image), `SWN_API_DOCS`.

Example pointing at a real slurmrestd:

```yaml
clusters:
  - id: test
    name: Test
    slurmrestd:
      url: http://localhost:6820
      user: swn
      token_file: /tmp/swn.token   # re-read on every poll, "SLURM_JWT=" prefix is accepted
```

```sh
SWN_CONFIG=./config.yaml .venv/bin/swn
```

## Job command lines and scripts

Job details show the command, `submit_line` and comment from slurmctld. Batch scripts
come from accounting on demand (`GET /api/clusters/{id}/jobs/{job_id}/script`), only for
jobs in the current snapshot, cached per cluster. Both can contain secrets and can be
turned off:

```yaml
server:
  show_job_commands: false   # default true
  show_job_scripts: false    # default true
```

Scripts need `AccountingStoreFlags=job_script` in slurm.conf. The token's user only gets
its own jobs' scripts unless it has `AdminLevel=Operator` (which also allows changes).

## Tests and lint

```sh
.venv/bin/pytest
.venv/bin/ruff check .
.venv/bin/ruff format --check .
```

`tests/fixtures/v0.0.42/` holds small hand-written slurmrestd responses.
`tests/test_captures.py` additionally normalises every capture set found in
`fixtures/slurmrestd/<slurm-version>/` at the repository root, and is skipped
when there are none.

## Layout

| Module | Purpose |
| --- | --- |
| `swn/config.py` | YAML / environment configuration and validation |
| `swn/slurmrestd.py` | async client: API version discovery, tokens, fetching |
| `swn/normalize.py` | raw slurmrestd JSON to API shapes (pure functions) |
| `swn/hostlist.py` | Slurm hostlist expand / compress |
| `swn/topology.py` | topology.conf, custom layout YAML, inferred groups |
| `swn/demo.py` | deterministic synthetic cluster emitting slurmrestd-shaped JSON |
| `swn/store.py` | per-cluster poller and pre-serialised snapshots (JSON, gzip, ETag) |
| `swn/app.py` | HTTP routes and static file serving |
