# The source machine: the debian machine, plus what the guide to build TimescaleDB from source
# expects to be there already: PostgreSQL with its development files, CMake, a C compiler and git.
# The server headers of PostgreSQL include the ICU headers, so the development files are
# postgresql-server-dev-17 and libicu-dev. The server of the PostgreSQL package starts at boot. The
# commands of the guide clone, build and install TimescaleDB.
FROM debian:13
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv sudo tzdata \
    postgresql postgresql-server-dev-17 libicu-dev cmake build-essential git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash reader \
 && echo 'reader ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/reader
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
