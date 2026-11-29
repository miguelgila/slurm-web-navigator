import { useCluster } from "../api/hooks";
import { NODE_STATES, type NodeState } from "../api/types";
import { Empty, UsageRow } from "../components/ui";
import { stateStyle } from "../lib/colors";
import { DASH, fmtAge, fmtCompact, fmtInt, fmtMem, fmtPct, fmtTime } from "../lib/format";
import { buildHash } from "../lib/router";
import { useNow } from "../lib/clock";
import { useTheme } from "../lib/theme";
import { nodesStateParams } from "../lib/nodes";

export function OverviewView() {
  const { cluster } = useCluster();
  const { theme } = useTheme();
  const now = useNow();
  const s = cluster.summary;
  if (!s) {
    return (
      <Empty title="No data yet">
        {cluster.error ? <code>{cluster.error}</code> : "The server has not completed a poll of this cluster."}
      </Empty>
    );
  }
  const total = s.nodes.total || 0;
  const states = NODE_STATES.filter((st) => (s.nodes.by_state[st] ?? 0) > 0);
  const nodesLink = (st: NodeState) =>
    buildHash(cluster.id, "nodes", Object.fromEntries(Object.entries(nodesStateParams({ filter: { legend: [st] } }))));
  const models = Object.entries(s.gpus.by_model).sort((a, b) => b[1].total - a[1].total);
  const jobsTotal = s.jobs.running + s.jobs.pending + s.jobs.other;
  const unavailable = (s.nodes.by_state.down ?? 0) + (s.nodes.by_state.drained ?? 0) + (s.nodes.by_state.maint ?? 0);

  return (
    <div className="overview">
      <section className="ov-head">
        <div>
          <h1 className="ov-title">{cluster.name}</h1>
          {cluster.description ? <p className="ov-desc">{cluster.description}</p> : null}
        </div>
        <dl className="ov-meta">
          <div>
            <dt>Slurm</dt>
            <dd className="num">{cluster.slurm_version ?? DASH}</dd>
          </div>
          <div>
            <dt>API</dt>
            <dd className="num">{cluster.api_version ?? DASH}</dd>
          </div>
          <div>
            <dt>Snapshot</dt>
            <dd className="num" title={fmtTime(cluster.updated_at)}>
              {fmtAge(cluster.updated_at, now)}
            </dd>
          </div>
        </dl>
      </section>

      <div className="kpis">
        <a className="kpi" href={buildHash(cluster.id, "nodes")}>
          <span className="kpi-label">Nodes</span>
          <span className="kpi-value num">{fmtInt(total)}</span>
          <span className="kpi-sub num">
            {unavailable ? `${fmtInt(unavailable)} unavailable` : "all available"}
          </span>
        </a>
        <a className="kpi" href={buildHash(cluster.id, "jobs", { state: "RUNNING" })}>
          <span className="kpi-label">Running jobs</span>
          <span className="kpi-value num">{fmtInt(s.jobs.running)}</span>
          <span className="kpi-sub num">{jobsTotal ? fmtPct(s.jobs.running / jobsTotal) : DASH} of queue</span>
        </a>
        <a className="kpi" href={buildHash(cluster.id, "jobs", { state: "PENDING" })}>
          <span className="kpi-label">Pending jobs</span>
          <span className="kpi-value num">{fmtInt(s.jobs.pending)}</span>
          <span className="kpi-sub num">{fmtInt(s.jobs.other)} in other states</span>
        </a>
        <div className="kpi">
          <span className="kpi-label">CPU allocated</span>
          <span className="kpi-value num">{s.cpus.total ? fmtPct(s.cpus.alloc / s.cpus.total) : DASH}</span>
          <span className="kpi-sub num">
            {fmtCompact(s.cpus.alloc)} of {fmtCompact(s.cpus.total)} cores
          </span>
        </div>
        {s.gpus.total ? (
          <div className="kpi">
            <span className="kpi-label">GPU allocated</span>
            <span className="kpi-value num">{fmtPct(s.gpus.alloc / s.gpus.total)}</span>
            <span className="kpi-sub num">
              {fmtInt(s.gpus.alloc)} of {fmtInt(s.gpus.total)}
            </span>
          </div>
        ) : null}
      </div>

      <div className="ov-grid">
        <section className="card">
          <h2 className="card-title">Node states</h2>
          <div className="stack" role="img" aria-label={states.map((st) => `${st} ${s.nodes.by_state[st]}`).join(", ")}>
            {states.map((st) => {
              const n = s.nodes.by_state[st] ?? 0;
              const style = stateStyle(st, theme);
              return (
                <a
                  key={st}
                  href={nodesLink(st)}
                  className="stack-seg"
                  style={{ flexGrow: n, background: style.strong }}
                  title={`${style.label}: ${fmtInt(n)}`}
                  aria-hidden="true"
                  tabIndex={-1}
                />
              );
            })}
          </div>
          <ul className="state-list">
            {NODE_STATES.map((st) => {
              const n = s.nodes.by_state[st] ?? 0;
              const style = stateStyle(st, theme);
              return (
                <li key={st} className={n ? "" : "zero"}>
                  <a href={nodesLink(st)} aria-label={`${fmtInt(n)} ${style.label} nodes, show in node map`}>
                    <span className={`sw g-${style.glyph}`} style={{ background: style.strong }} aria-hidden="true" />
                    <span className="sl-name">{style.label}</span>
                    <span className="sl-n num">{fmtInt(n)}</span>
                    <span className="sl-p num dim">{total ? fmtPct(n / total, n && n / total < 0.01 ? 1 : 0) : DASH}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card">
          <h2 className="card-title">Allocation</h2>
          <div className="usage">
            <UsageRow label="CPU" alloc={s.cpus.alloc} total={s.cpus.total} tone="cpu" fmt={fmtCompact} />
            <UsageRow label="Memory" alloc={s.memory_mb.alloc} total={s.memory_mb.total} tone="mem" fmt={fmtMem} />
            {s.gpus.total ? <UsageRow label="GPU" alloc={s.gpus.alloc} total={s.gpus.total} tone="gpu" fmt={fmtInt} /> : null}
          </div>
          {models.length ? (
            <>
              <h3 className="card-sub">GPUs by model</h3>
              <div className="usage">
                {models.map(([m, v]) => (
                  <UsageRow key={m} label={m} alloc={v.alloc} total={v.total} tone="gpu" fmt={fmtInt} />
                ))}
              </div>
            </>
          ) : null}
        </section>

        <section className="card">
          <h2 className="card-title">Jobs</h2>
          <div className="jobsplit" role="img" aria-label={`running ${s.jobs.running}, pending ${s.jobs.pending}, other ${s.jobs.other}`}>
            <div className="js-seg tone-run" style={{ flexGrow: s.jobs.running }} />
            <div className="js-seg tone-pend" style={{ flexGrow: s.jobs.pending }} />
            <div className="js-seg tone-muted" style={{ flexGrow: s.jobs.other }} />
          </div>
          <ul className="state-list">
            <li>
              <a href={buildHash(cluster.id, "jobs", { state: "RUNNING" })}>
                <span className="sw tone-run" aria-hidden="true" />
                <span className="sl-name">Running</span>
                <span className="sl-n num">{fmtInt(s.jobs.running)}</span>
                <span className="sl-p" />
              </a>
            </li>
            <li>
              <a href={buildHash(cluster.id, "jobs", { state: "PENDING" })}>
                <span className="sw tone-pend" aria-hidden="true" />
                <span className="sl-name">Pending</span>
                <span className="sl-n num">{fmtInt(s.jobs.pending)}</span>
                <span className="sl-p" />
              </a>
            </li>
            <li>
              <a href={buildHash(cluster.id, "jobs", { state: "!RUNNING,!PENDING" })}>
                <span className="sw tone-muted" aria-hidden="true" />
                <span className="sl-name">Other</span>
                <span className="sl-n num">{fmtInt(s.jobs.other)}</span>
                <span className="sl-p" />
              </a>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
