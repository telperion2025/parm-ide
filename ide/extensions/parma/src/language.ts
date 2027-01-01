// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, RevealOutputChannelOn } from 'vscode-languageclient/node';
import { findProgram } from './build';
import { Lazarus } from './lazarus';
import { readProgram } from './project';
import { findCompiler, isExecutable, readSetting } from './toolchain';

/** Runs the Pascal Language Server, a separate program that knows the code. */
export class PascalLanguage implements vscode.Disposable {
	private client: LanguageClient | undefined;
	private readonly output = vscode.window.createOutputChannel('Pascal Code Completion', { log: true });

	constructor(private readonly context: vscode.ExtensionContext) { }

	async start(): Promise<void> {
		const server = readSetting('languageServer.path', '') || path.join(this.context.extensionPath, 'bin', process.platform === 'win32' ? 'pasls.exe' : 'pasls');
		if (!isExecutable(server)) {
			this.output.info(`There is no language server at ${server}, so there is no code completion.`);
			return;
		}
		const compiler = await findCompiler();
		const sources = readSetting('languageServer.sources', '') || compiler?.sources;
		if (!compiler || !sources) {
			this.output.info(compiler ? `The library sources of ${compiler.name} aren't installed, so completion only knows this folder.` : 'There is no compiler, so completion only knows this folder.');
		}
		// Folders that a project says it uses, besides the ones inside this folder
		let searchPaths = '';
		let lazarus = '';
		try {
			const program = compiler && await findProgramQuietly();
			const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
			// One on a line, seen from the folder that is open
			searchPaths = program ? readProgram(program, compiler).options.filter(option => /^-F[ui]/.test(option)).map(option => path.relative(root, option.slice(3))).join('\n') : '';
			if (Lazarus.own && program && readProgram(program, compiler).packages.length) {
				await Lazarus.own.prepare();
				lazarus = Lazarus.own.folder;
			}
		} catch (error) {
			this.output.info(`The project can't be read: ${error.message}`);
		}
		// It keeps a cache of the compiler's units, and guesses the rest from Lazarus's settings if those are there
		const storage = this.context.globalStorageUri.fsPath;
		await fs.promises.mkdir(storage, { recursive: true });

		// It takes these as options too, but then it can't handle a full path
		const env = { ...process.env, PP: compiler?.path ?? '', FPCDIR: sources ?? '', FPCTARGET: compiler?.os ?? '', FPCTARGETCPU: compiler?.cpu ?? '', ...lazarus && { LAZARUSDIR: lazarus } };
		this.client = new LanguageClient('parma', 'Pascal Code Completion', { command: server, options: { cwd: storage, env } }, {
			documentSelector: [{ language: 'pascal', scheme: 'file' }],
			outputChannel: this.output,
			// Code that is half typed is no reason for a message on the screen. If the server can't run, that still gives one.
			revealOutputChannelOn: RevealOutputChannelOn.Never,
			initializationOptions: {
				projectSearchPaths: searchPaths,
				syntaxErrorReportingMode: 2
			}
		});
		await this.client.start();
	}

	async restart(): Promise<void> {
		await this.stop();
		await this.start();
	}

	async stop(): Promise<void> {
		const client = this.client;
		this.client = undefined;
		await client?.dispose();
	}

	dispose(): void {
		this.output.dispose();
	}
}

/** The project in the folder, without asking which one. */
async function findProgramQuietly(): Promise<string | undefined> {
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	// Not with findFiles: that goes through all the folders below, which takes long in a large one
	const projects = folder ? (await fs.promises.readdir(folder)).filter(name => /\.lpi$/i.test(name)) : [];
	return projects.length === 1 || readSetting('program', '') ? findProgram(projects[0] ? vscode.Uri.file(path.join(folder!, projects[0])) : undefined) : undefined;
}
