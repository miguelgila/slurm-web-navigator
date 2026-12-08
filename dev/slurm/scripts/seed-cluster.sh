#!/bin/bash
# Runs inside the slurmctld container (see ../seed.sh).
# Creates accounts, users, QOS, reservations, node states and a sleep workload.
# Accounting objects are idempotent; the workload is only submitted when the
# queue is empty (pass --force to submit it again).
set -uo pipefail

CLUSTER=swn-dev
force=0; [ "${1:-}" = "--force" ] && force=1

sam() { sacctmgr -i "$@" >/dev/null 2>&1 || true; }
say() { echo "== $*"; }

say "QOS"
sam add qos high   Priority=1000 MaxWall=12:00:00 Description="High priority, short"
sam add qos low    Priority=0    MaxJobsPerUser=2 UsageFactor=0.5 Description="Scavenger, 2 running jobs per user"
sam add qos gpu    Priority=200  MaxTRESPerUser=gres/gpu=8 MaxWall=1-00:00:00 Description="GPU work, 8 GPUs per user"
sam add qos debug  Priority=500  MaxJobsPerUser=1 MaxSubmitJobsPerUser=3 MaxWall=00:30:00 Description="Debugging"
sam modify qos normal set Description="Default QOS"

say "accounts (3 levels below root)"
add_acct() { # name parent description organization
    sam add account "$1" Cluster="$CLUSTER" Parent="$2" Description="$3" Organization="$4"
}
add_acct science     root        "Natural sciences"          science
add_acct engineering root        "Engineering"               engineering
add_acct physics     science     "Physics department"        science
add_acct chemistry   science     "Chemistry department"      science
add_acct ai          engineering "Machine learning"          engineering
add_acct hpc         engineering "HPC operations"            engineering
add_acct astro       physics     "Astrophysics simulations"  science
add_acct hep         physics     "High energy physics"       science
add_acct qchem       chemistry   "Quantum chemistry"         science
add_acct llm         ai          "Language models"           engineering
add_acct vision      ai          "Computer vision"           engineering
add_acct tools       hpc         "Tooling and benchmarks"    engineering

say "account limits"
sam modify account where name=astro  set GrpTRES=cpu=2048 MaxJobs=50
sam modify account where name=llm    set GrpTRES=gres/gpu=48 MaxWall=2-00:00:00
sam modify account where name=qchem  set GrpJobs=20 MaxSubmitJobs=40
sam modify account where name=hep    set Fairshare=50

say "users"
add_user() { # user account [extra...]
    local u=$1 a=$2; shift 2
    sam add user "$u" Account="$a" Cluster="$CLUSTER" DefaultQOS=normal QOS=normal,high,low,gpu,debug "$@"
}
add_user alice astro DefaultAccount=astro
add_user bob   astro DefaultAccount=astro MaxJobs=20
add_user carol hep   DefaultAccount=hep
add_user dave  qchem DefaultAccount=qchem
add_user erin  llm   DefaultAccount=llm
add_user frank llm   DefaultAccount=llm MaxTRES=gres/gpu=16
add_user grace vision DefaultAccount=vision
add_user heidi tools DefaultAccount=tools
add_user alice tools
add_user swn   root  DefaultAccount=root
# Operator level lets swn read every job's stored batch script (owners can read their own).
sam modify user where name=swn set AdminLevel=Operator

if [ "$force" = 0 ] && [ -n "$(squeue -h -o %i | head -1)" ]; then
    say "queue not empty, skipping reservations, node states and workload (use --force)"
    exit 0
fi

say "reservations"
scontrol create reservation ReservationName=workshop StartTime=now Duration=7-00:00:00 \
    Nodes="nid[001044-001045]" Users=alice,bob Flags=IGNORE_JOBS || true
scontrol create reservation ReservationName=gh200-maint StartTime=now+1day Duration=04:00:00 \
    Nodes="nid[002012-002014]" Users=root Flags=MAINT,IGNORE_JOBS || true

say "node states"
scontrol update NodeName=nid001046 State=DRAIN Reason="bad DIMM, ticket 1234"
scontrol update NodeName=nid001047 State=DOWN  Reason="node failed health check"
scontrol update NodeName=nid003006 State=DRAIN Reason="GPU 3 XID errors"

say "workload"
# sub <user> <sbatch args...> -- prints job id
sub() {
    local u=$1; shift
    runuser -u "$u" -- bash -c 'cd ~ && sbatch --parsable "$@"' sbatch "$@"
}
# run: like sub, for jobs that must be RUNNING before the pending workload is submitted
RUN_IDS=()
run() { local id; id=$(sub "$@"); RUN_IDS+=("$id"); echo "$id"; }
wait_running() {
    local ids i left
    ids=$(IFS=,; echo "${RUN_IDS[*]}")
    for i in $(seq 1 90); do
        left=$(squeue -h -t PD -j "$ids" -o %i | tr '\n' ' ')
        [ -z "$left" ] && return 0
        sleep 2
    done
    echo "warning: still pending after 180s: $left"
}
LONG="--wrap=sleep 86400"
# Multi-line batch scripts (stored in accounting, see AccountingStoreFlags)
JOBS=/opt/swn/jobs

# Whole-node jobs: nodes ALLOCATED
run alice -p normal -N 2 --exclusive -t 1-00:00:00 -J sim-big   -w "nid[001000-001001]" "$LONG"
run bob   -p normal -N 2 --exclusive -t 20:00:00   -J mhd-run   -w "nid[001002-001003]" "$LONG"
run carol -p normal -N 4 --exclusive -t 12:00:00   -J lattice   -w "nid[001004-001007]" "$LONG"

# Partial jobs: nodes MIXED (cores and memory)
run alice -w nid001008 --comment="checkpoint every 2h" "$JOBS/post-proc.sbatch"
run bob   -p normal -n 8  --mem=100G  -t 08:00:00 -J analysis   -w nid001008 "$LONG"
run carol -p normal -n 32 --mem-per-cpu=2G -t 06:00:00 -J mc-gen -w nid001009 "$LONG"
run dave  -p normal -n 4  --mem=8G    -t 04:00:00 -J dft-small  -w nid001010 "$LONG"
run dave  -p normal -N 2 -n 48 --mem=64G -t 12:00:00 -J dft-medium -w "nid[001011-001012]" "$LONG"
run heidi -p normal -n 1  --mem=1G    -t 02:00:00 -J monitor    -w nid001013 "$LONG"
run heidi -p normal -c 64 --mem=250G  -t 03:00:00 -J stream     -w nid001014 "$LONG"

# Job arrays: 8 tasks fit on nid001020, the rest pend on Resources;
# a throttled array pends with JobArrayTaskLimit.
sub carol -w nid001020 "$JOBS/sweep.sbatch"
sub alice -p normal -n 2 --mem=4G  -t 05:00:00 -J ensemble --array=1-10%3 "$LONG"

# Reservation job
run alice -p normal -n 16 --mem=16G -t 1-00:00:00 -J workshop-demo --reservation=workshop "$LONG"

# A running job on a node that is then drained: DRAINING
run bob -p normal -n 4 --mem=8G -t 10:00:00 -J long-tail -w nid001039 "$LONG"
DRAINING_JOB=${RUN_IDS[${#RUN_IDS[@]}-1]}

# GH200: 1 or 2 GPUs (MIXED) and whole nodes
run erin  -p gpu-gh200 --gres=gpu:gh200:1 -c 72  --mem=100G -t 08:00:00 -J ft-small  -w nid002000 "$LONG"
run erin  -p gpu-gh200 --gres=gpu:gh200:1 -c 72  --mem=100G -t 08:00:00 -J ft-small2 -w nid002001 "$LONG"
run frank -p gpu-gh200 --gres=gpu:gh200:1 -c 36  --mem=50G  -t 06:00:00 -J eval      -w nid002001 "$LONG"
run frank -w nid002002 "$JOBS/ft-medium.sbatch"
run grace -p gpu-gh200 --gpus-per-node=gh200:4 -N 3 --exclusive -t 12:00:00 -J pretrain -w "nid[002003-002005]" "$LONG"
run erin  -p gpu-gh200 --gpus=gh200:4 -N 1 -c 288 --mem=400G -t 12:00:00 -J infer-node -w nid002006 "$LONG"

# A100: partial GPU use and whole nodes
run grace -p gpu-a100 --gres=gpu:a100:1 -c 8  --mem=32G  -t 1-00:00:00 -J seg-train -w nid003000 "$LONG"
run grace -p gpu-a100 --gres=gpu:a100:2 -c 16 --mem=64G  -t 1-00:00:00 -J det-train -w nid003000 "$LONG"
run frank -p gpu-a100 --gres=gpu:a100:2 -c 32 --mem=128G -t 1-00:00:00 -J tok-train -w nid003001 "$LONG"
run heidi -p gpu-a100 --gpus-per-node=a100:8 -N 2 --exclusive -t 2-00:00:00 -J nccl-bench -w "nid[003002-003003]" "$LONG"
run erin  -p gpu-a100 --gpus-per-node=a100:8 -N 2 --exclusive -t 2-00:00:00 -J llm-70b -w "nid[003004-003005]" "$LONG"

# Let the scheduler place phase one before anything competes for nodes.
wait_running
scontrol update NodeName=nid001039 State=DRAIN Reason="kernel update pending"

# Pending: Resources (whole A100 partition busy) then Priority behind it
sub erin  -p gpu-a100 --gpus-per-node=a100:8 -N 4 --exclusive -t 1-00:00:00 -J llm-405b "$LONG"
sub frank -p gpu-a100 --gpus-per-node=a100:8 -N 2 --exclusive -t 1-00:00:00 -J llm-sft  "$LONG"
sub carol "$JOBS/lattice-xl.sbatch"
sub dave  -p normal -N 30 --exclusive -t 12:00:00 -J md-xl "$LONG"

# Pending: QOS limit (low: 2 running jobs per user)
for i in 1 2 3 4; do sub dave -p normal -q low -n 2 --mem=2G -t 02:00:00 -J scav-$i "$LONG"; done
# Pending: QOS GPU limit (gpu: 8 GPUs per user)
sub grace -p gpu-gh200 -q gpu --gpus-per-node=gh200:4 -N 1 -c 288 --exclusive -t 01:00:00 -J gpu-qos-a "$LONG"
sub grace -p gpu-gh200 -q gpu --gpus-per-node=gh200:4 -N 1 -c 288 --exclusive -t 01:00:00 -J gpu-qos-b "$LONG"
sub grace -p gpu-gh200 -q gpu --gpus-per-node=gh200:4 -N 1 -c 288 --exclusive -t 01:00:00 -J gpu-qos-c "$LONG"

# Pending: held, dependency, begin time
sub alice -p normal -n 4 --hold -t 01:00:00 -J held-job "$LONG"
sub bob   -p normal -n 4 --dependency=afterok:"$DRAINING_JOB" -t 01:00:00 -J after-tail "$LONG"
sub heidi -p normal -n 1 --begin=now+2hours -t 00:10:00 -J nightly "$LONG"

# Debug partition and high QOS
sub heidi -p debug -q debug -n 4 -t 00:20:00 -J dbg-1 "$LONG"
sub heidi -p debug -q debug -n 4 -t 00:20:00 -J dbg-2 "$LONG"
sub carol -p normal -q high -n 16 --mem=32G -t 06:00:00 -J urgent "$LONG"

# Short jobs that finish: COMPLETED, FAILED and CANCELLED appear in the job list
sub bob   "$JOBS/quick-ok.sbatch"
sub carol -p debug -n 1 -t 00:05:00 -J quick-fail --wrap="sleep 2; exit 3"
CANCEL=$(sub dave -p normal -n 1 -t 00:05:00 -J to-cancel "$LONG")
scancel "$CANCEL"

sleep 10
say "done"
sinfo -N -o '%N %P %T %C %G' | sort -u | head -5
squeue -o '%i %u %P %T %R' | head -5
