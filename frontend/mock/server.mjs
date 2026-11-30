// Development mock of the HTTP API described in the project design doc ("HTTP API" section).
// Zero dependencies. Run: node frontend/mock/server.mjs
// Env: PORT (default 8080), MOCK_DELAY_MS (default 0).

import http from "node:http";
import zlib from "node:zlib";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT) || 8080;
const DELAY_MS = Number(process.env.MOCK_DELAY_MS) || 0;
const VERSION = "0.1.0-mock";
const SLURM_VERSION = "25.05.3";
const API_VERSION = "v0.0.43";
const T0 = Math.floor(Date.now() / 1000);

const NODE_STATES = [
  "idle", "mixed", "allocated", "down", "drained",
  "draining", "reserved", "maint", "planned", "unknown",
];

// ---------- helpers ----------

function mulberry32(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const f = mulberry32(seed);
  return {
    f,
    int: (a, b) => a + Math.floor(f() * (b - a + 1)),
    range: (a, b) => a + f() * (b - a),
    pick: (arr) => arr[Math.floor(f() * arr.length)],
    chance: (p) => f() < p,
    weighted(pairs) {
      let total = 0;
      for (const [, w] of pairs) total += w;
      let x = f() * total;
      for (const [v, w] of pairs) {
        x -= w;
        if (x < 0) return v;
      }
      return pairs[pairs.length - 1][0];
    },
  };
}

const round2 = (x) => Math.round(x * 100) / 100;
const round4 = (x) => Math.round(x * 10000) / 10000;
const pad = (n, w) => String(n).padStart(w, "0");

// Compress node names into a Slurm hostlist, e.g. nid[001000-001003,001010].
function hostlist(names) {
  if (!names || names.length === 0) return null;
  const groups = new Map();
  const plain = [];
  for (const name of names) {
    const m = /^(.*?)(\d+)$/.exec(name);
    if (!m) {
      plain.push(name);
      continue;
    }
    const key = m[1] + "\u0000" + m[2].length;
    if (!groups.has(key)) groups.set(key, { prefix: m[1], width: m[2].length, nums: [] });
    groups.get(key).nums.push(Number(m[2]));
  }
  const parts = [...plain];
  for (const g of groups.values()) {
    const nums = [...new Set(g.nums)].sort((a, b) => a - b);
    if (nums.length === 1) {
      parts.push(g.prefix + pad(nums[0], g.width));
      continue;
    }
    const ranges = [];
    let lo = nums[0];
    let prev = nums[0];
    for (let i = 1; i <= nums.length; i++) {
      const n = nums[i];
      if (n === prev + 1) {
        prev = n;
        continue;
      }
      ranges.push(lo === prev ? pad(lo, g.width) : `${pad(lo, g.width)}-${pad(prev, g.width)}`);
      lo = prev = n;
    }
    parts.push(`${g.prefix}[${ranges.join(",")}]`);
  }
  return parts.join(",");
}

// ---------- static catalogues ----------

const NODE_TYPES = {
  cpu: {
    cpus: 256, mem: 512000, gpuModel: null, gpus: 0, partitions: ["normal"],
    features: ["cpu", "amd"], arch: "x86_64", sockets: 2, cores: 64, threads: 2, weight: 10,
  },
  gh200: {
    cpus: 288, mem: 860000, gpuModel: "gh200", gpus: 4, partitions: ["gpu", "debug"],
    features: ["gpu", "gh200"], arch: "aarch64", sockets: 4, cores: 72, threads: 1, weight: 100,
  },
  a100: {
    cpus: 128, mem: 1024000, gpuModel: "a100", gpus: 8, partitions: ["a100"],
    features: ["gpu", "a100"], arch: "x86_64", sockets: 2, cores: 32, threads: 2, weight: 50,
  },
  mc: {
    cpus: 256, mem: 256000, gpuModel: null, gpus: 0, partitions: ["normal", "debug"],
    features: ["cpu", "amd", "mc"], arch: "x86_64", sockets: 2, cores: 64, threads: 2, weight: 10,
  },
};

const USERNAMES = [
  "amueller", "bkeller", "cweber", "dschmid", "efischer", "fmeyer", "gwagner", "hbecker",
  "ischulz", "jhoffmann", "kkoch", "lrichter", "mklein", "nwolf", "oschroeder", "pneumann",
  "qzimmermann", "rbraun", "skrueger", "thofmann", "ugarcia", "vrossi", "wbianchi", "xchen",
  "yli", "zwang", "aperez", "bnguyen", "cdubois", "dmartin", "eleroy", "fmoreau",
  "gromano", "hsato", "itanaka", "jkim", "kpark", "lsilva", "msantos", "nkowalski",
];

const JOB_NAMES = [
  "train", "bert-ft", "gromacs", "lammps_md", "cp2k", "vasp_relax", "icon-run", "cosmo",
  "wrf", "nemo", "namd", "pytorch-ddp", "llama-pretrain", "inference", "eval", "sim",
  "postproc", "jupyter", "interactive", "bash", "climate_ens", "qe-scf", "openfoam",
  "specfem", "python",
];

const ORGS = [
  { name: "ethz", organization: "ETH Zurich", topics: ["Climate modelling at km scale", "Materials discovery", "Large language models"] },
  { name: "epfl", organization: "EPFL", topics: ["Brain simulation", "Plasma physics", "Computer vision"] },
  { name: "uzh", organization: "University of Zurich", topics: ["Cosmology simulations", "Computational chemistry"] },
  { name: "unibas", organization: "University of Basel", topics: ["Structural biology", "Quantum transport"] },
  { name: "psi", organization: "Paul Scherrer Institute", topics: ["Neutron scattering analysis", "Accelerator design"] },
];

const SUBPROJECTS = [
  ["ml", "Machine learning workloads"],
  ["sim", "Production simulations"],
  ["dev", "Development and testing"],
];

const QOS_LIST = [
  {
    name: "normal", description: "Default QOS", priority: 100, flags: ["DENY_LIMIT"],
    preempt: null, preempt_mode: ["CANCEL"], max_wall_s: 86400,
    limits: { max_jobs_per_user: 100, max_submit_jobs_per_user: 500, max_tres_per_user: "cpu=10000,gres/gpu=64" },
    usage_factor: 1,
  },
  {
    name: "high", description: "High priority, double charge", priority: 1000, flags: ["DENY_LIMIT"],
    preempt: ["low"], preempt_mode: ["CANCEL"], max_wall_s: 86400,
    limits: { max_jobs_per_user: 10, max_tres_per_user: "cpu=50000,gres/gpu=256" },
    usage_factor: 2,
  },
  {
    name: "debug", description: "Short interactive and test jobs", priority: 500, flags: ["DENY_LIMIT"],
    preempt: null, preempt_mode: ["CANCEL"], max_wall_s: 1800,
    limits: { max_jobs_per_user: 2, max_tres_per_job: "node=4" },
    usage_factor: 1,
  },
  {
    name: "long", description: "Long running jobs", priority: 50, flags: [],
    preempt: null, preempt_mode: ["CANCEL"], max_wall_s: 259200,
    limits: { max_jobs_per_user: 5, max_tres_per_user: "node=16" },
    usage_factor: 1,
  },
  {
    name: "low", description: "Preemptible, half charge", priority: 10, flags: ["NO_RESERVE"],
    preempt: null, preempt_mode: ["REQUEUE"], max_wall_s: 86400,
    limits: { max_jobs_per_user: 500 },
    usage_factor: 0.5,
  },
];

// ---------- layouts ----------

function mkNode(name, t) {
  return { name, t, state: "idle", flags: [], reason: null, cpusAlloc: 0, memAlloc: 0, gpusAlloc: 0, running: [], special: null };
}

// [island, type, racks of 64, racks of 32]
const ALPS_LAYOUT = [
  { name: "dc1", islands: [["island-a", "gh200", 14, 0], ["island-b", "gh200", 14, 0], ["island-c", "gh200", 14, 2]] },
  { name: "dc2", islands: [["island-d", "cpu", 14, 0], ["island-e", "cpu", 13, 2], ["island-f", "a100", 6, 2]] },
];

function buildAlpsLayout() {
  const nodes = [];
  const racks = new Map();
  const tree = [];
  let islandIdx = 0;
  for (const dc of ALPS_LAYOUT) {
    const dcGroup = { name: dc.name, kind: "datacenter", children: [] };
    for (const [iname, type, n64, n32] of dc.islands) {
      islandIdx++;
      const letter = iname.slice(-1);
      const island = { name: iname, kind: "island", children: [] };
      let nid = 1000 * islandIdx;
      const sizes = [...Array(n64).fill(64), ...Array(n32).fill(32)];
      sizes.forEach((size, r) => {
        const rname = `rack-${letter}${pad(r + 1, 2)}`;
        const names = [];
        for (let i = 0; i < size; i++) {
          const node = mkNode(`nid${pad(nid++, 6)}`, NODE_TYPES[type]);
          nodes.push(node);
          names.push(node.name);
        }
        racks.set(rname, names);
        island.children.push({ name: rname, kind: "rack", children: [], nodes: names });
      });
      dcGroup.children.push(island);
    }
    tree.push(dcGroup);
  }
  const unassigned = [];
  for (let i = 0; i < 50; i++) {
    const node = mkNode(`nid${pad(8000 + i, 6)}`, NODE_TYPES.cpu);
    nodes.push(node);
    unassigned.push(node.name);
  }
  tree.push({ name: "unassigned", kind: "unassigned", children: [], nodes: unassigned });
  return { nodes, racks, tree, levels: ["datacenter", "island", "rack"], source: "layout" };
}

function buildEigerLayout() {
  const nodes = [];
  const racks = new Map();
  const tree = [];
  const total = 600;
  for (let s = 0; s * 36 < total; s++) {
    const names = [];
    for (let i = s * 36; i < Math.min(total, (s + 1) * 36); i++) {
      const node = mkNode(`nid${pad(1 + i, 6)}`, NODE_TYPES.mc);
      nodes.push(node);
      names.push(node.name);
    }
    const sname = `sw-leaf-${pad(s + 1, 2)}`;
    racks.set(sname, names);
    tree.push({ name: sname, kind: "switch", children: [], nodes: names });
  }
  return { nodes, racks, tree, levels: ["switch"], source: "inferred" };
}

// ---------- cluster generation ----------

function buildAccounts(rng, orgs, users) {
  const leaves = [];
  const orgOf = new Map();
  let projNo = 1100;
  const mkAcc = (name, description, organization, parent, limits) => ({
    name, description, organization, parent, children: [], userObjs: [], limits,
  });
  const root = mkAcc("root", "Root account", null, null, {});
  for (const org of orgs) {
    const o = mkAcc(org.name, org.organization, org.organization, "root", {
      grp_tres: `cpu=${rng.int(2, 20) * 10000},gres/gpu=${rng.int(2, 20) * 100}`,
    });
    root.children.push(o);
    for (const topic of org.topics) {
      const pname = `s${projNo++}`;
      const p = mkAcc(pname, topic, org.organization, org.name, {
        max_jobs: 500,
        grp_tres_mins: `cpu=${rng.int(1, 50) * 1000000}`,
      });
      o.children.push(p);
      const nsub = rng.int(1, 3);
      for (let i = 0; i < nsub; i++) {
        const [suffix, desc] = SUBPROJECTS[i];
        const leaf = mkAcc(`${pname}-${suffix}`, `${topic}: ${desc.toLowerCase()}`, org.organization, pname, {});
        p.children.push(leaf);
        leaves.push(leaf);
        orgOf.set(leaf.name, org.name);
      }
    }
  }
  // Every leaf gets at least one user; users get 1-3 leaves.
  const userObjs = users.map((name) => ({ name, accounts: [] }));
  leaves.forEach((leaf, i) => {
    const u = userObjs[i % userObjs.length];
    if (!u.accounts.includes(leaf)) u.accounts.push(leaf);
  });
  for (const u of userObjs) {
    const want = rng.int(1, 3);
    while (u.accounts.length < want) {
      const leaf = rng.pick(leaves);
      if (!u.accounts.includes(leaf)) u.accounts.push(leaf);
    }
    for (const leaf of u.accounts) {
      leaf.userObjs.push({
        name: u.name,
        default_qos: "normal",
        limits: rng.chance(0.3) ? { max_jobs: 200, max_submit_jobs: 500 } : {},
      });
    }
  }
  return { root, leaves, userObjs, orgOf };
}

function buildCluster(spec) {
  const rng = makeRng(spec.seed);
  const base = T0 - spec.lag; // reference time for generated data
  const layout = spec.layout();
  const nodes = layout.nodes;
  const nodeByName = new Map(nodes.map((n) => [n.name, n]));

  const users = USERNAMES.slice(0, spec.users);
  const acc = buildAccounts(rng, spec.orgs, users);
  const leafByName = new Map(acc.leaves.map((l) => [l.name, l]));
  // Partition restricted to the leaves of some organisations.
  const restricted = new Map();
  let a100Accounts = null;
  if (spec.a100Orgs) {
    const orgs = new Set(spec.a100Orgs);
    a100Accounts = acc.leaves.filter((l) => orgs.has(acc.orgOf.get(l.name))).map((l) => l.name);
    restricted.set("a100", a100Accounts);
  }

  // Special node blocks tied to reservations.
  for (const s of spec.specials) {
    const names = layout.racks.get(s.rack).slice(0, s.count ?? undefined);
    for (const name of names) {
      const n = nodeByName.get(name);
      n.state = s.state;
      n.flags = [...s.flags];
      n.special = s.state;
    }
  }

  // Random state mix.
  for (const n of nodes) {
    if (n.special) continue;
    const state = rng.weighted([
      ["down", 1], ["drained", 1], ["draining", 0.5], ["planned", 0.05], ["unknown", 0.05],
      ["idle", 8], ["mixed", 11], ["allocated", 78.4],
    ]);
    n.state = state;
    if (state === "down") {
      n.flags = ["NOT_RESPONDING"];
      n.reason = rng.weighted([["Not responding", 6], ["Node unexpectedly rebooted", 2], ["Kill task failed", 1]]);
    } else if (state === "drained") {
      n.flags = ["DRAIN"];
      n.reason = n.t.gpus
        ? rng.pick(["hw failure: DIMM B2", "nvidia-smi failure", "NHC: check_fs_mount failed"])
        : rng.pick(["hw failure: DIMM B2", "bad cpu", "NHC: check_fs_mount failed"]);
    } else if (state === "draining") {
      n.flags = ["DRAIN"];
      n.reason = n.t.gpus
        ? rng.pick(["nvidia-smi failure", "scheduled reboot", "admin: kernel update"])
        : rng.pick(["scheduled reboot", "admin: kernel update"]);
    } else if (state === "planned") {
      n.flags = ["PLANNED"];
    } else if (state === "unknown") {
      n.flags = ["NOT_RESPONDING"];
    }
  }

  // Jobs.
  const jobs = [];
  let seq = 0;
  const newJob = (props) => {
    const j = {
      seq: seq++, id: 0, arrayGroup: null, arrayIdx: null, dependsOn: null,
      nodes: [], cpus: 0, gpus: 0, mem: 0, start: null, end: null, elapsedStatic: null,
      reservation: null, ...props,
    };
    jobs.push(j);
    return j;
  };
  const place = (j, n, cpus, gpus, mem) => {
    j.nodes.push(n);
    j.cpus += cpus;
    j.gpus += gpus;
    j.mem += mem;
    n.cpusAlloc += cpus;
    n.gpusAlloc += gpus;
    n.memAlloc += mem;
    n.running.push(j);
  };
  const pickUserAccount = (partition) => {
    if (partition === "a100" && a100Accounts) {
      const leaf = leafByName.get(rng.pick(a100Accounts));
      return { user: rng.pick(leaf.userObjs).name, account: leaf.name };
    }
    // Skew towards a few heavy users.
    const u = acc.userObjs[Math.floor(rng.f() ** 1.7 * acc.userObjs.length)];
    return { user: u.name, account: rng.pick(u.accounts).name };
  };
  const partitionFor = (t, small) => {
    if (t === NODE_TYPES.gh200) return small && rng.chance(0.08) ? "debug" : "gpu";
    if (t === NODE_TYPES.a100) return "a100";
    if (t === NODE_TYPES.mc) return small && rng.chance(0.1) ? "debug" : "normal";
    return "normal";
  };
  const qosFor = (partition) =>
    partition === "debug" ? "debug" : rng.weighted([["normal", 75], ["high", 10], ["low", 10], ["long", 5]]);
  const limitFor = (partition) =>
    partition === "debug" ? rng.pick([900, 1800]) : rng.pick([1800, 3600, 7200, 14400, 43200, 86400, 86400]);
  const runningProps = (t, small) => {
    const partition = partitionFor(t, small);
    const { user, account } = pickUserAccount(partition);
    const limit = limitFor(partition);
    const start = base - rng.int(60, Math.floor(limit * 0.97));
    return {
      name: rng.pick(JOB_NAMES), user, account, partition, qos: qosFor(partition),
      state: "RUNNING", reason: null, limit, start, end: start + limit,
      submit: start - rng.int(0, 6 * 3600), priority: rng.int(1000, 50000),
    };
  };

  // Array runs among single-node partial jobs.
  let arr = null;
  const partialProps = (t) => {
    if (arr && arr.left > 0) {
      arr.left--;
      return { ...arr.props, arrayGroup: arr.group, arrayIdx: arr.idx++ };
    }
    arr = null;
    const props = runningProps(t, true);
    if (rng.chance(0.02)) {
      arr = { props, left: rng.int(4, 14), group: {}, idx: 1 };
      return { ...props, arrayGroup: arr.group, arrayIdx: 0 };
    }
    return props;
  };

  // Split n gpus into chunks of 1-2.
  const chunks = (n) => {
    const out = [];
    while (n > 0) {
      const c = Math.min(n, rng.chance(0.35) ? 1 : 2);
      out.push(c);
      n -= c;
    }
    return out;
  };

  const busy = nodes.filter((n) => n.state === "allocated" || n.state === "mixed" || n.state === "draining");
  for (let i = 0; i < busy.length; ) {
    const n = busy[i];
    const t = n.t;
    if (n.state === "allocated") {
      const k = rng.weighted([[1, 25], [2, 20], [4, 20], [8, 15], [16, 10], [32, 6], [64, 2], [128, 0.6]]);
      const group = [n];
      let j = i + 1;
      while (group.length < k && j < busy.length && busy[j].state === "allocated" && busy[j].t === t) {
        group.push(busy[j++]);
      }
      i = j;
      if (group.length === 1 && t.gpus && rng.chance(0.15)) {
        // Node shared by several GPU jobs.
        const cpg = t.cpus / t.gpus;
        const mpg = Math.floor(t.mem / t.gpus);
        for (const c of chunks(t.gpus)) place(newJob(runningProps(t, true)), n, cpg * c, c, mpg * c);
      } else {
        const job = newJob(runningProps(t, group.length <= 4));
        for (const g of group) place(job, g, t.cpus, t.gpus, t.mem);
      }
    } else {
      i++;
      if (t.gpus) {
        const cpg = t.cpus / t.gpus;
        const mpg = Math.floor(t.mem / t.gpus);
        for (const c of chunks(rng.int(1, t.gpus - 1))) {
          place(newJob(partialProps(t)), n, cpg * c, c, Math.round(mpg * c * rng.range(0.5, 1)));
        }
      } else {
        let total = 16 * rng.int(1, t.cpus / 16 - 2);
        const parts = total >= 32 && rng.chance(0.4) ? [16 * Math.floor(total / 32), 0] : [total];
        if (parts.length === 2) parts[1] = total - parts[0];
        const mpc = Math.floor(t.mem / t.cpus);
        for (const c of parts) place(newJob(partialProps(t)), n, c, 0, Math.round(mpc * c * rng.range(0.4, 1)));
      }
    }
  }
  const nRunning = jobs.length;

  // Pending jobs.
  const nPending = Math.round((nRunning * 25) / 70);
  const runningJobs = jobs.slice();
  let pendingMade = 0;
  while (pendingMade < nPending) {
    const partition = rng.weighted(spec.pendingPartitions);
    const t = spec.partitionType[partition];
    const count = rng.weighted([[1, 60], [2, 12], [4, 12], [8, 8], [16, 5], [32, 2], [128, 1]]);
    let cpus = count * t.cpus;
    let gpus = count * t.gpus;
    if (count === 1 && rng.chance(0.5)) {
      if (t.gpus) {
        gpus = rng.int(1, t.gpus);
        cpus = (t.cpus / t.gpus) * gpus;
      } else {
        cpus = 16 * rng.int(1, t.cpus / 16);
      }
    }
    const mem = Math.round((t.mem / t.cpus) * cpus * rng.range(0.5, 1));
    const { user, account } = pickUserAccount(partition);
    const reason = rng.weighted([["Priority", 50], ["Resources", 25], ["QOSMaxJobsPerUserLimit", 12], ["Dependency", 13]]);
    const props = {
      name: rng.pick(JOB_NAMES), user, account, partition, qos: qosFor(partition),
      state: "PENDING", reason, limit: limitFor(partition), submit: base - rng.int(30, 2 * 86400),
      priority: rng.int(500, 40000), pendCount: count,
      dependsOn: reason === "Dependency" ? rng.pick(runningJobs) : null,
    };
    const tasks = rng.chance(0.03) ? rng.int(10, 40) : 1;
    const group = tasks > 1 ? {} : null;
    for (let k = 0; k < tasks && pendingMade < nPending; k++, pendingMade++) {
      const j = newJob({ ...props, arrayGroup: group, arrayIdx: group ? k : null });
      j.cpus = cpus;
      j.gpus = gpus;
      j.mem = mem;
    }
  }

  // A few COMPLETING / SUSPENDED jobs on otherwise idle nodes.
  const idle = nodes.filter((n) => n.state === "idle");
  const nOther = Math.max(2, Math.round(nRunning * 0.01));
  for (let k = 0; k < nOther && idle.length; k++) {
    const n = idle[rng.int(0, idle.length - 1)];
    const t = n.t;
    const partition = partitionFor(t, true);
    const { user, account } = pickUserAccount(partition);
    const limit = limitFor(partition);
    const completing = rng.chance(0.6);
    const start = base - rng.int(120, limit);
    const end = completing ? base - rng.int(0, 60) : null;
    const j = newJob({
      name: rng.pick(JOB_NAMES), user, account, partition, qos: qosFor(partition),
      state: completing ? "COMPLETING" : "SUSPENDED", reason: completing ? null : "None",
      limit, start, end, submit: start - rng.int(0, 3600), priority: rng.int(1000, 50000),
      elapsedStatic: completing ? end - start : rng.int(60, base - start),
    });
    j.nodes.push(n);
    j.cpus = t.cpus;
    j.gpus = t.gpus;
    j.mem = Math.round(t.mem * 0.5);
  }

  // Ids by submit order; array tasks stay contiguous.
  jobs.sort((a, b) => a.submit - b.submit || a.seq - b.seq);
  const arraySubmit = new Map();
  for (const j of jobs) {
    if (!j.arrayGroup) continue;
    if (!arraySubmit.has(j.arrayGroup)) arraySubmit.set(j.arrayGroup, j.submit);
  }
  for (const j of jobs) if (j.arrayGroup) j.submit = arraySubmit.get(j.arrayGroup);
  jobs.sort((a, b) => a.submit - b.submit || (a.arrayGroup && a.arrayGroup === b.arrayGroup ? a.arrayIdx - b.arrayIdx : a.seq - b.seq));
  let id = spec.firstJobId;
  let prevGroup = null;
  const groupFirst = new Map();
  for (const j of jobs) {
    if (!(j.arrayGroup && j.arrayGroup === prevGroup)) id += rng.int(1, 4);
    else id += 1;
    j.id = id;
    prevGroup = j.arrayGroup;
    if (j.arrayGroup && !groupFirst.has(j.arrayGroup)) groupFirst.set(j.arrayGroup, id);
  }
  // Dependencies point at an older job.
  const runningById = jobs.filter((j) => j.state === "RUNNING");
  for (const j of jobs) {
    if (!j.dependsOn || j.dependsOn.id < j.id) continue;
    const older = runningById.filter((r) => r.id < j.id);
    if (older.length) j.dependsOn = rng.pick(older);
    else {
      j.dependsOn = null;
      j.reason = "Priority";
    }
  }
  for (const j of jobs) {
    j.array_job_id =j.arrayGroup ? groupFirst.get(j.arrayGroup) : null;
    j.array_task_id = j.arrayGroup ? j.arrayIdx : null;
    j.dependency = j.dependsOn ? `afterok:${j.dependsOn.id}` : null;
    j.hostlist = hostlist(j.nodes.map((n) => n.name));
    j.nodeCount = j.nodes.length || j.pendCount || null;
  }
  const jobById = new Map(jobs.map((j) => [j.id, j]));

  // Node views (static).
  for (const n of nodes) {
    const t = n.t;
    const off = n.state === "down" || n.state === "planned" || n.state === "unknown";
    let load = null;
    if (!off) {
      load = n.cpusAlloc > 0 ? round2(n.cpusAlloc * rng.range(0.4, 1.0)) : round2(rng.range(0, 0.5));
    }
    const free = off ? null : Math.max(0, t.mem - Math.round(n.memAlloc * rng.range(0.3, 0.9)) - rng.int(2000, 8000));
    const ids = n.running.map((j) => j.id).sort((a, b) => a - b);
    n.view = {
      name: n.name,
      state: n.state,
      flags: n.flags,
      reason: n.reason,
      partitions: t.partitions,
      features: t.features,
      cpus: { total: t.cpus, alloc: n.cpusAlloc },
      memory_mb: { total: t.mem, alloc: n.memAlloc, free },
      gpus: t.gpus ? [{ model: t.gpuModel, total: t.gpus, alloc: n.gpusAlloc }] : [],
      cpu_load: load,
      jobs: ids,
    };
    n.bootTime = base - rng.int(3600, 40 * 86400);
    n.lastBusy = n.cpusAlloc > 0 ? base - rng.int(0, 60) : base - rng.int(300, 3 * 86400);
  }

  // Partitions (static).
  const partitions = spec.partitions.map((p) => {
    const members = nodes.filter((n) => n.t.partitions.includes(p.name));
    const byState = {};
    let cpusTotal = 0, cpusAlloc = 0, gpusTotal = 0, gpusAlloc = 0, memTotal = 0;
    for (const n of members) {
      byState[n.state] = (byState[n.state] || 0) + 1;
      cpusTotal += n.t.cpus;
      cpusAlloc += n.cpusAlloc;
      gpusTotal += n.t.gpus;
      gpusAlloc += n.gpusAlloc;
      memTotal += n.t.mem;
    }
    let running = 0, pending = 0;
    for (const j of jobs) {
      if (j.partition !== p.name) continue;
      if (j.state === "RUNNING") running++;
      else if (j.state === "PENDING") pending++;
    }
    return {
      name: p.name,
      state: "UP",
      default: p.default,
      nodes: hostlist(members.map((n) => n.name)),
      node_count: members.length,
      cpus_total: cpusTotal,
      max_time_s: p.max_time_s,
      default_time_s: p.default_time_s,
      qos: p.qos,
      allow_accounts: restricted.get(p.name) ?? p.allow_accounts,
      allow_qos: p.allow_qos,
      tres: `cpu=${cpusTotal},mem=${memTotal}M,node=${members.length},billing=${cpusTotal}` + (gpusTotal ? `,gres/gpu=${gpusTotal}` : ""),
      priority_tier: p.priority_tier,
      usage: {
        nodes_by_state: byState,
        cpus: { total: cpusTotal, alloc: cpusAlloc },
        gpus: { total: gpusTotal, alloc: gpusAlloc },
        jobs: { running, pending },
      },
    };
  });

  // Reservations.
  const reservations = spec.reservations.map((r) => {
    const names = r.rack ? layout.racks.get(r.rack).slice(0, r.count ?? undefined) : nodes.filter((n) => n.t === r.type).map((n) => n.name);
    const cpus = names.reduce((s, name) => s + nodeByName.get(name).t.cpus, 0);
    return {
      name: r.name,
      start_time: base + r.start,
      end_time: base + r.end,
      nodes: hostlist(names),
      node_count: names.length,
      partition: r.partition,
      users: r.users,
      accounts: r.accounts,
      flags: r.flags,
      tres: `cpu=${cpus}`,
    };
  });

  // Account live usage, aggregated bottom-up.
  const leafLive = new Map();
  for (const j of jobs) {
    if (!j.account) continue;
    let l = leafLive.get(j.account);
    if (!l) leafLive.set(j.account, (l = { running_jobs: 0, pending_jobs: 0, cpus: 0, gpus: 0 }));
    if (j.state === "RUNNING") {
      l.running_jobs++;
      l.cpus += j.cpus;
      l.gpus += j.gpus;
    } else if (j.state === "PENDING") {
      l.pending_jobs++;
    }
  }
  const toAccount = (a) => {
    const children = a.children.map(toAccount);
    const live = { ...(leafLive.get(a.name) || { running_jobs: 0, pending_jobs: 0, cpus: 0, gpus: 0 }) };
    for (const c of children) {
      live.running_jobs += c.live.running_jobs;
      live.pending_jobs += c.live.pending_jobs;
      live.cpus += c.live.cpus;
      live.gpus += c.live.gpus;
    }
    return {
      name: a.name,
      description: a.description,
      organization: a.organization,
      parent: a.parent,
      children,
      users: a.userObjs,
      limits: a.limits,
      live,
    };
  };
  const accounts = [toAccount(acc.root)];

  // Summary.
  const byState = Object.fromEntries(NODE_STATES.map((s) => [s, 0]));
  const summary = {
    nodes: { total: nodes.length, by_state: byState },
    cpus: { total: 0, alloc: 0 },
    memory_mb: { total: 0, alloc: 0 },
    gpus: { total: 0, alloc: 0, by_model: {} },
    jobs: { running: 0, pending: 0, other: 0 },
  };
  for (const n of nodes) {
    byState[n.state]++;
    summary.cpus.total += n.t.cpus;
    summary.cpus.alloc += n.cpusAlloc;
    summary.memory_mb.total += n.t.mem;
    summary.memory_mb.alloc += n.memAlloc;
    if (n.t.gpus) {
      summary.gpus.total += n.t.gpus;
      summary.gpus.alloc += n.gpusAlloc;
      const m = (summary.gpus.by_model[n.t.gpuModel] ??= { total: 0, alloc: 0 });
      m.total += n.t.gpus;
      m.alloc += n.gpusAlloc;
    }
  }
  for (const j of jobs) {
    if (j.state === "RUNNING") summary.jobs.running++;
    else if (j.state === "PENDING") summary.jobs.pending++;
    else summary.jobs.other++;
  }

  return {
    ...spec.meta,
    lag: spec.lag,
    nodes, nodeByName, jobs, jobById, partitions, reservations, accounts, summary,
    topology: { source: layout.source, levels: layout.levels, tree: layout.tree },
  };
}

// ---------- cluster specs ----------

const ALPS = {
  seed: 20251129,
  lag: 0,
  meta: {
    id: "alps", name: "Alps", description: "HPE Cray EX: GH200, A100 and CPU nodes",
    demo: false, status: "ok", error: null, poll_interval: 10, jobs_interval: 30, accounting_interval: 600,
  },
  layout: buildAlpsLayout,
  users: 40,
  orgs: ORGS,
  firstJobId: 4100000,
  specials: [
    { rack: "rack-e03", state: "maint", flags: ["MAINT", "RESERVED"] },
    { rack: "rack-b05", count: 16, state: "reserved", flags: ["RESERVED"] },
  ],
  partitionType: { normal: NODE_TYPES.cpu, debug: NODE_TYPES.gh200, gpu: NODE_TYPES.gh200, a100: NODE_TYPES.a100 },
  pendingPartitions: [["gpu", 55], ["normal", 30], ["a100", 10], ["debug", 5]],
  partitions: [
    { name: "normal", default: true, max_time_s: 86400, default_time_s: 3600, qos: null, allow_accounts: null, allow_qos: ["normal", "high", "low", "long"], priority_tier: 1 },
    { name: "debug", default: false, max_time_s: 1800, default_time_s: 600, qos: "debug", allow_accounts: null, allow_qos: ["debug"], priority_tier: 10 },
    { name: "gpu", default: false, max_time_s: 86400, default_time_s: 3600, qos: null, allow_accounts: null, allow_qos: ["normal", "high", "low", "long"], priority_tier: 1 },
    { name: "a100", default: false, max_time_s: 86400, default_time_s: 3600, qos: null, allow_accounts: null, allow_qos: null, priority_tier: 1 },
  ],
  a100Orgs: ["uzh", "psi"],
  reservations: [
    { name: "maint-rack-e03", rack: "rack-e03", start: -2 * 3600, end: 6 * 3600, partition: null, users: ["root"], accounts: null, flags: ["MAINT", "IGNORE_JOBS"] },
    { name: "course-gh200", rack: "rack-b05", count: 16, start: -3600, end: 5 * 3600, partition: "gpu", users: ["amueller", "bkeller", "xchen", "jkim"], accounts: null, flags: ["SPEC_NODES"] },
    { name: "upgrade-a100", type: NODE_TYPES.a100, start: 3 * 86400, end: 3 * 86400 + 12 * 3600, partition: "a100", users: ["root"], accounts: null, flags: ["MAINT"] },
    { name: "hackathon-2026", rack: "rack-a01", start: -10 * 86400, end: -8 * 86400, partition: "gpu", users: null, accounts: ["s1100-ml", "s1103-ml"], flags: [] },
  ],
};

const EIGER = {
  seed: 7311,
  lag: 300,
  meta: {
    id: "eiger", name: "Eiger", description: "HPE Cray EX: AMD EPYC CPU nodes",
    demo: true, status: "stale", error: "slurmrestd timeout after 30s", poll_interval: 20, jobs_interval: 20,
    accounting_interval: 20,
  },
  layout: buildEigerLayout,
  users: 25,
  orgs: ORGS.slice(0, 3),
  firstJobId: 980000,
  specials: [],
  partitionType: { normal: NODE_TYPES.mc, debug: NODE_TYPES.mc },
  pendingPartitions: [["normal", 90], ["debug", 10]],
  partitions: [
    { name: "normal", default: true, max_time_s: 86400, default_time_s: 3600, qos: null, allow_accounts: null, allow_qos: ["normal", "high", "low", "long"], priority_tier: 1 },
    { name: "debug", default: false, max_time_s: 1800, default_time_s: 600, qos: "debug", allow_accounts: null, allow_qos: ["debug"], priority_tier: 10 },
  ],
  reservations: [
    { name: "os-upgrade", rack: "sw-leaf-04", start: 2 * 86400, end: 2 * 86400 + 8 * 3600, partition: null, users: ["root"], accounts: null, flags: ["MAINT"] },
    { name: "workshop-cpu", rack: "sw-leaf-01", count: 12, start: -6 * 86400, end: -5 * 86400, partition: "normal", users: null, accounts: ["s1100-ml"], flags: [] },
  ],
};

const t0 = performance.now();
const CLUSTERS = [buildCluster(ALPS), buildCluster(EIGER)];
const CLUSTER_BY_ID = new Map(CLUSTERS.map((c) => [c.id, c]));
const buildMs = Math.round(performance.now() - t0);

// ---------- views ----------

const nowS = () => Math.floor(Date.now() / 1000);
const stampOf = (c) => Math.floor((nowS() - c.lag) / c.poll_interval) * c.poll_interval;
// The job list can be older than the poll: it is read every jobs_interval seconds.
const jobsStampOf = (c) => Math.floor((nowS() - c.lag) / c.jobs_interval) * c.jobs_interval;

function jobView(j, stamp) {
  const running = j.state === "RUNNING";
  let elapsed;
  if (running) elapsed = Math.max(0, stamp - j.start);
  else if (j.state === "PENDING") elapsed = 0;
  else elapsed = j.elapsedStatic;
  return {
    id: j.id,
    array_job_id: j.array_job_id,
    array_task_id: j.array_task_id,
    name: j.name,
    user: j.user,
    account: j.account,
    partition: j.partition,
    qos: j.qos,
    state: j.state,
    state_reason: j.reason,
    nodes: j.hostlist,
    node_count: j.nodeCount,
    cpus: j.cpus,
    gpus: j.gpus,
    memory_mb: j.mem,
    submit_time: j.submit,
    start_time: j.start,
    end_time: j.end,
    time_limit_s: j.limit,
    elapsed_s: elapsed,
    progress: running ? Math.min(1, round4(elapsed / j.limit)) : null,
    priority: j.priority,
  };
}

function tresOf(cpus, mem, nodes, gpus) {
  return `cpu=${cpus},mem=${mem}M,node=${nodes},billing=${cpus}` + (gpus ? `,gres/gpu=${gpus}` : "");
}

function jobDetail(j, stamp) {
  const dir = `/scratch/${j.user}/${j.name}`;
  const allocated = j.nodes.length > 0;
  return {
    ...jobView(j, stamp),
    command: `${dir}/run.sh`,
    submit_line: `sbatch --account=${j.account} --partition=${j.partition} ${dir}/run.sh`,
    comment: j.id % 5 === 0 ? "checkpoint every 2h" : null,
    work_dir: dir,
    stdout: `${dir}/slurm-${j.id}.out`,
    stderr: `${dir}/slurm-${j.id}.err`,
    tres_req: tresOf(j.cpus, j.mem, j.nodeCount ?? 1, j.gpus),
    tres_alloc: allocated ? tresOf(j.cpus, j.mem, j.nodes.length, j.gpus) : null,
    dependency: j.dependency,
    features: j.gpus ? "gpu" : null,
    reservation: j.reservation,
    exit_code: j.state === "COMPLETING" ? 0 : null,
    node_list: j.nodes.map((n) => n.name),
  };
}

// ---- batch scripts (GET .../jobs/{id}/script) ----

const fmtLimit = (s) => {
  const d = Math.floor(s / 86400);
  const hms = [Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, "0")).join(":");
  return d ? `${d}-${hms}` : hms;
};

const APP_BODY = {
  gpu: (j) => [
    "# Software environment",
    "module purge",
    "module load cray-mpich/8.1.30 cuda/12.6 nccl/2.22",
    "source $HOME/venvs/${SLURM_JOB_NAME}/bin/activate",
    "",
    "export OMP_NUM_THREADS=$SLURM_CPUS_PER_TASK",
    "export NCCL_DEBUG=WARN",
    "export MASTER_ADDR=$(scontrol show hostnames \"$SLURM_JOB_NODELIST\" | head -n 1)",
    "export MASTER_PORT=29500",
    "",
    "echo \"Job $SLURM_JOB_ID on $SLURM_JOB_NUM_NODES nodes: $SLURM_JOB_NODELIST\"",
    `srun --cpu-bind=socket --gpus-per-task=1 python -u train.py --config configs/${j.name}.yaml --data /capstor/scratch/${j.user}/datasets/imagenet-1k --checkpoint-dir /capstor/scratch/${j.user}/ckpt/$SLURM_JOB_ID --epochs 90 --batch-size 256 --precision bf16`,
  ],
  cpu: (j) => [
    "module load PrgEnv-gnu",
    `module load ${j.name}/2024.1`,
    "",
    "export OMP_NUM_THREADS=$SLURM_CPUS_PER_TASK",
    "export OMP_PLACES=cores OMP_PROC_BIND=close",
    "",
    "cd $SLURM_SUBMIT_DIR",
    "# Stage input on the fast scratch filesystem first",
    `rsync -a inputs/ /capstor/scratch/${j.user}/${j.name}-$SLURM_JOB_ID/`,
    "",
    `srun --hint=nomultithread ${j.name}.x -i input.inp -o output-$SLURM_JOB_ID.log`,
    "",
    "status=$?",
    "echo \"finished with status $status at $(date -Is)\"",
    "exit $status",
  ],
};

function jobScript(c, j) {
  // Cases: cluster without script storage, interactive jobs, accounting temporarily down.
  if (c.id === "eiger") return { script: null, reason: "disabled" };
  if (j.name === "interactive" || j.id % 11 === 0) return { script: null, reason: "not_stored" };
  if (j.id % 17 === 0) return { script: null, reason: "unavailable" };
  const nodes = j.nodeCount ?? 1;
  const lines = [
    "#!/bin/bash -l",
    "#",
    `# ${j.name}: submitted by ${j.user} for project ${j.account}`,
    "#",
    `#SBATCH --job-name=${j.name}`,
    `#SBATCH --account=${j.account}`,
    `#SBATCH --partition=${j.partition}`,
    `#SBATCH --qos=${j.qos}`,
    `#SBATCH --nodes=${nodes}`,
    `#SBATCH --ntasks-per-node=${j.gpus ? 4 : 1}`,
    `#SBATCH --cpus-per-task=${Math.max(1, Math.floor(j.cpus / nodes / (j.gpus ? 4 : 1)))}`,
    ...(j.gpus ? [`#SBATCH --gpus-per-node=${Math.min(8, Math.ceil(j.gpus / nodes))}`] : []),
    `#SBATCH --time=${fmtLimit(j.limit)}`,
    "#SBATCH --output=slurm-%j.out",
    "#SBATCH --error=slurm-%j.err",
    "##SBATCH --mail-type=END   (disabled)",
    "",
    "set -euo pipefail",
    "",
    ...(j.gpus ? APP_BODY.gpu(j) : APP_BODY.cpu(j)),
    "",
  ];
  return { script: lines.join("\n"), reason: null };
}

function nodeDetail(n) {
  const t = n.t;
  const v = n.view;
  const busy = n.cpusAlloc > 0;
  const octets = n.name.replace(/\D/g, "").slice(-4);
  const ga = n.gpusAlloc;
  return {
    ...v,
    arch: t.arch,
    os: "SLES 15 SP6",
    sockets: t.sockets,
    cores: t.cores,
    threads: t.threads,
    boot_time: n.state === "planned" ? null : n.bootTime,
    last_busy: n.lastBusy,
    slurmd_version: SLURM_VERSION,
    address: `10.100.${Number(octets.slice(0, 2))}.${Number(octets.slice(2))}`,
    weight: t.weight,
    tres: `cpu=${t.cpus},mem=${t.mem}M,billing=${t.cpus}` + (t.gpus ? `,gres/gpu=${t.gpus}` : ""),
    tres_used: busy ? `cpu=${n.cpusAlloc},mem=${n.memAlloc}M` + (ga ? `,gres/gpu=${ga}` : "") : null,
    gres: t.gpus ? `gpu:${t.gpuModel}:${t.gpus}` : null,
    gres_used: t.gpus ? `gpu:${t.gpuModel}:${ga}(IDX:${ga === 0 ? "N/A" : ga === 1 ? "0" : `0-${ga - 1}`})` : null,
  };
}

function reservationView(r, stamp) {
  const state = stamp < r.start_time ? "upcoming" : stamp < r.end_time ? "active" : "past";
  return {
    name: r.name, state, start_time: r.start_time, end_time: r.end_time, nodes: r.nodes,
    node_count: r.node_count, partition: r.partition, users: r.users, accounts: r.accounts,
    flags: r.flags, tres: r.tres,
  };
}

// A cluster that has never been polled successfully: listed as down, every endpoint answers 503.
const DOWN_CLUSTER = {
  id: "todi", name: "Todi", description: "Unreachable test cluster", demo: false, status: "down",
  error: "cannot connect to slurmrestd at http://todi-rest:6820: connection refused",
  slurm_version: null, api_version: null, updated_at: null, poll_interval: 20, jobs_interval: 20,
  accounting_interval: 600, summary: null,
};

function clusterView(c) {
  return {
    id: c.id, name: c.name, description: c.description, demo: c.demo, status: c.status,
    error: c.error, slurm_version: SLURM_VERSION, api_version: API_VERSION,
    updated_at: stampOf(c), poll_interval: c.poll_interval, jobs_interval: c.jobs_interval,
    accounting_interval: c.accounting_interval, summary: c.summary,
  };
}

// ---------- routing ----------

const notFound = (detail) => ({ status: 404, payload: { detail } });

// Returns { key, build } for cacheable 200 responses, or { status, payload } for errors.
function route(path) {
  if (path === "/api/health") return { key: "static", build: () => ({ status: "ok" }) };
  if (path === "/api/version") return { key: "static", build: () => ({ version: VERSION }) };
  if (path === "/api/clusters") {
    return { key: CLUSTERS.map(stampOf).join(":"), build: () => [...CLUSTERS.map(clusterView), DOWN_CLUSTER] };
  }
  const m = /^\/api\/clusters\/([^/]+)(?:\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?)?$/.exec(path);
  if (!m) return notFound("Not Found");
  const [, cid, res, sub, extra] = m.map((x) => (x === undefined ? x : decodeURIComponent(x)));
  if (cid === DOWN_CLUSTER.id) return { status: 503, payload: { detail: `cluster '${cid}' has not been polled successfully yet: ${DOWN_CLUSTER.error}` } };
  const c = CLUSTER_BY_ID.get(cid);
  if (!c) return notFound(`cluster '${cid}' not found`);
  if (!res) return notFound("Not Found");
  const stamp = stampOf(c);
  const key = String(stamp);
  const stamped = (payload) => ({ key, build: () => ({ updated_at: stamp, ...payload() }) });
  const jobsStamped = (payload) => ({ key, build: () => ({ updated_at: jobsStampOf(c), computed_at: stamp, ...payload() }) });

  if (extra !== undefined) {
    if (res !== "jobs" || extra !== "script") return notFound("Not Found");
    const j = /^\d+$/.test(sub) ? c.jobById.get(Number(sub)) : undefined;
    if (!j) return notFound(`job '${sub}' not found`);
    return stamped(() => ({ job_id: j.id, ...jobScript(c, j) }));
  }
  if (sub !== undefined) {
    if (res === "nodes") {
      const n = c.nodeByName.get(sub);
      if (!n) return notFound(`node '${sub}' not found`);
      return stamped(() => ({ node: nodeDetail(n), jobs: n.running.map((j) => jobView(j, stamp)) }));
    }
    if (res === "jobs") {
      const j = /^\d+$/.test(sub) ? c.jobById.get(Number(sub)) : undefined;
      if (!j) return notFound(`job '${sub}' not found`);
      return jobsStamped(() => ({ job: jobDetail(j, stamp) }));
    }
    return notFound("Not Found");
  }
  switch (res) {
    case "nodes": return stamped(() => ({ nodes: c.nodes.map((n) => n.view) }));
    case "jobs": return jobsStamped(() => ({ jobs: c.jobs.map((j) => jobView(j, stamp)) }));
    case "partitions": return stamped(() => ({ partitions: c.partitions }));
    case "reservations": return stamped(() => ({ reservations: c.reservations.map((r) => reservationView(r, stamp)) }));
    case "qos": return stamped(() => ({ qos: QOS_LIST }));
    case "accounts": return stamped(() => ({ accounts: c.accounts }));
    case "topology": return stamped(() => ({ ...c.topology }));
    default: return notFound("Not Found");
  }
}

// path -> { key, body, etag, gz }
const cache = new Map();

function entryFor(path, r) {
  let e = cache.get(path);
  if (e && e.key === r.key) return e;
  const body = Buffer.from(JSON.stringify(r.build()));
  const etag = `"${crypto.createHash("sha1").update(body).digest("base64url")}"`;
  e = { key: r.key, body, etag, gz: null };
  cache.set(path, e);
  return e;
}

function etagMatches(header, etag) {
  if (!header) return false;
  return header.split(",").some((t) => {
    const v = t.trim().replace(/^W\//, "");
    return v === "*" || v === etag;
  });
}

function send(req, res) {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  const base = { "Content-Type": "application/json", "Cache-Control": "no-cache" };

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { ...base, Allow: "GET, HEAD" });
    res.end(JSON.stringify({ detail: "Method Not Allowed" }));
    return;
  }
  const r = route(path);
  if (r.status) {
    res.writeHead(r.status, base);
    res.end(req.method === "HEAD" ? undefined : JSON.stringify(r.payload));
    return;
  }
  const e = entryFor(path, r);
  const headers = { ...base, ETag: e.etag, Vary: "Accept-Encoding" };
  if (etagMatches(req.headers["if-none-match"], e.etag)) {
    res.writeHead(304, { ETag: e.etag, "Cache-Control": "no-cache", Vary: "Accept-Encoding" });
    res.end();
    return;
  }
  let body = e.body;
  if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
    e.gz ??= zlib.gzipSync(e.body);
    body = e.gz;
    headers["Content-Encoding"] = "gzip";
  }
  headers["Content-Length"] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

const server = http.createServer((req, res) => {
  if (DELAY_MS > 0) setTimeout(() => send(req, res), DELAY_MS);
  else send(req, res);
});

server.listen(PORT, () => {
  const info = CLUSTERS.map((c) => `${c.id}: ${c.nodes.length} nodes, ${c.jobs.length} jobs`).join("; ");
  console.log(`mock API on http://localhost:${PORT} (${info}; built in ${buildMs} ms, delay ${DELAY_MS} ms)`);
});
