import { useMemo } from "react";
import { useCluster, useClusterData } from "../api/hooks";
import type { Qos } from "../api/types";
import { DataTable, useSortedRows, type Column } from "../components/DataTable";
import { Drawer, Empty, Facts, LoadError, Loading, Section } from "../components/ui";
import { DASH, fmtClock, fmtInt, fmtLimit, fmtList } from "../lib/format";
import { buildHash, setParams, useRoute } from "../lib/router";
import { formatSort, parseSort, toggleSort } from "../lib/sort";

export function QosView() {
  const { cluster } = useCluster();
  const route = useRoute();
  const res = useClusterData("qos");
  const sort = parseSort(route.params.get("sort"), { key: "priority", desc: true });
  const sel = route.params.get("sel");
  const list = useMemo(() => res.data?.qos ?? [], [res.data]);

  const columns: Column<Qos>[] = useMemo(
    () => [
      { key: "name", header: "QOS", width: 120, render: (q) => <span className="mono">{q.name}</span>, sortValue: (q) => q.name },
      { key: "priority", header: "Priority", width: 84, align: "right", render: (q) => <span className="num">{q.priority === null ? DASH : fmtInt(q.priority)}</span>, sortValue: (q) => q.priority, descFirst: true },
      { key: "wall", header: "Max wall", width: 100, align: "right", render: (q) => <span className="num">{q.max_wall_s === null ? DASH : fmtClock(q.max_wall_s)}</span>, sortValue: (q) => q.max_wall_s, descFirst: true },
      { key: "factor", header: "Usage factor", width: 104, align: "right", render: (q) => <span className="num">{q.usage_factor === null ? DASH : q.usage_factor.toString()}</span>, sortValue: (q) => q.usage_factor, descFirst: true },
      { key: "preempt", header: "Preempts", width: 120, render: (q) => <span className="trunc">{fmtList(q.preempt)}</span>, sortValue: (q) => fmtList(q.preempt) },
      { key: "limits", header: "Limits", width: 240, grow: true, render: (q) => <span className="trunc dim" title={limitSummary(q)}>{limitSummary(q) || DASH}</span> },
      { key: "desc", header: "Description", width: 180, render: (q) => <span className="trunc dim">{q.description ?? ""}</span>, sortValue: (q) => q.description },
    ],
    [],
  );
  const rows = useSortedRows(list, columns, sort);

  if (!res.data) {
    if (res.error) return <LoadError what="QOS" error={res.error} />;
    return <Loading what="QOS" />;
  }
  const selected = list.find((q) => q.name === sel) ?? null;

  return (
    <div className="table-view">
      <div className="table-view-head">
        <h1 className="vh">Quality of service</h1>
        <span className="toolbar-count num">{fmtInt(list.length)}</span>
      </div>
      {!list.length ? (
        <Empty title="No QOS">The accounting database is not available for this cluster, or it defines no QOS.</Empty>
      ) : (
        <DataTable
          label="QOS"
          rows={rows}
          columns={columns}
          rowKey={(q) => q.name}
          sort={sort}
          onSort={(key, descFirst) => setParams({ sort: formatSort(toggleSort(sort, key, descFirst)) })}
          onRowClick={(q) => setParams({ sel: q.name }, false)}
          selectedKey={sel}
          rowHeight={34}
          maxHeight={2000}
        />
      )}
      {selected ? (
        <Drawer label={`QOS ${selected.name}`} title={<span className="mono">{selected.name}</span>} subtitle={selected.description} onClose={() => setParams({ sel: null }, false)}>
          <Section title="Policy" aside={<a href={buildHash(cluster.id, "jobs", { qos: selected.name })}>jobs</a>}>
            <Facts
              items={[
                ["Priority", selected.priority === null ? null : fmtInt(selected.priority)],
                ["Max wall time", selected.max_wall_s === null ? null : fmtClock(selected.max_wall_s)],
                ["Usage factor", selected.usage_factor === null ? null : String(selected.usage_factor)],
                ["Preempts", fmtList(selected.preempt)],
                ["Preempt mode", fmtList(selected.preempt_mode)],
                ["Flags", selected.flags.join(", ")],
              ]}
            />
          </Section>
          <Section title="Limits">
            {Object.keys(selected.limits ?? {}).length ? (
              <Facts cols={1} items={Object.entries(selected.limits).map(([k, v]) => {
                  const l = fmtLimit(k, v);
                  return [l.label, l.value] as [string, string];
                })} />
            ) : (
              <p className="dim">No limits set.</p>
            )}
          </Section>
        </Drawer>
      ) : null}
    </div>
  );
}

function limitSummary(q: Qos): string {
  return Object.entries(q.limits ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => {
      const l = fmtLimit(k, v);
      return `${l.label} ${l.value}`;
    })
    .join(" · ");
}
