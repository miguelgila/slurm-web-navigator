# Slurm Web Navigator

A small, read-only web dashboard for Slurm clusters. It talks to
[slurmrestd](https://slurm.schedmd.com/rest.html) and shows what the cluster is
doing: nodes, jobs, partitions, reservations, QOS and accounts.

![Node map of the demo cluster](docs/img/nodes.png)

## What it does

- **Node map** that follows your topology (switches from `topology.conf`, or
  your own layout such as datacenter / island / rack). Each node shows its
  state, how much of its CPU is allocated and how many of its GPUs are in use,
  so a half-used GH200 or A100 node looks different from a full one.
- **Jobs** with filters, sorting and live progress bars, and the batch script
  of each job.
- **Accounts** as a tree, with the running jobs, CPUs and GPUs of every branch.
- **Partitions, reservations and QOS** with their limits and usage.
- **Several clusters** in one deployment, one tab each.
- Built for clusters with thousands of nodes.

It is one container with no database and no other services. Browsers never
talk to Slurm: the backend polls slurmrestd (every 20 seconds by default) and
serves the latest snapshot.

There is no login yet and nothing can be changed from the UI. Anyone who can
reach it can see node names, user names, accounts and job names, so put it
behind your own access control if that is sensitive. Job command lines and
scripts are shown too; they can be
[turned off](docs/configuration.md#who-can-see-what).

## Try it

```sh
docker run --rm -p 8080:8080 ghcr.io/miguelgila/slurm-web-navigator:edge
```

Open <http://localhost:8080>. With no configuration it starts in demo mode,
with a made-up 5,000-node cluster.

## Connect it to a cluster

You need the slurmrestd URL and a JWT for a user that may read the cluster
(`scontrol token username=swn lifespan=31536000`). slurmrestd needs
`AuthAltTypes=auth/jwt` in `slurm.conf` and `slurmdbd.conf`.

For one cluster, environment variables are enough:

```sh
docker run --rm -p 8080:8080 \
  -e SWN_CLUSTER_NAME=Daint \
  -e SWN_SLURMRESTD_URL=http://slurmrestd.example:6820 \
  -e SWN_SLURMRESTD_USER=swn \
  -e SWN_SLURMRESTD_TOKEN=eyJhbGciOi... \
  ghcr.io/miguelgila/slurm-web-navigator:edge
```

For several clusters, topology files and everything else, use a config file:
see [docs/configuration.md](docs/configuration.md) and
[docs/topology.md](docs/topology.md).

## Kubernetes

```sh
helm install swn oci://ghcr.io/miguelgila/charts/slurm-web-navigator \
  --namespace swn --create-namespace
```

The chart has an Ingress, takes the same configuration under `config:` and
reads tokens from a Secret. Details are in the
[chart README](deploy/helm/slurm-web-navigator/README.md).

## Development

```
backend/     Python (FastAPI): polls slurmrestd, serves the API and the UI
frontend/    React + TypeScript UI
deploy/helm/ Helm chart
dev/slurm/   A real Slurm cluster in Docker, for testing
fixtures/    slurmrestd responses captured from that cluster
```

```sh
make dev-backend    # API on :8080, demo mode
make dev-frontend   # UI on :5173, proxies /api to :8080
make test lint
make image run      # build the container and run it
```

To test against a real Slurm without a real cluster, see
[dev/slurm/README.md](dev/slurm/README.md).

Images and the chart are built and published by GitHub Actions: every push to
`main` publishes the `edge` image, and a `v*` tag publishes a release.

## Good to know

- Tested against Slurm 25.11 (slurmrestd API v0.0.41 to v0.0.44). The API
  version is detected automatically.
- Tested on real hardware up to about 950 nodes. Larger sizes have only been
  tried with the made-up demo cluster (5,000 nodes).
- slurmrestd does not expose the network topology, so the node map needs a
  `topology.conf` or a layout file. Without one, nodes are grouped by name.
- slurmrestd looks up the name of every client that connects. If reverse DNS
  for the dashboard's address hangs, every request to slurmrestd takes several
  seconds.
- GPUs declared without a type (`gpu:4`) can be named from node features with
  `gpu_models` (see [configuration](docs/configuration.md#gpu-models)).

## License

Apache-2.0. See [LICENSE](LICENSE).
