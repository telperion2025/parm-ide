// Builds, runs and debugs Pascal in a built VS-Pascal, like a user would. Needs PARM, see the setting parm.path.
// Usage: node pascal.mjs <app> [screenshot folder]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, locate } from './app.mjs';

const app = locate(process.argv[2]);
const shots = process.argv[3] && path.resolve(process.argv[3]);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vs-pascal-')));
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

const run = await launch(app, temp, folder, { 'terminal.integrated.gpuAcceleration': 'off', 'editor.accessibilitySupport': 'on', 'terminal.integrated.tabs.enabled': false });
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
		await page.keyboard.press('Enter');
		await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
	};
	const terminal = text => page.waitForFunction(text => [...document.querySelectorAll('.xterm-rows')].some(rows => rows.innerText.replaceAll('\u00a0', ' ').includes(text)), text);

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
	await check('go to definition opens the unit', async () => {
		await page.keyboard.press(`${key}+Z`);
		await command('File: Revert File');
		await goTo('13:8');
		await page.keyboard.press('F12');
		await page.getByRole('tab', { name: 'animals.pas', selected: true }).waitFor();
	});
} finally {
	await run.close();
	fs.rmSync(temp, { recursive: true, force: true });
}
