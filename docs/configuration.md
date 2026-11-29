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
  show_job_commands: false     # show the command line of jobs (they may contain secrets)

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
    topology:
      source: auto             # auto | file | layout | inferred | none
      file: /etc/swn/topology/daint-topology.conf
      layout_file: null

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
Slurm user behind the token. Job command lines are left out unless
`server.show_job_commands` is `true`, because people put passwords in them.

## When a cluster is unreachable

Until the first successful refresh the tab shows the cluster as down, with the
error, and no data.

After that, the tab stays, with the last data it had and a warning showing the error.
The other clusters are not affected. If accounting (slurmdbd) is not
available, QOS and accounts are simply empty.
