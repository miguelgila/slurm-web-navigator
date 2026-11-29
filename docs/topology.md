# Topology and layouts

The node map groups nodes in nested boxes. Where the grouping comes from is
set per cluster under `topology:` in the [configuration](configuration.md).

slurmrestd does not expose Slurm's topology, so the dashboard needs a file.
With `source: auto` it uses the first of these that is configured:

1. `layout_file`: your own layout.
2. `file`: Slurm's `topology.conf`.
3. Otherwise nodes are grouped by name (`nid001000`... together, in blocks).

`source: none` shows one flat grid.

## Using topology.conf

Give the dashboard a copy of the cluster's `topology.conf`:

```yaml
topology:
  file: /etc/swn/topology/daint-topology.conf
```

Tree topologies (`SwitchName=... Switches=... Nodes=...`) become nested
switches. Block topologies (`BlockName=... Nodes=...`) become one level of
blocks.

The newer `topology.yaml` format is not read. If your cluster uses it, write a
layout file instead (next section).

## Your own layout

A layout file describes any hierarchy you like: datacenters, rooms, islands,
racks, chassis. Levels can have any name and any depth.

```yaml
levels: [datacenter, island, rack]
tree:
  - name: Lugano
    children:
      - name: island-a
        children:
          - name: rack-01
            nodes: "nid[001000-001063]"
          - name: rack-02
            nodes: "nid[001064-001127]"
      - name: island-b
        children:
          - name: rack-11
            nodes: "nid[002000-002015],nid[003000-003007]"
```

`nodes` uses the same host list syntax as Slurm. Nodes that exist in Slurm but
are not in the layout are shown in a group called `unassigned`, so nothing
goes missing.

```yaml
topology:
  layout_file: /etc/swn/topology/daint-layout.yaml
```

## In Kubernetes

The Helm chart can mount these files for you:

```yaml
topologyFiles:
  daint-layout.yaml: |
    levels: [island, rack]
    tree:
      - name: island-a
        children:
          - { name: rack-01, nodes: "nid[001000-001063]" }
```

They appear under `/etc/swn/topology/`.
