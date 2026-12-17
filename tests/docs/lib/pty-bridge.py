#!/usr/bin/env python3
# Run a command on a pseudo-terminal, and connect the terminal to the stdin and stdout of this
# process. lib/terminal.ts reads what the command writes, finds the prompts, and types the answers.
#
# usage: pty-bridge.py COMMAND [ARG...]
#
# Node has no pseudo-terminal of its own, and a command such as `docker exec -it`, `apt install`
# or `psql` acts differently when its input is not a terminal. This bridge gives the command a
# terminal of 50 rows and 250 columns, so that psql starts no pager for a short result.
#
# It uses the standard library only. The fork, the window size and the read loop come from
# lib/pty-driver.py of timescale/doc-tester (Apache-2.0).
#
# When stdin closes, the bridge sends SIGHUP to the command, as a terminal does when it closes.
# The bridge exits with the status of the command, or 128 plus the number of the signal.

import fcntl, os, pty, select, signal, struct, sys, termios

ROWS, COLUMNS = 50, 250


def write_all(fd, data):
    while data:
        written = os.write(fd, data)
        data = data[written:]


def exit_code(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    return 128 + os.WTERMSIG(status)


def main():
    command = sys.argv[1:]
    if not command:
        sys.exit("usage: pty-bridge.py COMMAND [ARG...]")
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLUMNS, 0, 0))
        try:
            os.execvp(command[0], command)
        except OSError as error:
            os.write(2, f"pty-bridge: cannot run {command[0]}: {error}\n".encode())
            os._exit(127)

    stdin_open = True
    while True:
        inputs = [fd] + ([0] if stdin_open else [])
        ready, _, _ = select.select(inputs, [], [], 1.0)
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError:  # EIO: the command closed the terminal.
                data = b""
            if not data:
                break
            write_all(1, data)
        if 0 in ready:
            data = os.read(0, 65536)
            if data:
                write_all(fd, data)
            else:
                stdin_open = False
                try:
                    os.kill(pid, signal.SIGHUP)
                except OSError:
                    pass
        if not ready:
            done, status = os.waitpid(pid, os.WNOHANG)
            # The command ended, but a process that it started still holds the terminal open.
            if done:
                sys.exit(exit_code(status))

    _, status = os.waitpid(pid, 0)
    sys.exit(exit_code(status))


if __name__ == "__main__":
    main()
