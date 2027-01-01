// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import path from 'node:path';
import * as vscode from 'vscode';
import { build, currentMode, run } from './build';
import { PascalDebugAdapter } from './debugAdapter';
import { findDebugger } from './toolchain';

export const debugType = 'parma';
/** In a launch.json from when PARMA was called PARM. */
const formerDebugType = 'parm';

const current: vscode.DebugConfiguration = { type: debugType, request: 'launch', name: 'Debug' };

class ConfigurationProvider implements vscode.DebugConfigurationProvider {
	provideDebugConfigurations(): vscode.DebugConfiguration[] {
		return [current];
	}

	resolveDebugConfiguration(_folder: vscode.WorkspaceFolder | undefined, configuration: vscode.DebugConfiguration): vscode.DebugConfiguration {
		// It's empty when there is no launch.json
		return configuration.type ? configuration : { ...configuration, ...current };
	}

	async resolveDebugConfigurationWithSubstitutedVariables(folder: vscode.WorkspaceFolder | undefined, configuration: vscode.DebugConfiguration): Promise<vscode.DebugConfiguration | undefined> {
		const file = configuration.program && path.resolve(folder?.uri.fsPath ?? '', configuration.program);
		const program = await build({ program: file, mode: configuration.noDebug ? currentMode(folder?.uri) : 'debug' });
		if (!program) {
			return undefined;
		}
		if (configuration.noDebug) {
			await run(program.output, { args: configuration.args, cwd: configuration.cwd, env: configuration.env });
			return undefined;
		}
		return {
			...configuration,
			program: program.output,
			cwd: configuration.cwd ?? path.dirname(program.output),
			env: Object.entries({ ...configuration.env }).map(([name, value]) => `${name}=${value}`),
			// So that the program can read what is typed. Older versions of lldb-dap know the first, newer ones the second.
			runInTerminal: true,
			console: 'integratedTerminal',
			// Or the debug console would cover the program's own input and output
			internalConsoleOptions: configuration.internalConsoleOptions ?? 'neverOpen'
		};
	}
}

/** The debugger is a separate program, and the user's own program can still run without it. */
async function offerToRun(reason: string, { program, args, cwd, env }: vscode.DebugConfiguration): Promise<void> {
	const choice = 'Run Without Debugging';
	if (await vscode.window.showErrorMessage('The debugger doesn\'t work, so the program didn\'t start.', { modal: true, detail: reason }, choice) === choice) {
		await run(program, { args, cwd, env: Object.fromEntries((env as string[]).map(item => [item.slice(0, item.indexOf('=')), item.slice(item.indexOf('=') + 1)])) });
	}
}

class AdapterFactory implements vscode.DebugAdapterDescriptorFactory {
	async createDebugAdapterDescriptor(session: vscode.DebugSession): Promise<vscode.DebugAdapterDescriptor> {
		const debuggerPath = await findDebugger();
		const messages = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
		const adapter = new PascalDebugAdapter(debuggerPath, message => messages.fire(message), reason => offerToRun(reason, session.configuration));
		return new vscode.DebugAdapterInlineImplementation({
			onDidSendMessage: messages.event,
			handleMessage: message => { adapter.handle(message as Parameters<PascalDebugAdapter['handle']>[0]); },
			dispose: () => {
				adapter.dispose();
				messages.dispose();
			}
		});
	}
}

export async function debug(): Promise<void> {
	await vscode.debug.startDebugging(vscode.workspace.workspaceFolders?.[0], current);
}

export function registerDebugger(): vscode.Disposable {
	const provider = new ConfigurationProvider();
	return vscode.Disposable.from(
		vscode.debug.registerDebugConfigurationProvider(debugType, provider),
		vscode.debug.registerDebugConfigurationProvider(formerDebugType, { resolveDebugConfiguration: (_folder, configuration) => ({ ...configuration, type: debugType }) }),
		vscode.debug.registerDebugConfigurationProvider(debugType, { provideDebugConfigurations: () => [current] }, vscode.DebugConfigurationProviderTriggerKind.Dynamic),
		vscode.debug.registerDebugAdapterDescriptorFactory(debugType, new AdapterFactory())
	);
}
