# PARMA IDE

**PARMA IDE is based on the open source project behind Visual Studio Code (Code - OSS, by Microsoft and contributors). It isn't made or endorsed by Microsoft.**

An IDE for Pascal, made by joining open source projects: the editor from VS Code's source, the PARMA compiler (Pascal for ARM And Others, a branch of Free Pascal), and the controls of Lazarus, with a form designer built on them. [CREDITS.md](CREDITS.md) lists them with their licences.

| Phase | What | State |
|---|---|---|
| 1. `ide` | VS Code's open source build, for Pascal only | Works |
| 2 | Build, run, debug and completion with PARMA | In progress |
| 3 | A form designer for Lazarus's controls and form files, in step with the editor | First version: works on Linux, not tried on a Mac yet |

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
- `designer/` is the program behind the form designer, and `designer.sh` builds it, with Lazarus's `lazbuild` and the sources of its controls. `pascal.sh` is shared with `pasls.sh`. It needs PARMA or Free Pascal, `make`, and on Linux `libqt5pas-dev`; without those, `build.sh` leaves the designer out.
- `patches/` changes VS Code's own code: file types, the About box and the credits.
- `icon/make.py` draws the icon.
- `tests/smoke.mjs` starts a built app and checks the editor. `tests/pascal.mjs` builds, runs, debugs and completes Pascal in it, and needs PARMA.
  `tests/designer.mjs` designs a form, and builds, runs and debugs its program.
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

- It looks like the Apple Lisa, with lettering drawn for it in the Lisa's style (`ide/lisa`). That's its only look: VS Code's other themes and the settings for them are left out, and themes of add-ons don't count.
- A new folder opens in Restricted Mode, as in VS Code. Building or running asks to trust it.
- From a project it takes the main file, output, search folders, language mode and custom options of its first build mode.
- A project with forms, or with other Lazarus packages that come with PARMA IDE, is built by the `lazbuild` in the app with PARMA. Lazarus doesn't have to be installed. The first time it compiles Lazarus's controls, which takes a few minutes. They take about 200 MB, and go in the extension's storage (`User/globalStorage/parma.parma/lazarus` in the settings folder), not in the app.
- A project that needs other packages is built by the Lazarus that is installed, with its own compiler: building those packages with PARMA would replace the ones that Lazarus needs. The setting `parma.lazbuild` chooses that for every project with packages.
- Debugging uses LLDB, which has no Pascal support of its own. `debugAdapter.ts` puts names, strings, arrays, sets and expressions into Pascal, partly by looking up declarations in the source.

### The form designer

File > New File > New Window Program makes a program with an empty window. Opening a form file (`.lfm`) shows it in the designer, and Form as Text shows the file itself. New Form adds another window to the program.

- Click a control in the list on the left and then the form, or draw its size there, or drag it. Double-click a control on the form to write the code for its usual event; the others are under Events.
- Form files and code are Lazarus's, so Lazarus can open what is made here, and the other way around.
- The screen is a web page in the extension (`media/designer.js`, `src/designer.ts`). What a form looks like, its properties and the changes to the file and the code come from a program beside it (`ide/designer`), which has Lazarus's real controls in it. There is one for each open form. It doesn't write files: the editor does, so undo works.
- Only what changed is written in the form file. Controls that the designer doesn't know, from other packages, are shown as a box and stay as they are in the file.
- Not yet: forms that inherit from another form, controls from packages that aren't part of it, and choosing pictures for an image list.

To move to a new VS Code, change the tag and commit in `upstream.json`, delete `build/vscode` and run `build.sh`.

## Licence

Copyright (c) 2026 Andrew Christison, under the MIT licence: see [LICENSE](LICENSE). What it is built on keeps its own licences: see [CREDITS.md](CREDITS.md).
