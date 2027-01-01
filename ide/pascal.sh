# For pasls.sh and designer.sh, which build Pascal programs: the compiler, and the sources that pasls.json names.

# PARMA: $PARMA_HOME, ~/.parma or /usr/local/parma. The same with parm, its old name. Without those,
# the fpc on the path.
fpc=
for folder in ${PARMA_HOME:+"$PARMA_HOME"} "$HOME/.parma" /usr/local/parma ${PARM_HOME:+"$PARM_HOME"} "$HOME/.parm" /usr/local/parm; do
	if [ -z "$fpc" ] && [ -x "$folder/bin/fpc" ]; then fpc=$folder/bin/fpc; fi
done
fpc=${fpc:-$(command -v fpc || true)}
[ -n "$fpc" ] || { echo "$(basename "$0"): there is no PARMA or Free Pascal here to build it with" >&2; exit 3; }

# field <server or lazarus> <repository or commit>
field() { sed -n "/\"$1\"/,/}/s/.*\"$2\": \"\(.*\)\".*/\1/p" "$here/pasls.json"; }
# fetch <name> <folders...>: only the commit and the folders that are needed, into $work/<name>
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
