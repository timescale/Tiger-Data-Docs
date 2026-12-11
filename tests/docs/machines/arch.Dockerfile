# The arch machine: a clean Arch Linux image with sudo and a user that can use sudo. The image has
# systemd. It has no generated locale, as a minimal install has none. The install guide must
# install every other package that it uses.
#
# Arch Linux publishes the image for amd64 only. The nightly workflow runs it on an x64 runner. On
# Apple silicon it runs under Rosetta, which does not support the seccomp filter of the pacman
# download sandbox ("error restricting syscalls via seccomp: 22"), so pacman runs without the
# sandbox. Under Rosetta, the systemd of the image (262) exits at start, so the machine boots only
# on an x64 computer.
FROM archlinux:latest
RUN sed -i '/^\[options\]/a DisableSandbox' /etc/pacman.conf \
 && pacman -Sy --noconfirm sudo \
 && pacman -Scc --noconfirm \
 && useradd --create-home --shell /bin/bash reader \
 && echo 'reader ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/reader
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
