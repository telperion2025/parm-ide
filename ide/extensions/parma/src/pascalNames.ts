// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import fs from 'node:fs';

/*
 * The debugger knows names in capitals only, and has C types. This looks in the source for the rest:
 * how a name is written, and what it is declared as.
 */

const standard = ['LongInt', 'LongWord', 'Integer', 'Cardinal', 'SmallInt', 'ShortInt', 'Byte', 'Word', 'Int64', 'QWord', 'Boolean', 'Char',
	'AnsiChar', 'WideChar', 'AnsiString', 'UnicodeString', 'RawByteString', 'UTF8String', 'WideString', 'ShortString', 'Single', 'Double', 'Extended',
	'Currency', 'Pointer', 'PChar', 'TObject', 'Exception', 'Result', 'Self', 'Variant', 'TClass'];

export interface Declaration {
	readonly kind: 'dynamicArray' | 'array' | 'shortString' | 'set';
	/** The first index of an array. */
	readonly low: number;
	/** The names that a set can have in it. */
	readonly members?: string[];
}

export class PascalNames {
	private readonly spelling = new Map(standard.map(name => [name.toUpperCase(), name]));
	private readonly sources = new Map<string, string[]>();

	/** Learns the names in a source file. */
	read(file: string): void {
		if (this.sources.has(file)) {
			return;
		}
		let text = '';
		try {
			text = fs.readFileSync(file, 'utf8');
		} catch {
			// The debugger can name a file that isn't on this computer
		}
		// Keep the lines, so that a line number still fits
		const code = text.replace(/'[^'\n]*'|\{[^]*?\}|\(\*[^]*?\*\)|\/\/.*/g, skipped => skipped.replace(/[^\n]/g, ' '));
		this.sources.set(file, code.split('\n'));
		for (const [name] of code.matchAll(/[A-Za-z_]\w*/g)) {
			const key = name.toUpperCase();
			// Where a file has it both ways, the one that isn't in capitals or small letters says more
			const known = this.spelling.get(key);
			if (!known || known === key || known === known.toLowerCase()) {
				this.spelling.set(key, name);
			}
		}
	}

	/** Spells names in capitals the way that the source does. */
	spell(text: string): string {
		return text.replace(/\b(?:[A-Z_][A-Z0-9_]*|result)\b/g, name => this.spelling.get(name.toUpperCase()) ?? name);
	}

	/** What a variable or field is declared as, seen from a line in a file. */
	declaration(name: string, file: string, line: number): Declaration | undefined {
		const lines = this.sources.get(file);
		if (!lines) {
			return undefined;
		}
		const pattern = new RegExp(`(?:^|[^\\w.])${name}\\s*(?:,\\s*\\w+\\s*)*:(?!=)\\s*([^;=)]*(?:\\)[^;=)]*)?)`, 'gi');
		// The nearest one above is the likely one. A name can also be declared further down, such as a field.
		const above = [...lines.slice(0, line).join('\n').matchAll(pattern)].at(-1);
		const found = above ?? pattern.exec(lines.join('\n'));
		return found ? this.classify(found[1], 0) : undefined;
	}

	private classify(type: string, depth: number): Declaration | undefined {
		type = type.trim();
		if (/^array\s+of\b/i.test(type) || /^(TBytes|TStringArray|TIntegerDynArray|TStringDynArray|TDoubleDynArray)$/i.test(type)) {
			return { kind: 'dynamicArray', low: 0 };
		}
		if (/^(string\s*\[|shortstring\b)/i.test(type)) {
			return { kind: 'shortString', low: 0 };
		}
		const members = /^set\s+of\s+(.*)/i.exec(type)?.[1];
		if (members !== undefined) {
			// Members with their own numbers, such as (one = 1), don't count up from 0
			const names = /^\(([\w\s,]*)\)/.exec(/^\w+$/.test(members.trim()) ? this.typeNamed(members.trim()) ?? '' : members)?.[1];
			return names ? { kind: 'set', low: 0, members: names.split(',').map(name => name.trim()) } : undefined;
		}
		const low = /^(?:packed\s+)?array\s*\[\s*(-?\d+)\s*\.\./i.exec(type)?.[1];
		if (low !== undefined) {
			return { kind: 'array', low: Number(low) };
		}
		if (depth < 4 && /^\w+$/.test(type)) {
			const found = this.typeNamed(type);
			return found ? this.classify(found, depth + 1) : undefined;
		}
		return undefined;
	}

	/** What stands after "name =" in the source files read so far. */
	private typeNamed(name: string): string | undefined {
		for (const lines of this.sources.values()) {
			const found = new RegExp(`(?:^|\\W)${name}\\s*=\\s*([^;]*)`, 'i').exec(lines.join('\n'));
			if (found) {
				return found[1];
			}
		}
		return undefined;
	}
}

/** Turns a Pascal expression into the C-like one that the debugger takes. */
export function translateExpression(expression: string, declaration: (name: string) => Declaration | undefined): string {
	const strings: string[] = [];
	let text = expression.replace(/'(?:[^']|'')*'/g, found => {
		const inside = found.slice(1, -1).replaceAll('\'\'', '\'');
		strings.push(inside.length === 1 ? `'${inside.replace(/['\\]/, '\\$&')}'` : JSON.stringify(inside));
		return `\u0001${strings.length - 1}\u0001`;
	});
	text = text
		.replace(/\$([0-9a-f]+)\b/gi, '0x$1')
		.replace(/<>/g, '!=')
		.replace(/(?<![<>=!:])=(?!=)/g, '==')
		.replace(/@(?=\s*[a-z_])/gi, '&')
		.replace(/\b(div|mod|and|or|xor|not|shl|shr|nil|self|true|false)\b/gi, word => operators[word.toLowerCase()])
		.replace(/\^\s*\./g, '->')
		.replace(/([a-z_][\w.]*(?:->[\w.]+)*)\s*\^/gi, '(*$1)')
		.replace(/\b[a-z_]\w*\b/gi, word => /^(this|true|false|nullptr)$/.test(word) ? word : /^result$/i.test(word) ? 'result' : word.toUpperCase());
	// An array starts at 0 for the debugger
	text = text.replace(/\b([A-Z_]\w*)\s*\[([^[\],]+)\]/g, (whole, name, index) => {
		const low = declaration(name)?.low;
		return low ? `${name}[(${index})-(${low})]` : whole;
	});
	// The length of a string, or the number of the last element of an array, is in front of it in memory
	text = text.replace(/\bLENGTH\s*\(\s*((?:[\w.]|->)*?(\w+))\s*\)/g, (_, value, name) =>
		`(${value} ? ((long long *)${value})[-1]${declaration(name)?.kind === 'dynamicArray' ? ' + 1' : ''} : 0)`);
	return text.replace(/\u0001(\d+)\u0001/g, (_, index) => strings[Number(index)]);
}

const operators: Record<string, string> = {
	div: '/', mod: '%', and: '&&', or: '||', xor: '^', not: '!', shl: '<<', shr: '>>', nil: 'nullptr', self: 'this', true: 'true', false: 'false'
};
