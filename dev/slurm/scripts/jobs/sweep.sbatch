#!/bin/bash
#SBATCH --job-name=sweep
#SBATCH --partition=normal
#SBATCH --array=0-11
#SBATCH --ntasks=8
#SBATCH --mem=16G
#SBATCH --time=05:00:00
#SBATCH --output=sweep-%A_%a.out

# Parameter sweep: one array task per parameter value.
PARAMS=(0.1 0.2 0.3 0.4 0.5 0.6 0.7 0.8 0.9 1.0 1.1 1.2)
VALUE=${PARAMS[$SLURM_ARRAY_TASK_ID]}

echo "task $SLURM_ARRAY_TASK_ID of job $SLURM_ARRAY_JOB_ID: value=$VALUE"
sleep 86400
