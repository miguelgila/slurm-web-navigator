import { useJobDetail } from "../api/hooks";
import type { JobDetail } from "../api/types";
import { DASH, fmtAge, fmtClock, fmtDuration, fmtInt, fmtMem, fmtTime } from "../lib/format";
import { compressHostlist } from "../lib/hostlist";
import { jobLabel, liveElapsed, liveProgress } from "../lib/jobs";
import { buildHash } from "../lib/router";
import { useNow } from "../lib/clock";
import { ScriptSection } from "./ScriptViewer";
import { Drawer, Facts, JobState, LoadError, Loading, Pre, Section } from "./ui";

export function JobDrawer(props: { id: string; clusterId: string; onClose: () => void }) {
  const res = useJobDetail(props.id);
  const now = useNow();
  const j = res.data?.job;
  const updatedAt = res.data?.updated_at ?? now;
  const computedAt = res.data?.computed_at ?? updatedAt;

  return (
    <Drawer
      expandable
      label={`Job ${props.id}`}
      title={<span className="mono">{j ? jobLabel(j) : props.id}</span>}
      subtitle={j ? <span className="trunc">{j.name}</span> : null}
      onClose={props.onClose}
    >
      {!j ? (
        res.error ? <LoadError what="job" error={res.error} /> : <Loading what="job" />
      ) : (
        <>
          {res.error ? <div className="inline-err">Refresh failed: {res.error}</div> : null}
          <div className="job-top">
            <JobState state={j.state} />
            {j.state_reason ? <span className="dim">{j.state_reason}</span> : null}
          </div>
          <Timeline job={j} updatedAt={computedAt} now={now} />
          <Section title="Job">
            <Facts
              items={[
                ["User", <a href={buildHash(props.clusterId, "jobs", { user: j.user })}>{j.user}</a>],
                ["Account", j.account ? <a href={buildHash(props.clusterId, "jobs", { account: j.account })}>{j.account}</a> : null],
                ["Partition", j.partition],
                ["QOS", j.qos],
                ["Priority", j.priority === null ? null : fmtInt(j.priority)],
                ["Reservation", j.reservation],
                ["Array", j.array_job_id !== null ? `${j.array_job_id} task ${j.array_task_id ?? DASH}` : null],
                ["Dependency", j.dependency],
                ["Exit code", j.exit_code === null ? null : String(j.exit_code)],
                ["Comment", j.comment],
              ]}
            />
          </Section>
          <Section title="Resources">
            <Facts
              items={[
                ["Nodes", fmtInt(j.node_count)],
                ["CPUs", fmtInt(j.cpus)],
                ["GPUs", j.gpus === null ? "n/a" : j.gpus ? fmtInt(j.gpus) : DASH],
                ["Memory", fmtMem(j.memory_mb)],
                ["Features", j.features],
              ]}
            />
            <Facts
              cols={1}
              items={[
                ["TRES requested", j.tres_req ? <Pre>{j.tres_req}</Pre> : null],
                ["TRES allocated", j.tres_alloc ? <Pre>{j.tres_alloc}</Pre> : null],
              ]}
            />
          </Section>
          {j.node_list.length ? (
            <Section
              title={`Nodes (${j.node_list.length})`}
              aside={<a href={buildHash(props.clusterId, "nodes", { hosts: compressHostlist(j.node_list) })}>show on map</a>}
            >
              <ul className="node-links">
                {j.node_list.slice(0, 400).map((n) => (
                  <li key={n}>
                    <a className="mono" href={buildHash(props.clusterId, "nodes", { node: n, hosts: compressHostlist(j.node_list) })}>
                      {n}
                    </a>
                  </li>
                ))}
                {j.node_list.length > 400 ? <li className="dim">…and {j.node_list.length - 400} more</li> : null}
              </ul>
            </Section>
          ) : null}
          <Section title="Command">
            <Facts
              cols={1}
              items={[
                // null: the server does not publish command lines unless the administrator enables it.
                ["Command", j.command === null ? <span className="dim">hidden by the administrator</span> : j.command ? <Pre>{j.command}</Pre> : null],
                ["Submit line", j.submit_line ? <Pre>{j.submit_line}</Pre> : null],
                ["Working directory", j.work_dir ? <Pre>{j.work_dir}</Pre> : null],
                ["stdout", j.stdout ? <Pre>{j.stdout}</Pre> : null],
                ["stderr", j.stderr ? <Pre>{j.stderr}</Pre> : null],
              ]}
            />
          </Section>
          <ScriptSection clusterId={props.clusterId} jobId={String(j.id)} />
          <p className="drawer-foot dim">Snapshot {fmtAge(updatedAt, now)}</p>
        </>
      )}
    </Drawer>
  );
}

/** Lifecycle: submitted, started, ends (expected or actual), with live elapsed time. */
function Timeline({ job: j, updatedAt, now }: { job: JobDetail; updatedAt: number; now: number }) {
  const p = liveProgress(j, updatedAt, now);
  const elapsed = liveElapsed(j, updatedAt, now);
  const running = j.state === "RUNNING";
  const pending = j.state === "PENDING";
  const expectedEnd = running && j.start_time && j.time_limit_s ? j.start_time + j.time_limit_s : null;
  const steps: { label: string; time: string; sub: string; state: "done" | "now" | "todo" }[] = [
    {
      label: "Submitted",
      time: fmtTime(j.submit_time, now),
      sub: j.submit_time ? fmtAge(j.submit_time, now) : "",
      state: "done",
    },
    {
      label: pending ? "Waiting" : "Started",
      time: pending ? (j.start_time ? `expected ${fmtTime(j.start_time, now)}` : DASH) : fmtTime(j.start_time, now),
      sub: pending && j.submit_time ? `queued ${fmtDuration(now - j.submit_time)}` : j.submit_time && j.start_time ? `waited ${fmtDuration(j.start_time - j.submit_time)}` : "",
      state: pending ? "now" : "done",
    },
    {
      label: running ? "Running" : pending ? "Run" : "Ended",
      time: running ? `${fmtClock(elapsed)} of ${fmtClock(j.time_limit_s)}` : pending ? `limit ${fmtClock(j.time_limit_s)}` : fmtTime(j.end_time, now),
      sub: running && expectedEnd ? `ends by ${fmtTime(expectedEnd, now)}` : !pending && elapsed !== null ? `ran ${fmtDuration(elapsed)}` : "",
      state: running ? "now" : pending ? "todo" : "done",
    },
  ];
  return (
    <div className="timeline">
      <ol>
        {steps.map((s) => (
          <li key={s.label} className={`ts ${s.state}`}>
            <span className="ts-dot" aria-hidden="true" />
            <span className="ts-label">{s.label}</span>
            <span className="ts-time num">{s.time}</span>
            {s.sub ? <span className="ts-sub dim num">{s.sub}</span> : null}
          </li>
        ))}
      </ol>
      {p !== null ? (
        <div className={`prog big${p > 0.9 ? " late" : ""}`}>
          <span className="prog-bar" role="meter" aria-label="Time used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)}>
            <span className="prog-fill" style={{ width: `${p * 100}%` }} />
          </span>
          <span className="prog-txt num">
            {Math.round(p * 100)}% · {j.time_limit_s && elapsed !== null ? `${fmtDuration(Math.max(0, j.time_limit_s - elapsed))} left` : DASH}
          </span>
        </div>
      ) : null}
    </div>
  );
}
