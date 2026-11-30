#!/bin/bash
#SBATCH --job-name=quick-ok
#SBATCH --partition=debug
#SBATCH --ntasks=1
#SBATCH --time=00:05:00

# Short job that finishes right away.
echo "hello from $(hostname)"
date
sleep 2
