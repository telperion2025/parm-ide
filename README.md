# PARMA IDE

**PARMA IDE is based on the open source project behind Visual Studio Code (Code - OSS, by Microsoft and contributors). It isn't made or endorsed by Microsoft.**

An IDE for Pascal, made by joining open source projects: the editor from VS Code's source, the PARMA compiler (Pascal for ARM And Others, a branch of Free Pascal), and the form designer from Lazarus. [CREDITS.md](CREDITS.md) lists them with their licences.

| Phase | What | State |
|---|---|---|
| 1. `ide` | VS Code's open source build, for Pascal only | Works |
| 2 | Build, run, debug and completion with PARMA | In progress |
| 3 | The Lazarus form designer, in step with the editor | Planned |

PARMA IDE was called VS-Pascal until January 2027. On its first start it copies the settings, extensions and unsaved files of VS-Pascal, and leaves the old folders as they are.

## ide

`ide/` holds only our changes, not a copy of VS Code, so that taking in a new version stays easy.

- `build.sh` fetches VS Code and Node.js, applies the changes and builds the app for this computer, a Mac or Linux. It needs git, Python 3, a C++ compiler and about 15 GB. On a Mac, get the compiler with `xcode-select --install`.
  Run it again after a change here, and it starts from clean source. That undoes edits made by hand in `build/vscode`.
- `upstream.json` is the version of VS Code.
- `extensions.json` lists the built-in extensions to keep and to remove. The build stops if VS Code adds one that is on neither list.
- `product.json` has the name, the identifiers and the extension source.
- `extensions/pascal` is the Pascal support.
- `extensions/parma` builds, runs and debugs programs and starts the language server.
- `pasls.sh` builds the language server, which does completion, from the sources in `pasls.json` with `pasls.patch`. It needs PARMA or Free Pascal; without one, `build.sh` leaves completion out.
- `patches/` changes VS Code's own code: file types, the About box and the credits.
- `icon/make.py` draws the icon.
- `tests/smoke.mjs` starts a built app and checks the editor. `tests/pascal.mjs` builds, runs, debugs and completes Pascal in it, and needs PARMA.
  `tests/speed.mjs` measures start-up and typing.

What stays besides Pascal: Markdown, JSON (the editor's settings), XML (Lazarus project files), and Git, diff and log files. Notebooks and the JavaScript debugger go with the languages they serve.

Mac builds are test builds for now: they aren't signed with a certificate, so they don't use the keychain and forget sign-ins when they close.

### How it finds PARMA

It takes the first of these: the folder in the setting `parma.path`, `$PARMA_HOME`, `~/.parma`, `/usr/local/parma`, and then `fpc` on the path. PARMA was called PARM up to version 0.9.1, and folders, settings, `launch.json` and `tasks.json` with the old name still work. A PARMA folder has a `parma.json`:

```json
{ "name": "PARMA", "version": "0.9.2", "commit": "...", "compiler": "bin/fpc", "target": "aarch64-darwin", "source": "src" }
```

The paths in it are relative to that folder. `source` holds `rtl` and `packages`, for completion and going to definitions. The compiler has to work without extra options.

### Programs and projects

F5 debugs, Ctrl+F5 runs, and Cmd+Shift+B (Ctrl+Shift+B on Linux) builds. That is the program in the active editor, or the Lazarus project (`.lpi`) or program that the active unit belongs to. Compiled units go to `lib/`, apart for debug and release.

- It looks like the Apple Lisa, with lettering drawn for it in the Lisa's style (`ide/lisa`). That's a theme called Lisa, and VS Code's own themes are still there: Preferences > Theme > Color Theme.
- A new folder opens in Restricted Mode, as in VS Code. Building or running asks to trust it.
- From a project it takes the main file, output, search folders, language mode and custom options of its first build mode.
- A project that uses Lazarus packages is built by Lazarus's `lazbuild` with Lazarus's own compiler, not PARMA: building those packages with PARMA would replace the ones that Lazarus needs. That includes projects with forms.
- Debugging uses LLDB, which has no Pascal support of its own. `debugAdapter.ts` puts names, strings, arrays, sets and expressions into Pascal, partly by looking up declarations in the source.

To move to a new VS Code, change the tag and commit in `upstream.json`, delete `build/vscode` and run `build.sh`.

## Licence

Copyright (c) 2026 Andrew Christison, under the MIT licence: see [LICENSE](LICENSE). What it is built on keeps its own licences: see [CREDITS.md](CREDITS.md).
