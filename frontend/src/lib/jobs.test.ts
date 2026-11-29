import { describe, expect, it } from "vitest";
import type { Job } from "../api/types";
import {
  EMPTY_JOB_FILTER,
  addFilterValue,
  distinctValues,
  filterJobs,
  jobFilterParams,
  jobLabel,
  jobPredicate,
  jobTone,
  liveElapsed,
  liveProgress,
  readJobFilter,
  removeFilterValue,
  type JobFilter,
} from "./jobs";

function job(id: number, over: Partial<Job> = {}): Job {
  return {
    id,
    array_job_id: null,
    array_task_id: null,
    name: `job${id}`,
    user: "alice",
    account: "physics",
    partition: "normal",
    qos: "normal",
    state: "RUNNING",
    state_reason: null,
    nodes: null,
    node_count: null,
    cpus: null,
    gpus: null,
    memory_mb: null,
    submit_time: null,
    start_time: null,
    end_time: null,
    time_limit_s: null,
    elapsed_s: null,
    progress: null,
    priority: null,
    ...over,
  };
}

function filter(over: Partial<JobFilter> = {}): JobFilter {
  return { ...EMPTY_JOB_FILTER, ...over };
}

describe("readJobFilter / jobFilterParams", () => {
  it("reads an empty filter from empty params", () => {
    expect(readJobFilter(new URLSearchParams())).toEqual(EMPTY_JOB_FILTER);
  });

  it("drops every key of an empty filter", () => {
    expect(Object.values(jobFilterParams(EMPTY_JOB_FILTER)).every((v) => v === null)).toBe(true);
  });

  it("upper-cases states and trims list values", () => {
    const f = readJobFilter(new URLSearchParams("state=running, pending,&user=bob,carol"));
    expect(f.state).toEqual(["RUNNING", "PENDING"]);
    expect(f.user).toEqual(["bob", "carol"]);
  });

  it("round trips", () => {
    const f: JobFilter = {
      state: ["RUNNING", "PENDING"],
      user: ["alice"],
      account: ["physics", "chem"],
      partition: ["debug"],
      qos: ["high"],
      q: "train gpu",
      node: "nid001",
    };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(jobFilterParams(f))) if (v !== null) p.set(k, v);
    expect(p.get("onnode")).toBe("nid001");
    expect(readJobFilter(new URLSearchParams(p.toString()))).toEqual(f);
  });
});

describe("addFilterValue / removeFilterValue", () => {
  it("adds values without duplicates", () => {
    const a = addFilterValue(EMPTY_JOB_FILTER, "user", "bob");
    expect(a.user).toEqual(["bob"]);
    expect(addFilterValue(a, "user", "bob")).toBe(a);
    expect(addFilterValue(a, "user", "carol").user).toEqual(["bob", "carol"]);
    expect(EMPTY_JOB_FILTER.user).toEqual([]);
  });

  it("upper-cases states and ignores empty values", () => {
    const a = addFilterValue(EMPTY_JOB_FILTER, "state", "running");
    expect(a.state).toEqual(["RUNNING"]);
    expect(addFilterValue(a, "state", "RUNNING")).toBe(a);
    expect(addFilterValue(a, "qos", "")).toBe(a);
  });

  it("removes values", () => {
    const f = filter({ account: ["a", "b", "c"] });
    expect(removeFilterValue(f, "account", "b").account).toEqual(["a", "c"]);
    expect(removeFilterValue(f, "account", "zzz").account).toEqual(["a", "b", "c"]);
    expect(f.account).toEqual(["a", "b", "c"]);
  });
});

describe("jobPredicate / filterJobs", () => {
  const jobs = [
    job(1, { user: "alice", account: "physics", state: "RUNNING", nodes: "nid[001000-001003]", name: "train-llm" }),
    job(2, { user: "bob", account: "chem", state: "PENDING", state_reason: "Priority", partition: "debug" }),
    job(3, { user: "alice", account: "chem", state: "COMPLETED", nodes: "nid002000", qos: "high" }),
    job(4, { user: "carol", account: null, state: "running", nodes: "login01,nid[001010-001011]" }),
    job(5, { array_job_id: 900, array_task_id: 3, user: "dave", state: "RUNNING", nodes: "gpu[1-2]" }),
  ];
  const ids = (f: Partial<JobFilter>) => filterJobs(jobs, filter(f)).map((j) => j.id);

  it("returns a copy of everything without a filter", () => {
    const out = filterJobs(jobs, EMPTY_JOB_FILTER);
    expect(out).toEqual(jobs);
    expect(out).not.toBe(jobs);
  });

  it("ORs values within a key", () => {
    expect(ids({ user: ["alice", "carol"] })).toEqual([1, 3, 4]);
    expect(ids({ state: ["PENDING", "COMPLETED"] })).toEqual([2, 3]);
  });

  it("compares states case-insensitively on the job side", () => {
    expect(ids({ state: ["RUNNING"] })).toEqual([1, 4, 5]);
  });

  it("ANDs across keys", () => {
    expect(ids({ user: ["alice"], account: ["chem"] })).toEqual([3]);
    expect(ids({ user: ["alice"], state: ["PENDING"] })).toEqual([]);
    expect(ids({ partition: ["debug"] })).toEqual([2]);
    expect(ids({ qos: ["high"] })).toEqual([3]);
  });

  it("never matches a null field against a value filter", () => {
    expect(ids({ account: ["physics", "chem"] })).toEqual([1, 2, 3, 5]);
  });

  it("matches free text across id, name, user, account and reason", () => {
    // Job 1 matches through "nid[001000-001003]".
    expect(ids({ q: "3" })).toEqual([1, 3]);
    expect(ids({ q: "job2" })).toEqual([2]);
    expect(ids({ q: "TRAIN" })).toEqual([1]);
    expect(ids({ q: "bob" })).toEqual([2]);
    expect(ids({ q: "physics" })).toEqual([1, 5]);
    expect(ids({ q: "priority" })).toEqual([2]);
    expect(ids({ q: "900" })).toEqual([5]);
  });

  it("requires every free text word", () => {
    expect(ids({ q: "alice chem" })).toEqual([3]);
    expect(ids({ q: "  " })).toEqual([1, 2, 3, 4, 5]);
  });

  it("finds a node name inside a compressed hostlist", () => {
    expect(ids({ q: "nid001002" })).toEqual([1]);
    expect(ids({ q: "nid001011" })).toEqual([4]);
    expect(ids({ q: "nid002000" })).toEqual([3]);
    expect(ids({ q: "gpu2" })).toEqual([5]);
    expect(ids({ q: "nid009999" })).toEqual([]);
  });

  it("filters by node", () => {
    expect(ids({ node: "nid001003" })).toEqual([1]);
    expect(ids({ node: "login01" })).toEqual([4]);
    expect(ids({ node: "nid002000" })).toEqual([3]);
    expect(ids({ node: "nid001004" })).toEqual([]);
  });

  it("is usable directly as a predicate", () => {
    const p = jobPredicate(filter({ user: ["bob"] }));
    expect(p(jobs[1]!)).toBe(true);
    expect(p(jobs[0]!)).toBe(false);
  });
});

describe("liveElapsed / liveProgress", () => {
  const updatedAt = 1000;

  it("advances running jobs by now - updatedAt", () => {
    const j = job(1, { state: "RUNNING", elapsed_s: 100, time_limit_s: 1000, progress: 0.1 });
    expect(liveElapsed(j, updatedAt, 1050)).toBe(150);
    expect(liveProgress(j, updatedAt, 1050)).toBeCloseTo(0.15);
  });

  it("does not go backwards when the clock is behind the snapshot", () => {
    const j = job(1, { state: "RUNNING", elapsed_s: 100, time_limit_s: 1000 });
    expect(liveElapsed(j, updatedAt, 900)).toBe(100);
  });

  it("clamps progress to 1", () => {
    const j = job(1, { state: "RUNNING", elapsed_s: 990, time_limit_s: 1000 });
    expect(liveProgress(j, updatedAt, 1100)).toBe(1);
  });

  it("does not advance non-running jobs", () => {
    const j = job(1, { state: "COMPLETED", elapsed_s: 100, time_limit_s: 1000, progress: null });
    expect(liveElapsed(j, updatedAt, 5000)).toBe(100);
    expect(liveProgress(j, updatedAt, 5000)).toBeNull();
    expect(liveProgress(job(2, { state: "PENDING", progress: 0.5 }), updatedAt, 5000)).toBeNull();
  });

  it("returns null elapsed when unknown and falls back to the snapshot progress without a limit", () => {
    expect(liveElapsed(job(1, { elapsed_s: null }), updatedAt, 2000)).toBeNull();
    const j = job(1, { state: "RUNNING", elapsed_s: 100, time_limit_s: null, progress: 0.3 });
    expect(liveProgress(j, updatedAt, 2000)).toBe(0.3);
  });
});

describe("jobTone", () => {
  it("maps states to tones case-insensitively", () => {
    expect(jobTone("RUNNING")).toBe("run");
    expect(jobTone("running")).toBe("run");
    expect(jobTone("PENDING")).toBe("pend");
    expect(jobTone("REQUEUED")).toBe("pend");
    expect(jobTone("COMPLETED")).toBe("ok");
    expect(jobTone("COMPLETING")).toBe("warn");
    expect(jobTone("FAILED")).toBe("bad");
    expect(jobTone("TIMEOUT")).toBe("bad");
    expect(jobTone("OUT_OF_MEMORY")).toBe("bad");
    expect(jobTone("CANCELLED")).toBe("muted");
    expect(jobTone("")).toBe("muted");
  });
});

describe("distinctValues", () => {
  it("orders by count then alphabetically, skipping null and empty", () => {
    const jobs = [
      job(1, { user: "carol", account: null }),
      job(2, { user: "bob", account: "" }),
      job(3, { user: "carol", account: "x" }),
      job(4, { user: "alice", account: "x" }),
      job(5, { user: "bob" }),
    ];
    expect(distinctValues(jobs, "user")).toEqual([
      { value: "bob", count: 2 },
      { value: "carol", count: 2 },
      { value: "alice", count: 1 },
    ]);
    expect(distinctValues(jobs, "account")).toEqual([
      { value: "x", count: 2 },
      { value: "physics", count: 1 },
    ]);
  });

  it("counts states", () => {
    const jobs = [job(1, { state: "PENDING" }), job(2), job(3, { state: "PENDING" })];
    expect(distinctValues(jobs, "state")).toEqual([
      { value: "PENDING", count: 2 },
      { value: "RUNNING", count: 1 },
    ]);
  });
});

describe("jobLabel", () => {
  it("prints array jobs as job_task", () => {
    expect(jobLabel({ id: 1240, array_job_id: 1234, array_task_id: 7 })).toBe("1234_7");
    expect(jobLabel({ id: 1234, array_job_id: 1234, array_task_id: 0 })).toBe("1234_0");
  });

  it("prints the plain id otherwise", () => {
    expect(jobLabel({ id: 42, array_job_id: null, array_task_id: null })).toBe("42");
    expect(jobLabel({ id: 42, array_job_id: 40, array_task_id: null })).toBe("42");
  });
});

describe("excluded values", () => {
  it("state=!RUNNING,!PENDING keeps every other state", () => {
    const jobs = [job(1, { state: "RUNNING" }), job(2, { state: "PENDING" }), job(3, { state: "COMPLETING" }), job(4, { state: "SUSPENDED" })];
    const f = readJobFilter(new URLSearchParams("state=!RUNNING,!PENDING"));
    expect(filterJobs(jobs, f).map((j) => j.id)).toEqual([3, 4]);
  });
  it("combines inclusions and exclusions", () => {
    const jobs = [job(1, { user: "a" }), job(2, { user: "b" })];
    expect(filterJobs(jobs, filter({ user: ["a", "b", "!b"] })).map((j) => j.id)).toEqual([1]);
  });
});
