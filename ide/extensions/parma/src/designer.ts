import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { lineEdits } from './lineEdits';
import { isExecutable } from './toolchain';

/** What the helper program says after a change. See ide/designer/formdesigner.lpr. */
interface DesignState {
	lfm?: string;
	code?: string;
	jump?: { line: number; column: number };
	[more: string]: unknown;
}

/** The helper program, with Lazarus's controls in it. It answers one request at a time. */
export class DesignHelper implements vscode.Disposable {
	private process: ChildProcess | undefined;
	private readonly waiting = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void }>();
	private last = 0;
	private remarks = '';

	constructor(private readonly program: string) { }

	static find(context: vscode.ExtensionContext): string | undefined {
		const folder = path.join(context.extensionPath, 'bin');
		return [path.join(folder, 'PARMA Form Designer.app/Contents/MacOS/formdesigner'), path.join(folder, 'formdesigner')].find(isExecutable);
	}

	private start(): ChildProcess {
		// On Linux it draws without a window or a display. On a Mac this does nothing.
		const helper = spawn(this.program, [], { stdio: 'pipe', env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' } });
		let text = '';
		helper.stdout!.setEncoding('utf8').on('data', (data: string) => {
			text += data;
			for (let end; (end = text.indexOf('\n')) >= 0; text = text.slice(end + 1)) {
				const answer = JSON.parse(text.slice(0, end));
				const waiter = this.waiting.get(answer.id);
				this.waiting.delete(answer.id);
				if (answer.error !== undefined) {
					waiter?.reject(new Error(answer.error));
				} else {
					waiter?.resolve(answer.result);
				}
			}
		});
		helper.stderr!.setEncoding('utf8').on('data', (data: string) => this.remarks = (this.remarks + data).slice(-4000));
		const ended = (reason: string) => {
			if (this.process !== helper) {
				return;
			}
			this.process = undefined;
			for (const waiter of this.waiting.values()) {
				waiter.reject(new HelperEnded(`The form designer's helper program stopped (${reason}). ${this.remarks.trim().split('\n').slice(-3).join(' ')}`));
			}
			this.waiting.clear();
		};
		helper.on('error', error => ended(error.message));
		helper.on('close', (code, signal) => ended(signal ?? `code ${code}`));
		helper.stdin!.on('error', () => { /* 'close' says more */ });
		return helper;
	}

	request<T>(method: string, parameters: object = {}): Promise<T> {
		this.process ??= this.start();
		const id = ++this.last;
		return new Promise<T>((resolve, reject) => {
			this.waiting.set(id, { resolve, reject });
			this.process!.stdin!.write(JSON.stringify({ ...parameters, id, method }) + '\n');
		});
	}

	dispose(): void {
		this.process?.kill();
	}
}

class HelperEnded extends Error { }

const plain = (document: vscode.TextDocument) => document.getText().replaceAll('\r\n', '\n');

/** Makes the text of a document into another one, with small changes. */
function change(edit: vscode.WorkspaceEdit, document: vscode.TextDocument, text: string): boolean {
	const before = plain(document).split('\n');
	const edits = lineEdits(before, text.split('\n'));
	for (const { start, count, lines } of edits) {
		if (start + count < before.length) {
			edit.replace(document.uri, new vscode.Range(start, 0, start + count, 0), lines.map(line => line + '\n').join(''));
		} else {
			// At the end there is no line break after it, so take the one before
			const from = start ? document.lineAt(start - 1).range.end : new vscode.Position(0, 0);
			edit.replace(document.uri, new vscode.Range(from, document.lineAt(before.length - 1).range.end), lines.map((line, index) => (start || index ? '\n' : '') + line).join(''));
		}
	}
	return edits.length > 0;
}

/** The Pascal unit that goes with a form file. */
export function unitOf(form: string): string | undefined {
	return ['.pas', '.pp', '.PAS'].map(extension => form.slice(0, -path.extname(form).length) + extension).find(file => fs.existsSync(file));
}

/** One form that is open in the designer. */
class FormView {
	private readonly helper: DesignHelper;
	/** The form's text that the helper has. */
	private known: string | undefined;
	/** The code that went with earlier texts of the form, so that an undo brings back exactly that. */
	private readonly history = new Map<string, string>();
	private queue: Promise<unknown> = Promise.resolve();
	private timer: NodeJS.Timeout | undefined;
	private writing = false;

	constructor(program: string, private readonly document: vscode.TextDocument, private readonly panel: vscode.WebviewPanel) {
		this.helper = new DesignHelper(program);
		const subscriptions = [
			this.helper,
			panel.webview.onDidReceiveMessage(message => this.receive(message)),
			vscode.workspace.onDidChangeTextDocument(event => {
				if (event.document === document && event.contentChanges.length && !this.writing) {
					clearTimeout(this.timer);
					this.timer = setTimeout(() => this.follow(), event.reason ? 0 : 400);
				}
			}),
			// The two halves of a form belong together
			vscode.workspace.onDidSaveTextDocument(async saved => {
				const unit = unitOf(document.uri.fsPath);
				if (saved === document && unit) {
					await vscode.workspace.textDocuments.find(other => other.uri.fsPath === unit && other.isDirty)?.save();
				}
			})
		];
		panel.onDidDispose(() => {
			clearTimeout(this.timer);
			vscode.Disposable.from(...subscriptions).dispose();
		});
	}

	/** One after the other: each request starts from what the last one left. */
	private inTurn<T>(action: () => Promise<T>): Promise<T> {
		const turn = this.queue.then(action);
		this.queue = turn.catch(() => { });
		return turn;
	}

	private async receive(message: { id: number; method: string; parameters: any }): Promise<void> {
		try {
			this.panel.webview.postMessage({ id: message.id, result: await this.inTurn(() => this.handle(message.method, message.parameters ?? {})) });
		} catch (error) {
			if (error instanceof HelperEnded) {
				// Start again with what the file has
				this.known = undefined;
				this.follow();
			}
			this.panel.webview.postMessage({ id: message.id, error: error.message });
		}
	}

	private async handle(method: string, parameters: any): Promise<unknown> {
		switch (method) {
			case 'open': return this.load(false);
			case 'palette':
			case 'props':
			case 'values': return this.helper.request(method, parameters);
			case 'methods': return this.helper.request(method, { ...parameters, ...await this.code() });
			case 'copy': {
				const { text } = await this.helper.request<{ text: string }>('copy', parameters);
				await vscode.env.clipboard.writeText(text);
				return {};
			}
			case 'paste': {
				const text = parameters.text ?? await vscode.env.clipboard.readText();
				if (!/^\s*(object|inline)\s/i.test(text)) {
					throw new Error('There are no controls on the clipboard');
				}
				return this.change(method, { ...parameters, text });
			}
			case 'duplicate': {
				const { text } = await this.helper.request<{ text: string }>('copy', parameters);
				return this.change('paste', { parent: parameters.parent, offset: 16, text });
			}
			case 'picture': {
				if (!parameters.value && !parameters.clear) {
					const chosen = await vscode.window.showOpenDialog({ filters: { Pictures: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'ico', 'icns', 'xpm', 'tif', 'tiff'] }, openLabel: 'Use Picture' });
					if (!chosen?.length) {
						return {};
					}
					parameters = { ...parameters, value: chosen[0].fsPath };
				}
				return this.change(method, { value: '', ...parameters });
			}
			case 'showCode': return this.showCode(parameters.line, parameters.column);
			case 'showText': return vscode.commands.executeCommand('workbench.action.toggleEditorType');
			default: return this.change(method, parameters);
		}
	}

	private unit(): Thenable<vscode.TextDocument | undefined> | undefined {
		const file = unitOf(this.document.uri.fsPath);
		return file ? vscode.workspace.openTextDocument(file) : undefined;
	}

	private async code(): Promise<{ file?: string; code?: string }> {
		const unit = await this.unit();
		return unit ? { file: unit.uri.fsPath, code: plain(unit) } : {};
	}

	private async load(follow: boolean): Promise<DesignState> {
		const lfm = plain(this.document);
		const code = await this.code();
		const state = await this.helper.request<DesignState>('load', { lfm, ...code, follow });
		if (follow) {
			await this.write(undefined, state.code);
		}
		this.known = lfm;
		return state;
	}

	/** The form file was changed by an undo, or as text. */
	private follow(): void {
		void this.inTurn(async () => {
			const lfm = plain(this.document);
			if (lfm === this.known) {
				return;
			}
			try {
				const unit = await this.unit();
				const before = this.history.get(lfm);
				// If the code is still as the last change left it, it can go back with the form
				const back = unit && before !== undefined && this.known !== undefined && this.history.get(this.known) === plain(unit);
				if (back) {
					await this.write(undefined, before);
				}
				this.panel.webview.postMessage({ state: await this.load(!back && this.known !== undefined) });
			} catch (error) {
				this.panel.webview.postMessage({ problem: error.message });
			}
		});
	}

	private async change(method: string, parameters: object): Promise<DesignState> {
		if (plain(this.document) !== this.known) {
			await this.load(this.known !== undefined);
		}
		const code = await this.code();
		const before = this.known!;
		const state = await this.helper.request<DesignState>(method, { ...parameters, ...code });
		if (code.code !== undefined) {
			this.history.set(before, code.code);
			this.history.set(state.lfm!, state.code ?? code.code);
			if (this.history.size > 400) {
				this.history.delete(this.history.keys().next().value!);
			}
		}
		await this.write(state.lfm, state.code);
		this.known = state.lfm;
		if (state.jump) {
			await this.showCode(state.jump.line, state.jump.column);
		}
		return state;
	}

	/** The form and the code in two steps, so that an undo in one of them doesn't ask about the other. */
	private async write(lfm: string | undefined, code: string | undefined): Promise<void> {
		this.writing = true;
		try {
			const unit = code === undefined ? undefined : await this.unit();
			for (const [document, text] of [[unit, code], [this.document, lfm]] as const) {
				const edit = new vscode.WorkspaceEdit();
				if (document && text !== undefined && change(edit, document, text) && !await vscode.workspace.applyEdit(edit)) {
					throw new Error(`${path.basename(document.uri.fsPath)} can't be changed`);
				}
			}
		} finally {
			this.writing = false;
		}
	}

	private async showCode(line?: number, column = 1): Promise<void> {
		const unit = await this.unit();
		if (!unit) {
			throw new Error(`There is no Pascal unit beside ${path.basename(this.document.uri.fsPath)}`);
		}
		const place = line ? new vscode.Position(line - 1, column - 1) : undefined;
		const editor = await vscode.window.showTextDocument(unit, { viewColumn: this.panel.viewColumn, preview: false, ...place && { selection: new vscode.Range(place, place) } });
		if (place) {
			editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
		}
	}
}

export class FormDesigner implements vscode.CustomTextEditorProvider {
	static readonly type = 'parma.formDesigner';

	constructor(private readonly context: vscode.ExtensionContext) { }

	resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
		const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
		const webview = panel.webview;
		webview.options = { enableScripts: true, localResourceRoots: [media] };
		if (!vscode.workspace.isTrusted) {
			// The form is made with real controls, out of whatever the file says
			webview.html = `<p>The form designer needs a folder that you trust. You can still open this file as text: right-click its tab and choose Reopen Editor With.</p>`;
			const granted = vscode.workspace.onDidGrantWorkspaceTrust(() => this.resolveCustomTextEditor(document, panel));
			panel.onDidDispose(() => granted.dispose());
			void vscode.workspace.requestWorkspaceTrust({ message: 'The form designer makes the controls that are in the files of this folder.' });
			return;
		}
		const program = DesignHelper.find(this.context);
		if (!program) {
			webview.html = `<p>This build of the app has no form designer.</p><p>You can still open ${path.basename(document.uri.fsPath).replace(/[<&]/g, '')} as text: right-click its tab and choose Reopen Editor With.</p>`;
			return;
		}
		const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
		const file = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
		webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${file('designer.css')}">
<title>Form Designer</title>
</head>
<body>
<script nonce="${nonce}" src="${file('designer.js')}"></script>
</body>
</html>`;
		new FormView(program, document, panel);
	}
}
