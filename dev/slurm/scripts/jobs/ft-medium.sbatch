#!/bin/bash
#SBATCH --job-name=ft-medium
#SBATCH --partition=gpu-gh200
#SBATCH --gres=gpu:gh200:2
#SBATCH --cpus-per-task=144
#SBATCH --mem=200G
#SBATCH --time=10:00:00

# Fine-tune a model on 2 GH200 GPUs.
module load cuda/12.6 2>/dev/null || true
export OMP_NUM_THREADS=$SLURM_CPUS_PER_TASK
export CUDA_VISIBLE_DEVICES=${CUDA_VISIBLE_DEVICES:-0,1}

echo "GPUs: $CUDA_VISIBLE_DEVICES"
# python train.py --config configs/ft-medium.yaml --gpus 2
sleep 86400
