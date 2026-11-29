import { useNodeDetail } from "../api/hooks";
import type { Job } from "../api/types";
import { stateStyle } from "../lib/colors";
import { DASH, fmtAge, fmtDuration, fmtInt, fmtMem, fmtTime, ratio } from "../lib/format";
import { jobLabel, liveProgress } from "../lib/jobs";
import { buildHash } from "../lib/router";
import { useNow } from "../lib/clock";
import { useTheme } from "../lib/theme";
import { Drawer, Facts, JobState, LoadError, Loading, Meter, Pre, Section, UsageRow } from "./ui";

export function NodeDrawer(props: { name: string; clusterId: string; onClose: () => void }) {
  const res = useNodeDetail(props.name);
  const { theme } = useTheme();
  const now = useNow();
  const d = res.data;
  const n = d?.node;
  const st = n ? stateStyle(n.state, theme) : null;

  return (
    <Drawer
      label={`Node ${props.name}`}
      title={<span className="mono">{props.name}</span>}
      subtitle={
        st && n ? (
          <span className="cell-state">
            <span className={`sw g-${st.glyph}`} style={{ background: st.strong }} aria-hidden="true" />
            {st.label}
            {n.flags.length ? <span className="dim"> · {n.flags.join(" ")}</span> : null}
          </span>
        ) : null
      }
      onClose={props.onClose}
    >
      {!d || !n ? (
        res.error ? <LoadError what="node" error={res.error} /> : <Loading what="node" />
      ) : (
        <>
          {res.error ? <div className="inline-err">Refresh failed: {res.error}</div> : null}
          {n.reason ? (
            <div className="reason">
              <span className="reason-k">Reason</span> {n.reason}
            </div>
          ) : null}
          <Section title="Usage">
            <div className="usage">
              <UsageRow label="CPU" alloc={n.cpus.alloc} total={n.cpus.total} tone="cpu" fmt={fmtInt} />
              <UsageRow label="Memory" alloc={n.memory_mb.alloc} total={n.memory_mb.total} tone="mem" fmt={fmtMem} />
              {n.gpus.map((g) => (
                <UsageRow key={g.model} label={`GPU ${g.model}`} alloc={g.alloc} total={g.total} tone="gpu" fmt={fmtInt} />
              ))}
            </div>
            <Facts
              items={[
                ["CPU load", n.cpu_load === null ? DASH : n.cpu_load.toFixed(2)],
                ["Free memory", fmtMem(n.memory_mb.free)],
              ]}
            />
          </Section>
          <Section
            title={`Running jobs (${d.jobs.length})`}
            aside={
              d.jobs.length ? (
                <a href={buildHash(props.clusterId, "jobs", { onnode: n.name })}>open in jobs</a>
              ) : null
            }
          >
            {d.jobs.length ? (
              <ul className="mini-jobs">
                {d.jobs.map((j: Job) => {
                  const p = liveProgress(j, d.updated_at, now);
                  return (
                    <li key={j.id}>
                      <a href={buildHash(props.clusterId, "jobs", { job: String(j.id) })} className="mj">
                        <span className="mj-id mono">{jobLabel(j)}</span>
                        <span className="mj-name trunc">{j.name}</span>
                        <span className="mj-user">{j.user}</span>
                        <JobState state={j.state} />
                        <span className="mj-prog">
                          {p !== null ? <Meter value={p} tone="run" thin label="Time used" /> : null}
                        </span>
                        <span className="mj-res num dim">
                          {fmtInt(j.cpus)}c{j.gpus ? ` ${j.gpus}g` : ""}
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="dim">No running jobs.</p>
            )}
          </Section>
          <Section title="Node">
            <Facts
              items={[
                ["Partitions", n.partitions.join(", ")],
                ["Features", n.features.join(", ")],
                ["Architecture", n.arch],
                ["OS", n.os],
                ["Sockets × cores × threads", n.sockets !== null ? `${n.sockets} × ${n.cores ?? DASH} × ${n.threads ?? DASH}` : null],
                ["Address", n.address ? <span className="mono">{n.address}</span> : null],
                ["slurmd", n.slurmd_version],
                ["Weight", n.weight === null ? null : fmtInt(n.weight)],
                ["Booted", n.boot_time ? `${fmtTime(n.boot_time)} (${fmtDuration(now - n.boot_time)} up)` : null],
                ["Last busy", n.last_busy ? fmtAge(n.last_busy, now) : null],
              ]}
            />
          </Section>
          <Section title="Resources">
            <Facts
              cols={1}
              items={[
                ["TRES", n.tres ? <Pre>{n.tres}</Pre> : null],
                ["TRES used", n.tres_used ? <Pre>{n.tres_used}</Pre> : null],
                ["GRES", n.gres ? <Pre>{n.gres}</Pre> : null],
                ["GRES used", n.gres_used ? <Pre>{n.gres_used}</Pre> : null],
              ]}
            />
          </Section>
          <p className="drawer-foot dim">
            Snapshot {fmtAge(d.updated_at, now)} · CPU {Math.round(ratio(n.cpus.alloc, n.cpus.total) * 100)}% allocated
          </p>
        </>
      )}
    </Drawer>
  );
}
