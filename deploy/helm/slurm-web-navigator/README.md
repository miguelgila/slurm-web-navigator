# slurm-web-navigator Helm chart

Deploys Slurm Web Navigator, a read-only dashboard for one or more Slurm
clusters. It reads everything from slurmrestd; browsers only talk to the
dashboard.

## Install

```sh
helm install swn oci://ghcr.io/miguelgila/charts/slurm-web-navigator \
  --namespace swn --create-namespace
kubectl -n swn port-forward svc/swn-slurm-web-navigator 8080:80
# browse to http://127.0.0.1:8080
```

With no configuration it runs in demo mode with a synthetic cluster, so you
can look around before wiring up Slurm. Pin a release with `--version 1.2.3`.

## Connect a cluster

1. Get a token for a read-only Slurm user on the slurmrestd host:

   ```sh
   scontrol token username=swn lifespan=31536000
   ```

   `lifespan` is in seconds. Make sure `AuthAltTypes=auth/jwt` is set in
   `slurm.conf` and `slurmdbd.conf`.

2. Store it in a Secret. Every key of the Secret becomes a file in
   `/etc/swn/secrets`:

   ```sh
   kubectl -n swn create secret generic swn-tokens \
     --from-literal=daint.token='eyJhbGciOi...'
   ```

3. Point the chart at it, in a `my-values.yaml`:

   ```yaml
   secrets:
     existingSecret: swn-tokens
   config:
     clusters:
       - id: daint
         name: Daint
         slurmrestd:
           url: http://slurmrestd.example:6820
           user: swn
           token_file: /etc/swn/secrets/daint.token
   ```

   ```sh
   helm upgrade --install swn oci://ghcr.io/miguelgila/charts/slurm-web-navigator \
     -n swn -f my-values.yaml
   ```

For quick tests you can put the token straight into the values instead of
creating a Secret yourself (the chart then creates one):

```yaml
secrets:
  tokens:
    daint.token: "eyJhbGciOi..."
```

Pods restart automatically when `config`, `topologyFiles` or inline
`secrets.tokens` change.

To rotate a token kept in `existingSecret`, update the Secret. Kubernetes
refreshes the mounted file within about a minute and the dashboard reads
`token_file` again on every poll, so no restart is needed. Tokens passed as
environment variables (`token_env`, `env`) are only read at start: run
`kubectl rollout restart deploy/swn-slurm-web-navigator` after changing those.

## Several clusters

Each entry in `config.clusters` becomes one tab in the UI. Clusters are
independent; this is not Slurm federation.

```yaml
secrets:
  existingSecret: swn-tokens        # keys: daint.token, eiger.token, eiger-ca.pem

topologyFiles:
  daint-topology.conf: |
    SwitchName=s0 Nodes=nid[001000-001063]
    SwitchName=s1 Nodes=nid[001064-001127]
    SwitchName=top Switches=s[0-1]

config:
  server:
    poll_interval: 20
  clusters:
    - id: daint
      name: Daint
      slurmrestd:
        url: http://slurmrestd.daint.example:6820
        user: swn
        token_file: /etc/swn/secrets/daint.token
      topology:
        source: file
        file: /etc/swn/topology/daint-topology.conf
    - id: eiger
      name: Eiger
      slurmrestd:
        url: https://slurmrestd.eiger.example:6820
        user: swn
        token_file: /etc/swn/secrets/eiger.token
        ca_file: /etc/swn/secrets/eiger-ca.pem
      poll_interval: 60
```

`config` is copied verbatim into the app config file, so every option in
[docs/configuration.md](https://github.com/miguelgila/slurm-web-navigator/blob/main/docs/configuration.md)
works here, for example `server.show_job_commands`.

## Main values

| Value | Default | Description |
|---|---|---|
| `image.repository` | `ghcr.io/miguelgila/slurm-web-navigator` | Image to run |
| `image.tag` | chart `appVersion` | Image tag |
| `image.digest` | `""` | Pin by digest, wins over `tag` |
| `replicaCount` | `1` | Keep at 1: each pod polls Slurm itself |
| `config` | `{server: {poll_interval: 20}, clusters: []}` | App configuration; empty `clusters` writes no config file, so the app runs in demo mode (or uses `SWN_SLURMRESTD_*` from `env`) |
| `secrets.existingSecret` | `""` | Secret mounted at `/etc/swn/secrets` |
| `secrets.tokens` | `{}` | Inline `filename: content` map; the chart creates the Secret |
| `topologyFiles` | `{}` | `filename: content` map mounted at `/etc/swn/topology` |
| `env`, `envFrom` | `[]` | Extra environment, e.g. `token_env` variables |
| `extraVolumes`, `extraVolumeMounts` | `[]` | Extra mounts, e.g. a CA bundle |
| `service.type`, `service.port` | `ClusterIP`, `80` | Service settings |
| `ingress.enabled` | `false` | Create an Ingress. The dashboard has no login: anyone who reaches it sees node, user, account and job names |
| `ingress.className` | `""` | IngressClass name |
| `ingress.hosts` | `swn.example.com` `/` | Hosts and paths |
| `ingress.tls` | `[]` | TLS secrets and hosts |
| `ingress.annotations` | `{}` | e.g. cert-manager issuer |
| `resources` | 50m CPU, 128Mi request, 1Gi limit | See [Sizing](#sizing) |
| `networkPolicy.enabled` | `false` | Create a NetworkPolicy |
| `networkPolicy.ingressFrom` | `[]` | Allowed sources; empty means anyone. The `helm test` pod is always allowed |
| `networkPolicy.egress` | `[]` | Egress rules; empty means unrestricted, DNS is always allowed |
| `podSecurityContext`, `securityContext` | non-root 10001, read-only root, no capabilities, RuntimeDefault seccomp | Hardened by default |

See `values.yaml` for the rest; every value is commented.

## Sizing

Memory grows with the number of jobs slurmrestd returns, much more than with
the number of nodes. Each job record from slurmrestd is about 10 KB of JSON,
so 20,000 jobs are about 200 MB per poll before parsing. While parsing, the
raw data, the parsed data and the old and new snapshots exist together, so the
peak is several times that.

The 1Gi default limit suits small and medium clusters. For tens of thousands of
jobs, raise `resources.limits.memory`. Then watch the pod for a few polls with
`kubectl top pod` and leave headroom over the peak. If the pod is OOMKilled,
raise the limit again. A longer `poll_interval` lowers CPU use, but not peak
memory.

## Check a deployment

```sh
helm test swn -n swn
```

The test pod calls `/api/health` and `/api/clusters` through the Service.
