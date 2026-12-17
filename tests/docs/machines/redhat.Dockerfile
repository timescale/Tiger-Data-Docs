# The redhat machine: the Red Hat Universal Base Image with systemd (ubi-init), sudo, and a user
# that can use sudo. UBI has fewer package repositories than a subscribed Red Hat server. The
# install guide must install every other package that it uses.
FROM registry.access.redhat.com/ubi9/ubi-init:latest
RUN dnf install -y sudo \
 && dnf clean all \
 && useradd --create-home --shell /bin/bash reader \
 && echo 'reader ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/reader
CMD ["/sbin/init"]
