// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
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

// Settings and an add-on that ask for other looks. None of it should count, apart from the size of the letters.
const write = (file, value) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(value));
};
/** Makes an add-on, and the list of installed ones that VS Code keeps beside it. */
const addOn = (extensions, name, contributes) => {
	const at = path.join(extensions, `test.${name}-1.0.0`);
	write(path.join(at, 'package.json'), { name, publisher: 'test', version: '1.0.0', engines: { vscode: '*' }, contributes });
	write(path.join(extensions, 'extensions.json'), [{ identifier: { id: `test.${name}` }, version: '1.0.0', location: { $mid: 1, path: at, scheme: 'file' }, relativeLocation: path.basename(at), metadata: {} }]);
	return at;
};
const red = { 'editor.background': '#ff0000', 'sideBar.background': '#ff0000' };
const loud = addOn(path.join(temp, 'extensions'), 'loud', {
	themes: [{ id: 'Loud', label: 'Loud', uiTheme: 'vs-dark', path: './loud.json' }],
	configurationDefaults: { 'workbench.colorTheme': 'Loud', 'workbench.colorCustomizations': red }
});
write(path.join(loud, 'loud.json'), { name: 'Loud', type: 'dark', colors: red });

// Forms open as text here, designer.mjs tests the designer
const run = await launch(app, temp, folder, {
	'workbench': { experimental: { modernUI: false } },
	'workbench.editorAssociations': { '*.lfm': 'default' },
	'workbench.colorTheme': 'Loud', 'workbench.preferredDarkColorTheme': 'Loud', 'workbench.preferredLightColorTheme': 'Loud', 'window.autoDetectColorScheme': true,
	'workbench.colorCustomizations': red, 'workbench.iconTheme': null, 'window.systemColorTheme': 'dark',
	'chat.agentSessions.preferredLightBackgroundImage': 'koi-light',
	'editor.fontSize': 15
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
	assert.match(await run.evaluate(({ app }) => app.getName()), /PARMA IDE/i);

	if (testBuild) {
		const [mock, argv] = await run.evaluate(({ app }) => [app.commandLine.hasSwitch('use-mock-keychain'), process.argv]);
		assert.ok(mock && argv.includes('--use-inmemory-secretstorage'), 'a test build stays out of the keychain');
		console.log('ok: this test build stays out of the keychain');
	}

	await open('hello.pas', 'Pascal');
	// The Lisa look has few colours: keywords are bold, and comments are grey
	const styles = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.monaco-editor .view-line span span')].map(span => [span.textContent.replaceAll('\u00a0', ' ').trim(), `${getComputedStyle(span).color} ${getComputedStyle(span).fontWeight}`])));
	await page.waitForFunction(() => new Set([...document.querySelectorAll('.monaco-editor .view-line span span')].map(span => getComputedStyle(span).color + getComputedStyle(span).fontWeight)).size > 2, undefined, { timeout: 20000 });
	const seen = await styles();
	assert.match(seen['begin'], / 700$/, 'keywords are bold');
	assert.notEqual(seen['begin'].replace(/ \d+$/, ''), seen['// a comment'].replace(/ \d+$/, ''), 'comments have another colour');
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

	await page.keyboard.press('F1');
	await page.keyboard.type('Help: About');
	await page.getByRole('option', { name: /About/ }).first().click();
	const about = await page.locator('.monaco-dialog-box').innerText();
	await shoot('about');
	await page.keyboard.press('Escape');
	assert.match(about, /PARMA IDE[\s\S]*Code - OSS, by Microsoft[\s\S]*isn't made or endorsed by Microsoft/, 'the About box credits VS Code');
	console.log('ok: the About box says what it is built on');

	// Whatever the settings and add-ons say, it looks like the Lisa
	const look = () => page.evaluate(() => {
		const style = (selector, name) => getComputedStyle(document.querySelector(selector))[name];
		return {
			theme: [...document.querySelector('.monaco-workbench').classList].filter(name => /theme|^vs|^hc/.test(name)).join(' '),
			modern: document.querySelector('.monaco-workbench').classList.contains('modern-ui'),
			editor: style('.monaco-editor', 'backgroundColor'),
			sideBar: style('.part.sidebar', 'backgroundColor'),
			lettering: /Pascal Workshop/.test(style('.monaco-editor .view-lines', 'fontFamily')),
			size: style('.monaco-editor .view-lines', 'fontSize')
		};
	});
	const lisa = await look();
	assert.match(lisa.theme, /^vs .*lisa-color-theme/);
	assert.deepEqual({ ...lisa, theme: '', sideBar: '' }, { theme: '', modern: true, editor: 'rgb(255, 255, 255)', sideBar: '', lettering: true, size: '15px' });
	assert.notEqual(lisa.sideBar, 'rgb(255, 0, 0)');
	await shoot('lisa');
	const settings = path.join(temp, 'user', 'User', 'settings.json');
	fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, 'utf8')), 'workbench.colorTheme': 'Quiet Light', 'editor.fontSize': 16 }));
	await page.waitForFunction(() => getComputedStyle(document.querySelector('.monaco-editor .view-lines')).fontSize === '16px', undefined, { timeout: 20000 });
	await page.waitForTimeout(500);
	assert.deepEqual(await look(), { ...lisa, size: '16px' }, 'the look stays when the settings change');
	assert.equal(await run.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'light', 'what the system draws is light too');
	console.log('ok: the Lisa look stays, whatever the settings and add-ons say');

	for (const words of ['Color Theme', 'Icon Theme', 'Toggle between Light', 'Chat: Set Background']) {
		await page.keyboard.press('F1');
		await page.keyboard.type(words);
		await page.waitForTimeout(800);
		const found = await page.locator('.quick-input-list .monaco-list-row').allInnerTexts();
		assert.ok(found.length && !found.some(text => /theme|background/i.test(text)), `no command for another look: ${found}`);
		await page.keyboard.press('Escape');
	}
	const added = await run.evaluate(({ Menu }) => JSON.stringify(Menu.getApplicationMenu()?.items.map(function names(item) { return [item.label, ...(item.submenu?.items ?? []).map(names)]; }) ?? []));
	assert.doesNotMatch(added, /theme/i, 'no menu for another look');
	await page.keyboard.press(mac ? 'Meta+,' : 'Control+,');
	await page.locator('.settings-editor .settings-count-widget').waitFor({ state: 'attached' });
	await page.keyboard.type('color theme');
	await page.locator('.settings-editor .setting-item-label').first().waitFor();
	await page.waitForTimeout(1500);
	await shoot('settings');
	// Mermaid's themes are for the diagrams in documents
	const labels = await page.locator('.settings-editor .setting-item-label').allInnerTexts();
	assert.ok(!labels.some(text => /(color|icon) theme$|customizations$|background image/i.test(text)), `no setting for another look: ${labels}`);
	console.log('ok: nothing offers another look');
} finally {
	await run.close();
}

// The first start after VS-Pascal, as this was called before
// Short, because macOS allows only 103 characters for the path of the app's socket in there
const home = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'home-'));
const data = path.join(home, mac ? 'Library/Application Support' : '.config');
write(path.join(data, 'VS-Pascal/User/settings.json'), { 'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false, 'editor.fontSize': 31 });
const extensions = path.join(home, '.vs-pascal/extensions');
addOn(extensions, 'zebra', { languages: [{ id: 'zebra', aliases: ['Zebra'], extensions: ['.zebra'] }] });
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
