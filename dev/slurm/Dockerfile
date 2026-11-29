# Single image used by every service of the test cluster
# (slurmdbd, slurmctld, slurmrestd and the multi-slurmd compute container).
# Slurm is built from the SchedMD source tarball with --enable-multiple-slurmd.

ARG DEBIAN_RELEASE=bookworm

FROM debian:${DEBIAN_RELEASE} AS build
ARG SLURM_VERSION=25.11.9
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        build-essential pkg-config curl ca-certificates bzip2 python3 \
        libmunge-dev libjwt-dev libjson-c-dev libyaml-dev libhttp-parser-dev \
        libmariadb-dev libreadline-dev liblz4-dev libssl-dev zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN curl -fsSL "https://download.schedmd.com/slurm/slurm-${SLURM_VERSION}.tar.bz2" | tar -xj --strip-components=1
RUN ./configure --prefix=/usr --libdir=/usr/lib --sysconfdir=/etc/slurm \
        --enable-multiple-slurmd --disable-debug --disable-dependency-tracking \
        --with-jwt --with-json --with-yaml --without-pmix \
    && make -j"$(nproc)" \
    && make install DESTDIR=/out \
    && rm -rf /out/usr/share/doc /out/usr/share/man /out/usr/lib/*.a /out/usr/lib/slurm/*.a \
    && ls /out/usr/lib/slurm/rest_auth_jwt.so /out/usr/lib/slurm/auth_jwt.so \
          /out/usr/lib/slurm/accounting_storage_mysql.so /out/usr/lib/slurm/topology_tree.so \
    && ls /out/usr/lib/slurm/data_parser_v*.so /out/usr/sbin/slurmrestd

FROM debian:${DEBIAN_RELEASE}-slim
ARG SLURM_VERSION=25.11.9
LABEL org.opencontainers.image.title="swn-dev-slurm" \
      org.opencontainers.image.description="Throwaway Slurm test cluster image" \
      slurm.version="${SLURM_VERSION}"
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        munge libmunge2 libjwt0 libjson-c5 libyaml-0-2 libhttp-parser2.9 libmariadb3 \
        libreadline8 liblz4-1 libssl3 zlib1g curl ca-certificates jq procps \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/ /

# Fixed UIDs so every container agrees on users without a directory service.
RUN groupadd -g 990 slurm && useradd -u 990 -g slurm -d /var/lib/slurm -s /usr/sbin/nologin slurm \
    && groupadd -g 991 slurmrestd && useradd -u 991 -g slurmrestd -M -s /usr/sbin/nologin slurmrestd \
    && uid=2001 && for u in alice bob carol dave erin frank grace heidi; do \
         groupadd -g "$uid" "$u" && useradd -m -u "$uid" -g "$u" -s /bin/bash "$u"; uid=$((uid+1)); \
       done \
    && groupadd -g 2100 swn && useradd -m -u 2100 -g swn -s /bin/bash swn \
    && mkdir -p /etc/slurm /var/spool/slurmctld /var/spool/slurmd /var/log/slurm /run/munge /var/lib/slurm \
    && chown slurm:slurm /var/spool/slurmctld /var/log/slurm /var/lib/slurm \
    && chown munge:munge /run/munge

COPY scripts/entrypoint.sh /usr/local/sbin/swn-entrypoint
RUN chmod 755 /usr/local/sbin/swn-entrypoint
ENTRYPOINT ["/usr/local/sbin/swn-entrypoint"]
