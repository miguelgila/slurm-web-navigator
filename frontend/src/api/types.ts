// Types for the HTTP API served by the backend under /api.
// This file mirrors the shared contract exactly; keep it in sync with the backend.
// Times are unix seconds or null. Memory is MiB. Unknown values are null.

export type ClusterStatus = "ok" | "stale" | "down";

export type NodeState =
  | "idle"
  | "mixed"
  | "allocated"
  | "down"
  | "drained"
  | "draining"
  | "reserved"
  | "maint"
  | "planned"
  | "unknown";

export const NODE_STATES: readonly NodeState[] = [
  "idle",
  "mixed",
  "allocated",
  "down",
  "drained",
  "draining",
  "reserved",
  "maint",
  "planned",
  "unknown",
];

export interface TotalAlloc {
  total: number;
  alloc: number;
}

export interface ClusterSummary {
  nodes: { total: number; by_state: Record<NodeState, number> };
  cpus: TotalAlloc;
  memory_mb: TotalAlloc;
  gpus: TotalAlloc & { by_model: Record<string, TotalAlloc> };
  jobs: { running: number; pending: number; other: number };
}

export interface Cluster {
  id: string;
  name: string;
  description: string;
  demo: boolean;
  status: ClusterStatus;
  error: string | null;
  slurm_version: string | null;
  api_version: string | null;
  updated_at: number | null;
  poll_interval: number;
  /** Seconds between reads of the job list (at least poll_interval). */
  jobs_interval: number;
  /** Seconds between reads of QOS and accounts (at least poll_interval). */
  accounting_interval: number;
  summary: ClusterSummary | null;
}

export interface Health {
  status: "ok";
}

export interface Version {
  version: string;
}

/** Every per-cluster payload carries the snapshot time. */
export interface Stamped {
  updated_at: number;
}

export interface NodeGpu {
  /** "gpu" when the GRES is untyped. */
  model: string;
  total: number;
  /** null when the allocation is unknown. */
  alloc: number | null;
}

export interface Node {
  name: string;
  state: NodeState;
  flags: string[];
  reason: string | null;
  partitions: string[];
  features: string[];
  cpus: TotalAlloc;
  memory_mb: { total: number; alloc: number; free: number | null };
  gpus: NodeGpu[];
  cpu_load: number | null;
  jobs: number[];
}

export interface NodeDetail extends Node {
  arch: string | null;
  os: string | null;
  sockets: number | null;
  cores: number | null;
  threads: number | null;
  boot_time: number | null;
  last_busy: number | null;
  slurmd_version: string | null;
  address: string | null;
  weight: number | null;
  tres: string | null;
  tres_used: string | null;
  gres: string | null;
  gres_used: string | null;
}

export interface NodesResponse extends Stamped {
  nodes: Node[];
}

export interface NodeResponse extends Stamped {
  node: NodeDetail;
  jobs: Job[];
}

export interface Job {
  id: number;
  array_job_id: number | null;
  array_task_id: number | null;
  name: string;
  user: string;
  account: string | null;
  partition: string | null;
  qos: string | null;
  /** Upper-case Slurm job state, e.g. RUNNING, PENDING, COMPLETED. */
  state: string;
  state_reason: string | null;
  /** Hostlist expression, e.g. nid[001000-001003]. */
  nodes: string | null;
  node_count: number | null;
  cpus: number | null;
  gpus: number | null;
  memory_mb: number | null;
  submit_time: number | null;
  start_time: number | null;
  end_time: number | null;
  time_limit_s: number | null;
  elapsed_s: number | null;
  /** elapsed / time_limit for RUNNING jobs, else null. */
  progress: number | null;
  priority: number | null;
}

export interface JobDetail extends Job {
  command: string | null;
  /** The sbatch/srun command line as submitted. */
  submit_line: string | null;
  /** Job comment (--comment). */
  comment: string | null;
  work_dir: string | null;
  stdout: string | null;
  stderr: string | null;
  tres_req: string | null;
  tres_alloc: string | null;
  dependency: string | null;
  features: string | null;
  reservation: string | null;
  exit_code: string | number | null;
  node_list: string[];
}

/**
 * `updated_at` is when the job list was read from Slurm. The list can be reused for a few
 * polls; `computed_at` is the poll that computed `elapsed_s` and `progress`.
 */
export interface JobsResponse extends Stamped {
  computed_at: number;
  jobs: Job[];
}

export interface JobResponse extends Stamped {
  computed_at: number;
  job: JobDetail;
}

export interface Partition {
  name: string;
  state: string;
  /** null when unknown (older Slurm). */
  default: boolean | null;
  nodes: string | null;
  node_count: number;
  cpus_total: number;
  max_time_s: number | null;
  default_time_s: number | null;
  qos: string | null;
  allow_accounts: string[] | string | null;
  allow_qos: string[] | string | null;
  tres: string | null;
  priority_tier: number | null;
  usage: {
    nodes_by_state: Partial<Record<NodeState, number>>;
    cpus: TotalAlloc;
    gpus: TotalAlloc;
    jobs: { running: number; pending: number };
  };
}

export interface PartitionsResponse extends Stamped {
  partitions: Partition[];
}

export type ReservationState = "active" | "upcoming" | "past";

export interface Reservation {
  name: string;
  state: ReservationState;
  start_time: number | null;
  end_time: number | null;
  nodes: string | null;
  node_count: number | null;
  partition: string | null;
  users: string[] | string | null;
  accounts: string[] | string | null;
  flags: string[];
  tres: string | null;
}

export interface ReservationsResponse extends Stamped {
  reservations: Reservation[];
}

/** Limit maps are free-form: whatever slurmdbd exposes. */
export type Limits = Record<string, unknown>;

export interface Qos {
  name: string;
  description: string | null;
  priority: number | null;
  flags: string[];
  preempt: string[] | string | null;
  preempt_mode: string[] | string | null;
  max_wall_s: number | null;
  limits: Limits;
  usage_factor: number | null;
}

export interface QosResponse extends Stamped {
  qos: Qos[];
}

export interface AccountUser {
  name: string;
  default_qos: string | null;
  limits: Limits;
}

export interface AccountLive {
  running_jobs: number;
  pending_jobs: number;
  cpus: number;
  gpus: number;
}

export interface Account {
  name: string;
  description: string | null;
  organization: string | null;
  parent: string | null;
  children: Account[];
  users: AccountUser[];
  limits: Limits;
  live: AccountLive;
}

export interface AccountsResponse extends Stamped {
  accounts: Account[];
}

export type TopologySource = "layout" | "file" | "inferred" | "none";

export interface TopologyGroup {
  name: string;
  kind: string;
  children: TopologyGroup[];
  /** Present on leaf groups. */
  nodes?: string[];
}

export interface TopologyResponse extends Stamped {
  source: TopologySource;
  levels: string[];
  tree: TopologyGroup[];
}

export interface ApiError {
  detail: string;
}

/** Why a job script is not returned. */
export type JobScriptReason = "disabled" | "not_stored" | "unavailable";

/** GET /api/clusters/{id}/jobs/{job_id}/script: fetched on demand, never polled. */
export interface JobScriptResponse extends Stamped {
  job_id: number;
  /** Full batch script text, or null (see `reason`). */
  script: string | null;
  reason: JobScriptReason | null;
}
