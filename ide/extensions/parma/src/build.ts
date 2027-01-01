// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { Lazarus } from './lazarus';
import { compilerArguments, isProgram, modeOptions, type Mode, type Program, programsIn, readProgram, unitFolder } from './project';
import { type Compiler, findLazbuild, isExecutable, readSetting, requireCompiler } from './toolchain';

/** How long a terminal counts as starting, with some to spare. */
const launchingTime = 700;
const errorInCode = /\(\d+(?:,\d+)?\) (?:Error|Fatal): /;
const programExtension = /\.(lpi|lpr|dpr|pas|pp|p)$/i;

export function currentMode(scope?: vscode.Uri): Mode {
	return readSetting<Mode>('mode', 'debug', scope);
}

function activeFile(): vscode.Uri | undefined {
	const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
	const uri = vscode.window.activeTextEditor?.document.uri ?? (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom ? input.uri : undefined);
	return uri?.scheme === 'file' ? uri : undefined;
}

/** The project or program file to build, for a file or for whatever is open. Asks when it can't tell. */
export async function findProgram(from = activeFile()): Promise<string | undefined> {
	const document = vscode.window.activeTextEditor?.document;
	if (!from && document?.isUntitled && document.languageId === 'pascal') {
		// A new file. The compiler needs it on disk, so this asks where to save it.
		from = await vscode.workspace.save(document.uri);
	}
	const folder = (from && vscode.workspace.getWorkspaceFolder(from) || vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;
	const chosen = readSetting('program', '', from);
	if (chosen) {
		return path.resolve(folder ?? '', chosen);
	}
	if (from && /\.lpi$/i.test(from.fsPath)) {
		return from.fsPath;
	}
	if (from && programExtension.test(from.fsPath)) {
		const source = (await vscode.workspace.openTextDocument(from)).getText();
		if (isProgram(from.fsPath, source)) {
			const project = from.fsPath.replace(programExtension, '.lpi');
			return fs.existsSync(project) ? project : from.fsPath;
		}
	}
	// A unit belongs to the nearest project above it
	let candidates: string[] = [];
	const top = folder ?? (from && path.dirname(from.fsPath));
	for (let look = from ? path.dirname(from.fsPath) : top; look; look = path.dirname(look)) {
		candidates = programsIn(look);
		if (candidates.length || look === top || look === path.dirname(look)) {
			break;
		}
	}
	const projects = candidates.filter(file => /\.lpi$/i.test(file));
	if (projects.length === 1 || candidates.length === 1) {
		return projects[0] ?? candidates[0];
	}
	return candidates.length ? selectProgram(candidates) : undefined;
}

/** Lets the user choose a program, and remembers it in the folder's settings. */
export async function selectProgram(candidates?: string[]): Promise<string | undefined> {
	if (!candidates) {
		const files = await vscode.workspace.findFiles('**/*.{lpi,lpr,dpr,pas,pp,p}', '**/{lib,backup,node_modules}/**', 2000);
		candidates = [...new Set(files.map(file => path.dirname(file.fsPath)))].sort().flatMap(programsIn);
	}
	const automatic = { label: 'Automatic', description: 'The program in the active editor, or the project of the active unit', file: '' };
	const items = candidates.map(file => ({ label: path.basename(file), description: vscode.workspace.asRelativePath(path.dirname(file)), file }));
	const picked = await vscode.window.showQuickPick([...items, automatic], { placeHolder: 'Which program should be built and run?' });
	if (!picked) {
		return undefined;
	}
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (folder) {
		await vscode.workspace.getConfiguration('parma', folder).update('program', picked.file ? path.relative(folder.uri.fsPath, picked.file) : '', vscode.ConfigurationTarget.Workspace);
	}
	return picked.file || undefined;
}

interface BuildRequest {
	/** The .lpi or program file. If it's left out, it's the current one. */
	readonly program?: string;
	readonly mode?: Mode;
	readonly everything?: boolean;
	/** Gets the program that was built, or nothing if that didn't work. */
	readonly ended?: (program?: Program, errorsInCode?: boolean) => void;
}

/** On a Mac, lazbuild puts a program with windows in an app. Started from there, it gets its menu and the keyboard. */
function withAppBundle(program: Program): Program {
	const inside = path.join(`${program.output}.app`, 'Contents', 'MacOS', path.basename(program.output));
	return program.packages.length && process.platform === 'darwin' && isExecutable(inside) ? { ...program, output: inside } : program;
}

/** A terminal that shows the compiler at work. */
class BuildTerminal implements vscode.Pseudoterminal {
	private readonly writeEmitter = new vscode.EventEmitter<string>();
	private readonly closeEmitter = new vscode.EventEmitter<number>();
	readonly onDidWrite = this.writeEmitter.event;
	readonly onDidClose = this.closeEmitter.event;
	private process: ChildProcess | undefined;
	private log = '';

	constructor(private readonly request: BuildRequest) { }

	open(): void {
		// A terminal that ends with an error sooner than this says that it couldn't start
		const started = new Promise(resolve => setTimeout(resolve, launchingTime));
		this.build().then(async code => {
			this.request.ended?.(undefined, errorInCode.test(this.log));
			if (code !== 0) {
				await started;
			}
			this.closeEmitter.fire(code);
		}, async error => {
			this.write(`\x1b[31m${error.message}\x1b[0m\n`);
			vscode.window.showErrorMessage(error.message);
			this.request.ended?.();
			await started;
			this.closeEmitter.fire(1);
		});
	}

	close(): void {
		this.process?.kill();
		this.request.ended?.();
	}

	private write(text: string): void {
		this.writeEmitter.fire(text.replace(/\r?\n/g, '\r\n'));
	}

	private async build(): Promise<number> {
		const file = this.request.program ?? await findProgram();
		if (!file) {
			throw new Error('There is no Pascal program to build. Open one, or a folder with a project.');
		}
		const scope = vscode.Uri.file(file);
		const mode = this.request.mode ?? currentMode(scope);
		const compiler = await requireCompiler();
		let program = readProgram(file, compiler);
		const extra = readSetting<string[]>('compilerOptions', [], scope);

		const lazarus = this.lazarusFor(program);
		this.write(`\x1b[1mBuilding ${path.basename(file)}\x1b[0m ${lazarus === 'installed' ? `with Lazarus and its own compiler, for ${program.packages.join(', ')}` : `for ${mode} with ${compiler.name}${compiler.isParma ? '' : ', because PARMA isn\'t installed'}`}\n`);
		const start = Date.now();
		const code = lazarus
			? await (lazarus === 'installed' ? this.buildWithInstalledLazarus(program) : this.buildWithLazarus(program, lazarus, compiler, mode, extra))
			: await this.compile(program, compiler, mode, extra);
		if (code === 0) {
			program = withAppBundle(program);
			this.write(`\x1b[32mBuilt ${program.output}\x1b[0m in ${((Date.now() - start) / 1000).toFixed(1)} s\n`);
			this.request.ended?.(program);
		} else {
			this.write(`\x1b[31mNot built\x1b[0m\n`);
			const setup = ['parma-setup', 'parm-setup'].map(name => path.join(path.dirname(compiler.path), name)).find(isExecutable);
			if (/ld: |linker command failed|SDK/i.test(this.log) && compiler.isParma && setup) {
				this.write(`If Xcode or its tools were updated or moved, run ${setup} again.\n`);
			}
			if (/-lQt5Pas/.test(this.log)) {
				this.write('Programs with forms need Qt 5 and its Pascal library. On Debian and Ubuntu: sudo apt install libqt5pas-dev\n');
			}
		}
		return code;
	}

	private async compile(program: Program, compiler: Compiler, mode: Mode, extra: string[]): Promise<number> {
		await fs.promises.mkdir(unitFolder(program, compiler, mode), { recursive: true });
		await fs.promises.mkdir(path.dirname(program.output), { recursive: true });
		return this.start(compiler.path, compilerArguments(program, compiler, mode, extra, this.request.everything), path.dirname(program.file));
	}

	/** What builds the packages that a project uses: nothing if it has none, the Lazarus in this app, or the user's. */
	private lazarusFor(program: Program): Lazarus | 'installed' | undefined {
		if (!program.packages.length) {
			return undefined;
		}
		const missing = Lazarus.own?.missing(program.packages);
		if (missing && !missing.length && !readSetting('lazbuild', '')) {
			return Lazarus.own;
		}
		if (!findLazbuild()) {
			const names = missing?.length ? missing : program.packages;
			throw new Error(`${path.basename(program.file)} uses Lazarus packages that aren't in PARMA IDE (${names.join(', ')}). Install Lazarus with them to build it, or set parma.lazbuild.`);
		}
		return 'installed';
	}

	/** With the controls that come with PARMA IDE, and its compiler. */
	private async buildWithLazarus(program: Program, lazarus: Lazarus, compiler: Compiler, mode: Mode, extra: string[]): Promise<number> {
		if (!lazarus.isCompiled) {
			this.write('This is the first program with forms, so Lazarus\'s controls are compiled as well. That takes a few minutes, and only happens once for each version of the compiler.\n');
		}
		await lazarus.prepare();
		await fs.promises.mkdir(path.dirname(program.output), { recursive: true });
		return this.start(path.join(lazarus.folder, 'lazbuild'), [
			'--quiet', '--no-write-project', `--lazarusdir=${lazarus.folder}`, `--pcp=${lazarus.settings}`, `--compiler=${compiler.path}`, `--ws=${lazarus.widgets}`,
			...(this.request.everything ? ['--build-all'] : []), ...[...modeOptions(mode), ...extra].map(option => `--opt=${option}`), program.file
		], path.dirname(program.file));
	}

	/**
	 * For packages that PARMA IDE doesn't have. They are built for one compiler. Building them with PARMA would replace
	 * the ones that the user's Lazarus needs, so this leaves the choice of compiler and options to Lazarus.
	 */
	private buildWithInstalledLazarus(program: Program): Promise<number> {
		return this.start(findLazbuild()!, [...(this.request.everything ? ['--build-all'] : []), program.file], path.dirname(program.file));
	}

	private start(command: string, args: string[], cwd: string): Promise<number> {
		return new Promise((resolve, reject) => {
			this.process = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
			const show = (data: string) => {
				this.log += data;
				this.write(data);
			};
			this.process.stdout!.setEncoding('utf8').on('data', show);
			this.process.stderr!.setEncoding('utf8').on('data', show);
			this.process.on('error', reject);
			this.process.on('close', code => resolve(code ?? 1));
		});
	}
}

function buildTask(request: BuildRequest, name: string, definition: vscode.TaskDefinition = { type: 'parma', ...request.mode && { mode: request.mode } }): vscode.Task {
	const task = new vscode.Task(definition, vscode.TaskScope.Workspace, name, 'Pascal', new vscode.CustomExecution(async () => new BuildTerminal(request)), '$parma');
	task.group = vscode.TaskGroup.Build;
	task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true, showReuseMessage: false };
	return task;
}

export class BuildTaskProvider implements vscode.TaskProvider {
	constructor(private readonly listed = true) { }

	provideTasks(): vscode.Task[] {
		return !this.listed ? [] : [buildTask({}, 'Build'), buildTask({ mode: 'debug' }, 'Build for debugging'), buildTask({ mode: 'release' }, 'Build for release')];
	}

	resolveTask(task: vscode.Task): vscode.Task {
		const { program, mode } = task.definition;
		const folder = typeof task.scope === 'object' ? task.scope.uri.fsPath : vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? '';
		return buildTask({ program: program && path.resolve(folder, program), mode }, task.name, task.definition);
	}
}

/** Stops the last run of a task that is about to start again. */
function stop(task: vscode.Task): void {
	for (const execution of vscode.tasks.taskExecutions) {
		if (execution.task.source === task.source && execution.task.name === task.name) {
			execution.terminate();
		}
	}
}

/** Saves and builds. Gives the program if that worked, and shows the errors if it didn't. */
export async function build(request: BuildRequest = {}): Promise<Program | undefined> {
	// A new folder opens in Restricted Mode, without a question. So ask here, where it matters.
	if (!vscode.workspace.isTrusted && !await vscode.workspace.requestWorkspaceTrust({ message: 'Building and running a program runs the code in this folder.' })) {
		return undefined;
	}
	const program = request.program ?? await findProgram();
	if (!program) {
		vscode.window.showErrorMessage('There is no Pascal program to build. Open one, or a folder with a project.');
		return undefined;
	}
	await vscode.workspace.saveAll(false);
	const { result, errorsInCode } = await new Promise<{ result?: Program; errorsInCode?: boolean }>((resolve, reject) => {
		const task = buildTask({ ...request, program, ended: (result, errorsInCode) => resolve({ result, errorsInCode }) }, 'Build');
		// What to show depends on the outcome, see below
		task.presentationOptions = { ...task.presentationOptions, reveal: vscode.TaskRevealKind.Never };
		stop(task);
		vscode.tasks.executeTask(task).then(undefined, reject);
	});
	if (!result) {
		await vscode.commands.executeCommand(errorsInCode ? 'workbench.actions.view.problems' : 'workbench.action.terminal.focus');
	}
	return result;
}

export interface RunOptions {
	readonly args?: string[];
	readonly cwd?: string;
	readonly env?: Record<string, string>;
}

export async function run(program: string, options: RunOptions = {}): Promise<void> {
	const args = options.args ?? [];
	const cwd = options.cwd ?? path.dirname(program);
	// Without an open folder, the editor starts terminals in the home folder only. So go from there to the program's folder.
	const execution = vscode.workspace.workspaceFolders
		? new vscode.ProcessExecution(program, args, { cwd, env: options.env })
		: new vscode.ProcessExecution('/bin/sh', ['-c', 'cd "$0" && exec "$@"', cwd, program, ...args], { cwd: os.homedir(), env: options.env });
	const task = new vscode.Task({ type: 'parma-run' }, vscode.TaskScope.Workspace, path.basename(program), 'Run',
		execution);
	task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, focus: true, clear: true, panel: vscode.TaskPanelKind.Dedicated, showReuseMessage: false, echo: false };
	stop(task);
	await vscode.tasks.executeTask(task);
}
