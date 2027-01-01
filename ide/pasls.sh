#!/bin/bash
# Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
# Builds the Pascal Language Server, which does the code completion. It is a separate program (GPL 3),
# made of the sources in pasls.json. Usage: pasls.sh <work folder> <program to make>
# Compiles with PARMA: $PARMA_HOME, ~/.parma or /usr/local/parma. The same with parm, its old
# name. Without those, with the fpc on the path.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$1" "$(dirname "$2")"; work=$(cd "$1" && pwd); out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
fpc=
for folder in ${PARMA_HOME:+"$PARMA_HOME"} "$HOME/.parma" /usr/local/parma ${PARM_HOME:+"$PARM_HOME"} "$HOME/.parm" /usr/local/parm; do
	if [ -z "$fpc" ] && [ -x "$folder/bin/fpc" ]; then fpc=$folder/bin/fpc; fi
done
fpc=${fpc:-$(command -v fpc || true)}
[ -n "$fpc" ] || { echo "pasls: there is no PARMA or Free Pascal here to build it with" >&2; exit 3; }

# field <server or lazarus> <repository or commit>
field() { sed -n "/\"$1\"/,/}/s/.*\"$2\": \"\(.*\)\".*/\1/p" "$here/pasls.json"; }
# fetch <name> <folders...>: only the commit and the folders that are needed
fetch() {
	local name=$1 folder=$work/$1; shift
	if [ "$(git -C "$folder" rev-parse HEAD 2>/dev/null)" != "$(field "$name" commit)" ]; then
		rm -rf "$folder"; git init -q "$folder"
		git -C "$folder" remote add origin "$(field "$name" repository)"
		if [ $# -gt 0 ]; then git -C "$folder" sparse-checkout set "$@"; fi
		git -C "$folder" fetch -q --depth 1 --filter=blob:none origin "$(field "$name" commit)"
		git -C "$folder" -c advice.detachedHead=false checkout -q FETCH_HEAD
	fi
}
fetch server
# Completion in programs, not only in units, and after typing a dot
git -C "$work/server" checkout -q -- . ; git -C "$work/server" apply "$here/pasls.patch"
git -C "$work/server" submodule -q update --init --depth 1
fetch lazarus components/codetools components/lazutils lcl packager/registration

components=$work/lazarus/components
options=(-MObjFPC -Scghi -O2 -Xs -l- -ve
	"-Fu$work/server/server/deps/jsonstream/pascal" "-Fu$components/codetools" "-Fu$components/lazutils" "-Fi$components/codetools" "-Fi$components/lazutils"
	"-Fu$work/lazarus/lcl" "-Fu$work/lazarus/packager/registration")
units=$work/units; rm -rf "$units"; mkdir -p "$units"
"$fpc" "${options[@]}" "-FU$units" "-o$out" "$work/server/server/pasls.lpr"
cp "$work/server/COPYING" "$out-COPYING.txt"
echo "Built $out"
