import { useCallback, useDeferredValue, useMemo } from "react";
import { useCluster, useClusterData } from "../api/hooks";
import type { Node } from "../api/types";
import { DataTable, useSortedRows, type Column } from "../components/DataTable";
import { NodeMap } from "../components/NodeMap";
import { NodeDrawer } from "../components/NodeDrawer";
import { Chip, LoadError, Loading, Meter, Segmented } from "../components/ui";
import { bucketColor, catColor, stateStyle } from "../lib/colors";
import { DASH, fmtInt, fmtMem, ratio } from "../lib/format";
import { compressHostlist } from "../lib/hostlist";
import { buildGroups } from "../lib/layout";
import {
  COLOR_MODE_LABELS,
  COLOR_MODES,
  EMPTY_NODE_FILTER,
  MAX_CELL,
  MIN_CELL,
  gpuTotals,
  isFilterActive,
  legendEntries,
  nodeFacets,
  nodePredicate,
  nodesStateParams,
  readNodesState,
  type ColorMode,
  type NodesViewState,
} from "../lib/nodes";
import { setParams, useRoute } from "../lib/router";
import { formatSort, parseSort, toggleSort } from "../lib/sort";
import { useTheme } from "../lib/theme";
import { useDebouncedParam } from "../lib/useDebouncedParam";

export function NodesView() {
  const route = useRoute();
  const { cluster } = useCluster();
  const { theme } = useTheme();
  const state = readNodesState(route.params);
  const nodesRes = useClusterData("nodes");
  const topoRes = useClusterData("topology");

  const update = useCallback((s: Parameters<typeof nodesStateParams>[0], replace = true) => setParams(nodesStateParams(s), replace), []);

  // Search typing stays responsive: the URL (and the input) update immediately, filtering follows deferred.
  const [q, setQ] = useDebouncedParam(state.filter.q, (v) => update({ filter: { q: v } }));
  const [cellText, setCellText] = useDebouncedParam(String(state.cell), (v) => update({ cell: Number(v) }));
  const cell = Math.max(MIN_CELL, Math.min(MAX_CELL, Number(cellText) || state.cell));
  const setCell = (c: number) => setCellText(String(Math.max(MIN_CELL, Math.min(MAX_CELL, Math.round(c)))));
  const deferredQ = useDeferredValue(q);

  const nodes = useMemo(() => nodesRes.data?.nodes ?? [], [nodesRes.data]);
  const facets = useMemo(() => nodeFacets(nodes), [nodes]);
  const partitionIndex = useMemo(() => new Map(facets.partitions.map((p, i) => [p, i])), [facets.partitions]);

  const filterKey = JSON.stringify({ ...state.filter, q: deferredQ });
  const filter = useMemo(() => ({ ...state.filter, q: deferredQ }), [filterKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = isFilterActive(filter);

  const match = useMemo(() => {
    if (!active) return null;
    const p = nodePredicate(filter, state.mode);
    const m = new Uint8Array(nodes.length);
    nodes.forEach((n, i) => {
      m[i] = p(n) ? 1 : 0;
    });
    return m;
  }, [nodes, filter, active, state.mode]);

  const matchCount = useMemo(() => (match ? match.reduce((s, v) => s + v, 0) : nodes.length), [match, nodes.length]);

  const collapseKey = state.collapse.join(",");
  const groups = useMemo(() => {
    const tree = topoRes.data?.tree ?? [];
    const names = nodes.map((n) => n.name);
    const visible = state.hide && match ? (i: number) => match[i] === 1 : null;
    return buildGroups(tree, names, new Set(collapseKey ? collapseKey.split(",") : []), visible);
  }, [topoRes.data, nodes, collapseKey, state.hide, match]);

  // Legend counts reflect the other filters but not the legend selection itself.
  const legendBase = useMemo(() => {
    if (!isFilterActive({ ...filter, legend: [] })) return nodes;
    const p = nodePredicate({ ...filter, legend: [] }, state.mode);
    return nodes.filter(p);
  }, [nodes, filter, state.mode]);
  const legend = useMemo(() => legendEntries(legendBase, state.mode, facets.partitions), [legendBase, state.mode, facets.partitions]);

  const filtered = useMemo(() => (match ? nodes.filter((_, i) => match[i]) : nodes), [nodes, match]);

  if (!nodesRes.data) {
    if (nodesRes.error) return <LoadError what="nodes" error={nodesRes.error} />;
    return <Loading what="nodes" />;
  }

  const levels = topoRes.data?.levels ?? [];
  const toggleLegend = (key: string) => {
    const cur = state.filter.legend;
    update({ filter: { legend: cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key] } });
  };

  return (
    <div className="nodes-view">
      <div className="toolbar" role="search" aria-label="Filter nodes">
        <label className="search">
          <span className="sr-only">Search nodes</span>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={q}
            placeholder="nid[001000-001099], gh*, down, a100…"
            onChange={(e) => setQ(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <Select label="Partition" value={state.filter.partition} options={facets.partitions} onChange={(v) => update({ filter: { partition: v } })} />
        <Select label="Feature" value={state.filter.feature} options={facets.features} onChange={(v) => update({ filter: { feature: v } })} />
        {facets.gpuModels.length ? (
          <Select label="GPU" value={state.filter.gpuModel} options={facets.gpuModels} onChange={(v) => update({ filter: { gpuModel: v } })} />
        ) : null}
        {facets.gpuModels.length ? (
          <label className="check">
            <input type="checkbox" checked={state.filter.freeGpu} onChange={(e) => update({ filter: { freeGpu: e.target.checked } })} />
            Free GPUs
          </label>
        ) : null}
        {state.filter.hosts ? (
          <Chip label="nodes" value={state.filter.hosts} onRemove={() => update({ filter: { hosts: "" } })} />
        ) : null}
        {active ? (
          <button type="button" className="btn ghost" onClick={() => update({ filter: EMPTY_NODE_FILTER })}>
            Clear
          </button>
        ) : null}
        <span className="toolbar-count num" aria-live="polite">
          {active ? `${fmtInt(matchCount)} of ${fmtInt(nodes.length)} nodes` : `${fmtInt(nodes.length)} nodes`}
        </span>
      </div>

      <div className="toolbar toolbar-2">
        <Segmented<"grid" | "table">
          label="Layout"
          value={state.layout}
          options={[
            { value: "grid", label: "Map" },
            { value: "table", label: "Table" },
          ]}
          onChange={(v) => update({ layout: v }, false)}
        />
        <label className="field">
          <span>Colour</span>
          <select value={state.mode} onChange={(e) => update({ mode: e.target.value as ColorMode, filter: { legend: [] } })}>
            {COLOR_MODES.map((m) => (
              <option key={m} value={m}>
                {COLOR_MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        {state.layout === "grid" ? (
          <>
            <label className="field density">
              <span>Density</span>
              <input
                type="range"
                min={MIN_CELL}
                max={MAX_CELL}
                value={cell}
                onChange={(e) => setCell(Number(e.target.value))}
                aria-valuetext={`${cell} pixel cells`}
              />
            </label>
            {levels.length ? (
              <div className="levels" role="group" aria-label="Topology levels shown">
                <span className="levels-label">Levels</span>
                {levels.map((lv) => {
                  const on = !state.collapse.includes(lv);
                  return (
                    <button
                      key={lv}
                      type="button"
                      className={`lvl${on ? " on" : ""}`}
                      aria-pressed={on}
                      title={on ? `Fold ${lv} level into its parent` : `Show ${lv} level`}
                      onClick={() => update({ collapse: on ? [...state.collapse, lv] : state.collapse.filter((x) => x !== lv) })}
                    >
                      {lv}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {active ? (
              <label className="check">
                <input type="checkbox" checked={state.hide} onChange={(e) => update({ hide: e.target.checked })} />
                Hide non-matching
              </label>
            ) : null}
          </>
        ) : null}
      </div>

      <Legend
        entries={legend}
        mode={state.mode}
        selected={state.filter.legend}
        onToggle={toggleLegend}
        partitionIndex={partitionIndex}
        theme={theme}
      />

      <div className="nodes-body">
        {state.layout === "grid" ? (
          <NodeMap
            nodes={nodes}
            groups={groups}
            match={match}
            mode={state.mode}
            cell={cell}
            partitionIndex={partitionIndex}
            selected={state.node}
            theme={theme}
            onSelect={(name) => update({ node: name }, false)}
            onGroupClick={(_g, names) => update({ filter: { hosts: compressHostlist(names) } })}
            onCellChange={setCell}
          />
        ) : (
          <NodeTable nodes={filtered} state={state} />
        )}
      </div>
      {state.node ? <NodeDrawer name={state.node} clusterId={cluster.id} onClose={() => update({ node: null }, false)} /> : null}
    </div>
  );
}

function Select(props: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value="">any</option>
        {props.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}

function Legend(props: {
  entries: { key: string; label: string; count: number }[];
  mode: ColorMode;
  selected: string[];
  onToggle: (key: string) => void;
  partitionIndex: ReadonlyMap<string, number>;
  theme: "light" | "dark";
}) {
  const { mode, theme } = props;
  const swatch = (key: string): { bg: string; glyph: string; half?: string } => {
    if (mode === "state") {
      const st = stateStyle(key as Node["state"], theme);
      return { bg: st.strong, glyph: st.glyph, half: st.solid || key === "allocated" ? undefined : st.tint };
    }
    if (mode === "partition") return { bg: key === "none" ? "var(--none)" : catColor(props.partitionIndex.get(key) ?? 0, theme), glyph: "none" };
    if (key === "na" || key === "unknown") return { bg: "var(--na)", glyph: key === "unknown" ? "dot" : "none" };
    if (key === "none") return { bg: "var(--none)", glyph: "none" };
    return { bg: bucketColor(key, theme), glyph: "none" };
  };
  return (
    <div className="legend" role="group" aria-label="Legend, click to filter">
      {props.entries.map((e) => {
        const sw = swatch(e.key);
        const on = props.selected.includes(e.key);
        const dimmed = props.selected.length > 0 && !on;
        return (
          <button
            key={e.key}
            type="button"
            className={`leg${on ? " on" : ""}${dimmed ? " off" : ""}${e.count === 0 ? " zero" : ""}`}
            aria-pressed={on}
            onClick={() => props.onToggle(e.key)}
            title={on ? "Remove from filter" : "Show only this (click more to add)"}
          >
            <span
              className={`sw g-${sw.glyph}`}
              style={{ background: sw.half ? `linear-gradient(to top, ${sw.bg} 55%, ${sw.half} 55%)` : sw.bg }}
              aria-hidden="true"
            />
            <span className="leg-label">{mode === "state" ? stateStyle(e.key as Node["state"], theme).label : e.label}</span>
            <span className="leg-n num">{fmtInt(e.count)}</span>
          </button>
        );
      })}
      {mode === "state" ? (
        <span className="legend-hint dim">
          <span className="hint-cell" aria-hidden="true">
            <span />
          </span>
          fill = CPU allocated, top strip = GPUs in use
        </span>
      ) : null}
    </div>
  );
}

function NodeTable({ nodes, state }: { nodes: Node[]; state: NodesViewState }) {
  const { theme } = useTheme();
  const columns: Column<Node>[] = useMemo(
    () => [
      {
        key: "name",
        header: "Node",
        width: 120,
        render: (n) => <span className="mono">{n.name}</span>,
        sortValue: (n) => n.name,
      },
      {
        key: "state",
        header: "State",
        width: 110,
        render: (n) => {
          const st = stateStyle(n.state, theme);
          return (
            <span className="cell-state">
              <span className={`sw g-${st.glyph}`} style={{ background: st.strong }} aria-hidden="true" />
              {st.label}
            </span>
          );
        },
        sortValue: (n) => n.state,
      },
      {
        key: "reason",
        header: "Flags / reason",
        width: 180,
        grow: true,
        render: (n) => <span className="trunc" title={[n.flags.join(" "), n.reason].filter(Boolean).join(" · ")}>{[n.flags.join(" "), n.reason].filter(Boolean).join(" · ") || ""}</span>,
        sortValue: (n) => n.reason ?? (n.flags.join(" ") || null),
      },
      {
        key: "partitions",
        header: "Partitions",
        width: 120,
        render: (n) => <span className="trunc">{n.partitions.join(", ")}</span>,
        sortValue: (n) => n.partitions.join(","),
      },
      {
        key: "cpu",
        header: "CPUs",
        width: 150,
        align: "right",
        descFirst: true,
        render: (n) => (
          <span className="cell-meter">
            <span className="num">
              {fmtInt(n.cpus.alloc)}
              <span className="dim">/{fmtInt(n.cpus.total)}</span>
            </span>
            <Meter value={ratio(n.cpus.alloc, n.cpus.total)} tone="cpu" thin label="CPU allocated" />
          </span>
        ),
        sortValue: (n) => ratio(n.cpus.alloc, n.cpus.total),
      },
      {
        key: "mem",
        header: "Memory",
        width: 170,
        align: "right",
        descFirst: true,
        render: (n) => (
          <span className="cell-meter">
            <span className="num">
              {fmtMem(n.memory_mb.alloc)}
              <span className="dim">/{fmtMem(n.memory_mb.total)}</span>
            </span>
            <Meter value={ratio(n.memory_mb.alloc, n.memory_mb.total)} tone="mem" thin label="Memory allocated" />
          </span>
        ),
        sortValue: (n) => ratio(n.memory_mb.alloc, n.memory_mb.total),
      },
      {
        key: "gpu",
        header: "GPUs",
        width: 130,
        align: "right",
        descFirst: true,
        render: (n) => {
          const g = gpuTotals(n);
          if (!g.total) return <span className="dim">{DASH}</span>;
          return (
            <span className="num">
              <span className="dim">{n.gpus.map((x) => x.model).join("+")} </span>
              {g.alloc === null ? <span title="allocation unknown">n/a</span> : g.alloc}/{g.total}
            </span>
          );
        },
        sortValue: (n) => {
          const g = gpuTotals(n);
          return g.total && g.alloc !== null ? g.alloc / g.total : null;
        },
      },
      {
        key: "load",
        header: "Load",
        width: 70,
        align: "right",
        descFirst: true,
        render: (n) => <span className="num">{n.cpu_load === null ? DASH : n.cpu_load.toFixed(1)}</span>,
        sortValue: (n) => n.cpu_load,
      },
      {
        key: "jobs",
        header: "Jobs",
        width: 60,
        align: "right",
        descFirst: true,
        render: (n) => <span className="num">{fmtInt(n.jobs.length)}</span>,
        sortValue: (n) => n.jobs.length,
      },
      {
        key: "features",
        header: "Features",
        width: 140,
        render: (n) => <span className="trunc dim">{n.features.join(", ")}</span>,
        sortValue: (n) => n.features.join(","),
      },
    ],
    [theme],
  );
  const sort = parseSort(state.sort, { key: "name", desc: false });
  const rows = useSortedRows(nodes, columns, sort);
  return (
    <DataTable
      label="Nodes"
      rows={rows}
      columns={columns}
      rowKey={(n) => n.name}
      sort={sort}
      onSort={(key, descFirst) => setParams({ sort: formatSort(toggleSort(sort, key, descFirst)) })}
      onRowClick={(n) => setParams({ node: n.name }, false)}
      selectedKey={state.node}
      fill
      empty="No node matches these filters."
    />
  );
}
