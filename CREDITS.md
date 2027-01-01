# What this is built on

PARMA IDE is a merger of open source projects, and is based on the one behind Visual Studio Code. It isn't made or endorsed by Microsoft. Each part keeps its own licence.

## In the app now

| Project | What it does here | Licence |
|---|---|---|
| [Code - OSS](https://github.com/microsoft/vscode), by Microsoft and contributors | The editor. PARMA IDE is this source with the changes in `ide/` | MIT |
| [Electron](https://github.com/electron/electron), with Chromium and Node.js | Runs the editor as a desktop app | MIT, BSD and others |
| [Pascal Language Server](https://github.com/castle-engine/pascal-language-server), by Philip Zander, the Castle Game Engine team and others | Completion and navigation. A separate program that the editor starts, with the changes in `ide/pasls.patch` | GPL 3 |
| [Lazarus](https://www.lazarus-ide.org)'s CodeTools and LazUtils, inside that program | Understand Pascal code | GPL 2 or later, and LGPL 2 with a linking exception |
| [vscode-languageserver-node](https://github.com/microsoft/vscode-languageserver-node), by Microsoft | Connects the editor to that program | MIT |
| Pascal language support, building, running and debugging, icon and build recipe, from this repository | Colours, snippets, file types, name, connection to the compiler and debugger | MIT |

`ide/pasls.json` in this repository names the exact sources of the language server, and `ide/pasls.sh` builds it from them.

The app also contains `LICENSE.txt` (the MIT licence of Code - OSS) and `ThirdPartyNotices.txt`, which lists the smaller parts of the editor.

## Separate programs that you install beside the editor

| Project | What it does | Licence |
|---|---|---|
| PARMA, a branch of [Free Pascal](https://www.freepascal.org) | The compiler | GPL 2; its libraries LGPL 2 with a linking exception |
| [LLDB](https://lldb.llvm.org), from Xcode's command line tools or the Linux distribution | The debugger | Apache 2 with LLVM exceptions |
| [Lazarus](https://www.lazarus-ide.org) | Builds projects that use its packages, and will be the form designer | GPL 2; its component library LGPL 2 with a linking exception |

## Programs you make

The linking exception lets you distribute programs made with the Free Pascal and Lazarus libraries under any licence, including closed and sold ones. Components from others can have other terms.

## Names

Visual Studio Code and its logo are trademarks of Microsoft. PARMA IDE doesn't use its logo or its extension marketplace. Extensions come from [Open VSX](https://open-vsx.org).
