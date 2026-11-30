# Configuration

Slurm Web Navigator reads one YAML file. Its path comes from `SWN_CONFIG`
(default `/etc/swn/config.yaml`).

What is used, in order:

1. `SWN_DEMO=1`: a demo cluster, whatever else is set.
2. The config file, if it exists.
3. The `SWN_SLURMRESTD_*` variables (one cluster, see below).
4. Nothing configured: a demo cluster.

## Config file

```yaml
server:
  poll_interval: 20            # seconds between refreshes, default for all clusters
  jobs_interval: null          # seconds between reads of the job list; null: every poll
  accounting_interval: 600     # seconds between reads of QOS and accounts (see "Refresh intervals")
  show_job_commands: true      # show the command line of jobs
  show_job_scripts: true       # show the batch script of jobs (see "Job scripts")

clusters:
  - id: daint                  # used in URLs; letters, digits, dashes
    name: Daint                # label of the tab
    description: Production system
    slurmrestd:
      url: http://slurmrestd.example:6820
      api_version: auto        # or a fixed one, e.g. v0.0.42
      user: swn
      token_file: /etc/swn/secrets/daint.token
      verify_tls: true
      ca_file: null            # CA bundle for https with a private CA
      timeout: 30
    poll_interval: 30          # optional, overrides the default
    jobs_interval: 60          # optional, overrides the default
    accounting_interval: 900   # optional, overrides the default
    topology:
      source: auto             # auto | file | layout | inferred | none
      file: /etc/swn/topology/daint-topology.conf
      layout_file: null
    gpu_models:                # only for GPUs Slurm reports without a type (see "GPU models")
      gh: gh200                # node feature: GPU model
      a100: a100

  - id: eiger
    name: Eiger
    slurmrestd:
      url: https://eiger-rest.example
      user: swn
      token_env: EIGER_TOKEN

  - id: demo
    name: Demo
    demo: { nodes: 5000 }      # a made-up cluster, no slurmrestd needed
```

## Refresh intervals

Every `poll_interval` seconds the dashboard asks slurmrestd for nodes,
partitions and reservations.

The job list is the most expensive request: on a large cluster slurmrestd can
need many seconds to answer it. It is read every `jobs_interval` seconds. Leave
it unset (or `null`) to read it on every poll; a value below `poll_interval`
also means every poll. Between reads the last list is shown, and the progress
of running jobs keeps moving. The Jobs page says how old the list is.

QOS, accounts and associations come from accounting (slurmdbd). They rarely
change, and on a large site associations alone can keep slurmrestd busy for
seconds, so they are read only every `accounting_interval` seconds (default
600, that is 10 minutes). The account tree still shows live running and
pending job counts: those come from the job list. If accounting does not
answer, the last good answer is kept and asked for again on the next poll.

The dashboard also protects slurmrestd on its own. After a request has taken
some time, it leaves slurmrestd alone for four times as long before asking
again. If the job list takes 20 seconds, it is read at most about every 100
seconds, whatever `jobs_interval` says; the log tells you when that happens.
Answers that come back in a fraction of a second change nothing.

## Tokens

Give each cluster exactly one of these:

| Setting | Meaning |
|---|---|
| `token_file` | File holding the JWT. Read again on every poll, so you can rotate it without a restart. |
| `token_env` | Name of an environment variable holding the JWT. |
| `token` | The JWT itself, in the config file. Fine for a test. |
| `jwt_key_file` | Slurm's HS256 key (`jwt_hs256.key`). The dashboard signs its own short-lived tokens for `user`, so nothing expires. Read the warning below. |

**About `jwt_key_file`:** whoever holds that key can create a token for any
Slurm user, including root. Only use it if you accept having the key in the
dashboard's pod, and prefer a plain token otherwise.

A token from `scontrol token username=swn lifespan=31536000` lasts a year. The
user only needs to be able to read: an ordinary account is enough, although an
ordinary user may not see other users' jobs if `PrivateData` is set in Slurm.

## One cluster with environment variables

| Variable | Meaning |
|---|---|
| `SWN_SLURMRESTD_URL` | slurmrestd address |
| `SWN_SLURMRESTD_USER` | Slurm user name |
| `SWN_SLURMRESTD_TOKEN` | JWT for that user |
| `SWN_CLUSTER_NAME` | Label of the tab (default `Slurm`) |

## Other variables

| Variable | Meaning |
|---|---|
| `SWN_CONFIG` | Path of the config file |
| `SWN_DEMO` | `1` forces demo mode |
| `SWN_PORT` | Port to listen on (default 8080) |
| `SWN_STATIC_DIR` | Where the built UI lives (default `/app/static`) |
| `SWN_ACCESS_LOG` | `1` logs every HTTP request (off by default) |
| `SWN_API_DOCS` | `1` serves the API reference at `/api/docs` (off by default) |

## Who can see what

The dashboard has no login. Everyone who can open it sees the same data as the
Slurm user behind the token, including job command lines and batch scripts.
People sometimes put passwords in those. To hide them:

```yaml
server:
  show_job_commands: false
  show_job_scripts: false
```

## Job scripts

The job details can show the batch script. Two things must be true on the
Slurm side:

- Slurm keeps the scripts: `AccountingStoreFlags=job_script` in `slurm.conf`.
  Jobs submitted before that was set have no script.
- The dashboard's Slurm user may read them. An ordinary user only sees the
  scripts of its own jobs. To see everyone's, the user needs the Operator
  level:

  ```sh
  sacctmgr modify user where name=swn set AdminLevel=Operator
  ```

  Slurm has no read-only level for this: an Operator can also change things in
  Slurm. The dashboard never does, but its token could. Decide whether that is
  acceptable for you; without it everything else still works, and scripts show
  as not available.

Scripts are fetched only when someone opens one, not on every refresh.

## GPU models

The dashboard names GPUs after their Slurm type: `Gres=gpu:gh200:4` shows as
`gh200`. If a cluster declares them without a type (`Gres=gpu:4`), they show
as plain `gpu`. When the model is visible in the node features, `gpu_models`
names them:

```yaml
clusters:
  - id: daint
    gpu_models:
      gh: gh200
      a100: a100
```

- It only renames untyped GPUs. GPUs with a type in Slurm keep that type.
- For each node, the first entry whose feature the node has wins, in the order
  written. Features must match exactly, including case.
- A node with none of the features keeps `gpu`.

Model names are shown as written, so use the same spelling as typed GPUs
(lower case, like Slurm's `gh200`) if a cluster has both.

## When a cluster is unreachable

Until the first successful refresh the tab shows the cluster as down, with the
error, and no data.

After that, the tab stays, with the last data it had and a warning showing the error.
The other clusters are not affected. If accounting (slurmdbd) is not
available, QOS and accounts are simply empty.
