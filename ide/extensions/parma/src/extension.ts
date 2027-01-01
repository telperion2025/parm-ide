// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import path from 'node:path';
import * as vscode from 'vscode';
import { build, BuildTaskProvider, currentMode, run, selectProgram } from './build';
import { debug, registerDebugger } from './debug';
import { registerForms } from './forms';
import { PascalLanguage } from './language';
import { Lazarus } from './lazarus';
import type { Mode } from './project';
import { findCompiler } from './toolchain';

let language: PascalLanguage | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const command = (name: string, action: (...args: any[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(name, action));
	Lazarus.find(context);
	context.subscriptions.push(registerForms(context));
	language = new PascalLanguage(context);

	command('parma.build', () => build());
	command('parma.rebuild', () => build({ everything: true }));
	command('parma.run', async () => {
		const program = await build();
		if (program) {
			await run(program.output);
		}
	});
	command('parma.debug', debug);
	command('parma.selectProgram', () => selectProgram());
	command('parma.selectMode', selectMode);
	command('parma.showCompiler', showCompiler);
	command('parma.restartLanguageServer', () => language?.restart());

	const status = createStatus();
	context.subscriptions.push(language, status.item, registerDebugger(), vscode.tasks.registerTaskProvider('parma', new BuildTaskProvider()),
		// For a tasks.json from when PARMA was called PARM
		vscode.tasks.registerTaskProvider('parm', new BuildTaskProvider(false)),
		vscode.window.onDidChangeActiveTextEditor(status.update),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('parma')) {
				status.update();
			}
			if (event.affectsConfiguration('parma.path') || event.affectsConfiguration('parma.program') || event.affectsConfiguration('parma.languageServer')) {
				language?.restart();
			}
		}));
	status.update();
	await language.start();
}

export function deactivate(): Promise<void> | undefined {
	return language?.stop();
}

/** "Debug" or "Release" in the status bar, with the compiler in the tooltip. */
function createStatus() {
	const item = vscode.window.createStatusBarItem('parma.mode', vscode.StatusBarAlignment.Left, 10);
	item.name = 'Pascal Build Mode';
	item.command = 'parma.selectMode';
	const update = async () => {
		const editor = vscode.window.activeTextEditor;
		const mode = currentMode(editor?.document.uri) === 'debug' ? 'Debug' : 'Release';
		const compiler = await findCompiler();
		item.text = !compiler ? '$(warning) No Pascal compiler' : compiler.isParma ? `$(tools) ${mode}` : `$(tools) ${mode} (Free Pascal, not PARMA)`;
		item.tooltip = compiler ? `Pascal programs are built for ${mode.toLowerCase()} with ${compiler.name}, ${compiler.path}` : 'Install PARMA, or set parma.path to the folder that it is in';
		item.command = compiler ? 'parma.selectMode' : 'parma.showCompiler';
		item.show();
	};
	return { item, update };
}

async function selectMode(): Promise<void> {
	const items: (vscode.QuickPickItem & { mode: Mode })[] = [
		{ label: 'Debug', description: 'Checks and debug information, no optimisation', mode: 'debug' },
		{ label: 'Release', description: 'Optimised, without checks', mode: 'release' }
	];
	const picked = await vscode.window.showQuickPick(items, { placeHolder: 'How should Pascal programs be built?' });
	if (picked) {
		const target = vscode.workspace.workspaceFolders ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
		await vscode.workspace.getConfiguration('parma').update('mode', picked.mode, target);
	}
}

async function showCompiler(): Promise<void> {
	const compiler = await findCompiler();
	const settings = 'Open Settings';
	const message = compiler
		? `${compiler.name} for ${compiler.cpu}-${compiler.os}, in ${path.dirname(compiler.path)}.${compiler.sources ? '' : ' Its library sources aren\'t installed, so completion doesn\'t know the standard units.'}`
		: 'PARMA isn\'t installed. Install it, or set parma.path to the folder that it is in.';
	const show = compiler ? vscode.window.showInformationMessage : vscode.window.showWarningMessage;
	if (await show(message, settings) === settings) {
		await vscode.commands.executeCommand('workbench.action.openSettings', 'parma.path');
	}
}
