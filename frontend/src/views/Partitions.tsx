import { useMemo } from "react";
import { useCluster, useClusterData } from "../api/hooks";
import { NODE_STATES, type Partition } from "../api/types";
import { DataTable, useSortedRows, type Column } from "../components/DataTable";
import { Drawer, Facts, LoadError, Loading, Meter, Pre, Section, UsageRow } from "../components/ui";
import { stateStyle } from "../lib/colors";
import { DASH, fmtClock, fmtInt, fmtList, fmtPct, ratio } from "../lib/format";
import { buildHash, setParams, useRoute } from "../lib/router";
import { formatSort, parseSort, toggleSort } from "../lib/sort";
import { useTheme } from "../lib/theme";

export function PartitionsView() {
  const { cluster } = useCluster();
  const route = useRoute();
  const { theme } = useTheme();
  const res = useClusterData("partitions");
  const sort = parseSort(route.params.get("sort"), { key: "name", desc: false });
  const sel = route.params.get("sel");
  const parts = useMemo(() => res.data?.partitions ?? [], [res.data]);

  const columns: Column<Partition>[] = useMemo(
    () => [
      {
        key: "name",
        header: "Partition",
        width: 140,
        render: (p) => (
          <span className="pname">
            <span className="mono">{p.name}</span>
            {p.default ? <span className="badge">default</span> : null}
          </span>
        ),
        sortValue: (p) => p.name,
      },
      { key: "state", header: "State", width: 80, render: (p) => <span className={p.state.toUpperCase() === "UP" ? "" : "warn-text"}>{p.state.toLowerCase()}</span>, sortValue: (p) => p.state },
      { key: "nodes", header: "Nodes", width: 70, align: "right", render: (p) => <span className="num">{fmtInt(p.node_count)}</span>, sortValue: (p) => p.node_count, descFirst: true },
      {
        key: "states",
        header: "Node states",
        width: 160,
        grow: true,
        render: (p) => <MiniStack counts={p.usage.nodes_by_state} theme={theme} />,
      },
      {
        key: "cpu",
        header: "CPU",
        width: 150,
        render: (p) => <UsageCell alloc={p.usage.cpus.alloc} total={p.usage.cpus.total} tone="cpu" />,
        sortValue: (p) => ratio(p.usage.cpus.alloc, p.usage.cpus.total),
        descFirst: true,
      },
      {
        key: "gpu",
        header: "GPU",
        width: 150,
        render: (p) => (p.usage.gpus.total ? <UsageCell alloc={p.usage.gpus.alloc} total={p.usage.gpus.total} tone="gpu" /> : <span className="dim">{DASH}</span>),
        sortValue: (p) => (p.usage.gpus.total ? ratio(p.usage.gpus.alloc, p.usage.gpus.total) : null),
        descFirst: true,
      },
      { key: "running", header: "Running", width: 86, align: "right", render: (p) => <span className="num">{fmtInt(p.usage.jobs.running)}</span>, sortValue: (p) => p.usage.jobs.running, descFirst: true },
      { key: "pending", header: "Pending", width: 86, align: "right", render: (p) => <span className="num">{fmtInt(p.usage.jobs.pending)}</span>, sortValue: (p) => p.usage.jobs.pending, descFirst: true },
      { key: "max", header: "Max time", width: 96, align: "right", render: (p) => <span className="num">{p.max_time_s === null ? "unlimited" : fmtClock(p.max_time_s)}</span>, sortValue: (p) => p.max_time_s ?? Number.MAX_SAFE_INTEGER, descFirst: true },
      { key: "tier", header: "Tier", width: 56, align: "right", render: (p) => <span className="num">{p.priority_tier ?? DASH}</span>, sortValue: (p) => p.priority_tier, descFirst: true },
    ],
    [theme],
  );
  const rows = useSortedRows(parts, columns, sort);

  if (!res.data) {
    if (res.error) return <LoadError what="partitions" error={res.error} />;
    return <Loading what="partitions" />;
  }
  const selected = parts.find((p) => p.name === sel) ?? null;

  return (
    <div className="table-view">
      <div className="table-view-head">
        <h1 className="vh">Partitions</h1>
        <span className="toolbar-count num">{fmtInt(parts.length)}</span>
      </div>
      <DataTable
        label="Partitions"
        rows={rows}
        columns={columns}
        rowKey={(p) => p.name}
        sort={sort}
        onSort={(key, descFirst) => setParams({ sort: formatSort(toggleSort(sort, key, descFirst)) })}
        onRowClick={(p) => setParams({ sel: p.name }, false)}
        selectedKey={sel}
        rowHeight={38}
        maxHeight={2000}
        empty="No partitions."
      />
      {selected ? (
        <Drawer label={`Partition ${selected.name}`} title={<span className="mono">{selected.name}</span>} subtitle={selected.state.toLowerCase()} onClose={() => setParams({ sel: null }, false)}>
          <Section
            title="Usage"
            aside={
              <>
                <a href={buildHash(cluster.id, "nodes", { partition: selected.name })}>nodes</a> · <a href={buildHash(cluster.id, "jobs", { partition: selected.name })}>jobs</a>
              </>
            }
          >
            <div className="usage">
              <UsageRow label="CPU" alloc={selected.usage.cpus.alloc} total={selected.usage.cpus.total} tone="cpu" fmt={fmtInt} />
              {selected.usage.gpus.total ? <UsageRow label="GPU" alloc={selected.usage.gpus.alloc} total={selected.usage.gpus.total} tone="gpu" fmt={fmtInt} /> : null}
            </div>
            <MiniStack counts={selected.usage.nodes_by_state} theme={theme} legend />
          </Section>
          <Section title="Settings">
            <Facts
              items={[
                ["Default", selected.default === null ? "unknown" : selected.default ? "yes" : "no"],
                ["Nodes", fmtInt(selected.node_count)],
                ["CPUs", fmtInt(selected.cpus_total)],
                ["Max time", selected.max_time_s === null ? "unlimited" : fmtClock(selected.max_time_s)],
                ["Default time", fmtClock(selected.default_time_s)],
                ["Priority tier", selected.priority_tier === null ? null : fmtInt(selected.priority_tier)],
                ["QOS", selected.qos],
                ["Running jobs", fmtInt(selected.usage.jobs.running)],
                ["Pending jobs", fmtInt(selected.usage.jobs.pending)],
              ]}
            />
            <Facts
              cols={1}
              items={[
                ["Allowed accounts", fmtList(selected.allow_accounts)],
                ["Allowed QOS", fmtList(selected.allow_qos)],
                ["Node list", selected.nodes ? <Pre>{selected.nodes}</Pre> : null],
                ["TRES", selected.tres ? <Pre>{selected.tres}</Pre> : null],
              ]}
            />
          </Section>
        </Drawer>
      ) : null}
    </div>
  );
}

function UsageCell(props: { alloc: number; total: number; tone: "cpu" | "gpu" }) {
  const r = ratio(props.alloc, props.total);
  return (
    <span className="cell-meter wide">
      <Meter value={r} tone={props.tone} label={`${props.tone.toUpperCase()} allocated`} />
      <span className="num">{fmtPct(r)}</span>
    </span>
  );
}

function MiniStack(props: { counts: Partial<Record<string, number>>; theme: "light" | "dark"; legend?: boolean }) {
  const entries = NODE_STATES.map((s) => [s, props.counts[s] ?? 0] as const).filter(([, n]) => n > 0);
  const label = entries.map(([s, n]) => `${s} ${n}`).join(", ");
  return (
    <span className="mini-stack-wrap">
      <span className="mini-stack" role="img" aria-label={label || "no nodes"} title={label}>
        {entries.map(([s, n]) => (
          <span key={s} style={{ flexGrow: n, background: stateStyle(s, props.theme).strong }} />
        ))}
      </span>
      {props.legend ? (
        <span className="mini-legend">
          {entries.map(([s, n]) => (
            <span key={s}>
              <span className="sw" style={{ background: stateStyle(s, props.theme).strong }} aria-hidden="true" />
              {stateStyle(s, props.theme).label} <span className="num">{fmtInt(n)}</span>
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
