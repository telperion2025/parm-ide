#!/bin/bash
# Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
# Builds the Pascal Language Server, which does the code completion. It is a separate program (GPL 3),
# made of the sources in pasls.json. Usage: pasls.sh <work folder> <program to make>
# Compiles with PARMA: $PARMA_HOME, ~/.parma or /usr/local/parma. The same with parm, its old
# name. Without those, with the fpc on the path.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$1" "$(dirname "$2")"; work=$(cd "$1" && pwd); out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
. "$here/pascal.sh"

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
