# Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
# The terminal of a program that is debugged on macOS, which starts outside of it.
# Writes the name of the terminal to the file $1, and keeps the shell from reading
# the program's input until that file is gone. The file $1.pid has the program's id.
# If the terminal closes first, nothing else removes the file and its folder
trap 'rm -f "$1" "$1.new" "$1.pid"; rmdir "${1%/*}" 2>/dev/null' EXIT
trap 'exit 1' HUP TERM
trap 'kill -INT "$(cat "$1.pid")" 2>/dev/null' INT
printf '\033[H\033[2J\033[3J'
tty > "$1.new" && mv "$1.new" "$1" || exit 1
while [ -e "$1" ]; do sleep 0.2; done
