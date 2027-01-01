// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Declaration, PascalNames, translateExpression } from './pascalNames';

interface Message {
	seq: number;
	type: 'request' | 'response' | 'event';
	command?: string;
	event?: string;
	arguments?: any;
	body?: any;
	request_seq?: number;
	success?: boolean;
	message?: string;
}

interface Variable {
	name: string;
	value: string;
	type?: string;
	evaluateName?: string;
	variablesReference: number;
	indexedVariables?: number;
	namedVariables?: number;
	[other: string]: unknown;
}

interface Frame {
	readonly id: number;
	readonly file: string;
	readonly line: number;
}

/** What is known about a group of variables that the editor can open. */
interface Group {
	readonly frame: Frame;
	readonly locals?: boolean;
	/** The first index, for the elements of an array. */
	readonly low?: number;
}

/** The error isn't for the editor to show, because this class tells it itself. */
const hasEnded: Message = { seq: 0, type: 'response', success: false, message: 'The debugger has ended', body: { error: { id: 1, format: 'The debugger has ended', showUser: false } } };

const stringTypes = /^(ANSISTRING|UTF8STRING|RAWBYTESTRING|UNICODESTRING|WIDESTRING)$/;
const zero = /^0x0+$/;
/** The program calls this for every `raise`. */
const raiseFunction = 'fpc_raiseexception';
const maxElements = 1000;
/** For the only request that this class makes to the editor. The debugger's own are numbered from 1. */
const terminalRequest = 1_000_000_000;
const terminalScript = path.join(__dirname, '..', 'terminal.sh');

/**
 * Stands between the editor and lldb-dap, which does the work but knows nothing about Pascal.
 * This makes names, strings, arrays and expressions look like Pascal.
 */
export class PascalDebugAdapter {
	private readonly process: ChildProcess;
	private readonly names = new PascalNames();
	private readonly waiting = new Map<number, (message: Message) => void>();
	private readonly frames = new Map<number, Frame>();
	private readonly groups = new Map<number, Group>();
	private received = Buffer.alloc(0);
	private nextSeq = 1;
	private functionBreakpoints: unknown[] = [];
	private stopOnRaise = false;
	private raiseBreakpoint: number | undefined;
	private ended = false;
	/** From here on the program runs, so there is nothing left to offer if the debugger fails. */
	private launched = false;
	/** The file with the name of the program's terminal, if this class opened it. */
	private terminal: string | undefined;
	private terminalFailed: string | undefined;

	/**
	 * @param send gives a message to the editor
	 * @param failed gets the reason when the debugger crashes, or it or the program doesn't start
	 */
	constructor(debuggerPath: string, private readonly send: (message: any) => void, private readonly failed: (reason: string) => void) {
		// Ubuntu sets DEBUGINFOD_URLS, and then the debugger looks on the internet for every system library before it starts
		this.process = spawn(debuggerPath, [], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, DEBUGINFOD_URLS: '' } });
		this.process.stdout!.on('data', data => this.receive(data));
		this.process.stderr!.on('data', data => this.output(String(data)));
		this.process.stdin!.on('error', () => { /* 'exit' tells it */ });
		this.process.on('error', error => this.end(`${debuggerPath} doesn't start: ${error.message}`));
		this.process.on('exit', (code, signal) => this.end(code === 0 ? undefined : crashed(debuggerPath, signal ?? `exit code ${code}`)));
	}

	dispose(): void {
		this.ended = true;
		this.closeTerminal();
		this.process.kill();
	}

	/** Takes a message from the editor. */
	async handle(message: Message): Promise<void> {
		if (message.type === 'response' && message.request_seq === terminalRequest) {
			this.terminalFailed = message.success ? undefined : message.message ?? 'The terminal doesn\'t open';
			return;
		}
		if (message.type !== 'request') {
			// An answer to something the debugger asked, such as opening a terminal
			this.write({ ...message, seq: this.nextSeq++ });
			return;
		}
		try {
			const answer = await this.answer(message);
			this.send({ ...answer, seq: 0, type: 'response', request_seq: message.seq, command: message.command });
		} catch (error) {
			this.send({ seq: 0, type: 'response', request_seq: message.seq, command: message.command, success: false, message: String(error?.message ?? error) });
		}
	}

	private async answer({ command, arguments: args }: Message): Promise<Partial<Message>> {
		switch (command) {
			case 'initialize': {
				const answer = await this.ask(command, args);
				if (answer.body) {
					onlyFullRestart(answer.body);
					answer.body.exceptionBreakpointFilters = [{ filter: 'raise', label: 'Pascal Exceptions', description: 'Stop when the program raises an exception', default: true }];
				}
				return answer;
			}
			case 'launch': {
				const answer = await this.launch(args);
				if (this.ended) {
					return hasEnded;
				}
				if (answer.success) {
					this.launched = true;
					return answer;
				}
				this.process.kill();
				const text = answer.body?.error?.format ?? answer.message ?? 'it gave no reason';
				this.end(`The debugger couldn't start the program: ${text}`);
				return hasEnded;
			}
			case 'setExceptionBreakpoints': {
				this.stopOnRaise = [...args.filters ?? [], ...(args.filterOptions ?? []).map((option: any) => option.filterId)].includes('raise');
				await this.setFunctionBreakpoints();
				return { success: true };
			}
			case 'setFunctionBreakpoints': {
				this.functionBreakpoints = args.breakpoints.map((breakpoint: any) => ({ ...breakpoint, name: breakpoint.name.toUpperCase() }));
				return this.setFunctionBreakpoints();
			}
			case 'setBreakpoints': {
				const answer = await this.ask(command, args);
				answer.body?.breakpoints.forEach((breakpoint: any, index: number) => {
					if (args.breakpoints[index]?.column === undefined) {
						delete breakpoint.column;
					}
				});
				return answer;
			}
			case 'stackTrace': {
				const answer = await this.ask(command, args);
				for (const frame of answer.body?.stackFrames ?? []) {
					if (frame.source?.path) {
						this.names.read(frame.source.path);
						this.frames.set(frame.id, { id: frame.id, file: frame.source.path, line: frame.line });
						frame.name = this.names.spell(frame.name);
						// The compiler's columns are often in the middle of a statement, so only show the line
						frame.column = 1;
					}
				}
				return answer;
			}
			case 'scopes': {
				const answer = await this.ask(command, args);
				const frame = this.frames.get(args.frameId);
				for (const scope of answer.body?.scopes ?? []) {
					if (frame && scope.name !== 'Registers') {
						this.groups.set(scope.variablesReference, { frame, locals: scope.name === 'Locals' });
					}
				}
				return answer;
			}
			case 'variables': return this.variables(args);
			case 'evaluate': return this.evaluate(args);
			case 'setVariable': return this.setVariable(args);
			default: return this.ask(command!, args);
		}
	}

	private async launch(args: any): Promise<Message> {
		if (process.platform !== 'darwin' || args.console !== 'integratedTerminal') {
			return this.ask('launch', args);
		}
		// lldb-dap would start itself in the terminal, attach to that, and then turn it into the program. But macOS
		// doesn't let any program attach to Apple's own. So let the debugger start the program, connected to the terminal.
		const { runInTerminal, console, ...others } = args;
		try {
			const terminal = await this.openTerminal(args.cwd);
			// '?' only shows the command if it fails, and '!' stops the launch then
			const connect = ['input', 'output', 'error'].map(name => `?!settings set target.${name}-path ${terminal}`);
			return await this.ask('launch', { ...others, preRunCommands: [...connect, ...args.preRunCommands ?? []] });
		} catch (error) {
			return { seq: 0, type: 'response', success: false, message: error.message };
		}
	}

	/** Opens a terminal, and returns the name of its device. */
	private async openTerminal(cwd: string): Promise<string> {
		const file = path.join(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'parma-ide-')), 'terminal');
		this.terminal = file;
		this.send({ seq: terminalRequest, type: 'request', command: 'runInTerminal', arguments: { kind: 'integrated', title: 'Debug', cwd, args: ['/bin/sh', terminalScript, file] } });
		for (const end = Date.now() + 20_000; Date.now() < end && !this.ended && !this.terminalFailed;) {
			const name = await fs.promises.readFile(file, 'utf8').catch(() => '');
			if (name) {
				return name.trim();
			}
			await new Promise(resolve => setTimeout(resolve, 50));
		}
		throw new Error(this.terminalFailed ?? 'The terminal doesn\'t answer');
	}

	private closeTerminal(): void {
		if (this.terminal) {
			fs.rmSync(path.dirname(this.terminal), { recursive: true, force: true });
			this.terminal = undefined;
		}
	}

	private async setFunctionBreakpoints(): Promise<Partial<Message>> {
		const answer = await this.ask('setFunctionBreakpoints', { breakpoints: [...this.functionBreakpoints, ...(this.stopOnRaise ? [{ name: raiseFunction }] : [])] });
		const breakpoints: any[] = answer.body?.breakpoints ?? [];
		this.raiseBreakpoint = this.stopOnRaise ? breakpoints.splice(this.functionBreakpoints.length, 1)[0]?.id : undefined;
		return answer;
	}

	private async variables(args: any): Promise<Partial<Message>> {
		const answer = await this.ask('variables', args);
		const group = this.groups.get(args.variablesReference);
		if (!group || !answer.body) {
			return answer;
		}
		const variables: Variable[] = answer.body.variables;
		answer.body.variables = await Promise.all(variables.map(variable => this.show(variable, group.frame, group.low)));
		if (group.locals && !args.start) {
			const self = await this.ask('evaluate', { expression: 'this', frameId: group.frame.id, context: 'watch' });
			if (self.success && !variables.some(variable => /^(this|self)$/i.test(variable.name))) {
				const { result, type, variablesReference } = self.body;
				answer.body.variables.unshift(await this.show({ name: 'Self', value: result, type, variablesReference, evaluateName: 'this' }, group.frame));
			}
		}
		return answer;
	}

	private async evaluate(args: any): Promise<Partial<Message>> {
		const frame = this.frames.get(args.frameId);
		if (!frame) {
			return this.ask('evaluate', args);
		}
		const expression = translateExpression(args.expression, name => this.names.declaration(name, frame.file, frame.line));
		// In the console it can also be a command for the debugger, so an expression comes first there
		const translated = await this.ask('evaluate', { ...args, expression, context: args.context === 'repl' ? 'watch' : args.context });
		if (!translated.success) {
			const plain = await this.ask('evaluate', args);
			if (plain.success) {
				return plain;
			}
			const reason = /error: (?:<[^>]*>:\d+:\d+: )?(.*)/.exec(translated.message ?? translated.body?.error?.format ?? '')?.[1];
			return { success: false, message: this.names.spell(reason ?? 'The debugger can\'t work that out') };
		}
		const { result, type, variablesReference } = translated.body;
		const shown = await this.show({ name: args.expression, value: result, type, variablesReference, evaluateName: expression }, frame);
		return { success: true, body: { ...translated.body, result: shown.value, type: shown.type, variablesReference: shown.variablesReference, indexedVariables: shown.indexedVariables, namedVariables: shown.namedVariables } };
	}

	private async setVariable(args: any): Promise<Partial<Message>> {
		const group = this.groups.get(args.variablesReference);
		if (!group) {
			return this.ask('setVariable', args);
		}
		const index = /^\[(-?\d+)\]$/.exec(args.name)?.[1];
		const name = index === undefined ? translateExpression(args.name, () => undefined) : `[${Number(index) - (group.low ?? 0)}]`;
		const answer = await this.ask('setVariable', { ...args, name, value: translateExpression(args.value, () => undefined) });
		if (answer.body?.value) {
			answer.body.value = this.names.spell(answer.body.value);
		}
		return answer;
	}

	/** Makes a variable look like Pascal. */
	private async show(variable: Variable, frame: Frame, low = 0): Promise<Variable> {
		const type = variable.type ?? '';
		const shown: Variable = { ...variable };
		const index = /^\[(\d+)\]$/.exec(variable.name)?.[1];
		shown.name = index === undefined ? this.names.spell(variable.name) : `[${Number(index) + low}]`;
		shown.type = this.names.spell(type).replace(/^(.*\S)\s*\*$/, '^$1');

		if (stringTypes.test(type)) {
			// Such as 0x0000000000499108 "text"
			const text = /^0x[0-9a-f]+ [uUL]?"([^]*)"(\.\.\.)?$/.exec(variable.value);
			if (text || zero.test(variable.value)) {
				shown.value = text ? quote(unescape(text[1])) + (text[2] ?? '') : '\'\'';
				shown.variablesReference = 0;
				return shown;
			}
		}

		const simpleName = /(\w+)$/.exec(variable.evaluateName ?? '')?.[1];
		const declared = simpleName ? this.names.declaration(simpleName, frame.file, frame.line) : undefined;
		const special = declared && await this.showDeclared(variable, shown, type, declared, frame);
		if (special) {
			return special;
		}

		if (zero.test(variable.value)) {
			shown.value = 'nil';
			shown.variablesReference = 0;
			return shown;
		}
		shown.value = this.names.spell(variable.value.replace(/^(.+) @ 0x[0-9a-f]+$/, '$1')).replace(/^0x0+(?=[0-9a-f])/, '$');
		if (/^T\w+$/.test(type) && shown.variablesReference && shown.value.startsWith('$')) {
			// An object: its class says more than its address
			shown.value = `${shown.type} (${shown.value})`;
		}
		if (shown.variablesReference) {
			this.groups.set(shown.variablesReference, { frame, low: declared?.kind === 'array' ? declared.low : 0 });
		}
		return shown;
	}

	private async showDeclared(variable: Variable, shown: Variable, type: string, declared: Declaration, frame: Frame): Promise<Variable | undefined> {
		const where = variable.evaluateName!;
		const element = /^(.*\S)\s*\*$/.exec(type)?.[1];
		if (declared.kind === 'dynamicArray' && element) {
			shown.type = `array of ${this.names.spell(element)}`;
			// The number of the last element is in front of the first one
			const length = zero.test(variable.value) ? 0 : await this.number(`((long long *)(${where}))[-1] + 1`, frame);
			if (length === undefined || length < 0) {
				return undefined;
			}
			const elements = length > 0 ? await this.ask('evaluate', { expression: `*(${element} (*)[${Math.min(length, maxElements)}])(${where})`, frameId: frame.id, context: 'watch' }) : undefined;
			shown.value = length === 1 ? '1 element' : `${length} elements`;
			shown.variablesReference = elements?.success ? elements.body.variablesReference : 0;
			if (shown.variablesReference) {
				this.groups.set(shown.variablesReference, { frame });
			}
			return shown;
		}
		if (declared.kind === 'shortString' && /^(ANSI)?CHAR\s*\[\d+\]$/.test(type)) {
			const length = await this.number(`(int)*(unsigned char *)&(${where})`, frame);
			const text = length ? await this.ask('evaluate', { expression: `*(char (*)[${length}])((char *)&(${where}) + 1)`, frameId: frame.id, context: 'watch' }) : undefined;
			const value = /^"([^]*)"$/.exec(text?.body?.result ?? '')?.[1];
			if (length === 0 || value !== undefined) {
				return { ...shown, value: quote(unescape(value ?? '')), type: `string[${Number(/\d+/.exec(type)![0]) - 1}]`, variablesReference: 0 };
			}
		}
		if (declared.kind === 'set' && /^BYTE\s*\[[48]\]$/.test(type)) {
			const bits = await this.number(`*(${type.includes('8') ? 'unsigned long long' : 'unsigned int'} *)&(${where})`, frame);
			if (bits !== undefined) {
				const present = declared.members!.filter((_, index) => BigInt(bits) >> BigInt(index) & 1n);
				return { ...shown, value: `[${present.join(', ')}]`, type: 'set', variablesReference: 0 };
			}
		}
		return undefined;
	}

	private async number(expression: string, frame: { id: number }): Promise<number | undefined> {
		const answer = await this.ask('evaluate', { expression, frameId: frame.id, context: 'watch' });
		const text = answer.success ? /^-?\d+$/.exec(answer.body.result)?.[0] : undefined;
		return text === undefined ? undefined : Number(text);
	}

	/** Says which exception was raised, in place of naming the function that raises. */
	private async describeRaise(event: Message): Promise<void> {
		event.body.reason = 'exception';
		event.body.description = 'Paused on exception';
		event.body.text = 'An exception was raised';
		const stack = await this.ask('stackTrace', { threadId: event.body.threadId, levels: 1 });
		const id = stack.body?.stackFrames?.[0]?.id;
		const read = async (expression: string) => {
			const answer = await this.ask('evaluate', { expression, frameId: id, context: 'watch' });
			const text = answer.success ? /^0x[0-9a-f]+ "([^]*)"/.exec(answer.body.result)?.[1] : undefined;
			return text === undefined ? undefined : unescape(text);
		};
		// An object starts with the address of its class, which has the name as a short string in fourth place
		const name = '(*(char ***)$arg1)[3]';
		const length = await this.number(`(int)*(unsigned char *)${name}`, { id });
		const className = (await read(`(char *)${name} + 1`))?.slice(0, length);
		if (className) {
			// The first field of Exception is the message. From Free Pascal 3.3 on, TObject has one of its own before that.
			const message = /^E/.test(className) ? await read('((char **)$arg1)[1]') || await read('((char **)$arg1)[2]') : undefined;
			event.body.text = message ? `${className}: ${message}` : className;
		}
	}

	private ask(command: string, args: unknown): Promise<Message> {
		if (this.ended) {
			return Promise.resolve(hasEnded);
		}
		const seq = this.nextSeq++;
		return new Promise(resolve => {
			this.waiting.set(seq, resolve);
			this.write({ seq, type: 'request', command, arguments: args });
		});
	}

	private write(message: Message): void {
		if (!this.ended) {
			const text = JSON.stringify(message);
			this.process.stdin!.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
		}
	}

	private receive(data: Buffer): void {
		this.received = Buffer.concat([this.received, data]);
		for (; ;) {
			const start = this.received.indexOf('\r\n\r\n');
			if (start < 0) {
				return;
			}
			const length = Number(/Content-Length: (\d+)/i.exec(this.received.toString('latin1', 0, start))?.[1]);
			const end = start + 4 + length;
			if (this.received.length < end) {
				return;
			}
			const message: Message = JSON.parse(this.received.toString('utf8', start + 4, end));
			this.received = this.received.subarray(end);
			this.fromDebugger(message);
		}
	}

	private fromDebugger(message: Message): void {
		if (message.type === 'response') {
			this.waiting.get(message.request_seq!)?.({ ...message });
			this.waiting.delete(message.request_seq!);
			return;
		}
		if (message.event === 'output' && /no plugin for the language "pascal/.test(message.body.output)) {
			return;
		}
		if (message.event === 'capabilities') {
			onlyFullRestart(message.body.capabilities);
		}
		if (message.event === 'process' && this.terminal && message.body.systemProcessId) {
			// For Ctrl+C in the terminal
			fs.writeFile(`${this.terminal}.pid`, String(message.body.systemProcessId), () => { /* The terminal may be closed already */ });
		}
		if (message.event === 'exited') {
			this.closeTerminal();
		}
		if (message.event === 'stopped') {
			this.frames.clear();
			this.groups.clear();
			if (this.raiseBreakpoint !== undefined && message.body.hitBreakpointIds?.includes(this.raiseBreakpoint)) {
				this.describeRaise(message).finally(() => this.send(message));
				return;
			}
		}
		this.send(message);
	}

	private output(text: string): void {
		this.send({ seq: 0, type: 'event', event: 'output', body: { category: 'stderr', output: text } });
	}

	private end(reason?: string): void {
		if (this.ended) {
			return;
		}
		this.ended = true;
		this.closeTerminal();
		if (reason) {
			this.output(`${reason}\n`);
		}
		for (const resolve of this.waiting.values()) {
			resolve(hasEnded);
		}
		this.waiting.clear();
		this.send({ seq: 0, type: 'event', event: 'terminated' });
		if (reason && !this.launched) {
			this.failed(reason);
		}
	}
}

/** Then the editor restarts from the beginning, which also builds the program. */
function onlyFullRestart(capabilities: any): void {
	delete capabilities.supportsRestartRequest;
}

function crashed(debuggerPath: string, how: string): string {
	const advice = process.platform === 'darwin' ? ' It may be too old for this version of macOS. Newer command line tools may fix it: System Settings > General > Software Update.' : '';
	return `The debugger crashed (${how}): ${debuggerPath}.${advice}`;
}

const quote = (text: string) => `'${text.replaceAll('\'', '\'\'')}'`;

/** Undoes the C escapes that the debugger writes. */
function unescape(text: string): string {
	return text.replace(/\\(?:U([0-9a-fA-F]{8})|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([^]))/g, (_, long, short, byte, letter) =>
		letter === undefined ? String.fromCodePoint(parseInt(long ?? short ?? byte, 16)) : (({ n: '\n', t: '\t', r: '\r', 0: '\0' }) as Record<string, string>)[letter] ?? letter);
}
