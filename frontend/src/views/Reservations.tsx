import { useMemo } from "react";
import { useCluster, useClusterData } from "../api/hooks";
import type { Reservation } from "../api/types";
import { DataTable, useSortedRows, type Column } from "../components/DataTable";
import { Drawer, Facts, LoadError, Loading, Meter, Pre, Section } from "../components/ui";
import { DASH, fmtDuration, fmtInt, fmtList, fmtRelative, fmtTime } from "../lib/format";
import { buildHash, setParams, useRoute } from "../lib/router";
import { formatSort, parseSort, toggleSort } from "../lib/sort";
import { useNow } from "../lib/clock";

const STATE_ORDER: Record<string, number> = { active: 0, upcoming: 1, past: 2 };

export function ReservationsView() {
  const { cluster } = useCluster();
  const route = useRoute();
  const res = useClusterData("reservations");
  const sort = parseSort(route.params.get("sort"), { key: "state", desc: false });
  const sel = route.params.get("sel");
  const list = useMemo(() => res.data?.reservations ?? [], [res.data]);
  const ref = res.data?.updated_at;

  const columns: Column<Reservation>[] = useMemo(
    () => [
      { key: "name", header: "Reservation", width: 160, render: (r) => <span className="mono trunc">{r.name}</span>, sortValue: (r) => r.name },
      { key: "state", header: "State", width: 96, render: (r) => <span className={`rstate rs-${r.state}`}>{r.state}</span>, sortValue: (r) => STATE_ORDER[r.state] ?? 9 },
      { key: "window", header: "Window", width: 220, grow: true, render: (r) => <Window r={r} />, sortValue: (r) => r.start_time },
      { key: "start", header: "Start", width: 124, render: (r) => <span className="num">{fmtTime(r.start_time, ref)}</span>, sortValue: (r) => r.start_time },
      { key: "end", header: "End", width: 124, render: (r) => <span className="num">{fmtTime(r.end_time, ref)}</span>, sortValue: (r) => r.end_time },
      { key: "nodes", header: "Nodes", width: 70, align: "right", render: (r) => <span className="num">{fmtInt(r.node_count)}</span>, sortValue: (r) => r.node_count, descFirst: true },
      { key: "partition", header: "Partition", width: 90, render: (r) => r.partition ?? <span className="dim">{DASH}</span>, sortValue: (r) => r.partition },
      { key: "who", header: "Users / accounts", width: 160, render: (r) => <span className="trunc">{[fmtList(r.users), fmtList(r.accounts)].filter((x) => x !== DASH).join(" · ") || DASH}</span> },
      { key: "flags", header: "Flags", width: 140, render: (r) => <span className="trunc dim">{r.flags.join(", ")}</span> },
    ],
    [ref],
  );
  const rows = useSortedRows(list, columns, sort, startTie);

  if (!res.data) {
    if (res.error) return <LoadError what="reservations" error={res.error} />;
    return <Loading what="reservations" />;
  }
  const selected = list.find((r) => r.name === sel) ?? null;

  return (
    <div className="table-view">
      <div className="table-view-head">
        <h1 className="vh">Reservations</h1>
        <span className="toolbar-count num">
          {fmtInt(list.filter((r) => r.state === "active").length)} active · {fmtInt(list.filter((r) => r.state === "upcoming").length)} upcoming
        </span>
      </div>
      <DataTable
        label="Reservations"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.name}
        sort={sort}
        onSort={(key, descFirst) => setParams({ sort: formatSort(toggleSort(sort, key, descFirst)) })}
        onRowClick={(r) => setParams({ sel: r.name }, false)}
        selectedKey={sel}
        rowHeight={36}
        maxHeight={2000}
        rowClass={(r) => (r.state === "past" ? "faded" : undefined)}
        empty="No reservations."
      />
      {selected ? (
        <Drawer
          label={`Reservation ${selected.name}`}
          title={<span className="mono">{selected.name}</span>}
          subtitle={<span className={`rstate rs-${selected.state}`}>{selected.state}</span>}
          onClose={() => setParams({ sel: null }, false)}
        >
          <Section title="Window">
            <Window r={selected} wide />
            <Facts
              items={[
                ["Start", fmtTime(selected.start_time)],
                ["End", fmtTime(selected.end_time)],
                ["Duration", selected.start_time && selected.end_time ? fmtDuration(selected.end_time - selected.start_time) : null],
              ]}
            />
          </Section>
          <Section
            title="Scope"
            aside={selected.nodes ? <a href={buildHash(cluster.id, "nodes", { hosts: selected.nodes })}>show on map</a> : null}
          >
            <Facts
              items={[
                ["Nodes", fmtInt(selected.node_count)],
                ["Partition", selected.partition],
                ["Users", fmtList(selected.users)],
                ["Accounts", fmtList(selected.accounts)],
                ["Flags", selected.flags.join(", ")],
              ]}
            />
            <Facts
              cols={1}
              items={[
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

const startTie = (r: Reservation) => r.start_time;

/** Progress through the window for active reservations, countdown for upcoming ones. */
function Window({ r, wide }: { r: Reservation; wide?: boolean }) {
  const now = useNow();
  if (!r.start_time || !r.end_time) return <span className="dim">{DASH}</span>;
  if (r.state === "active") {
    const f = (now - r.start_time) / Math.max(1, r.end_time - r.start_time);
    return (
      <span className={`cell-meter wide${wide ? " big" : ""}`}>
        <Meter value={f} tone="run" label="Reservation elapsed" />
        <span className="num">ends {fmtRelative(r.end_time, now)}</span>
      </span>
    );
  }
  if (r.state === "upcoming") return <span className="num">starts {fmtRelative(r.start_time, now)}</span>;
  return <span className="num dim">ended {fmtRelative(r.end_time, now)}</span>;
}
