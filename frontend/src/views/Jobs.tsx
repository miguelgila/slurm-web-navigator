import { useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useCluster, useClusterData } from "../api/hooks";
import type { Job } from "../api/types";
import { DataTable, useSortedRows, type Column } from "../components/DataTable";
import { JobDrawer } from "../components/JobDrawer";
import { Chip, JobState, LoadError, Loading } from "../components/ui";
import { DASH, fmtAge, fmtClock, fmtDuration, fmtInt, fmtMem, fmtPct, fmtTime } from "../lib/format";
import {
  addFilterValue,
  distinctValues,
  filterJobs,
  isJobFilterActive,
  jobFilterParams,
  jobLabel,
  liveElapsed,
  liveProgress,
  readJobFilter,
  removeFilterValue,
  EMPTY_JOB_FILTER,
  JOB_FILTER_KEYS,
  type JobFilter,
  type JobFilterKey,
} from "../lib/jobs";
import { setParams, useRoute } from "../lib/router";
import { formatSort, parseSort, toggleSort } from "../lib/sort";
import { useNow } from "../lib/clock";
import { useDebouncedParam } from "../lib/useDebouncedParam";

const FIELD_LABELS: Record<JobFilterKey, string> = {
  state: "state",
  user: "user",
  account: "account",
  partition: "partition",
  qos: "qos",
};

export function JobsView() {
  const route = useRoute();
  const { cluster } = useCluster();
  const res = useClusterData("jobs");
  const filter = readJobFilter(route.params);
  // Only the filter part of the URL drives re-filtering (not sort or the open drawer).
  const filterKey = new URLSearchParams(
    Object.entries(jobFilterParams(filter)).filter((e): e is [string, string] => e[1] !== null),
  ).toString();
  const sort = parseSort(route.params.get("sort"), { key: "submit", desc: true });
  const openJob = route.params.get("job");

  const setFilter = (f: JobFilter) => setParams(jobFilterParams(f));
  const [q, setQ] = useDebouncedParam(filter.q, (v) => setParams({ q: v }));

  const deferred = useDeferredValue(filterKey);

  const jobs = useMemo(() => res.data?.jobs ?? [], [res.data]);
  // Progress is computed at the latest poll, even when the job list itself is older.
  const updatedAt = res.data?.computed_at ?? res.data?.updated_at ?? 0;
  const filtered = useMemo(() => filterJobs(jobs, readJobFilter(new URLSearchParams(deferred))), [jobs, deferred]);

  const stateCounts = useMemo(() => distinctValues(jobs, "state"), [jobs]);

  // Cell links read the latest filter through a ref so the column set stays stable.
  const filterRef = useRef(filter);
  useEffect(() => {
    filterRef.current = filter;
  });
  const add = (key: JobFilterKey, value: string) => (e: MouseEvent) => {
    e.stopPropagation();
    setParams(jobFilterParams(addFilterValue(filterRef.current, key, value)));
  };

  // Columns do not depend on the clock: progress cells tick on their own, so rows are not re-sorted every second.
  const columns: Column<Job>[] = useMemo(() => {
    // Snapshot time is the reference for "today" in time columns.
    const now = updatedAt;
    return [
      { key: "id", header: "Job", width: 96, render: (j) => <span className="mono">{jobLabel(j)}</span>, sortValue: (j) => j.id, descFirst: true },
      { key: "name", header: "Name", width: 94, grow: true, render: (j) => <span className="trunc" title={j.name}>{j.name}</span>, sortValue: (j) => j.name },
      { key: "user", header: "User", width: 84, render: (j) => <FilterLink onClick={add("user", j.user)} value={j.user} />, sortValue: (j) => j.user },
      { key: "account", header: "Account", width: 90, render: (j) => <FilterLink onClick={j.account ? add("account", j.account) : undefined} value={j.account} />, sortValue: (j) => j.account },
      { key: "partition", header: "Partition", width: 84, render: (j) => <FilterLink onClick={j.partition ? add("partition", j.partition) : undefined} value={j.partition} />, sortValue: (j) => j.partition },
      { key: "qos", header: "QOS", width: 60, render: (j) => <FilterLink onClick={j.qos ? add("qos", j.qos) : undefined} value={j.qos} />, sortValue: (j) => j.qos },
      { key: "state", header: "State", width: 98, render: (j) => <JobState state={j.state} />, sortValue: (j) => j.state },
      {
        key: "progress",
        header: "Progress",
        width: 116,
        hint: "Elapsed time against the time limit, advancing live for running jobs",
        render: (j) => <Progress job={j} updatedAt={updatedAt} />,
        sortValue: (j) => (j.state === "RUNNING" ? j.progress : null),
        descFirst: true,
      },
      { key: "reason", header: "Reason", width: 96, render: (j) => <span className="trunc dim" title={j.state_reason ?? ""}>{j.state_reason ?? ""}</span>, sortValue: (j) => j.state_reason },
      { key: "nodes", header: "Nodes", width: 110, render: (j) => <span className="trunc mono" title={j.nodes ?? ""}>{j.nodes ?? <span className="dim">{fmtInt(j.node_count)} req.</span>}</span>, sortValue: (j) => j.node_count, descFirst: true },
      { key: "cpus", header: "CPUs", width: 58, align: "right", render: (j) => <span className="num">{fmtInt(j.cpus)}</span>, sortValue: (j) => j.cpus, descFirst: true },
      { key: "gpus", header: "GPUs", width: 56, align: "right", render: (j) => <span className="num">{j.gpus === null ? <span className="dim" title="unknown">n/a</span> : j.gpus ? fmtInt(j.gpus) : <span className="dim">{DASH}</span>}</span>, sortValue: (j) => j.gpus, descFirst: true },
      { key: "mem", header: "Memory", width: 86, align: "right", render: (j) => <span className="num">{fmtMem(j.memory_mb)}</span>, sortValue: (j) => j.memory_mb, descFirst: true },
      { key: "submit", header: "Submitted", width: 100, render: (j) => <span className="num">{fmtTime(j.submit_time, now)}</span>, sortValue: (j) => j.submit_time, descFirst: true },
      { key: "start", header: "Started", width: 88, render: (j) => <span className="num">{fmtTime(j.start_time, now)}</span>, sortValue: (j) => j.start_time, descFirst: true },
      { key: "limit", header: "Limit", width: 94, align: "right", render: (j) => <span className="num">{fmtClock(j.time_limit_s)}</span>, sortValue: (j) => j.time_limit_s, descFirst: true },
    ];
  }, [updatedAt]);

  const rows = useSortedRows(filtered, columns, sort, idTie);

  if (!res.data) {
    if (res.error) return <LoadError what="jobs" error={res.error} />;
    return <Loading what="jobs" />;
  }

  const chips: { key: JobFilterKey; value: string }[] = JOB_FILTER_KEYS.flatMap((k) => filter[k].map((value) => ({ key: k, value })));

  return (
    <div className="jobs-view">
      <div className="toolbar" role="search" aria-label="Filter jobs">
        <label className="search">
          <span className="sr-only">Search jobs</span>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={q}
            placeholder="Job id, name, user, node…"
            onChange={(e) => setQ(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <div className="quick-states" role="group" aria-label="Filter by state">
          {stateCounts.slice(0, 6).map(({ value, count }) => {
            const on = filter.state.includes(value);
            return (
              <button
                key={value}
                type="button"
                className={`qs${on ? " on" : ""}`}
                aria-pressed={on}
                onClick={() => setFilter(on ? removeFilterValue(filter, "state", value) : addFilterValue(filter, "state", value))}
              >
                <JobState state={value} />
                <span className="num">{fmtInt(count)}</span>
              </button>
            );
          })}
        </div>
        <AddFilter jobs={jobs} onAdd={(k, v) => setFilter(addFilterValue(filter, k, v))} />
        <span className="toolbar-count num">
          <span aria-live="polite">
            {isJobFilterActive(filter) ? `${fmtInt(filtered.length)} of ${fmtInt(jobs.length)} jobs` : `${fmtInt(jobs.length)} jobs`}
          </span>
          <ListAge at={res.data.updated_at} />
        </span>
      </div>
      {chips.length || filter.node || filter.q ? (
        <div className="chips" aria-label="Active filters">
          {chips.map((c) => (
            <Chip
              key={`${c.key}:${c.value}`}
              label={c.value.startsWith("!") ? `${FIELD_LABELS[c.key]} not` : FIELD_LABELS[c.key]}
              value={(c.key === "state" ? c.value.toLowerCase() : c.value).replace(/^!/, "")} onRemove={() => setFilter(removeFilterValue(filter, c.key, c.value))} />
          ))}
          {filter.node ? <Chip label="on node" value={filter.node} onRemove={() => setFilter({ ...filter, node: "" })} /> : null}
          {filter.q ? <Chip label="text" value={filter.q} onRemove={() => setFilter({ ...filter, q: "" })} /> : null}
          <button type="button" className="btn ghost small" onClick={() => setFilter(EMPTY_JOB_FILTER)}>
            Clear all
          </button>
        </div>
      ) : null}
      <div className="jobs-body">
        <DataTable
          label="Jobs"
          rows={rows}
          columns={columns}
          rowKey={(j) => String(j.id)}
          sort={sort}
          onSort={(key, descFirst) => setParams({ sort: formatSort(toggleSort(sort, key, descFirst)) })}
          onRowClick={(j) => setParams({ job: String(j.id) }, false)}
          selectedKey={openJob}
          fill
          empty={jobs.length ? "No job matches these filters." : "The queue is empty."}
        />
      </div>
      {openJob ? <JobDrawer id={openJob} clusterId={cluster.id} onClose={() => setParams({ job: null }, false)} /> : null}
    </div>
  );
}

const idTie = (j: Job) => j.id;

/** Age of the job list, which can be older than the rest of the cluster's data. */
function ListAge({ at }: { at: number }) {
  const now = useNow();
  return <span className="dim" title={new Date(at * 1000).toLocaleString()}> · listed {fmtAge(at, now)}</span>;
}

function FilterLink(props: { value: string | null; onClick?: (e: MouseEvent) => void }) {
  if (!props.value) return <span className="dim">{DASH}</span>;
  if (!props.onClick) return <span className="trunc">{props.value}</span>;
  return (
    <button type="button" className="flink trunc" onClick={props.onClick} title={`Filter on ${props.value}`}>
      {props.value}
    </button>
  );
}

export function Progress({ job, updatedAt }: { job: Job; updatedAt: number }) {
  const now = useNow();
  const p = liveProgress(job, updatedAt, now);
  if (p === null) {
    if (job.state === "PENDING") return <span className="dim">waiting</span>;
    const e = liveElapsed(job, updatedAt, now);
    return <span className="dim num">{e ? fmtDuration(e) : DASH}</span>;
  }
  const elapsed = liveElapsed(job, updatedAt, now) ?? 0;
  const left = job.time_limit_s ? Math.max(0, job.time_limit_s - elapsed) : null;
  return (
    <span
      className={`prog${p > 0.9 ? " late" : ""}`}
      title={`${fmtClock(elapsed)} elapsed of ${fmtClock(job.time_limit_s)}${left !== null ? `, ${fmtDuration(left)} left` : ""}`}
    >
      <span className="prog-bar" role="meter" aria-label="Time used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)}>
        <span className="prog-fill" style={{ width: `${p * 100}%` }} />
      </span>
      <span className="prog-txt num">{fmtPct(p)}</span>
    </span>
  );
}

function AddFilter(props: { jobs: readonly Job[]; onAdd: (k: JobFilterKey, v: string) => void }) {
  const [field, setField] = useState<JobFilterKey>("user");
  const [value, setValue] = useState("");
  const options = useMemo(() => distinctValues(props.jobs, field).slice(0, 500), [props.jobs, field]);
  const submit = () => {
    const v = value.trim();
    if (!v) return;
    props.onAdd(field, v);
    setValue("");
  };
  return (
    <form
      className="addf"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="sr-only" htmlFor="addf-field">
        Filter field
      </label>
      <select id="addf-field" value={field} onChange={(e) => setField(e.target.value as JobFilterKey)}>
        {JOB_FILTER_KEYS.map((k) => (
          <option key={k} value={k}>
            {FIELD_LABELS[k]}
          </option>
        ))}
      </select>
      <label className="sr-only" htmlFor="addf-value">
        Filter value
      </label>
      <input
        id="addf-value"
        list="addf-options"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={`add ${FIELD_LABELS[field]}…`}
        autoComplete="off"
        spellCheck={false}
      />
      <datalist id="addf-options">
        {options.map((o) => (
          <option key={o.value} value={o.value}>{`${o.count} jobs`}</option>
        ))}
      </datalist>
      <button type="submit" className="btn" disabled={!value.trim()}>
        Add
      </button>
    </form>
  );
}
