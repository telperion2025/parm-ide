#!/bin/bash
# Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
# Builds PARMA IDE for this computer. Usage: ./build.sh [folder for the VS Code source]
# Needs git, Python 3, make and a C++ compiler (on a Mac: xcode-select --install). It fetches the right
# Node.js itself, into the build folder. The app ends up next to the VS Code source.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=${1:-$here/../build/vscode}
mkdir -p "$(dirname "$src")"; src=$(cd "$(dirname "$src")" && pwd)/$(basename "$src"); work=$(dirname "$src")
case $(uname -s) in Darwin) os=darwin;; Linux) os=linux;; *) echo "Only macOS and Linux for now" >&2; exit 1;; esac
case $(uname -m) in arm64|aarch64) arch=arm64;; x86_64) arch=x64;; *) echo "Unknown processor $(uname -m)" >&2; exit 1;; esac

# A few of VS Code's test files are in Git LFS. Leave those as they are, so that this works without git-lfs.
export GIT_CONFIG_COUNT=4 GIT_CONFIG_KEY_0=filter.lfs.smudge GIT_CONFIG_VALUE_0= GIT_CONFIG_KEY_1=filter.lfs.clean GIT_CONFIG_VALUE_1= \
	GIT_CONFIG_KEY_2=filter.lfs.process GIT_CONFIG_VALUE_2= GIT_CONFIG_KEY_3=filter.lfs.required GIT_CONFIG_VALUE_3=false

if [ ! -d "$src" ]; then
	tag=$(sed -n 's/.*"tag": "\(.*\)".*/\1/p' "$here/upstream.json")
	repo=$(sed -n 's/.*"repository": "\(.*\)".*/\1/p' "$here/upstream.json")
	git clone -c advice.detachedHead=false --depth 1 --branch "$tag" "$repo" "$src"
fi
node=node-v$(tr -d '[:space:]' < "$src/.nvmrc")-$os-$arch
if [ ! -x "$work/$node/bin/node" ]; then
	version=${node#node-}; version=${version%%-*}
	curl -fsSLo "$work/$node.tar.gz" "https://nodejs.org/dist/$version/$node.tar.gz"
	want=$(curl -fsSL "https://nodejs.org/dist/$version/SHASUMS256.txt" | awk -v f="$node.tar.gz" '$2 == f { print $1 }')
	have=$(openssl dgst -sha256 "$work/$node.tar.gz" | awk '{ print $NF }')
	[ -n "$want" ] && [ "$want" = "$have" ] || { echo "The Node.js download is damaged" >&2; exit 1; }
	tar xzf "$work/$node.tar.gz" -C "$work"; rm "$work/$node.tar.gz"
fi
export PATH=$work/$node/bin:$PATH COREPACK_HOME=$work/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0
mkdir -p "$work/bin"; corepack enable --install-directory "$work/bin" pnpm; export PATH=$work/bin:$PATH

# Prepare the source again whenever something in this folder has changed. The stamp shows that this script made
# the changes in there, so it can undo them. Source that was changed any other way is left alone.
stamp=$src/.build/parma-ide.stamp
if [ -f "$src/.build/vs-pascal.stamp" ]; then mv "$src/.build/vs-pascal.stamp" "$stamp"; fi # its name before
recipe=$(cd "$here/.." && { cat CREDITS.md; find ide -type f ! -path 'ide/tests/*' ! -name .DS_Store | LC_ALL=C sort | while read -r f; do echo "$f"; cat "$f"; done; } | openssl dgst -sha256 | awk '{ print $NF }')
if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$recipe" ]; then
	if [ -f "$stamp" ]; then git -C "$src" reset -q --hard; git -C "$src" clean -qfd; fi
	node "$here/prepare.mjs" "$src"
	mkdir -p "$src/.build"; echo "$recipe" > "$stamp"
fi
cd "$src"
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
pnpm install --no-frozen-lockfile

# The program for code completion. It takes a Pascal compiler to build, and without it the rest still works.
pasls=$work/pasls; want=$(cat "$here"/{pascal.sh,pasls.*} | openssl dgst -sha256 | awk '{ print $NF }')
if [ ! -x "$pasls/pasls" ] || [ "$(cat "$pasls/stamp" 2>/dev/null)" != "$want" ]; then
	code=0; "$here/pasls.sh" "$pasls" "$pasls/pasls" || code=$?
	case $code in 0) echo "$want" > "$pasls/stamp";; 3) echo "Building without code completion" >&2;; *) exit $code;; esac
fi
# The form designer and the controls of Lazarus. These can be left out too.
designer=$work/designer; want=$(cat "$here"/designer/* "$here"/{designer.sh,pascal.sh,pasls.json} | openssl dgst -sha256 | awk '{ print $NF }')
if [ "$(cat "$designer/stamp" 2>/dev/null)" != "$want" ]; then
	code=0; "$here/designer.sh" "$designer" "$designer/out" || code=$?
	case $code in 0) echo "$want" > "$designer/stamp";; 3) rm -rf "$designer/out"; echo "Building without the form designer" >&2;; *) exit $code;; esac
fi
rm -rf extensions/parma/bin; mkdir -p extensions/parma/bin
if [ -x "$pasls/pasls" ]; then cp "$pasls/pasls" "$pasls/pasls-COPYING.txt" extensions/parma/bin/; fi
if [ -d "$designer/out" ]; then cp -R "$designer/out/." extensions/parma/bin/; fi

pnpm run gulp "vscode-$os-$arch-min"
# Without this only the program inside is signed, and macOS sees a damaged app
if [ "$os" = darwin ]; then codesign --force --deep --sign - "$work/VSCode-$os-$arch/PARMA IDE.app"; fi
echo "Built $work/VSCode-$os-$arch"
