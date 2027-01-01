// Starts a built PARMA IDE with an empty profile and checks it. Usage: node smoke.mjs <app> [screenshot folder]
// <app> is VSCode-darwin-arm64/PARMA IDE.app or VSCode-linux-x64. Playwright comes from the VS Code source next to it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, locate } from './app.mjs';

const app = locate(process.argv[2]);
const { mac, resources } = app;
const shots = process.argv[3] && path.resolve(process.argv[3]);

// What is in the package
const languages = new Set();
for (const name of fs.readdirSync(path.join(resources, 'extensions'))) {
	const file = path.join(resources, 'extensions', name, 'package.json');
	if (fs.existsSync(file)) {
		for (const language of JSON.parse(fs.readFileSync(file, 'utf8')).contributes?.languages ?? []) {
			languages.add(language.id);
		}
	}
}
const expected = [
	'pascal', 'pascal-form', 'xml', 'xsl', 'json', 'jsonc', 'jsonl', 'snippets', 'markdown', 'markdown-math',
	'diff', 'git-commit', 'git-rebase', 'ignore', 'log', 'search-result', 'prompt', 'instructions', 'chatagent', 'skill'
];
assert.deepEqual([...languages].sort(), expected.sort(), 'languages in the package');
assert.ok(fs.existsSync(path.join(resources, 'CREDITS.md')), 'CREDITS.md is in the package');
assert.ok(fs.existsSync(path.join(resources, 'LICENSE.txt')), "VS Code's licence is in the package");
const { testBuild } = app;
assert.ok(testBuild || !mac, 'a Mac build without a certificate is marked as a test build');
console.log('ok: only Pascal and the file types the editor needs');

// How it runs
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'parma-ide-'));
const folder = path.join(temp, 'demo');
fs.mkdirSync(folder);
fs.writeFileSync(path.join(folder, 'hello.pas'), `program Hello;

{$mode objfpc}{$H+}

uses
  SysUtils;

type
  TGreeter = class(TObject)
  private
    FName: string;
  public
    constructor Create(const AName: string);
    function Greeting: string; virtual;
  end;

constructor TGreeter.Create(const AName: string);
begin
  inherited Create;
  FName := AName;
end;

function TGreeter.Greeting: string;
begin
  Result := Format('Hello, %s! It''s %d.', [FName, $7EA]); // a comment
end;

var
  G: TGreeter;
begin
  G := TGreeter.Create('PARMA');
  try
    WriteLn(G.Greeting);
  finally
    G.Free;
  end;
end.
`);
fs.writeFileSync(path.join(folder, 'unit1.lfm'), "object Form1: TForm1\n  Left = 300\n  Caption = 'Form1'\n  object Button1: TButton\n    Caption = 'OK'\n  end\nend\n");
fs.writeFileSync(path.join(folder, 'project1.lpi'), '<?xml version="1.0" encoding="UTF-8"?>\n<CONFIG/>\n');
fs.writeFileSync(path.join(folder, 'script.py'), 'def f():\n    return 1\n');

// The Lisa theme has few colours, so look at Pascal's with another one first. Forms open as text here,
// designer.mjs tests the designer.
const run = await launch(app, temp, folder, { 'workbench.colorTheme': 'Dark 2026', 'workbench.editorAssociations': { '*.lfm': 'default' } });
try {
	const page = await run.firstWindow();
	await page.waitForSelector('.monaco-workbench .statusbar', { timeout: 60000 });
	const shoot = async name => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
	const open = async (file, language) => {
		await page.getByRole('treeitem', { name: file }).dblclick();
		await page.locator('#status\\.editor\\.mode').getByText(language, { exact: true }).waitFor({ timeout: 20000 });
		console.log(`ok: ${file} opens as ${language}`);
	};
	assert.match(await run.evaluate(({ app }) => app.getName()), /PARMA IDE/i);

	if (testBuild) {
		const [mock, argv] = await run.evaluate(({ app }) => [app.commandLine.hasSwitch('use-mock-keychain'), process.argv]);
		assert.ok(mock && argv.includes('--use-inmemory-secretstorage'), 'a test build stays out of the keychain');
		console.log('ok: this test build stays out of the keychain');
	}

	await open('hello.pas', 'Pascal');
	const colours = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.monaco-editor .view-line span span')].map(span => [span.textContent.trim(), getComputedStyle(span).color])));
	await page.waitForFunction(() => new Set([...document.querySelectorAll('.monaco-editor .view-line span span')].map(span => getComputedStyle(span).color)).size > 4, undefined, { timeout: 20000 });
	const seen = await colours();
	assert.notEqual(seen['begin'], seen['// a comment'], 'keywords and comments differ');
	// The editor first pairs brackets without knowing the grammar, and corrects that in the background
	await page.waitForFunction(() => !document.querySelector('.monaco-editor .unexpected-closing-bracket'), undefined, { timeout: 15000 })
		.catch(() => assert.fail("an 'end' is marked as unpaired"));
	await shoot('pascal');
	console.log('ok: Pascal is coloured');

	await open('unit1.lfm', 'Pascal Form');
	await shoot('form');
	await open('project1.lpi', 'XML');
	await open('script.py', 'Plain Text');

	await page.keyboard.press(mac ? 'Meta+N' : 'Control+N');
	await page.locator('#status\\.editor\\.mode').getByText('Pascal', { exact: true }).waitFor({ timeout: 20000 });
	console.log('ok: a new file starts as Pascal');

	// Read the About box instead of showing it: it is a native dialog that would block the window
	await run.evaluate(({ dialog }) => {
		dialog.showMessageBox = async (...args) => { globalThis.about = args.at(-1); return { response: 1, checkboxChecked: false }; };
	});
	await page.keyboard.press('F1');
	await page.keyboard.type('Help: About');
	await page.getByRole('option', { name: /About/ }).first().click();
	let about;
	for (let i = 0; i < 50 && !about; i++) {
		await page.waitForTimeout(100);
		about = await run.evaluate(() => globalThis.about && `${globalThis.about.message}\n${globalThis.about.detail}`);
	}
	assert.match(about ?? '', /PARMA IDE[\s\S]*Code - OSS, by Microsoft[\s\S]*isn't made or endorsed by Microsoft/, 'the About box credits VS Code');
	console.log('ok: the About box says what it is built on');

	// Without a chosen theme it's the Lisa one, which brings its own lettering for the code
	const lettering = () => page.evaluate(() => getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontFamily);
	assert.doesNotMatch(await lettering(), /Pascal Workshop/, 'another theme keeps the usual lettering');
	const settings = path.join(temp, 'user', 'User', 'settings.json');
	fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), 'workbench.colorTheme': undefined }));
	await page.waitForFunction(() => /lisa/.test(document.querySelector('.monaco-workbench').className)
		&& /Pascal Workshop/.test(getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontFamily), undefined, { timeout: 20000 });
	await shoot('lisa');
	console.log('ok: the Lisa theme is the default, and brings its lettering');
} finally {
	await run.close();
}

// The first start after VS-Pascal, as this was called before
// Short, because macOS allows only 103 characters for the path of the app's socket in there
const home = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'home-'));
const data = path.join(home, mac ? 'Library/Application Support' : '.config');
const write = (file, value) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(value));
};
write(path.join(data, 'VS-Pascal/User/settings.json'), { 'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false, 'editor.fontSize': 31 });
const extensions = path.join(home, '.vs-pascal/extensions');
write(path.join(extensions, 'test.zebra-1.0.0/package.json'), { name: 'zebra', publisher: 'test', version: '1.0.0', engines: { vscode: '*' }, contributes: { languages: [{ id: 'zebra', aliases: ['Zebra'], extensions: ['.zebra'] }] } });
write(path.join(extensions, 'extensions.json'), [{ identifier: { id: 'test.zebra' }, version: '1.0.0', location: { $mid: 1, path: path.join(extensions, 'test.zebra-1.0.0'), scheme: 'file' }, relativeLocation: 'test.zebra-1.0.0', metadata: {} }]);
fs.writeFileSync(path.join(folder, 'a.zebra'), 'stripes\n');
const upgraded = await launch(app, undefined, [folder, path.join(folder, 'a.zebra')], {}, { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') });
try {
	const page = await upgraded.firstWindow();
	await page.locator('#status\\.editor\\.mode').getByText('Zebra', { exact: true }).waitFor({ timeout: 60000 });
	await page.waitForFunction(() => getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontSize === '31px', undefined, { timeout: 20000 });
	assert.ok(fs.existsSync(path.join(home, '.parma-ide/extensions/test.zebra-1.0.0')) && fs.existsSync(extensions), 'the extensions are copied, not moved');
	console.log('ok: the settings and extensions of VS-Pascal are copied');
} finally {
	await upgraded.close();
	fs.rmSync(temp, { recursive: true, force: true });
	fs.rmSync(home, { recursive: true, force: true });
}
