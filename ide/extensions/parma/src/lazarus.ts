import fs from 'node:fs';
import path from 'node:path';
import type * as vscode from 'vscode';
import { isExecutable } from './toolchain';

/**
 * Lazarus's controls and lazbuild come with PARMA IDE as source (see ide/designer.sh). Building changes that
 * folder, and the app itself has to stay as it is. So this works on a copy among the extension's own files.
 * A Lazarus that the user has installed isn't touched.
 */
export class Lazarus {
	/** The one in this app, if it has one. */
	static own: Lazarus | undefined;

	static find(context: vscode.ExtensionContext): void {
		const shipped = path.join(context.extensionPath, 'bin', 'lazarus');
		if (isExecutable(path.join(shipped, 'lazbuild'))) {
			Lazarus.own = new Lazarus(shipped, path.join(context.globalStorageUri.fsPath, 'lazarus'));
		}
	}

	private readonly packages: Set<string>;
	private copying: Promise<void> | undefined;
	/** The copy that is built in. */
	readonly folder: string;
	/** lazbuild's settings */
	readonly settings: string;

	private constructor(readonly source: string, private readonly home: string) {
		const version = fs.readFileSync(path.join(source, 'version.txt'), 'utf8').trim();
		this.folder = path.join(home, version);
		this.settings = path.join(home, 'settings');
		this.packages = new Set(fs.readFileSync(path.join(source, 'packages.txt'), 'utf8').toLowerCase().split('\n').filter(Boolean));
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

	/** Makes the copy, if it isn't there. */
	prepare(): Promise<void> {
		return this.copying ??= this.copy().catch(error => {
			this.copying = undefined;
			throw error;
		});
	}

	private async copy(): Promise<void> {
		if (fs.existsSync(this.folder)) {
			return;
		}
		// Those of earlier versions of the app
		await fs.promises.rm(this.home, { recursive: true, force: true });
		const temporary = `${this.folder}-${process.pid}`;
		await fs.promises.mkdir(this.home, { recursive: true });
		await fs.promises.cp(this.source, temporary, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, preserveTimestamps: true });
		await fs.promises.rename(temporary, this.folder);
	}
}
