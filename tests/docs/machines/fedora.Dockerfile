# The fedora machine: a clean Fedora image with systemd, sudo, and a user that can use sudo. The
# install guide must install every other package that it uses.
#
# PostgreSQL publishes Fedora packages for x86_64 only, so this machine runs as amd64: natively on
# an x64 computer, and under Rosetta on Apple silicon. The systemd of Fedora 45 (262) exits
# at once under Rosetta, with no output, so the machine is Fedora 44.
FROM fedora:44
RUN dnf install -y systemd sudo \
 && dnf clean all \
 && useradd --create-home --shell /bin/bash reader \
 && echo 'reader ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/reader
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
