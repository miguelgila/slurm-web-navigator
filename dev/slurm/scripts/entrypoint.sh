#!/bin/bash
# Entry point for every service of the test cluster. Usage: swn-entrypoint <role>
#   keys        generate munge and JWT keys into /keys (one-shot)
#   slurmdbd    accounting daemon
#   slurmctld   controller
#   slurmrestd  REST API on 0.0.0.0:6820 (JWT auth)
#   compute     one slurmd per node in $COMPUTE_NODES, except $COMPUTE_SKIP
set -euo pipefail

KEYS=/keys
role="${1:-}"

log() { echo "[$role] $*"; }

wait_port() { # host port
    local i
    for i in $(seq 1 120); do
        if (exec 3<>"/dev/tcp/$1/$2") 2>/dev/null; then return 0; fi
        sleep 1
    done
    log "timeout waiting for $1:$2"; return 1
}

install_config() {
    cp /etc/slurm-src/*.conf /etc/slurm/
    chown slurm:slurm /etc/slurm/*.conf
    chmod 644 /etc/slurm/*.conf
    [ -f /etc/slurm/slurmdbd.conf ] && chmod 600 /etc/slurm/slurmdbd.conf
    install -o slurm -g slurm -m 600 "$KEYS/jwt_hs256.key" /etc/slurm/jwt_hs256.key
    install -o munge -g munge -m 400 "$KEYS/munge.key" /etc/munge/munge.key
}

start_munge() {
    mkdir -p /run/munge && chown munge:munge /run/munge
    runuser -u munge -- /usr/sbin/munged --num-threads=10
}

case "$role" in
keys)
    mkdir -p "$KEYS"
    [ -s "$KEYS/munge.key" ] || dd if=/dev/urandom of="$KEYS/munge.key" bs=1024 count=1 status=none
    [ -s "$KEYS/jwt_hs256.key" ] || dd if=/dev/urandom of="$KEYS/jwt_hs256.key" bs=32 count=1 status=none
    chmod 644 "$KEYS"/*.key
    log "keys ready"
    ;;
slurmdbd)
    install_config; start_munge
    wait_port mariadb 3306
    exec /usr/sbin/slurmdbd -D -v
    ;;
slurmctld)
    install_config; start_munge
    wait_port slurmdbd 6819
    exec /usr/sbin/slurmctld -D -i -v
    ;;
slurmrestd)
    install_config; start_munge
    wait_port slurmctld 6817
    # Requests published from the host arrive from the network gateway. slurmrestd
    # resolves the client address, and a reverse lookup of the gateway takes ~8 s
    # per request, so give it a name.
    gw_hex=$(awk '$2 == "00000000" { print $3; exit }' /proc/net/route)
    if [ -n "$gw_hex" ]; then
        gw=$(printf '%d.%d.%d.%d' "0x${gw_hex:6:2}" "0x${gw_hex:4:2}" "0x${gw_hex:2:2}" "0x${gw_hex:0:2}")
        grep -q "^$gw " /etc/hosts || echo "$gw docker-gateway" >> /etc/hosts
    fi
    export SLURM_JWT=daemon
    exec /usr/sbin/slurmrestd -u slurmrestd -g slurmrestd -a rest_auth/jwt 0.0.0.0:6820
    ;;
compute)
    install_config; start_munge
    # Fake GPU device files referenced by gres.conf.
    for i in 0 1 2 3 4 5 6 7; do
        [ -e "/dev/fakegpu$i" ] || mknod "/dev/fakegpu$i" c 1 3 2>/dev/null || touch "/dev/fakegpu$i"
    done
    wait_port slurmctld 6817
    skip=" $(scontrol show hostnames "${COMPUTE_SKIP:-}" 2>/dev/null | tr '\n' ' ') "
    n=0
    for node in $(scontrol show hostnames "$COMPUTE_NODES"); do
        case "$skip" in *" $node "*) log "not starting $node"; continue ;; esac
        mkdir -p "/var/spool/slurmd/$node"
        /usr/sbin/slurmd -N "$node"
        n=$((n+1))
    done
    log "started $n slurmd daemons"
    # Stay alive as long as at least one slurmd runs.
    while pgrep -x slurmd >/dev/null; do sleep 10; done
    log "no slurmd left, exiting"; exit 1
    ;;
*)
    echo "usage: $0 keys|slurmdbd|slurmctld|slurmrestd|compute" >&2; exit 2
    ;;
esac
