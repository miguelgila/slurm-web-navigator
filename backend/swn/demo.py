"""Deterministic synthetic cluster.

It keeps a small simulation (nodes, jobs, a toy scheduler) and renders it as raw
slurmrestd-shaped payloads, so demo data goes through the same normalisation as a
real cluster. Calling :meth:`DemoCluster.fetch` advances the simulation to "now":
jobs progress, finish, and pending jobs start, so the dashboard looks alive.
"""

import json
import random
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any

from swn import hostlist
from swn.slurmrestd import Fetched, parse_json
from swn.topology import Layout, parse_layout

SLURM_VERSION = "25.05.3"
API_VERSION = "v0.0.43"
MIN_JOB_AGE_S = 300
RACK_SIZE = 64
CHASSIS_SIZE = 16
RACKS_PER_ISLAND = 16


@dataclass(frozen=True)
class NodeType:
    name: str
    cpus: int
    sockets: int
    cores: int
    threads: int
    memory_mb: int
    arch: str
    features: tuple[str, ...]
    gpu_model: str | None = None
    gpus: int = 0


CPU = NodeType("cpu", 256, 2, 64, 2, 500_000, "x86_64", ("cpu", "zen4"))
GH200 = NodeType("gh200", 288, 4, 72, 1, 860_000, "aarch64", ("gpu", "gh200"), "gh200", 4)
A100 = NodeType("a100", 64, 2, 32, 1, 512_000, "x86_64", ("gpu", "a100"), "a100", 8)

OS = {"x86_64": "Linux 6.4.0-150600.23-default", "aarch64": "Linux 5.14.21-150500.55-64k"}
PARTITIONS = {
    # name: (node type, max minutes, default minutes, priority tier, allowed qos)
    "normal": (CPU, 24 * 60, 60, 1, ""),
    "debug": (CPU, 30, 15, 2, "debug"),
    "long": (CPU, 7 * 24 * 60, 24 * 60, 1, "long,normal"),
    "gpu": (GH200, 24 * 60, 60, 1, ""),
    "a100": (A100, 12 * 60, 60, 1, ""),
}
ACCOUNTS = {
    "physics": ["astro", "qcd", "plasma"],
    "climate": ["ocean", "atmos", "hydro"],
    "life-sci": ["genomics", "proteins"],
    "datasci": ["llm", "vision", "robotics"],
}
FIRST = "anna ben clara david eva felix greta hugo ines jonas kim lena marco nina oscar paula"
LAST = "keller meier rossi weber fischer bianchi muller conti schmid ferrari brunner"
JOB_NAMES = (
    "train_llm", "gromacs", "cp2k", "lammps", "vasp", "icon_atm", "nemo_ocean", "wrf_forecast",
    "cosmo_sim", "bert_finetune", "resnet_train", "alphafold", "postproc", "hpl", "namd",
)  # fmt: skip
# Module and command line used in generated demo batch scripts.
DEMO_PROGRAMS = {
    "train_llm": ("pytorch", "python train.py --config configs/llm-7b.yaml"),
    "bert_finetune": ("pytorch", "python finetune.py --model bert-large --epochs 3"),
    "resnet_train": ("pytorch", "python train.py --arch resnet50 --data /data/imagenet"),
    "alphafold": ("alphafold", "run_alphafold.sh --fasta_paths=targets.fasta"),
    "gromacs": ("gromacs", "gmx_mpi mdrun -deffnm md -maxh 23.5"),
    "cp2k": ("cp2k", "cp2k.psmp -i input.inp -o output.log"),
    "lammps": ("lammps", "lmp -in in.melt"),
    "vasp": ("vasp", "vasp_std"),
    "namd": ("namd", "namd3 +ppn 63 apoa1.namd"),
    "icon_atm": ("icon", "./icon -n atm_amip.nml"),
    "nemo_ocean": ("nemo", "./nemo"),
    "wrf_forecast": ("wrf", "./wrf.exe"),
    "cosmo_sim": ("gadget4", "./Gadget4 param.txt"),
    "postproc": ("python", "python postproc.py --input output/ --format netcdf"),
    "hpl": ("hpl", "./xhpl"),
}
LIMITS_MIN = (30, 60, 120, 240, 360, 720, 1440)
PENDING_REASONS = (
    ("Priority", 45),
    ("Resources", 25),
    ("QOSMaxJobsPerUserLimit", 8),
    ("Dependency", 8),
    ("BeginTime", 5),
    ("AssocGrpGRES", 4),
    ("ReqNodeNotAvail, Reserved for maintenance", 5),
)
SCHEDULABLE_REASONS = {"Priority", "Resources", "JobArrayTaskLimit"}
TARGET_UTILISATION = 0.9
QOS = {
    # name: (priority, max wall minutes, usage factor, extra limits)
    "normal": (0, None, 1.0, {}),
    "high": (1000, 24 * 60, 2.0, {"max_jobs_per_user": 10}),
    "debug": (500, 30, 1.0, {"max_tres_per_user": [("cpu", 1024)]}),
    "long": (0, 7 * 24 * 60, 1.5, {"max_jobs_per_user": 20}),
    "low": (0, None, 0.5, {}),
}


def _n(value: float | None) -> dict[str, Any]:
    """slurmrestd's optional number object."""
    if value is None:
        return {"set": False, "infinite": False, "number": 0}
    return {"set": True, "infinite": False, "number": value}


def _to_json(payload: dict[str, Any]) -> bytes:
    """Encode a response one list item at a time: a single ``json.dumps`` of tens of MB
    would hold the GIL, and so stall the event loop, for the whole encoding."""
    parts = []
    for key, value in payload.items():
        if isinstance(value, list | Iterator):
            encoded = "[" + ",".join(json.dumps(item) for item in value) + "]"
        else:
            encoded = json.dumps(value)
        parts.append(f"{json.dumps(key)}:{encoded}")
    return ("{" + ",".join(parts) + "}").encode()


def _idx(count: int) -> str:
    if count == 0:
        return "IDX:N/A"
    return "IDX:0" if count == 1 else f"IDX:0-{count - 1}"


@dataclass
class Node:
    name: str
    kind: NodeType
    partitions: list[str]
    boot_time: int
    alloc_cpus: int = 0
    alloc_mem: int = 0
    alloc_gpus: int = 0
    down: bool = False
    drain: bool = False
    maint: bool = False
    reserved: bool = False
    planned: bool = False
    reason: str = ""
    last_busy: int = 0

    @property
    def schedulable(self) -> bool:
        return not (self.down or self.drain or self.maint or self.reserved or self.planned)


@dataclass
class Job:
    id: int
    name: str
    user: str
    account: str
    partition: str
    qos: str
    submit: int
    limit_min: int
    node_count: int
    cpus_per_node: int
    mem_per_node: int
    gpus_per_node: int
    state: str = "PENDING"
    reason: str = "Priority"
    start: int = 0
    end: int = 0
    runtime_s: int = 0
    nodes: list[int] = field(default_factory=list)
    array_job_id: int = 0
    array_task_id: int | None = None
    array_pending: list[int] = field(default_factory=list)
    array_size: int = 0
    dependency: str = ""
    exit_code: int = 0
    priority: int = 0


class DemoCluster:
    def __init__(
        self, nodes: int = 5000, seed: int = 1, now: int = 0, job_resources: bool = False
    ) -> None:
        # job_resources: emit slurmrestd's bulky per-core allocation block and push every
        # response through the JSON parser, like a real cluster. Costs ~10x CPU per poll.
        self.job_resources = job_resources
        self.rng = random.Random(seed)
        self.now = now
        self.next_id = 100_000
        self.users = self._users()
        self.nodes = self._nodes(nodes)
        self.by_type: dict[str, list[int]] = {}
        self.by_partition: dict[str, list[int]] = {}
        for i, node in enumerate(self.nodes):
            self.by_type.setdefault(node.kind.name, []).append(i)
            for partition in node.partitions:
                self.by_partition.setdefault(partition, []).append(i)
        self.reservations = self._reservations()
        self.jobs: dict[int, Job] = {}
        self._initial_jobs()

    # Setup

    def _users(self) -> dict[str, list[str]]:
        names = [f"{f[0]}{last}" for last in LAST.split() for f in FIRST.split()]
        self.rng.shuffle(names)
        pool = iter(names)
        return {
            f"{org}-{project}": [next(pool) for _ in range(self.rng.randint(3, 6))]
            for org, projects in ACCOUNTS.items()
            for project in projects
        }

    def _nodes(self, count: int) -> list[Node]:
        a100 = max(1, count // 10) if count >= 3 else 0
        gh200 = max(1, count * 3 // 10) if count >= 2 else 0
        cpu = count - a100 - gh200
        kinds = [CPU] * cpu + [GH200] * gh200 + [A100] * a100
        nodes = []
        for i, kind in enumerate(kinds):
            parts = [name for name, spec in PARTITIONS.items() if spec[0] is kind]
            if kind is CPU and i >= 64:
                parts.remove("debug")
            if kind is CPU and i < cpu // 2:
                parts.remove("long")
            boot = self.now - self.rng.randint(3600, 60 * 86400)
            nodes.append(Node(f"nid{i:06d}", kind, parts, boot_time=boot, last_busy=boot))
        rng = self.rng
        for node in nodes:
            roll = rng.random()
            if roll < 0.004:
                node.down = True
                node.reason = rng.choice(["Not responding", "Kill task failed", "NHC: link down"])
            elif roll < 0.012:
                node.drain = True
                node.reason = rng.choice(
                    ["HW: DIMM errors", "admin: firmware update", "NHC: filesystem check"]
                    + (["GPU XID 79", "GPU ECC errors"] if node.kind.gpus else [])
                )
        return nodes

    def _reservations(self) -> list[dict[str, Any]]:
        now, rng = self.now, self.rng
        cpu, gpu, a100 = (self.by_type.get(k, []) for k in ("cpu", "gh200", "a100"))
        resv = []
        if len(cpu) >= 8:
            maint = cpu[len(cpu) // 2 : len(cpu) // 2 + min(RACK_SIZE, len(cpu) // 8)]
            for i in maint:
                self.nodes[i].maint = self.nodes[i].reserved = True
                self.nodes[i].reason = "rack firmware upgrade"
            resv.append(
                self._resv("maint-rack", maint, now - 3 * 3600, now + 5 * 3600, ["MAINT"], "root")
            )
            planned = [i for i in cpu[:-1] if self.nodes[i].schedulable][-8:]
            for i in planned:
                self.nodes[i].planned = True
        if len(gpu) >= 8:
            workshop = gpu[-min(16, len(gpu) // 4) :]
            for i in workshop:
                self.nodes[i].reserved = True
            resv.append(
                self._resv("workshop", workshop, now - 3600, now + 7 * 3600, [], "", "datasci-llm")
            )
        if a100:
            start = now + 2 * 86400 + rng.randint(0, 3600)
            resv.append(
                self._resv("hackathon", a100, start, start + 86400, ["FLEX"], "", "datasci")
            )
        everything = list(range(len(self.nodes)))
        start = now + 6 * 86400
        resv.append(
            self._resv(
                "system-upgrade",
                everything,
                start,
                start + 12 * 3600,
                ["MAINT", "IGNORE_JOBS"],
                "root",
            )
        )
        return resv

    def _resv(
        self,
        name: str,
        nodes: list[int],
        start: int,
        end: int,
        flags: list[str],
        users: str,
        accounts: str = "",
    ) -> dict[str, Any]:
        cpus = sum(self.nodes[i].kind.cpus for i in nodes)
        return {
            "name": name,
            "node_list": hostlist.compress(self.nodes[i].name for i in nodes),
            "node_count": len(nodes),
            "core_count": cpus,
            "start_time": _n(start),
            "end_time": _n(end),
            "flags": [*flags, "SPEC_NODES"],
            "users": users,
            "accounts": accounts,
            "partition": "",
            "features": "",
            "licenses": "",
            "tres": f"cpu={cpus}",
        }

    def _room(self, kind: NodeType) -> float:
        """CPUs that may still be allocated before the node type is ~90% busy."""
        members = [self.nodes[i] for i in self.by_type.get(kind.name, [])]
        capacity = sum(kind.cpus for n in members if n.schedulable or n.alloc_cpus)
        return TARGET_UTILISATION * capacity - sum(n.alloc_cpus for n in members)

    def _initial_jobs(self) -> None:
        for kind in (CPU, GH200, A100):
            room, failures = self._room(kind), 0
            while failures < 40 and room > 0:
                job = self._new_job(kind, self.now - self.rng.randint(0, 6 * 3600))
                # Started a uniform fraction of its runtime ago, so jobs end at a steady rate.
                elapsed = self.rng.randint(0, max(0, job.runtime_s - 30))
                if self._start(job, self.now - elapsed):
                    room -= job.node_count * job.cpus_per_node
                    failures = 0
                else:
                    failures += 1
        busy = [n for n in self.nodes if n.alloc_cpus and not n.drain]
        for node in self.rng.sample(busy, k=min(len(busy), max(1, len(self.nodes) // 250))):
            node.drain = True
            node.reason = "Kill task failed"
        self._top_up_pending(target=max(10, len(self.jobs) // 4))
        self._array_jobs()

    def _new_job(self, kind: NodeType, submit: int) -> Job:
        rng = self.rng
        account = rng.choice(list(self.users))
        parts = [p for p, spec in PARTITIONS.items() if spec[0] is kind]
        partition = rng.choices(parts, weights=[8, 1, 2][: len(parts)])[0]
        max_min = PARTITIONS[partition][1]
        limit = rng.choice([m for m in LIMITS_MIN if m <= max_min] or [max_min])
        if partition == "long":
            limit = rng.choice([2 * 1440, 4 * 1440, 7 * 1440])
        qos = {"debug": "debug", "long": "long"}.get(partition) or rng.choices(
            ["normal", "high", "low"], weights=[80, 10, 10]
        )[0]
        roll = rng.random()
        if kind.gpus and roll < 0.6:
            gpus = rng.randint(1, kind.gpus - 1)
            count, cpus = 1, gpus * (kind.cpus // kind.gpus)
        elif not kind.gpus and roll < 0.65:
            gpus, count, cpus = 0, 1, 8 * rng.randint(1, kind.cpus // 16)
        else:
            gpus, cpus = kind.gpus, kind.cpus
            count = rng.choice([1, 1, 1, 1, 2, 2, 2, 4, 4, 8, 16, 32])
        self.next_id += 1
        return Job(
            id=self.next_id,
            name=rng.choice(JOB_NAMES),
            user=rng.choice(self.users[account]),
            account=account,
            partition=partition,
            qos=qos,
            submit=submit,
            limit_min=limit,
            node_count=count,
            cpus_per_node=cpus,
            mem_per_node=kind.memory_mb * cpus // kind.cpus // 1000 * 1000,
            gpus_per_node=gpus,
            runtime_s=int(limit * 60 * min(1.0, rng.uniform(0.1, 1.05))),
            priority=QOS[qos][0] + rng.randint(1, 500),
        )

    def _top_up_pending(self, target: int) -> None:
        pending = sum(1 for j in self.jobs.values() if j.state == "PENDING")
        reasons, weights = zip(*PENDING_REASONS, strict=True)
        kinds = [k for k in (CPU, GH200, A100) if k.name in self.by_type]
        for _ in range(max(0, target - pending)):
            kind = self.rng.choices(kinds, weights=[6, 3, 1][: len(kinds)])[0]
            job = self._new_job(kind, self.now - self.rng.randint(0, 2 * 86400))
            job.reason = self.rng.choices(reasons, weights=weights)[0]
            if job.reason == "Dependency":
                running = [j.id for j in self.jobs.values() if j.state == "RUNNING"]
                job.dependency = (
                    f"afterok:{self.rng.choice(running)}(unfulfilled)" if running else ""
                )
            self.jobs[job.id] = job

    def _array_jobs(self) -> None:
        """A few job arrays: some tasks running, the rest pending in one record."""
        for _ in range(max(1, len(self.nodes) // 1000)):
            parent = self._new_job(CPU, self.now - 3600)
            parent.cpus_per_node, parent.mem_per_node = 16, 32_000
            parent.node_count, parent.limit_min = 1, 120
            parent.array_job_id = parent.id
            tasks = list(range(self.rng.choice([50, 100, 200])))
            for task in tasks[:10]:
                job = self._copy_task(parent, task)
                if not self._start(job, self.now - self.rng.randint(60, 3600)):
                    break
                tasks.remove(task)
            parent.array_pending = tasks
            parent.array_size = len(tasks) + 10
            parent.reason = "JobArrayTaskLimit"
            self.jobs[parent.id] = parent

    def _copy_task(self, parent: Job, task: int) -> Job:
        self.next_id += 1
        job = Job(**{**parent.__dict__, "id": self.next_id, "array_pending": []})
        job.array_task_id = task
        job.runtime_s = int(parent.limit_min * 60 * self.rng.uniform(0.2, 0.9))
        return job

    # Scheduling

    def _start(self, job: Job, start: int) -> bool:
        members = self.by_partition[job.partition]
        whole = job.node_count > 1
        chosen: list[int] = []
        offset = self.rng.randrange(len(members))
        for k in range(len(members)):
            i = members[(offset + k) % len(members)]
            node = self.nodes[i]
            if not node.schedulable or (whole and node.alloc_cpus):
                continue
            if node.kind.cpus - node.alloc_cpus < job.cpus_per_node:
                continue
            if node.kind.gpus - node.alloc_gpus < job.gpus_per_node:
                continue
            chosen.append(i)
            if len(chosen) == job.node_count:
                break
        if len(chosen) < job.node_count:
            return False
        for i in chosen:
            node = self.nodes[i]
            node.alloc_cpus += job.cpus_per_node
            node.alloc_mem += job.mem_per_node
            node.alloc_gpus += job.gpus_per_node
        job.state, job.reason, job.start, job.nodes = "RUNNING", "None", start, chosen
        self.jobs[job.id] = job
        return True

    def _finish(self, job: Job, end: int) -> None:
        for i in job.nodes:
            node = self.nodes[i]
            node.alloc_cpus -= job.cpus_per_node
            node.alloc_mem -= job.mem_per_node
            node.alloc_gpus -= job.gpus_per_node
            node.last_busy = end
        job.end = end
        if job.runtime_s >= job.limit_min * 60:
            job.state, job.reason, job.exit_code = "TIMEOUT", "TimeLimit", 0
        else:
            roll = self.rng.random()
            job.state = "FAILED" if roll < 0.05 else "CANCELLED" if roll < 0.08 else "COMPLETED"
            job.exit_code = 1 if job.state == "FAILED" else 0
            job.reason = "NonZeroExitCode" if job.state == "FAILED" else "None"

    def advance(self, now: int) -> None:
        if now <= self.now:
            return
        self.now = now
        for job in list(self.jobs.values()):
            if job.state == "RUNNING" and job.start + job.runtime_s <= now:
                self._finish(job, job.start + job.runtime_s)
            elif job.state not in ("RUNNING", "PENDING") and job.end + MIN_JOB_AGE_S < now:
                del self.jobs[job.id]
        self._churn_drains()
        self._roll_reservations()
        pending = sorted(
            (j for j in self.jobs.values() if j.state == "PENDING"),
            key=lambda j: -j.priority,
        )
        for job in pending:
            # Dependencies resolve, begin times pass, limits free up.
            if job.reason not in SCHEDULABLE_REASONS and self.rng.random() < 0.02:
                job.reason, job.dependency = "Priority", ""
        room = {kind.name: self._room(kind) for kind in (CPU, GH200, A100)}
        attempts = 0
        for job in pending:
            kind = PARTITIONS[job.partition][0].name
            if job.reason not in SCHEDULABLE_REASONS or room[kind] <= 0:
                continue
            attempts += 1
            if attempts > 50:
                break
            candidate = self._copy_task(job, job.array_pending[0]) if job.array_pending else job
            if self._start(candidate, now):
                room[kind] -= job.node_count * job.cpus_per_node
                if job.array_pending:
                    job.array_pending.pop(0)
                    if not job.array_pending:
                        del self.jobs[job.id]
            elif job.reason == "Priority":
                job.reason = "Resources"
        running = sum(1 for j in self.jobs.values() if j.state == "RUNNING")
        self._top_up_pending(target=max(10, running // 4))

    def _roll_reservations(self) -> None:
        """Node flags are static, so active reservations never end and upcoming never start."""
        for resv in self.reservations:
            start, end = resv["start_time"]["number"], resv["end_time"]["number"]
            if start <= self.now and end - self.now < 3600:
                resv["end_time"] = _n(end + 6 * 3600)
            elif self.now < start < self.now + 3600:
                resv["start_time"], resv["end_time"] = _n(start + 7 * 86400), _n(end + 7 * 86400)

    def _churn_drains(self) -> None:
        """Now and then a busy node gets drained and a drained node is resumed."""
        rng = self.rng
        if rng.random() < 0.05:
            busy = [n for n in self.nodes if n.alloc_cpus and n.schedulable]
            if busy:
                node = rng.choice(busy)
                node.drain, node.reason = True, rng.choice(["Kill task failed", "NHC: high load"])
        if rng.random() < 0.05:
            drained = [n for n in self.nodes if n.drain and not n.alloc_cpus]
            if drained:
                node = rng.choice(drained)
                node.drain, node.reason = False, ""

    # Rendering as slurmrestd payloads

    def _raw_node(self, node: Node) -> dict[str, Any]:
        kind, rng = node.kind, self.rng
        if node.down:
            base = "DOWN"
        elif node.alloc_cpus >= kind.cpus:
            base = "ALLOCATED"
        else:
            base = "MIXED" if node.alloc_cpus else "IDLE"
        flags = [
            flag
            for flag, on in (
                ("DRAIN", node.drain),
                ("MAINTENANCE", node.maint),
                ("RESERVED", node.reserved),
                ("PLANNED", node.planned),
                ("NOT_RESPONDING", node.down),
            )
            if on
        ]
        tres = f"cpu={kind.cpus},mem={kind.memory_mb}M,billing={kind.cpus}"
        used = f"cpu={node.alloc_cpus},mem={node.alloc_mem}M" if node.alloc_cpus else ""
        gres = gres_used = ""
        if kind.gpu_model:
            model, total = kind.gpu_model, kind.gpus
            tres += f",gres/gpu={total},gres/gpu:{model}={total}"
            gres = f"gpu:{model}:{total}(S:0-{kind.sockets - 1})"
            gres_used = f"gpu:{model}:{node.alloc_gpus}({_idx(node.alloc_gpus)})"
            if node.alloc_gpus:
                used += f",gres/gpu={node.alloc_gpus},gres/gpu:{model}={node.alloc_gpus}"
        load = 0 if node.down else int(node.alloc_cpus * rng.uniform(70, 100) + rng.uniform(0, 50))
        free = kind.memory_mb - int(node.alloc_mem * rng.uniform(0.5, 0.95)) - 8000
        return {
            "name": node.name,
            "hostname": node.name,
            "address": node.name,
            "architecture": kind.arch,
            "operating_system": OS[kind.arch],
            "boards": 1,
            "sockets": kind.sockets,
            "cores": kind.cores,
            "threads": kind.threads,
            "cpus": kind.cpus,
            "effective_cpus": kind.cpus,
            "real_memory": kind.memory_mb,
            "alloc_memory": node.alloc_mem,
            "alloc_cpus": node.alloc_cpus,
            "alloc_idle_cpus": kind.cpus - node.alloc_cpus,
            "free_mem": _n(None if node.down else free),
            "cpu_load": load,
            "features": list(kind.features),
            "active_features": list(kind.features),
            "gres": gres,
            "gres_used": gres_used,
            "gres_drained": "N/A",
            "partitions": node.partitions,
            "state": [base, *flags],
            "reason": node.reason if (node.down or node.drain or node.maint) else "",
            "boot_time": _n(node.boot_time),
            "last_busy": _n(self.now if node.alloc_cpus else node.last_busy),
            "tres": tres,
            "tres_used": used,
            "version": SLURM_VERSION,
            "weight": 1,
            "port": 6818,
        }

    def _raw_job(self, job: Job) -> dict[str, Any]:
        nodes = hostlist.compress(self.nodes[i].name for i in job.nodes)
        count, cpus = job.node_count, job.node_count * job.cpus_per_node
        mem = job.node_count * job.mem_per_node
        gpus = job.node_count * job.gpus_per_node
        tres = f"cpu={cpus},mem={mem}M,node={count},billing={cpus}"
        if gpus:
            tres += f",gres/gpu={gpus}"
        started = job.state != "PENDING"
        if started:
            end = job.end or job.start + job.limit_min * 60
        elif job.reason == "Resources":
            end = self.now + 3600 + job.limit_min * 60
        else:
            end = 0
        array_tasks = ""
        if job.array_pending:
            array_tasks = hostlist.format_ranges(job.array_pending)
        return {
            "job_id": job.id,
            "name": job.name,
            "user_name": job.user,
            "account": job.account,
            "partition": job.partition,
            "qos": job.qos,
            "job_state": [job.state],
            "state_reason": job.reason,
            "nodes": nodes,
            "node_count": _n(count),
            "cpus": _n(cpus),
            "tasks": _n(count),
            "tres_req_str": tres,
            "tres_alloc_str": tres if started else "",
            "tres_per_node": f"gres/gpu:{job.gpus_per_node}" if job.gpus_per_node else "",
            "tres_per_job": "",
            "tres_per_task": "",
            "gres_detail": [f"gpu:{job.gpus_per_node}"] * count if started and gpus else [],
            "memory_per_node": _n(job.mem_per_node),
            "memory_per_cpu": _n(None),
            "submit_time": _n(job.submit),
            "start_time": _n(job.start or (self.now + 3600 if job.reason == "Resources" else 0)),
            "end_time": _n(end),
            "time_limit": _n(job.limit_min),
            "priority": _n(job.priority),
            "array_job_id": _n(job.array_job_id),
            "array_task_id": _n(job.array_task_id),
            "array_task_string": array_tasks,
            "command": f"/users/{job.user}/jobs/{job.name}.sbatch",
            "submit_line": f"sbatch jobs/{job.name}.sbatch",
            "comment": "checkpoint every 2h" if job.id % 7 == 0 else "",
            "current_working_directory": f"/users/{job.user}/{job.name}",
            "standard_output": "slurm-%j.out",
            "standard_error": "slurm-%j.out",
            "dependency": job.dependency,
            "features": "",
            "resv_name": "",
            "exit_code": {"status": ["SUCCESS"], "return_code": _n(job.exit_code)},
            "job_resources": self._job_resources(job, nodes)
            if started and self.job_resources
            else {},
        }

    def _job_resources(self, job: Job, nodes: str) -> dict[str, Any]:
        """Per node, socket and core allocation, as slurmrestd reports it.

        Normalisation ignores it, but it is about half of a real job record, so the demo
        carries it to load the parser like a real cluster does.
        """
        allocation = []
        for index, i in enumerate(job.nodes):
            kind = self.nodes[i].kind
            used = job.cpus_per_node // kind.threads
            sockets = [
                {
                    "index": s,
                    "cores": [
                        {
                            "index": c,
                            "status": ["ALLOCATED" if s * kind.cores + c < used else "UNALLOCATED"],
                        }
                        for c in range(kind.cores)
                    ],
                }
                for s in range(kind.sockets)
            ]
            allocation.append(
                {
                    "index": index,
                    "name": self.nodes[i].name,
                    "cpus": {"count": job.cpus_per_node, "used": 0},
                    "memory": {"used": 0, "allocated": job.mem_per_node},
                    "sockets": sockets,
                }
            )
        whole = job.cpus_per_node == self.nodes[job.nodes[0]].kind.cpus if job.nodes else False
        return {
            "select_type": ["CORE", "MEMORY"],
            "nodes": {
                "count": job.node_count,
                "select_type": ["AVAILABLE"],
                "list": nodes,
                "whole": whole,
                "allocation": allocation,
            },
            "cpus": job.node_count * job.cpus_per_node,
            "threads_per_core": _n(self.nodes[job.nodes[0]].kind.threads if job.nodes else 1),
        }

    def job_script(self, job_id: int) -> str | None:
        """A plausible batch script for a demo job, consistent with its request."""
        job = self.jobs.get(job_id)
        if job is None:
            return None
        hours, minutes = divmod(job.limit_min, 60)
        days, hours = divmod(hours, 24)
        limit = f"{days}-{hours:02d}:{minutes:02d}:00" if days else f"{hours:02d}:{minutes:02d}:00"
        if job.gpus_per_node:
            tasks, cpus_per_task = job.gpus_per_node, job.cpus_per_node // job.gpus_per_node
        else:
            tasks, cpus_per_task = job.cpus_per_node, 1
        options = [
            f"--job-name={job.name}",
            f"--account={job.account}",
            f"--partition={job.partition}",
            f"--qos={job.qos}",
            f"--nodes={job.node_count}",
            f"--ntasks-per-node={tasks}",
            f"--cpus-per-task={cpus_per_task}",
            f"--mem={job.mem_per_node // 1000}G",
            f"--time={limit}",
        ]
        if job.gpus_per_node:
            options.append(f"--gpus-per-node={job.gpus_per_node}")
        if job.array_job_id:
            options.append(f"--array=0-{max(job.array_size, 1) - 1}%10")
            options.append("--output=slurm-%A_%a.out")
        else:
            options.append("--output=slurm-%j.out")
        module, command = DEMO_PROGRAMS.get(job.name, ("gcc", f"./{job.name}"))
        lines = [
            "#!/bin/bash",
            *(f"#SBATCH {option}" for option in options),
            "",
            "set -euo pipefail",
            f"module load {module}",
            f'cd "$SCRATCH/{job.name}"',
            "",
            'echo "job $SLURM_JOB_ID on $SLURM_JOB_NODELIST ($SLURM_NTASKS tasks)"',
            f"srun {command}",
        ]
        return "\n".join(lines) + "\n"

    def _raw_partition(self, name: str) -> dict[str, Any]:
        kind, max_min, default_min, tier, allow_qos = PARTITIONS[name]
        members = [n for n in self.nodes if name in n.partitions]
        cpus = sum(n.kind.cpus for n in members)
        mem = sum(n.kind.memory_mb for n in members)
        tres = f"cpu={cpus},mem={mem}M,node={len(members)},billing={cpus}"
        if kind.gpus:
            tres += f",gres/gpu={kind.gpus * len(members)}"
        return {
            "name": name,
            "nodes": {
                "configured": hostlist.compress(n.name for n in members),
                "total": len(members),
            },
            "cpus": {"total": cpus},
            "maximums": {"time": _n(max_min)},
            "defaults": {"time": _n(default_min)},
            "accounts": {"allowed": "", "deny": ""},
            "qos": {"allowed": allow_qos, "deny": "", "assigned": ""},
            "tres": {"configured": tres},
            "priority": {"job_factor": 1, "tier": tier},
            "partition": {"state": ["UP"]},
            "flags": ["DEFAULT"] if name == "normal" else [],
        }

    def _raw_qos(self) -> list[dict[str, Any]]:
        result = []
        for name, (priority, wall, factor, limits) in QOS.items():
            per_user_tres = [
                {"type": t, "name": "", "count": c} for t, c in limits.get("max_tres_per_user", [])
            ]
            result.append(
                {
                    "name": name,
                    "description": f"{name} quality of service",
                    "flags": [],
                    "priority": _n(priority),
                    "usage_factor": _n(factor),
                    "preempt": {
                        "list": ["low"] if name == "high" else [],
                        "mode": ["REQUEUE"] if name == "low" else ["DISABLED"],
                    },
                    "limits": {
                        "max": {
                            "wall_clock": {"per": {"job": _n(wall)}},
                            "jobs": {"per": {"user": _n(limits.get("max_jobs_per_user"))}},
                            "tres": {"per": {"user": per_user_tres}},
                        }
                    },
                }
            )
        return result

    def _raw_accounting(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        accounts = [{"name": "root", "description": "default root account", "organization": "root"}]
        assocs: list[dict[str, Any]] = [{"account": "root", "user": "", "parent_account": ""}]
        for org, projects in ACCOUNTS.items():
            accounts.append({"name": org, "description": f"{org} division", "organization": org})
            assocs.append({"account": org, "user": "", "parent_account": "root"})
            for project in projects:
                name = f"{org}-{project}"
                accounts.append(
                    {"name": name, "description": f"{project} project", "organization": org}
                )
                assocs.append(
                    {
                        "account": name,
                        "user": "",
                        "parent_account": org,
                        "max": {"tres": {"total": [{"type": "cpu", "name": "", "count": 20000}]}},
                    }
                )
                for user in self.users[name]:
                    assocs.append(
                        {
                            "account": name,
                            "user": user,
                            "parent_account": "",
                            "default": {"qos": "normal"},
                            "max": {"jobs": {"per": {"count": _n(200)}}},
                        }
                    )
        return accounts, assocs

    def fetch(self, now: int) -> Fetched:
        self.advance(now)
        accounts, assocs = self._raw_accounting()
        meta = {"slurm": {"release": SLURM_VERSION, "cluster": "demo"}}
        # With job_resources the jobs are rendered lazily, so each bulky record is encoded
        # and dropped in turn instead of all of them existing at once.
        raw_jobs = (self._raw_job(j) for j in list(self.jobs.values()))
        raw: dict[str, Any] = {
            "nodes": {"nodes": [self._raw_node(n) for n in self.nodes], "meta": meta},
            "jobs": {"jobs": raw_jobs if self.job_resources else list(raw_jobs), "meta": meta},
            "partitions": {"partitions": [self._raw_partition(p) for p in PARTITIONS]},
            "reservations": {"reservations": self.reservations},
            "qos": {"qos": self._raw_qos()},
            "accounts": {"accounts": accounts},
            "associations": {"associations": assocs},
        }
        if self.job_resources:
            # Serialised and parsed back, so the data takes the same path as a real response.
            raw = {key: parse_json(_to_json(value)) for key, value in raw.items()}
        return Fetched(api_version=API_VERSION, slurm_version=SLURM_VERSION, raw=raw)

    def layout(self) -> Layout:
        """Island / rack / chassis layout in the same format as a custom layout file."""
        islands: list[dict[str, Any]] = []
        names = [n.name for n in self.nodes]
        for rack_no, rack_start in enumerate(range(0, len(names), RACK_SIZE)):
            if rack_no % RACKS_PER_ISLAND == 0:
                islands.append({"name": f"island-{len(islands) + 1}", "children": []})
            rack_names = names[rack_start : rack_start + RACK_SIZE]
            chassis = [
                {"name": f"r{rack_no + 1:03d}c{c + 1}", "nodes": hostlist.compress(chunk)}
                for c, start in enumerate(range(0, len(rack_names), CHASSIS_SIZE))
                if (chunk := rack_names[start : start + CHASSIS_SIZE])
            ]
            islands[-1]["children"].append({"name": f"rack-{rack_no + 1:03d}", "children": chassis})
        return parse_layout({"levels": ["island", "rack", "chassis"], "tree": islands}, "demo")
