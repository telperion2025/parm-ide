#!/bin/bash
# Builds what the form designer needs, from the Lazarus sources in pasls.json.
# Usage: designer.sh <work folder> <folder to make>. That folder gets
#   formdesigner    draws and changes forms (ide/designer, GPL 2 or later). On a Mac it is an app without a window.
#   lazarus.tar.gz  Lazarus's controls as source, and lazbuild, to build programs with forms. Nothing of it is
#                   compiled yet: the extension does that in the user's own folder, with the user's compiler.
#   lazarus.json    its version, and the packages in it
# Compiles with the same compiler as pasls.sh. On Linux it needs Qt 5 and libqt5pas (libqt5pas-dev on Debian and Ubuntu).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$1" "$2"; work=$(cd "$1" && pwd); out=$(cd "$2" && pwd)
. "$here/pascal.sh"
case $(uname -s) in Darwin) ws=cocoa;; *) ws=qt5;; esac
if [ $ws = qt5 ] && [ -z "$(ls /usr/lib*/libQt5Pas.so /usr/lib*/*/libQt5Pas.so 2> /dev/null)" ]; then
	echo "designer.sh: this needs libqt5pas-dev" >&2; exit 3
fi
# The packages that programs can use without installing Lazarus
packages=(buildintf lazutils freetype lazcontrols datetimectrls lazedit synedit printers rtticontrols ideintf tachart sqldb lclextensions virtualtreeview)
fetch lazarus components converter debugger designer ide images lcl packager tools
lazarus=$work/lazarus

make -C "$lazarus" lazbuild PP="$fpc" > "$work/lazbuild.log" 2>&1 || { tail -30 "$work/lazbuild.log" >&2; exit 1; }

rm -rf "$work/program"; mkdir -p "$work/program"
cp "$here"/designer/* "$lazarus/images/components_images.res" "$work/program/"
"$lazarus/lazbuild" --lazarusdir="$lazarus" --pcp="$work/settings" --compiler="$fpc" --ws=$ws "$work/program/formdesigner.lpi" > "$work/formdesigner.log" 2>&1 ||
	{ tail -30 "$work/formdesigner.log" >&2; exit 1; }

rm -rf "$out"; mkdir -p "$out"; tree=$work/tree; rm -rf "$tree"; mkdir -p "$tree"
if [ $ws = cocoa ]; then
	# An app, so that macOS gives it a screen to draw for. LSUIElement keeps it out of the Dock.
	mkdir -p "$out/PARMA Form Designer.app/Contents/MacOS"
	cp "$work/program/formdesigner" "$out/PARMA Form Designer.app/Contents/MacOS/"
	cat > "$out/PARMA Form Designer.app/Contents/Info.plist" <<-'PLIST'
		<?xml version="1.0" encoding="UTF-8"?>
		<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
		<plist version="1.0">
		<dict>
			<key>CFBundleExecutable</key><string>formdesigner</string>
			<key>CFBundleIdentifier</key><string>com.parma.formdesigner</string>
			<key>CFBundleName</key><string>PARMA Form Designer</string>
			<key>CFBundlePackageType</key><string>APPL</string>
			<key>CFBundleShortVersionString</key><string>1.0</string>
			<key>LSUIElement</key><true/>
			<key>NSHighResolutionCapable</key><true/>
		</dict>
		</plist>
	PLIST
else
	cp "$work/program/formdesigner" "$out/"
fi
cp "$lazarus/COPYING.GPL.txt" "$out/formdesigner-COPYING.txt"

# Only what is in Lazarus's own repository, so nothing that was compiled here
folders=(packager/registration ide/packages/ideconfig lcl)
for name in "${packages[@]}"; do folders+=("components/$name"); done
git -C "$lazarus" ls-files -- 'COPYING*' components/codetools/fpc.errore.msg "${folders[@]}" |
	grep -Ev '^lcl/(interfaces/(carbon|customdrawn|fpgui|gtk|gtk2|gtk3|mui|nogui|qt|qt6|win32|wince)|tests)/|/(examples?|demos?|tests?|languages|design/images)/|/languages/|\.(po|pot|chm)$' |
	(cd "$lazarus" && tar cf - -T -) | tar xf - -C "$tree"
# Where lazbuild finds each package. Of all those that are a part of Lazarus itself it wants to see the
# package file, although it doesn't build them.
mkdir -p "$tree/packager/globallinks"
rm -f "$work/packages.txt"
itself=$(sed -n '/LazarusIDEBasePkgNames/,/);/p' "$lazarus/ide/packages/idepackager/pkgsysbasepkgs.pas" | grep -o "'[^']*'" | tr -d "'")
for link in "$lazarus"/packager/globallinks/*.lpl; do
	package=$(head -1 "$link" | tr -d '\r' | sed 's/^$(LazarusDir)//;s/^\///'); name=$(basename "$link"); name=${name%-*}
	if [ -f "$tree/$package" ]; then
		echo "$name" >> "$work/packages.txt"
	elif grep -qixF "$name" <<< "$itself"; then
		mkdir -p "$(dirname "$tree/$package")"; cp "$lazarus/$package" "$tree/$package"
	else
		continue
	fi
	cp "$link" "$tree/packager/globallinks/"
done
cp "$lazarus/lazbuild" "$tree/"
if [ $ws = cocoa ]; then strip -x "$tree/lazbuild"; codesign --force --sign - "$tree/lazbuild"; else strip "$tree/lazbuild"; fi
mkdir -p "$tree/images" # lazbuild looks for it to see that this is Lazarus
# One file, because the app is signed as a whole, and its build would change source that isn't in UTF-8
tar czf "$out/lazarus.tar.gz" -C "$tree" .
version=$(openssl dgst -sha256 "$out/lazarus.tar.gz" | awk '{ print substr($NF, 1, 12) }')
echo "{ \"version\": \"$version\", \"packages\": [$(sed 's/.*/"&"/' "$work/packages.txt" | paste -sd, -)] }" > "$out/lazarus.json"
echo "Built $out"
