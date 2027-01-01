// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
// Builds, runs and debugs Pascal in a built PARMA IDE, like a user would. Needs PARMA, see the setting parma.path.
// Usage: node pascal.mjs <app> [screenshot folder]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, locate } from './app.mjs';

const app = locate(process.argv[2]);
const shots = process.argv[3] && path.resolve(process.argv[3]);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'parma-ide-')));
const folder = path.join(temp, 'zoo');
fs.mkdirSync(path.join(folder, 'units'), { recursive: true });
fs.writeFileSync(path.join(folder, 'units', 'animals.pas'), `unit Animals;

{$mode objfpc}{$H+}

interface

type
  TAnimal = class
  private
    FName: string;
    FFood: array of string;
  public
    constructor Create(const AName: string);
    function Feed(const Food: string): Integer;
    property Name: string read FName;
  end;

implementation

constructor TAnimal.Create(const AName: string);
begin
  FName := AName;
end;

function TAnimal.Feed(const Food: string): Integer;
var
  Count: Integer;
begin
  Count := Length(FFood) + 1;
  SetLength(FFood, Count);
  FFood[Count - 1] := Food;
  Result := Count;
end;

end.
`);
const main = `program Zoo;

{$mode objfpc}{$H+}

uses
  SysUtils, Animals;

var
  Cat: TAnimal;
  Answer: string;
begin
  Cat := TAnimal.Create('Tom');
  Cat.Feed('fish');
  WriteLn(Cat.Name, ' ate ', Cat.Feed('mice'), ' meals');
  Write('Your name? ');
  ReadLn(Answer);
  WriteLn('Hello, ', UpperCase(Answer), '!');
  Cat.Free;
end.
`;
fs.writeFileSync(path.join(folder, 'zoo.lpr'), main);
fs.writeFileSync(path.join(folder, 'zoo.lpi'), `<?xml version="1.0" encoding="UTF-8"?>
<CONFIG>
  <ProjectOptions>
    <Units>
      <Unit>
        <Filename Value="zoo.lpr"/>
        <IsPartOfProject Value="True"/>
      </Unit>
    </Units>
  </ProjectOptions>
  <CompilerOptions>
    <Target>
      <Filename Value="bin/zoo"/>
    </Target>
    <SearchPaths>
      <OtherUnitFiles Value="units"/>
    </SearchPaths>
  </CompilerOptions>
</CONFIG>
`);
fs.writeFileSync(path.join(folder, 'broken.pas'), `program Broken;
begin
  WriteLn(Missing);
end.
`);

/** Starts PARMA IDE on some files or folders, and gives the test what it needs to act like a user. */
async function session(paths, profile, test, settings = {}) {
	const run = await launch(app, path.join(temp, profile), paths, { 'terminal.integrated.gpuAcceleration': 'off', 'terminal.integrated.tabs.enabled': false, ...settings });
	try {
		const page = await run.firstWindow();
		page.setDefaultTimeout(12000);
		await page.waitForSelector('.monaco-workbench .statusbar', { timeout: 60000 });
		const key = app.mac ? 'Meta' : 'Control';
		const shoot = async name => shots && page.screenshot({ path: path.join(shots, `${name}.png`) });
		const check = async (name, action) => {
			try {
				await action();
			} catch (error) {
				await shoot('failed');
				throw new Error(`failed: ${name}`, { cause: error });
			}
			console.log(`ok: ${name}`);
		};
		const command = async name => {
			await page.keyboard.press('F1');
			await page.keyboard.type(name);
			await page.getByRole('option', { name }).first().click();
		};
		const open = async file => {
			await page.keyboard.press(`${key}+P`);
			await page.keyboard.type(file);
			await page.getByRole('option', { name: file }).first().click();
			await page.getByRole('tab', { name: file }).first().waitFor();
		};
		const goTo = async line => {
			await page.keyboard.press('Control+G');
			await page.keyboard.type(String(line));
			await page.locator('.quick-input-widget').getByText(new RegExp(`go to line ${parseInt(line)}\\b`, 'i')).first().waitFor();
			await page.waitForTimeout(300);
			await page.keyboard.press('Enter');
			await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
		};
		const terminal = text => page.waitForFunction(text => [...document.querySelectorAll('.xterm-rows')].some(rows => rows.innerText.replaceAll('\u00a0', ' ').includes(text)), text);
		await test({ run, page, key, shoot, check, command, open, goTo, terminal });
	} finally {
		await run.close();
	}
}

/** Runs a program with a debugger that doesn't work. */
async function withoutDebugger(folder, what, script, reason) {
	// Short, because macOS allows only 104 characters for the path of the app's socket in this folder
	const name = what.split(' ')[0].replace(/\W/g, '');
	const file = path.join(temp, `${name}.sh`);
	fs.writeFileSync(file, script, { mode: 0o755 });
	await session([folder, path.join(folder, 'first.pas')], name, async ({ page, check, terminal }) => {
		await page.locator('.statusbar').getByText(/^\s*Debug\s*$/).first().waitFor();
		await check(`if the debugger ${what}, the program can run without it`, async () => {
			await page.locator('.monaco-editor .view-lines').first().click();
			await page.keyboard.press('F5');
			const dialog = page.locator('.monaco-dialog-box');
			await dialog.waitFor();
			assert.match(await dialog.innerText(), reason);
			await dialog.getByText('Run Without Debugging', { exact: true }).click();
			await terminal('first 42');
			assert.equal(await dialog.count(), 0, 'only one question is asked');
		});
	}, { 'parma.lldbDap': file });
}

try {
	await session([folder], 'project', async ({ page, key, shoot, check, command, open, goTo, terminal }) => {
		await open('zoo.lpr');
		await check('the status bar shows the compiler and the build mode', () => page.locator('.statusbar').getByText(/^\s*Debug\s*$/).first().waitFor());

		await check('a project builds and runs with one key, and reads what is typed', async () => {
			await page.keyboard.press('Control+F5');
			await terminal('Tom ate 2 meals');
			await terminal('Your name?');
			await page.keyboard.type('ada\n');
			await terminal('Hello, ADA!');
			assert.ok(fs.existsSync(path.join(folder, 'bin', 'zoo')), 'the program is where the project says');
			await shoot('run');
		});

		await check('a mistake is shown in the code', async () => {
			await open('broken.pas');
			await command('Pascal: Build');
			await page.locator('.monaco-editor .squiggly-error').first().waitFor();
			await page.locator('.markers-panel').getByText('Identifier not found "Missing"').first().waitFor();
			await shoot('error');
		});

		await check('a breakpoint stops the program, and variables look like Pascal', async () => {
			await open('animals.pas');
			await goTo(30);
			await page.keyboard.press('F9');
			await page.keyboard.press('F5');
			await page.locator('.debug-toolbar').waitFor();
			await page.locator('.debug-call-stack').getByText('Feed').first().waitFor();
			const locals = page.locator('.debug-variables .monaco-list-row', { hasText: 'Locals' });
			await locals.waitFor();
			await page.waitForTimeout(1000);
			if (await locals.getAttribute('aria-expanded') !== 'true') {
				await locals.click();
			}
			await page.locator('.debug-variables').getByText('\'fish\'').first().waitFor();
			await page.locator('.debug-variables').getByText('Self').first().waitFor();
			await shoot('debug');
		});
		await check('stepping works', async () => {
			const line = () => page.locator('.debug-call-stack .monaco-list-row', { hasText: 'Feed' }).first().innerText();
			assert.match(await line(), /30/);
			await page.keyboard.press('F10');
			await page.locator('.debug-call-stack .monaco-list-row', { hasText: /Feed[\s\S]*31/ }).first().waitFor();
		});
		await check('the program goes on, and ends', async () => {
			await command('Remove All Breakpoints');
			await page.keyboard.press('F5');
			await terminal('Your name?');
			await page.locator('.terminal-wrapper.active').click();
			await page.keyboard.type('bob\n');
			await terminal('Hello, BOB!');
			await page.locator('.debug-toolbar').waitFor({ state: 'hidden' });
		});
		await check('a debugged program restarts, and stops when asked', async () => {
			await open('animals.pas');
			await goTo(30);
			await page.keyboard.press('F9');
			await page.keyboard.press('F5');
			const stopped = page.locator('.debug-call-stack').getByText('Feed').first();
			await stopped.waitFor();
			await page.keyboard.press(`${key}+Shift+F5`);
			await stopped.waitFor({ state: 'hidden' });
			await stopped.waitFor();
			await page.keyboard.press('Shift+F5');
			await page.locator('.debug-toolbar').waitFor({ state: 'hidden' });
			await command('Remove All Breakpoints');
		});

		await check('code is completed', async () => {
			await open('zoo.lpr');
			await goTo(13);
			await page.keyboard.press(`${key}+Enter`);
			await page.keyboard.type('Cat.F');
			await page.keyboard.press('Control+Space');
			await page.locator('.suggest-widget').getByText('Feed').first().waitFor();
			await shoot('completion');
			await page.keyboard.press('Escape');
		});
		await check('code that the server does not know gives no message', async () => {
			await page.keyboard.type('; Unknown1.Te');
			await page.waitForTimeout(1500);
			assert.equal(await page.locator('.notification-toast').filter({ hasText: 'failed' }).count(), 0);
		});
		await check('go to definition opens the unit', async () => {
			await page.keyboard.press(`${key}+Z`);
			await command('File: Revert File');
			await goTo('13:8');
			await page.keyboard.press('F12');
			await page.getByRole('tab', { name: 'animals.pas', selected: true }).waitFor();
		});
	});

	const single = path.join(temp, 'single');
	fs.mkdirSync(single);
	fs.writeFileSync(path.join(single, 'hello.pas'), `program Hello;
{$mode objfpc}{$H+}
uses SysUtils, Classes;
var
  List: TStringList;
begin
  List := TStringList.Create;
  List.Add('one');
  WriteLn('here: ', FileExists('hello.pas'));
  List.Free;
end.
`);
	await session([path.join(single, 'hello.pas')], 'file', async ({ run, page, key, check, goTo, terminal }) => {
		const editor = page.locator('.monaco-editor .view-lines').first();
		await editor.getByText('Hello').first().waitFor();
		await page.locator('.statusbar').getByText(/^\s*Debug\s*$/).first().waitFor();
		await editor.click();
		await check('a file runs without a folder open, in its own folder', async () => {
			await page.keyboard.press('Control+F5');
			await terminal('here: TRUE');
		});
		await check('code is completed there too', async () => {
			await editor.click();
			await goTo(8);
			await page.keyboard.press(`${key}+Enter`);
			await page.keyboard.type('List.Ad');
			await page.keyboard.press('Control+Space');
			await page.locator('.suggest-widget').getByText('AddStrings').first().waitFor();
			await page.keyboard.press('Escape');
		});
		await check('a new file is saved, and then runs', async () => {
			const file = path.join(single, 'fresh.pas');
			await run.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
			await page.keyboard.press(`${key}+N`);
			await page.getByRole('tab', { name: /Untitled/ }).waitFor();
			await page.keyboard.insertText("begin\n  WriteLn('fresh ', 6 * 7);\nend.\n");
			await page.keyboard.press('Control+F5');
			await terminal('fresh 42');
			assert.ok(fs.existsSync(file));
		});
	});

	const older = path.join(temp, 'older');
	fs.mkdirSync(path.join(older, '.vscode'), { recursive: true });
	fs.writeFileSync(path.join(older, 'old.pas'), "program Old;\nbegin\n  WriteLn('old ', {$ifdef SETTING}'setting '{$else}'default '{$endif}, ParamStr(1));\nend.\n");
	const write = (name, value) => fs.writeFileSync(path.join(older, '.vscode', name), JSON.stringify(value));
	write('settings.json', { 'parm.compilerOptions': ['-dSETTING'] });
	write('launch.json', { version: '0.2.0', configurations: [{ type: 'parm', request: 'launch', name: 'Debug', args: ['argument'] }] });
	write('tasks.json', { version: '2.0.0', tasks: [{ type: 'parm', label: 'Old build', problemMatcher: ['$parm'], group: { kind: 'build', isDefault: true } }] });
	await session([older, path.join(older, 'old.pas')], 'older', async ({ page, key, check, terminal }) => {
		await page.locator('.statusbar').getByText(/^\s*Debug\s*$/).first().waitFor();
		await page.locator('.monaco-editor .view-lines').first().click();
		await check('a task from before PARMA got its name builds', async () => {
			await page.keyboard.press(`${key}+Shift+B`);
			for (let wait = 0; !fs.existsSync(path.join(older, 'old')); wait++) {
				assert.ok(wait < 100, 'the program is built');
				await page.waitForTimeout(100);
			}
		});
		await check('settings and a launch.json from before then still work', async () => {
			await page.keyboard.press('Control+F5');
			await terminal('old setting argument');
		});
	});

	const fresh = path.join(temp, 'fresh');
	fs.mkdirSync(fresh);
	fs.writeFileSync(path.join(fresh, 'first.pas'), "program First;\nbegin\n  WriteLn('first ', 6 * 7);\nend.\n");
	const trusting = key => session([fresh, path.join(fresh, 'first.pas')], key ? 'key' : 'button', async ({ page, check, terminal }) => {
		await page.locator('.statusbar').getByText('Restricted Mode').waitFor();
		await page.locator('.statusbar').getByText(/^\s*Debug\s*$/).first().waitFor();
		await check(`in a new folder, ${key ? 'Ctrl+F5' : 'the Run button'} asks for trust and then runs`, async () => {
			if (key) {
				await page.locator('.monaco-editor .view-lines').first().click();
				await page.keyboard.press('Control+F5');
			} else {
				await page.locator('.editor-actions').getByRole('button', { name: /^Run/ }).first().click();
			}
			await page.getByRole('button', { name: /^Trust/ }).first().click();
			await terminal('first 42');
		});
	}, { 'security.workspace.trust.enabled': true });
	if (process.platform !== 'win32') {
		const crashing = '#!/bin/sh\nread line\nkill -ILL $$\n';
		// Answers every request but 'launch'
		const failing = `#!${process.execPath}
let text = '';
process.stdin.on('data', data => {
	text += data;
	for (let end; (end = text.indexOf('}Content-Length') + 1 || (text.endsWith('}') && text.length)); text = text.slice(end)) {
		const { seq, command } = JSON.parse(text.slice(text.indexOf('{'), end));
		const answer = JSON.stringify({ seq, type: 'response', request_seq: seq, command, success: command !== 'launch', message: 'Timed out', body: {} });
		process.stdout.write('Content-Length: ' + answer.length + '\\r\\n\\r\\n' + answer);
	}
});
`;
		await withoutDebugger(fresh, 'crashes', crashing, /debugger crashed \(SIGILL\)/);
		await withoutDebugger(fresh, 'can\'t start the program', failing, /couldn't start the program: Timed out/);
	}
	await trusting(true);
	await trusting(false);
} finally {
	fs.rmSync(temp, { recursive: true, force: true });
}
