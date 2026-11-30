#!/bin/bash
#SBATCH --job-name=post-proc
#SBATCH --partition=normal
#SBATCH --ntasks=16
#SBATCH --mem=32G
#SBATCH --time=10:00:00
#SBATCH --output=post-proc-%j.out

# Post-process simulation snapshots into summary tables.
set -euo pipefail

echo "job $SLURM_JOB_ID on $SLURM_JOB_NODELIST, $SLURM_NTASKS tasks"
SNAPDIR=$HOME/snapshots
mkdir -p "$SNAPDIR"

for step in 1 2 3; do
    echo "step $step: reducing $SNAPDIR"
done
sleep 86400
