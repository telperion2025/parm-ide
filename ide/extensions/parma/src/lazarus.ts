import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type * as vscode from 'vscode';

/**
 * Lazarus's controls, as source, and lazbuild come with PARMA IDE in an archive (see ide/designer.sh). It is
 * unpacked among the extension's own files, and compiled there. A Lazarus that the user has installed isn't touched.
 */
export class Lazarus {
	/** The one in this app, if it has one. */
	static own: Lazarus | undefined;

	static find(context: vscode.ExtensionContext): void {
		const shipped = path.join(context.extensionPath, 'bin');
		const about = path.join(shipped, 'lazarus.json');
		if (fs.existsSync(about)) {
			Lazarus.own = new Lazarus(path.join(shipped, 'lazarus.tar.gz'), JSON.parse(fs.readFileSync(about, 'utf8')), path.join(context.globalStorageUri.fsPath, 'lazarus'));
		}
	}

	private readonly packages: Set<string>;
	private unpacking: Promise<void> | undefined;
	/** Where it is, after `prepare`. */
	readonly folder: string;
	/** lazbuild's settings */
	readonly settings: string;

	private constructor(private readonly archive: string, about: { version: string; packages: string[] }, private readonly home: string) {
		this.folder = path.join(home, about.version);
		this.settings = path.join(home, 'settings');
		this.packages = new Set(about.packages.map(name => name.toLowerCase()));
	}

	/** Those of the packages that aren't in PARMA IDE. */
	missing(packages: readonly string[]): string[] {
		return packages.filter(name => !this.packages.has(name.toLowerCase()));
	}

	/** Whether the controls were compiled before. The first time takes minutes. */
	get isCompiled(): boolean {
		const units = path.join(this.folder, 'lcl', 'units');
		return fs.existsSync(units) && fs.readdirSync(units).some(target => fs.existsSync(path.join(units, target, this.widgets, 'lcl.compiled')));
	}

	/** Which library of the system draws the controls. On Linux it's the one that the designer uses. */
	get widgets(): string {
		return process.platform === 'darwin' ? 'cocoa' : 'qt5';
	}

	/** Unpacks it, if it isn't there. */
	prepare(): Promise<void> {
		return this.unpacking ??= this.unpack().catch(error => {
			this.unpacking = undefined;
			throw error;
		});
	}

	private async unpack(): Promise<void> {
		if (fs.existsSync(this.folder)) {
			return;
		}
		// Those of earlier versions of the app
		await fs.promises.rm(this.home, { recursive: true, force: true });
		const temporary = `${this.folder}-${process.pid}`;
		await fs.promises.mkdir(temporary, { recursive: true });
		await promisify(execFile)('tar', ['xzf', this.archive, '-C', temporary]);
		await fs.promises.rename(temporary, this.folder);
	}
}
