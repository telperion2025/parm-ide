import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';

const execute = promisify(execFile);

export interface Compiler {
	/** The program to start. It finds its own units and linker. */
	readonly path: string;
	/** Such as "PARM 0.1" or "Free Pascal 3.2.2". */
	readonly name: string;
	readonly isParm: boolean;
	/** Such as "aarch64" and "darwin". */
	readonly cpu: string;
	readonly os: string;
	/** The folder with `rtl` and `packages`, if it's there. */
	readonly sources: string | undefined;
}

const setting = (name: string) => vscode.workspace.getConfiguration('parm').get<string>(name, '').replace(/^~(?=\/|$)/, os.homedir());

export function isExecutable(file: string): boolean {
	try {
		fs.accessSync(file, fs.constants.X_OK);
		return fs.statSync(file).isFile();
	} catch {
		return false;
	}
}

/** An app that is opened from the Mac's Finder has a short path, so this also looks in the usual folders. */
function findOnPath(...names: string[]): string | undefined {
	const folders = [...(process.env.PATH ?? '').split(path.delimiter), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'];
	for (const name of names) {
		for (const folder of folders) {
			if (path.isAbsolute(folder) && isExecutable(path.join(folder, name))) {
				return path.join(folder, name);
			}
		}
	}
	return undefined;
}

/** Reads a PARM folder. Its `parm.json` says what is in it. */
async function readParm(folder: string): Promise<Compiler | undefined> {
	let about: { name?: string; version?: string; compiler?: string; target?: string; source?: string };
	try {
		about = JSON.parse(await fs.promises.readFile(path.join(folder, 'parm.json'), 'utf8'));
	} catch {
		return undefined;
	}
	const compiler = path.join(folder, about.compiler ?? 'bin/fpc');
	if (!isExecutable(compiler)) {
		return undefined;
	}
	const [cpu, system] = about.target?.split('-') ?? await askTarget(compiler);
	const sources = about.source ? path.join(folder, about.source) : undefined;
	return {
		path: compiler, name: `${about.name ?? 'PARM'} ${about.version ?? ''}`.trim(), isParm: true, cpu, os: system,
		sources: sources && fs.existsSync(path.join(sources, 'rtl')) ? sources : undefined
	};
}

async function askTarget(compiler: string): Promise<string[]> {
	return (await execute(compiler, ['-iTPTO'])).stdout.trim().split(/\s+/);
}

async function readFreePascal(compiler: string): Promise<Compiler | undefined> {
	try {
		const [version, cpu, system] = (await execute(compiler, ['-iVTPTO'])).stdout.trim().split(/\s+/);
		const sources = [`/usr/share/fpcsrc/${version}`, '/usr/local/share/fpcsrc', `/usr/local/share/fpcsrc/${version}`, '/usr/share/fpcsrc']
			.find(folder => fs.existsSync(path.join(folder, 'rtl')));
		return { path: compiler, name: `Free Pascal ${version}`, isParm: false, cpu, os: system, sources };
	} catch {
		return undefined;
	}
}

export async function findCompiler(): Promise<Compiler | undefined> {
	const chosen = setting('path');
	if (chosen) {
		// Only this one, so that a mistake in the setting shows
		return await readParm(chosen) ?? (isExecutable(chosen) ? readFreePascal(chosen) : undefined);
	}
	for (const folder of [process.env.PARM_HOME, path.join(os.homedir(), '.parm'), '/usr/local/parm']) {
		const compiler = folder && await readParm(folder);
		if (compiler) {
			return compiler;
		}
	}
	const fpc = findOnPath('fpc');
	return fpc ? readFreePascal(fpc) : undefined;
}

/** The compiler, or an error that says how to get one. */
export async function requireCompiler(): Promise<Compiler> {
	const compiler = await findCompiler();
	if (compiler) {
		return compiler;
	}
	const chosen = setting('path');
	throw new Error(chosen
		? `There is no PARM in ${chosen}, the folder in the setting parm.path.`
		: 'PARM isn\'t installed. Install it, or set parm.path to the folder that it is in.');
}

export function findLazbuild(): string | undefined {
	const chosen = setting('lazbuild');
	return chosen || findOnPath('lazbuild') || ['/Applications/Lazarus/lazbuild', '/usr/share/lazarus/lazbuild'].find(isExecutable);
}

export async function findDebugger(): Promise<string> {
	const chosen = setting('lldbDap');
	if (chosen) {
		return chosen;
	}
	if (process.platform === 'darwin') {
		try {
			return (await execute('/usr/bin/xcrun', ['-f', 'lldb-dap'])).stdout.trim();
		} catch {
			throw new Error('Debugging needs Xcode\'s command line tools. Install them with: xcode-select --install');
		}
	}
	const versions = Array.from({ length: 13 }, (_, index) => `lldb-dap-${30 - index}`);
	const found = findOnPath('lldb-dap', ...versions);
	if (!found) {
		throw new Error('Debugging needs lldb-dap. Install LLDB 18 or newer, or set parm.lldbDap.');
	}
	return found;
}
