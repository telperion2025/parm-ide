# PARM IDE

An IDE for Pascal, made by joining open source projects: the editor from VS Code's source, the PARM compiler (a branch of Free Pascal), and the form designer from Lazarus. [CREDITS.md](CREDITS.md) lists them with their licences.

| Phase | What | State |
|---|---|---|
| 1. `vs-pascal` | VS Code's open source build, for Pascal only | In progress |
| 2 | Build, run, debug and completion with PARM | Next |
| 3 | The Lazarus form designer, in step with the editor | Planned |

"VS-Pascal" is a working name. It needs another one before a public release, because "VS" is associated with Microsoft's products.

## vs-pascal

`vs-pascal/` holds only our changes, not a copy of VS Code, so that taking in a new version stays easy.

- `build.sh` fetches VS Code and Node.js, applies the changes and builds the app for this computer, a Mac or Linux. It needs git, Python 3, a C++ compiler and about 15 GB. On a Mac, get the compiler with `xcode-select --install`.
  Run it again after a change here, and it starts from clean source. That undoes edits made by hand in `build/vscode`.
- `upstream.json` is the version of VS Code.
- `extensions.json` lists the built-in extensions to keep and to remove. The build stops if VS Code adds one that is on neither list.
- `product.json` has the name, the identifiers and the extension source.
- `extensions/pascal` is the Pascal support.
- `patches/` changes VS Code's own code: file types, the About box and the credits.
- `icon/make.py` draws the icon.
- `tests/smoke.mjs` starts a built app and checks it.

What stays besides Pascal: Markdown, JSON (the editor's settings), XML (Lazarus project files), and Git, diff and log files. Notebooks and the JavaScript debugger go with the languages they serve.

Mac builds are test builds for now: they aren't signed with a certificate, so they don't use the keychain and forget sign-ins when they close.

To move to a new VS Code, change the tag and commit in `upstream.json`, delete `build/vscode` and run `build.sh`.
