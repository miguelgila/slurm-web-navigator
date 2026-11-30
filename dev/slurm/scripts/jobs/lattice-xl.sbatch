#!/bin/bash
#SBATCH --job-name=lattice-xl
#SBATCH --partition=normal
#SBATCH --nodes=30
#SBATCH --exclusive
#SBATCH --time=12:00:00

# Large lattice run, waits for 30 free nodes.
echo "starting on $SLURM_JOB_NUM_NODES nodes"
srun --ntasks-per-node=64 hostname | sort | uniq -c
sleep 86400
