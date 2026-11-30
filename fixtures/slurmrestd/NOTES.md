# slurmrestd payloads: what they really look like

Captured from the test cluster in `dev/slurm/` (Slurm 25.11.9) after `./seed.sh`,
with `./capture.sh`. All examples below are copied from these files.

- `25.11.9/`: data parser **v0.0.44** (newest offered)
- `25.11.9-v0.0.41/`: data parser **v0.0.41** (oldest offered)

Data parsers offered by 25.11.9: `v0.0.41`, `v0.0.42`, `v0.0.43`, `v0.0.44`
(see `openapi-paths.json`, which lists `/slurm/`, `/slurmdb/` and `/util/` paths for each).
Paths in the OpenAPI document end with `/` (`/slurm/v0.0.44/nodes/`); both forms work.

The cluster: 72 nodes (`nid[001000-001047]` CPU, `nid[002000-002015]` GH200 x4,
`nid[003000-003007]` A100 x8), fake GPUs, 58 jobs (40 running, 13 pending,
2 completed, 1 failed, 1 cancelled). Job counts in some examples below come from an
earlier capture with 56 jobs; shapes are identical.

## Envelope

Every response has `meta`, `errors`, `warnings` next to the payload key:

```json
"meta": {
  "plugin": {"type": "openapi/slurmctld", "name": "Slurm OpenAPI slurmctld",
             "data_parser": "data_parser/v0.0.44", "accounting_storage": "accounting_storage/slurmdbd"},
  "client": {"source": "slurmrestd:6820(fd:9)", "user": "root", "group": "root"},
  "command": [],
  "slurm": {"version": {"major": "25", "micro": "9", "minor": "11"}, "release": "25.11.9", "cluster": "swn-dev"}
},
"errors": [], "warnings": []
```

`meta.slurm.release` is the Slurm version string; `version.*` are strings, not ints.
`meta.client.user` is `root` even with a token for `swn`: it describes the slurmrestd
socket, not the authenticated user (slurmctld did see the requests as `swn`, see
`diag.json` `rpcs_by_user`).

## Wrapped numbers

Most numeric fields are objects:

```json
{"set": true,  "infinite": false, "number": 8241}   // a value
{"set": false, "infinite": false, "number": 0}      // not set: treat as null
{"set": false, "infinite": true,  "number": 0}      // unlimited
```

Use `number` only when `set` is true; `infinite: true` means no limit.
Some numeric fields are plain ints in the same object (`cpus`, `alloc_cpus`,
`real_memory`, `alloc_memory`, `cpu_load`, `weight`, reservation `node_count`,
`core_count`, partition `cpus.total`, `nodes.total`, `grace_time`). Floats are wrapped
the same way (`usage_factor`: `{"set": true, "infinite": false, "number": 0.5}`).
Times are unix seconds inside the wrapper; unset times are `{"set": true, ..., "number": 0}`
as often as `set: false` (e.g. `start_time` of a pending job without an estimate,
`reason_changed_at` of a node without reason), so treat `0` as null too.

## Nodes (`/slurm/v0.0.44/nodes`)

`state` is **always a list**: a base state followed by flags.
Values seen in this capture (joined with `+`, with counts):

```
20 ALLOCATED            9 MIXED+PLANNED        2 IDLE+DRAIN
 9 IDLE                23 IDLE+PLANNED         1 MIXED+DRAIN       (= draining)
 3 MIXED                1 IDLE+RESERVED        2 UNKNOWN+NOT_RESPONDING
 1 DOWN                 1 MIXED+RESERVED
```

`PLANNED` means the backfill scheduler has reserved the node for a pending job
(sinfo shows `planned` / `mixed-`). A node set DOWN by an admin is just `["DOWN"]`.
A node whose slurmd never registered is `["UNKNOWN","NOT_RESPONDING"]` (sinfo `unk*`).
`next_state_after_reboot` is `["INVALID"]` on every node.

A partially used GH200 node (literal, trimmed):

```json
{
  "name": "nid002001",
  "state": ["MIXED"],
  "reason": "",
  "partitions": ["gpu-gh200"],
  "features": ["gpu", "gh200", "aarch64"],
  "active_features": ["gpu", "gh200", "aarch64"],
  "cpus": 288, "alloc_cpus": 108, "alloc_idle_cpus": 180, "effective_cpus": 288,
  "sockets": 4, "cores": 72, "threads": 1,
  "real_memory": 460000,
  "alloc_memory": 153600,
  "free_mem": {"set": true, "infinite": false, "number": 9120},
  "cpu_load": 276,
  "gres": "gpu:gh200:4",
  "gres_used": "gpu:gh200:2(IDX:0-1)",
  "gres_drained": "N/A",
  "tres": "cpu=288,mem=460000M,billing=288,gres/gpu=4,gres/gpu:gh200=4",
  "tres_used": "cpu=108,mem=150G,gres/gpu=2,gres/gpu:gh200=2",
  "tres_weighted": 0.0,
  "reservation": "",
  "topology": "",
  "boot_time": {"set": true, "infinite": false, "number": 1795867073},
  "last_busy": {"set": true, "infinite": false, "number": 1795976965},
  "version": "25.11.9", "architecture": "aarch64",
  "address": "compute", "hostname": "compute", "port": 17101, "weight": 50
}
```

Field notes:

- `real_memory`, `alloc_memory`: plain ints, MiB. `free_mem`: wrapped, MiB, `set: false`
  for a node that never registered. In this test cluster `free_mem` is the container's
  real free memory (about 9 GB) and is far below `real_memory`; on real hardware it is
  per node.
- `cpu_load`: plain int, load average x 100 (`276` = 2.76; scontrol shows `CPULoad=2.76`).
- `alloc_cpus`: CPUs allocated; `alloc_idle_cpus` = `cpus - alloc_cpus`.
- `features`, `active_features`, `partitions`: lists of strings.
- `reason`: `""` when none. `reason_set_by_user`: e.g. `"root"`.
- `gres`: configured GRES, `""` on nodes without any. Multiple GRES would be comma separated.
- `gres_used`, literal variants:
  - `""` on CPU-only nodes
  - `"gpu:a100:0(IDX:N/A)"` idle GPU node
  - `"gpu:gh200:2(IDX:0-1)"`, `"gpu:a100:3(IDX:0-2)"` partly used
  - `"gpu:gh200:4(IDX:0-3)"` fully used
  - `"gpu:gh200:0"` node whose slurmd never registered (no `IDX` part)
- `tres` / `tres_used`: comma separated `key=value`; `tres_used` is `""` when nothing is
  allocated. Memory carries a unit suffix chosen by Slurm: `mem=250G` (256000 MiB is shown
  as 250G), `mem=460000M`, `mem=132G`, `mem=432000M`. Parse `M`/`G`/`T` suffixes.
  GPUs appear twice, untyped and typed: `gres/gpu=2,gres/gpu:gh200=2`.
  Untyped `gres/gpu` is present because of `AccountingStorageTRES=gres/gpu,...`.
- `gres_drained`: `"N/A"`.
- `topology`: string, see Topology below.

## Jobs (`/slurm/v0.0.44/jobs`)

Includes pending, running and recently finished jobs (kept for `MinJobAge`).
Each running array task is its own entry with its own `job_id`; the pending remainder
of an array is one entry whose `job_id` equals `array_job_id`.

GPU job (literal, trimmed; `frank`, 1 GH200 GPU, 36 CPUs):

```json
{
  "job_id": 17,
  "name": "eval",
  "user_name": "frank", "user_id": 2006, "group_name": "frank",
  "account": "llm", "partition": "gpu-gh200", "qos": "normal",
  "job_state": ["RUNNING"],
  "state_reason": "None",
  "nodes": "nid002001",
  "node_count": {"set": true, "infinite": false, "number": 1},
  "cpus": {"set": true, "infinite": false, "number": 36},
  "cpus_per_task": {"set": true, "infinite": false, "number": 36},
  "tasks": {"set": true, "infinite": false, "number": 1},
  "memory_per_node": {"set": true, "infinite": false, "number": 51200},
  "memory_per_cpu": {"set": false, "infinite": false, "number": 0},
  "time_limit": {"set": true, "infinite": false, "number": 360},
  "submit_time": {"set": true, "infinite": false, "number": 1795976455},
  "start_time": {"set": true, "infinite": false, "number": 1795976456},
  "end_time": {"set": true, "infinite": false, "number": 1795998056},
  "priority": {"set": true, "infinite": false, "number": 1000},
  "tres_per_node": "gres/gpu:gh200:1",
  "tres_per_job": "",
  "tres_per_task": "cpu=36",
  "tres_req_str": "cpu=36,mem=50G,node=1,billing=36,gres/gpu=1,gres/gpu:gh200=1",
  "tres_alloc_str": "cpu=36,mem=50G,node=1,billing=36,gres/gpu=1,gres/gpu:gh200=1",
  "gres_detail": ["gpu:gh200:1(IDX:1)"],
  "exit_code": {"status": ["SUCCESS"], "return_code": {"set": true, "infinite": false, "number": 0},
                "signal": {"id": {"set": false, "infinite": false, "number": 0}, "name": ""}},
  "current_working_directory": "/home/frank",
  "standard_output": "slurm-%j.out",
  "flags": ["EXACT_CPU_COUNT_REQUESTED", "ACCRUE_COUNT_CLEARED", "JOB_WAS_RUNNING", "..."]
}
```

Field notes:

- `job_state`: list, one element in every capture: `RUNNING`, `PENDING`, `COMPLETED`,
  `FAILED`, `CANCELLED`.
- `state_reason`: string; `"None"` (the word) for running jobs. Pending reasons seen:
  `Priority`, `Resources`, `QOSMaxJobsPerUserLimit`, `QOSMaxGRESPerUser`, `JobHeldUser`,
  `Dependency`, `BeginTime`, `JobArrayTaskLimit`; finished: `NonZeroExitCode`.
  A pending job can also briefly show `"None"` before the scheduler has looked at it.
  The cancelled job kept its last reason (`Priority`).
- `nodes`: hostlist string, `""` for pending jobs. Pending jobs with a backfill
  reservation have `scheduled_nodes` (`"nid[001008-001010,001013-001038,001040]"`) and an
  estimated `start_time`; `-w` requests show in `required_nodes`.
- `time_limit`: **minutes**, wrapped (`360` = 6 h). Partition `maximums.time` /
  `defaults.time` are minutes too.
- `cpus`: allocated CPUs for running jobs, requested for pending.
- Memory: either `memory_per_node` or `memory_per_cpu` is set (MiB), never both.
  `--mem-per-cpu=2G` gives `memory_per_cpu.number = 2048`; whole-node exclusive jobs
  without `--mem` get the partition `DefMemPerCPU`. The allocated total is easiest to
  take from `tres_alloc_str` (`mem=...`), which is `""` for pending jobs.
- `tres_req_str` for exclusive jobs is the minimum request (`cpu=3,mem=4500M,node=3,...`
  for a 3 node exclusive job); `tres_alloc_str` has the real allocation
  (`cpu=864,mem=1296000M,node=3,billing=864,gres/gpu=12,gres/gpu:gh200=12`).
- GPU requests depend on the sbatch option used:
  - `--gres=gpu:gh200:1` and `--gpus-per-node=gh200:4` -> `tres_per_node`:
    `"gres/gpu:gh200:1"`, `"gres/gpu:gh200:4"`
  - `--gpus=gh200:4` -> `tres_per_job`: `"gres/gpu:gh200:4"`, `tres_per_node` `""`
  - allocated GPU count: `gres/gpu=N` in `tres_alloc_str` works for all of them.
  - `gres_detail`: one entry per allocated node, `["gpu:gh200:4(IDX:0-3)", "gpu:gh200:4(IDX:0-3)", ...]`;
    `[]` for CPU jobs and pending jobs.
- Arrays:
  - non-array job: `array_job_id` `{"set": true, "number": 0}`, `array_task_id` `{"set": false}`
  - running task: `job_id` 26, `array_job_id.number` 11, `array_task_id.number` 0
  - pending remainder: `job_id` 11, `array_job_id.number` 11, `array_task_id` unset,
    `array_task_string` `"8-11"` (with a throttle: `"4-10%3"`, and `array_max_tasks.number` 3)
- `exit_code.status`: `["SUCCESS"]` for running/pending too; the failed job has
  `["ERROR"]` with `return_code.number` 3.
- `hold`: bool. `dependency`: `""` or e.g. `"afterok:14(unfulfilled)"`.
- `shared`: `["none"]` for `--exclusive` jobs, `[]` otherwise. v0.0.44 has no
  `exclusive` field; v0.0.41 has it.
- Reservation: field `resv_name` (`"workshop"`), not `reservation`; `""` when none.
- `job_resources` (running jobs) holds per node, per socket, per core allocation
  (`select_type`, `nodes.allocation[].cpus`, `.memory`, `.sockets[].cores[].status`).
  It makes `/jobs` large (1.5 MB for 56 jobs here) but is the only per-core detail.
- New in v0.0.44 vs v0.0.41: `submit_line`, `step_id`, `stdout_expanded`,
  `stderr_expanded`, `stdin_expanded`, `licenses_allocated`, `priority_by_partition`,
  `required_switches`, `segment_size`. Gone: `exclusive`, `oversubscribe`,
  `minimum_switches`, `show_flags`.

## Partitions (`/slurm/v0.0.44/partitions`)

```json
{
  "name": "gpu-a100",
  "partition": {"state": ["UP"]},
  "nodes": {"allowed_allocation": "", "configured": "nid[003000-003007]", "total": 8},
  "cpus": {"task_binding": 0, "total": 1024},
  "tres": {"billing_weights": "", "configured": "cpu=1024,mem=4000G,node=8,billing=1024,gres/gpu=64,gres/gpu:a100=64"},
  "accounts": {"allowed": "engineering,ai,llm,vision,hpc,tools", "deny": ""},
  "qos": {"allowed": "", "deny": "", "assigned": ""},
  "defaults": {"time": {"set": true, "infinite": false, "number": 120}, "...": "..."},
  "maximums": {"time": {"set": true, "infinite": false, "number": 2880},
               "nodes": {"set": true, "infinite": false, "number": 4}, "...": "..."},
  "priority": {"job_factor": 1, "tier": 1},
  "topology": ""
}
```

- No per-state node counts and no allocation numbers: compute usage from nodes and jobs.
- No `MaxNodes` -> `maximums.nodes` `{"set": false, "infinite": true}`.
- **The default partition is not exposed**: `Default=YES` on `normal` appears nowhere,
  in v0.0.44 or v0.0.41 (the schema has no partition `flags` field). Take it from
  config or leave it unknown.
- Node lists are hostlist strings, accounts/qos lists are comma separated strings.

## Reservations (`/slurm/v0.0.44/reservations`)

```json
{"name": "workshop", "node_list": "nid[001044-001045]", "node_count": 2, "core_count": 128,
 "start_time": {"set": true, "infinite": false, "number": 1795976984},
 "end_time": {"set": true, "infinite": false, "number": 1796581784},
 "flags": ["IGNORE_JOBS", "SPEC_NODES"], "users": "alice,bob", "accounts": "",
 "partition": "", "tres": "cpu=128", "...": "..."}
```

No state field: active vs upcoming must be derived from `start_time`/`end_time`
(`gh200-maint` starts tomorrow and has flags `["MAINT","IGNORE_JOBS","SPEC_NODES"]`).
`users`/`accounts` are comma separated strings. Nodes in an active reservation get
the `RESERVED` state flag.

## QOS (`/slurmdb/v0.0.44/qos`)

```json
{"name": "gpu", "id": 4, "description": "gpu work, 8 gpus per user", "flags": [],
 "priority": {"set": true, "infinite": false, "number": 200},
 "usage_factor": {"set": true, "infinite": false, "number": 1.0},
 "preempt": {"list": [], "mode": ["DISABLED"], "exempt_time": {"set": false, "infinite": true, "number": 0}},
 "limits": {"max": {
    "tres": {"per": {"user": [{"type": "gres", "name": "gpu", "id": 1001, "count": 8}], "job": [], "node": [], "account": []}, "...": "..."},
    "wall_clock": {"per": {"job": {"set": true, "infinite": false, "number": 1440}, "qos": {"set": false, "infinite": true, "number": 0}}},
    "jobs": {"active_jobs": {"per": {"user": {"set": false, "infinite": true, "number": 0}, "...": "..."}}, "...": "..."}}}}
```

- TRES limits are lists of `{type, name, id, count}` (`type` `cpu`/`mem`/`gres`, `name`
  `""` or `gpu`), not strings.
- `MaxJobsPerUser=2` (QOS `low`) -> `limits.max.jobs.active_jobs.per.user.number` = 2.
- `MaxWall` -> `limits.max.wall_clock.per.job` (minutes).
- `description` is lower-cased by sacctmgr.

## Accounts (`/slurmdb/v0.0.44/accounts`)

Flat list, **no parent field**:

```json
{"associations": [], "coordinators": [], "description": "language models",
 "name": "llm", "organization": "engineering", "flags": []}
```

## Associations (`/slurmdb/v0.0.44/associations`)

The tree comes from here. Account associations have `user: ""` and `parent_account`;
user associations have `user` set and `parent_account: ""`. `lineage` is the full path:

```
1  root   user=       parent=           lineage=/
4  engineering user=  parent=root       lineage=/engineering/
7  ai     user=       parent=engineering lineage=/engineering/ai/
12 llm    user=       parent=ai         lineage=/engineering/ai/llm/
19 llm    user=erin   parent=           lineage=/engineering/ai/llm/0-erin/
23 tools  user=alice  parent=           lineage=/engineering/hpc/tools/0-alice/   (is_default false)
2  root   user=root   parent=           lineage=/0-root/
```

(`id` is a plain int here; `is_default` bool; `qos` list; `default.qos` string;
`shares_raw` int, e.g. 50 for `Fairshare=50`.)

Limit mapping, checked against `sacctmgr show assoc`:

| sacctmgr | association JSON |
|---|---|
| `MaxJobs=50` | `max.jobs.active` = 50 |
| `GrpJobs=20` | `max.jobs.per.count` = 20 |
| `MaxSubmitJobs=40` | `max.jobs.total` = 40 |
| `MaxWall=2-00:00:00` | `max.jobs.per.wall_clock` = 2880 (minutes) |
| `GrpTRES=gres/gpu=48` | `max.tres.total` = `[{"type":"gres","name":"gpu","id":1001,"count":48}]` |
| `GrpTRES=cpu=2048` | `max.tres.total` = `[{"type":"cpu","name":"","id":1,"count":2048}]` |
| `MaxTRES=gres/gpu=16` | `max.tres.per.job` = `[{"type":"gres","name":"gpu","id":1001,"count":16}]` |

The names do not follow sacctmgr's (`per.count` is the group limit), so map them
explicitly. User associations also show limits inherited from the parent
(`erin` shows `wall_clock` 2880 from `llm`).

## Diag and ping

`ping.json`: `pings: [{"hostname": "slurmctld", "pinged": "UP", "responding": true,
"latency": 431, "mode": "primary", "primary": true}]`.
`diag.json` `statistics`: `jobs_running`, `jobs_pending`, `jobs_submitted`, ...,
`schedule_cycle_last`, `bf_*`, `rpcs_by_user` / `rpcs_by_message_type` lists, times wrapped
(`req_time`). `jobs_pending` counts pending array tasks one by one: 22 here, while the job list has
13 pending entries (two of them are array remainders `8-11` and `4-10%3`, 4 + 7 tasks).

## Topology: not exposed

Answer for 25.11.9 (all of v0.0.41 to v0.0.44): **slurmrestd does not expose the switch
tree.** There is no topology path in `openapi-paths.json` and no switch schema in the
OpenAPI document. With `topology/tree` and `topology.conf` the node and partition
`topology` fields are `""` (v0.0.44; v0.0.41 has no `topology` field on nodes or
partitions). Even with a `topology.yaml` defining a tree, node `topology` stays `""`.

The node `topology` string only reflects a per-node `Topology=` attribute
(`NodeName=... Topology=<topology>:<switch>` in slurm.conf, or
`scontrol update NodeName=nid001000 Topology=fabric:leaf-c2`), which then reads
`"topology": "fabric:leaf-c2"`. That is used for dynamic nodes and is rare.
Job `required_switches` / `segment_size` are request parameters, not placement.

So the backend needs `topology.conf` (or a layout file) to show topology. For reference,
`scontrol show topology` for this cluster is in `scontrol-show-topology.txt`:

```
SwitchName=leaf-c1 Level=0 LinkSpeed=1 Nodes=nid[001000-001007]
...
SwitchName=spine-cpu Level=1 LinkSpeed=1 Nodes=nid[001000-001047] Switches=leaf-c[1-6]
SwitchName=spine-gpu Level=1 LinkSpeed=1 Nodes=nid[002000-002015,003000-003007] Switches=leaf-g[1-2],leaf-a1
```

## v0.0.41 vs v0.0.44

Same shapes for everything above (states as lists, wrapped numbers, gres/tres strings).
Differences found by comparing key sets: job fields listed in the Jobs section, node
`cert_flags`, `tls_cert_last_renewal`, `topology` only in v0.0.44, partition `topology`
only in v0.0.44. Reservations, QOS, accounts and associations have identical keys.

## Job scripts

Checked on 25.11.9 with `AccountingStoreFlags=job_script,job_comment` in slurm.conf.
Fixtures: `25.11.9/slurmdb-job.json` and `25.11.9-v0.0.41/slurmdb-job.json`
(job 4, `post-proc`, submitted from `dev/slurm/scripts/jobs/post-proc.sbatch`).

**The only request that returns a script:**

```
GET /slurmdb/v0.0.44/jobs?show_batch_script=true&step=<job_id>
```

Same for v0.0.41 (and the versions in between). Response time: about 5 ms for one job
(`/slurmdb/v0.0.44/jobs` without filters: 40 ms for about 60 jobs).

- `step` is the job id filter ("CSV step id list" in the OpenAPI document). Several jobs:
  repeat the parameter, `step=57&step=58`. A literal comma (`step=57,58`) returns the
  plain text body `Unspecified error`; an encoded comma (`57%2C58`) returns error 9000
  "Query empty or not RFC7320 compliant".
- `show_batch_script` is on when it is present with any value except `false` or empty:
  `show_batch_script`, `=true`, `=1`, `=yes` all work.
- Without a job filter slurmdbd refuses: the response is `jobs: []` with warning
  `slurmdb_jobs_get() found nothing`, and slurmdbd logs
  `User 2100 is requesting job scripts, but no job requested, this is not allowed`.
- `GET /slurmdb/{v}/job/{job_id}` returns the same job record but `script` is always `""`
  (its only parameter is `job_id`, there is no way to ask for the script).
- `GET /slurm/{v}/job/{job_id}` and `/slurm/{v}/jobs` have no script field. They do have
  `command` (the script path given to sbatch, `"/opt/swn/jobs/post-proc.sbatch"`; `""`
  for `--wrap` jobs), `submit_line` and `comment`.

Shape: the normal slurmdb job record (`jobs[0]`, 47 keys in v0.0.44, 44 in v0.0.41;
v0.0.44 adds `qosreq`, `restart_cnt`, `segment_size`) with the script as one string:

```json
{
  "jobs": [{
    "job_id": 4,
    "name": "post-proc",
    "user": "alice",
    "account": "astro",
    "submit_line": "sbatch --parsable -w nid001008 --comment=checkpoint every 2h /opt/swn/jobs/post-proc.sbatch",
    "working_directory": "/home/alice",
    "state": {"current": ["RUNNING"], "reason": "None"},
    "time": {"submission": 1796032427, "start": 1796032428,
             "limit": {"set": true, "infinite": false, "number": 600}},
    "array": {"job_id": 0, "task_id": {"set": false, "infinite": false, "number": 0}, "task": "", "...": "..."},
    "comment": {"administrator": "", "job": "", "system": ""},
    "script": "#!/bin/bash\n#SBATCH --job-name=post-proc\n#SBATCH --partition=normal\n#SBATCH --ntasks=16\n#SBATCH --mem=32G\n#SBATCH --time=10:00:00\n#SBATCH --output=post-proc-%j.out\n\n# Post-process simulation snapshots into summary tables.\nset -euo pipefail\n...\nsleep 86400\n",
    "...": "..."
  }],
  "meta": {"...": "..."}, "errors": [], "warnings": []
}
```

(In slurmdb records `time.submission`/`time.start` are plain ints, `time.limit` is wrapped,
in minutes.)

Cases:

| case | `script` |
|---|---|
| batch file job (running, pending or finished) | full file text, `\n` separated |
| `--wrap` job | `"#!/bin/sh\n# This script was created by sbatch --wrap.\n\nsleep 300\n"` |
| job submitted before the flag was enabled | `""`, no warning (job still returned) |
| caller is not owner and not operator/admin | job silently left out; `found nothing` warning if none remain |

- Pending, running and finished jobs all work: the script is stored at submit time
  (checked on a PENDING job 57, a RUNNING job, and COMPLETED job 62).
- Enabling the flag needs only `scontrol reconfigure` for jobs submitted afterwards.
- Arrays: every task has the script. `step=<array_job_id>` returns every task record of
  the array (one of them carries the array job id itself as `job_id`: for array 59, the
  records were job 59 = task 2, job 60 = task 0, job 61 = task 1). `step=59_1` or the
  task's own job id (`step=61`) returns one task. Query by the array job id plus
  `_<task>` or by the task's job id; both give the same script.
- `job_comment`: `comment.job` in accounting is only filled when the job ends (empty for
  running jobs even with the flag; filled for a completed job: `"short test with comment"`).
  For live jobs use `comment` from `/slurm/{v}/jobs`.

Permissions (tested over REST and with `sacct --batch-script`):

- the job owner can read their own scripts (alice reads alice's);
- another plain user cannot (bob gets nothing for alice's job; in a multi-job query
  alice only gets her own job back);
- `AdminLevel=Operator` is enough to read all scripts:

  ```
  sacctmgr -i modify user where name=swn set AdminLevel=Operator
  ```

  `./seed.sh` does this for `swn` in the test cluster. Operator is a write-capable
  level in Slurm (it can e.g. modify jobs and accounting), so a read-only dashboard
  token gains more than it needs; there is no read-only "can see scripts" level.

## Operational notes

- slurmrestd resolves the client address. If reverse DNS for the client IP hangs,
  **every request takes about 8 s**. In Docker this happens for requests from the host
  (they arrive from the network gateway); `dev/slurm` adds the gateway to `/etc/hosts`.
  Worth remembering when a real deployment is slow.
- `/nodes` and `/jobs` accept `update_time` and `flags` query parameters; `/nodes?flags=`
  takes `ALL`, `DETAIL`, `MIXED`, `LOCAL`, `SIBLING`, `FEDERATION`, `FUTURE`.
- `/slurmdb/.../accounts` accepts `WithAssociations`, `WithCoordinators` (not used here,
  so `associations: []`).
