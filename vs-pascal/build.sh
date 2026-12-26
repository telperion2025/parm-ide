#!/bin/bash
# Builds VS-Pascal for this computer. Usage: ./build.sh [folder for the VS Code source]
# Needs git, Python 3 and a C++ compiler (on a Mac: xcode-select --install). It fetches the right
# Node.js itself, into the build folder. The app ends up next to the VS Code source.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=${1:-$here/../build/vscode}
mkdir -p "$(dirname "$src")"; src=$(cd "$(dirname "$src")" && pwd)/$(basename "$src"); work=$(dirname "$src")
case $(uname -s) in Darwin) os=darwin;; Linux) os=linux;; *) echo "Only macOS and Linux for now" >&2; exit 1;; esac
case $(uname -m) in arm64|aarch64) arch=arm64;; x86_64) arch=x64;; *) echo "Unknown processor $(uname -m)" >&2; exit 1;; esac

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

if ! grep -q '"applicationName": "vs-pascal"' "$src/product.json"; then node "$here/prepare.mjs" "$src"; fi
cd "$src"
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
pnpm install --no-frozen-lockfile
pnpm run gulp "vscode-$os-$arch-min"
echo "Built $work/VSCode-$os-$arch"
