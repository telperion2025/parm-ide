// Starts a built VS-Pascal with an empty profile and checks it. Usage: node smoke.mjs <app> [screenshot folder]
// <app> is VSCode-darwin-arm64/VS-Pascal.app or VSCode-linux-x64. Playwright comes from the VS Code source next to it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const app = path.resolve(process.argv[2]);
const shots = process.argv[3] && path.resolve(process.argv[3]);
const mac = app.endsWith('.app');
const resources = path.join(app, mac ? 'Contents/Resources/app' : 'resources/app');
const executable = mac ? path.join(app, 'Contents/MacOS/VS-Pascal') : path.join(app, 'vs-pascal');
const source = path.join(app, mac ? '../..' : '..', 'vscode');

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
const testBuild = JSON.parse(fs.readFileSync(path.join(resources, 'product.json'), 'utf8')).testBuild === true;
assert.ok(testBuild || !mac, 'a Mac build without a certificate is marked as a test build');
console.log('ok: only Pascal and the file types the editor needs');

// How it runs
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-pascal-'));
const folder = path.join(temp, 'demo');
fs.mkdirSync(path.join(temp, 'user', 'User'), { recursive: true });
fs.mkdirSync(folder);
fs.writeFileSync(path.join(temp, 'user', 'User', 'settings.json'), '{ "workbench.startupEditor": "none", "security.workspace.trust.enabled": false }');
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
  G := TGreeter.Create('PARM');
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

const { _electron } = createRequire(path.join(source, 'package.json'))('playwright-core');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const run = await _electron.launch({
	executablePath: executable, env, timeout: 60000,
	args: [folder, '--user-data-dir', path.join(temp, 'user'), '--extensions-dir', path.join(temp, 'extensions'), '--disable-updates', '--skip-release-notes', '--skip-welcome',
		// A test build does this by itself. Without it, macOS asks for the login keychain.
		...(testBuild ? [] : ['--use-inmemory-secretstorage', '--use-mock-keychain']),
		...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])]
});
try {
	const page = await run.firstWindow();
	await page.waitForSelector('.monaco-workbench .statusbar', { timeout: 60000 });
	const shoot = async name => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
	const open = async (file, language) => {
		await page.getByRole('treeitem', { name: file }).dblclick();
		await page.locator('#status\\.editor\\.mode').getByText(language, { exact: true }).waitFor({ timeout: 20000 });
		console.log(`ok: ${file} opens as ${language}`);
	};
	assert.match(await run.evaluate(({ app }) => app.getName()), /VS-Pascal/i);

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
	assert.match(about ?? '', /VS-Pascal[\s\S]*Code - OSS by Microsoft/, 'the About box credits VS Code');
	console.log('ok: the About box says what it is built on');
} finally {
	await run.close();
	fs.rmSync(temp, { recursive: true, force: true });
}
