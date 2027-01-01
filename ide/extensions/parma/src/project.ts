// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import fs from 'node:fs';
import path from 'node:path';

export type Mode = 'debug' | 'release';

/** What to build: one program file, or a Lazarus project. */
export interface Program {
	/** The .lpi, or the program file itself. */
	readonly file: string;
	/** The file with the main program. */
	readonly main: string;
	/** The program that a build makes. */
	readonly output: string;
	/** Options from the project: folders to search, the language mode and so on. */
	readonly options: string[];
	/** Lazarus packages that the project uses. Only Lazarus can build those. */
	readonly packages: string[];
}

export interface Target {
	readonly cpu: string;
	readonly os: string;
}

const xmlText = (text: string) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => (({ lt: '<', gt: '>', quot: '"', apos: '\'', amp: '&' }) as Record<string, string>)[name]);

/** The inside of an element of a Lazarus file. Those are regular: no attributes on groups, one element a line. */
function group(xml: string, name: string): string {
	return new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)?.[1] ?? '';
}

function value(xml: string, name: string): string | undefined {
	const found = new RegExp(`<${name}\\s[^>]*?Value="([^"]*)"`).exec(xml)?.[1];
	return found === undefined ? undefined : xmlText(found);
}

/** Splits options the way a command line does, with quotes. */
export function splitOptions(text: string): string[] {
	return [...text.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map(match => match[0].replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single));
}

export function readProject(file: string, xml: string, target: Target): Program {
	const folder = path.dirname(file);
	const name = path.basename(file, path.extname(file));
	const macros: Record<string, string> = { targetcpu: target.cpu, targetos: target.os, projoutdir: folder, projpath: folder, projname: name };
	const expand = (text: string) => text.replace(/\$\((\w+)\)/g, (whole, macro) => macros[macro.toLowerCase()] ?? whole).replaceAll('\\', '/');
	const absolute = (text: string) => path.resolve(folder, expand(text));
	const folders = (text = '') => text.split(';').map(item => item.trim()).filter(Boolean).map(absolute);

	// Settings of the first build mode are the ones outside BuildModes
	const compiler = group(xml.replace(/<BuildModes[\s\S]*?<\/BuildModes>/, ''), 'CompilerOptions');
	const units = group(xml, 'Units');
	const mainUnit = Number(value(group(xml, 'General'), 'MainUnit') ?? 0);
	const main = value(group(units, `Unit${mainUnit}`) || group(units, 'Unit'), 'Filename') ?? `${name}.lpr`;
	const output = value(group(compiler, 'Target'), 'Filename') ?? name;

	const options = [`-M${value(group(compiler, 'SyntaxOptions'), 'SyntaxMode') ?? 'ObjFPC'}`, '-Scghi'];
	for (const found of folders(value(compiler, 'IncludeFiles'))) {
		options.push(`-Fi${found}`);
	}
	for (const found of folders(value(compiler, 'OtherUnitFiles'))) {
		options.push(`-Fu${found}`);
	}
	for (const found of folders(value(compiler, 'Libraries'))) {
		options.push(`-Fl${found}`);
	}
	options.push(...splitOptions(expand(value(compiler, 'CustomOptions') ?? '')));

	const packages = [...group(xml, 'RequiredPackages').matchAll(/<PackageName\s[^>]*?Value="([^"]*)"/g)].map(match => xmlText(match[1]));
	return { file, main: absolute(main), output: absolute(output), options, packages };
}

export function readProgram(file: string, target: Target): Program {
	if (path.extname(file).toLowerCase() === '.lpi') {
		return readProject(file, fs.readFileSync(file, 'utf8'), target);
	}
	return { file, main: file, output: file.slice(0, -path.extname(file).length), options: [], packages: [] };
}

/** Whether Pascal source is something to run, not a unit or an include file. */
export function isProgram(file: string, source: string): boolean {
	const code = source.replace(/\{[^]*?\}|\(\*[^]*?\*\)|\/\/.*/g, ' ').trimStart();
	if (/^(unit|package|library)\b/i.test(code)) {
		return false;
	}
	return /^program\b/i.test(code) || /\.(lpr|dpr)$/i.test(file) || (/\.(pas|pp|p)$/i.test(file) && /\bbegin\b[^]*\bend\s*\.\s*$/i.test(code));
}

/** The projects and programs in a folder. A program with a project of the same name counts once. */
export function programsIn(folder: string): string[] {
	let names: string[];
	try {
		names = fs.readdirSync(folder).sort();
	} catch {
		return [];
	}
	const projects = names.filter(name => /\.lpi$/i.test(name));
	const taken = new Set(projects.map(name => name.slice(0, -4).toLowerCase()));
	const programs = names.filter(name => /\.(lpr|dpr|pas|pp|p)$/i.test(name) && !taken.has(name.slice(0, -path.extname(name).length).toLowerCase())
		&& isProgram(name, fs.readFileSync(path.join(folder, name), 'latin1')));
	return [...projects, ...programs].map(name => path.join(folder, name));
}

export const unitFolder = (program: Program, target: Target, mode: Mode) =>
	path.join(path.dirname(program.file), 'lib', `${target.cpu}-${target.os}-${mode}`);

export const modeOptions = (mode: Mode) => mode === 'debug' ? ['-O-', '-gw3', '-gl', '-Criot', '-Sa'] : ['-O3', '-Xs'];

export function compilerArguments(program: Program, target: Target, mode: Mode, extra: string[], everything = false): string[] {
	return [
		// Messages with full paths, without the logo
		'-l-', '-vewnhib',
		...modeOptions(mode),
		...program.options, ...extra,
		...(everything ? ['-B'] : []),
		`-FU${unitFolder(program, target, mode)}`, `-Fu${path.dirname(program.main)}`, `-o${program.output}`, program.main
	];
}
