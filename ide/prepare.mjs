// Turns a clean checkout of VS Code into PARMA IDE. Usage: node prepare.mjs [folder]
// The folder is cloned if it doesn't exist. Run it on a clean checkout: it doesn't undo itself.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const target = path.resolve(process.argv[2] ?? path.join(here, '..', 'build', 'vscode'));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const git = (...args) => execFileSync('git', args, { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const fail = message => { console.error(`prepare: ${message}`); process.exit(1); };

const upstream = readJson(path.join(here, 'upstream.json'));
const lists = readJson(path.join(here, 'extensions.json'));
const overrides = readJson(path.join(here, 'product.json'));

/** Rewrites a file of the checkout, and fails if that changed nothing: then VS Code moved something. */
function edit(file, change) {
	const full = path.join(target, file);
	const before = fs.readFileSync(full, 'utf8');
	const after = change(before);
	if (after === before) {
		fail(`nothing to change in ${file}. Has it moved in this version of VS Code?`);
	}
	fs.writeFileSync(full, after);
}

// 1. The source
if (!fs.existsSync(target)) {
	fs.mkdirSync(path.dirname(target), { recursive: true });
	execFileSync('git', ['clone', '-c', 'advice.detachedHead=false', '--depth', '1', '--branch', upstream.tag, upstream.repository, target], { stdio: 'inherit' });
}
if (git('rev-parse', 'HEAD') !== upstream.commit) {
	fail(`${target} is not at ${upstream.tag} (${upstream.commit})`);
}
if (git('status', '--porcelain')) {
	fail(`${target} has changes. Delete it, or run: git reset --hard && git clean -fd`);
}

// 2. Leave out the other languages. Every extension has to be on one of the lists, so that a
// language that a new version of VS Code adds can't slip in.
const present = git('ls-tree', '-d', '--name-only', 'HEAD', 'extensions/').split('\n').map(folder => path.basename(folder));
const unknown = present.filter(name => !lists.keep.includes(name) && !lists.remove.includes(name));
if (unknown.length) {
	fail(`new in this version of VS Code, add to extensions.json: ${unknown.join(', ')}`);
}
const missing = [...lists.keep, ...lists.remove].filter(name => !present.includes(name));
if (missing.length) {
	fail(`no longer in VS Code, take out of extensions.json: ${missing.join(', ')}`);
}
for (const name of lists.remove) {
	fs.rmSync(path.join(target, 'extensions', name), { recursive: true });
}
const removedLine = new RegExp(`^\\s*(- |['"])extensions/(${lists.remove.join('|')})(/[^'"\\n]*)?['"]?,?\\n`, 'gm');
for (const file of ['build/npm/dirs.ts', 'build/gulpfile.extensions.ts', 'pnpm-workspace.yaml']) {
	edit(file, text => text.replace(removedLine, ''));
}

const removedScript = new RegExp(`^\\s*\\{ script: '(${lists.remove.join('|')})/.*\\n`, 'gm');
edit('build/lib/extensions.ts', text => text.replace(removedScript, ''));

// 3. Add Pascal, the icon and the credits
fs.cpSync(path.join(here, 'extensions'), path.join(target, 'extensions'), { recursive: true });
// The parma extension has code, so the build has to know it. These lists are in order of name.
edit('build/npm/dirs.ts', text => text.replace(/^(\s*)'extensions\/references-view',\n/m, `$1'extensions/parma',\n$&`));
edit('build/gulpfile.extensions.ts', text => text.replace(/^(\s*)'extensions\/references-view\/tsconfig\.json',\n/m, `$1'extensions/parma/tsconfig.json',\n$&`));
edit('pnpm-workspace.yaml', text => text.replace(/^(\s*- )extensions\/references-view\n/m, `$1extensions/parma\n$&`));
fs.cpSync(path.join(here, 'icon', 'resources'), target, { recursive: true });
fs.copyFileSync(path.join(here, '..', 'CREDITS.md'), path.join(target, 'CREDITS.md'));

// The Lisa theme is in the pascal extension, and what a theme can't say is here
fs.cpSync(path.join(here, 'lisa', 'browser'), path.join(target, 'src/vs/workbench/contrib/lisa/browser'), { recursive: true });
// The form designer is a web page of its own, so it needs its own copy of the lettering
for (const font of ['pascal-office.ttf', 'pascal-office-bold.ttf']) {
	fs.copyFileSync(path.join(here, 'lisa/browser/media', font), path.join(target, 'extensions/parma/media', font));
}
edit('src/vs/workbench/workbench.common.main.ts', text => text.replace(/\n\/\/#endregion\s*$/, `\n// Lisa Theme\nimport './contrib/lisa/browser/lisa.contribution.js';\n$&`));
edit('src/vs/workbench/services/themes/common/themeConfiguration.ts', text =>
	text.replace('default: isWeb ? ThemeSettingDefaults.COLOR_THEME_LIGHT : ThemeSettingDefaults.COLOR_THEME_DARK,', `default: 'Lisa',`));
// The Lisa theme changes defaults while the app runs. VS Code changes them in place, and then can't see the difference
// from before, so open editors would keep the old ones.
edit('src/vs/platform/configuration/common/configurations.ts', text =>
	text.replace(/^(\s*)this\.updateConfigurationModel\(properties, this\.getConfigurationProperties\(\)\);\n/m, '$1this._configurationModel = this._configurationModel.merge();\n$&'));

// 4. Name
// Mac builds are test builds until there is a certificate to sign them with (see patch 0004)
const testBuild = process.platform === 'darwin' ? { testBuild: true } : {};
edit('product.json', text => JSON.stringify({ ...JSON.parse(text), ...overrides, ...testBuild }, null, '\t') + '\n');
edit('src/vs/workbench/contrib/welcomeGettingStarted/common/gettingStartedContent.ts', text =>
	text.replace(/(localize\((?:'[^']*'|\{[^}]*\}), )(["'])(.*?)\2/g, (_, start, quote, words) => start + quote + words.replaceAll('VS Code', overrides.nameLong) + quote));

// 5. Changes to the code itself
for (const patch of fs.readdirSync(path.join(here, 'patches')).filter(name => name.endsWith('.patch')).sort()) {
	git('apply', '--whitespace=nowarn', path.join(here, 'patches', patch));
}

console.log(`${overrides.nameLong}: prepared ${target} from VS Code ${upstream.tag}, without ${lists.remove.length} extensions`);
