# The ubuntu machine: a clean Ubuntu image with an init system, sudo, and a user that can use
# sudo. It also has a time zone, as every installed system has: without one, the first package that
# needs tzdata asks for it. The install guide must install every other package that it uses.
FROM ubuntu:24.04
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv sudo tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash reader \
 && echo 'reader ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/reader
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
