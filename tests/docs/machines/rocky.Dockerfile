# The rocky machine: a clean Rocky Linux 9 image with systemd, sudo, and a user that can use sudo.
# The install guide must install every other package that it uses.
FROM rockylinux/rockylinux:9
RUN dnf install -y systemd sudo \
 && dnf clean all \
 && useradd --create-home --shell /bin/bash reader \
 && echo 'reader ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/reader
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
