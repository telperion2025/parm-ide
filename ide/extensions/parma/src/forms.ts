import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { findProgram } from './build';
import { DesignHelper, FormDesigner } from './designer';
import { readProgram } from './project';
import { requireCompiler } from './toolchain';

const formFile = (form: string, title: string) => `object ${form}: T${form}
  Left = 320
  Height = 320
  Top = 200
  Width = 480
  Caption = '${title}'
  ClientHeight = 320
  ClientWidth = 480
  Position = poScreenCenter
end
`;

const unitFile = (unit: string, form: string) => `unit ${unit};

{$mode objfpc}{$H+}

interface

uses
  Classes, SysUtils, Forms, Controls, Graphics, Dialogs;

type
  T${form} = class(TForm)
  private
  public
  end;

var
  ${form}: T${form};

implementation

{$R *.lfm}

end.
`;

const programFile = (name: string) => `program ${name};

{$mode objfpc}{$H+}

uses
  {$ifdef unix}cthreads,{$endif}
  Interfaces, // draws the controls on this computer
  Forms, Unit1;

{$R *.res}

begin
  RequireDerivedFormResource := True;
  Application.Scaled := True;
  Application.Initialize;
  Application.CreateForm(TForm1, Form1);
  Application.Run;
end.
`;

const projectUnit = (unit: string, form: string, tag = 'Unit') => `      <${tag}>
        <Filename Value="${unit.toLowerCase()}.pas"/>
        <IsPartOfProject Value="True"/>
        <ComponentName Value="${form}"/>
        <HasResources Value="True"/>
        <ResourceBaseClass Value="Form"/>
        <UnitName Value="${unit}"/>
      </${tag}>
`;

const projectFile = (name: string) => `<?xml version="1.0" encoding="UTF-8"?>
<CONFIG>
  <ProjectOptions>
    <Version Value="12"/>
    <General>
      <SessionStorage Value="InProjectDir"/>
      <Title Value="${name}"/>
      <Scaled Value="True"/>
      <ResourceType Value="res"/>
      <UseXPManifest Value="True"/>
    </General>
    <BuildModes>
      <Item Name="Default" Default="True"/>
    </BuildModes>
    <RequiredPackages>
      <Item>
        <PackageName Value="LCL"/>
      </Item>
    </RequiredPackages>
    <Units>
      <Unit>
        <Filename Value="${name.toLowerCase()}.lpr"/>
        <IsPartOfProject Value="True"/>
      </Unit>
${projectUnit('Unit1', 'Form1')}    </Units>
  </ProjectOptions>
  <CompilerOptions>
    <Version Value="11"/>
    <Target>
      <Filename Value="${name.toLowerCase()}"/>
    </Target>
    <SearchPaths>
      <IncludeFiles Value="$(ProjOutDir)"/>
      <UnitOutputDirectory Value="lib/$(TargetCPU)-$(TargetOS)"/>
    </SearchPaths>
  </CompilerOptions>
</CONFIG>
`;

/** Adds a unit with a form to the text of a project file. */
export function addToProject(xml: string, unit: string, form: string): string {
	// Before Lazarus 2.2 the units were counted
	const counted = /<Units Count="(\d+)">/.exec(xml);
	if (counted) {
		const count = Number(counted[1]);
		return xml.replace(counted[0], `<Units Count="${count + 1}">`).replace(/^[ \t]*<\/Units>/m, whole => projectUnit(unit, form, `Unit${count}`) + whole);
	}
	return xml.replace(/^[ \t]*<\/Units>/m, whole => projectUnit(unit, form) + whole);
}

const openForm = 'parma.openForm';
const showForm = (file: string) => vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(file), FormDesigner.type);

/** A new folder with a program that shows an empty window. */
async function newWindowProgram(context: vscode.ExtensionContext): Promise<void> {
	const start = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
	let number = 1;
	while (fs.existsSync(path.join(start, `Program${number}`))) {
		number++;
	}
	const chosen = await vscode.window.showSaveDialog({ title: 'New Window Program', saveLabel: 'Create', defaultUri: vscode.Uri.file(path.join(start, `Program${number}`)) });
	if (!chosen) {
		return;
	}
	const folder = chosen.fsPath;
	// The name of the folder can have spaces and so on, the name of a program can't
	const name = path.basename(folder).replace(/\W+/g, '').replace(/^(?=\d|$)/, 'Program');
	if (fs.existsSync(folder) && (!fs.statSync(folder).isDirectory() || fs.readdirSync(folder).length)) {
		throw new Error(`${folder} already exists, and there is something in it. Choose another name.`);
	}
	await fs.promises.mkdir(folder, { recursive: true });
	const unit = name.toLowerCase() === 'unit1' ? `${name}Program` : name;
	for (const [file, text] of [[`${unit.toLowerCase()}.lpi`, projectFile(unit)], [`${unit.toLowerCase()}.lpr`, programFile(unit)], ['unit1.pas', unitFile('Unit1', 'Form1')], ['unit1.lfm', formFile('Form1', path.basename(folder).replaceAll('\'', '\'\''))]]) {
		await fs.promises.writeFile(path.join(folder, file), text);
	}
	const form = path.join(folder, 'unit1.lfm');
	if (vscode.workspace.getWorkspaceFolder(vscode.Uri.file(folder))) {
		await showForm(form);
	} else {
		// The window starts again with that folder, or another one opens
		await context.globalState.update(openForm, form);
		await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: !!vscode.workspace.workspaceFolders });
	}
}

/** Another window for the program that is open. */
async function newForm(context: vscode.ExtensionContext): Promise<void> {
	const file = await findProgram();
	if (!file) {
		throw new Error('There is no program here to add a form to. Start with New Window Program.');
	}
	const program = readProgram(file, await requireCompiler());
	const folder = path.dirname(file);
	const names = new Set(fs.readdirSync(folder).map(name => name.toLowerCase()));
	const main = await vscode.workspace.openTextDocument(program.main);
	const project = /\.lpi$/i.test(file) ? await vscode.workspace.openTextDocument(file) : undefined;
	const used = (word: string) => new RegExp(`\\b${word}\\b`, 'i').test(main.getText() + (project?.getText() ?? ''));
	let number = 1;
	while (names.has(`unit${number}.pas`) || used(`Unit${number}`) || used(`Form${number}`)) {
		number++;
	}
	const unit = `Unit${number}`, form = `Form${number}`;

	const helperProgram = DesignHelper.find(context);
	if (!helperProgram) {
		throw new Error('This build of the app has no form designer.');
	}
	const helper = new DesignHelper(helperProgram);
	let code: string;
	try {
		({ code } = await helper.request<{ code: string }>('createForm', { name: form, class: `T${form}`, unit, file: program.main, code: main.getText() }));
	} finally {
		helper.dispose();
	}
	const edit = new vscode.WorkspaceEdit();
	const replace = (document: vscode.TextDocument, text: string) => edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
	replace(main, code);
	if (project) {
		replace(project, addToProject(project.getText(), unit, form));
	}
	await fs.promises.writeFile(path.join(folder, `${unit.toLowerCase()}.pas`), unitFile(unit, form));
	await fs.promises.writeFile(path.join(folder, `${unit.toLowerCase()}.lfm`), formFile(form, form));
	await vscode.workspace.applyEdit(edit);
	await main.save();
	await project?.save();
	await showForm(path.join(folder, `${unit.toLowerCase()}.lfm`));
}

export function registerForms(context: vscode.ExtensionContext): vscode.Disposable {
	const command = (name: string, action: (context: vscode.ExtensionContext) => Promise<void>) => vscode.commands.registerCommand(name, () => action(context).catch(error => vscode.window.showErrorMessage(error.message)));
	const form = context.globalState.get<string>(openForm);
	if (form && vscode.workspace.getWorkspaceFolder(vscode.Uri.file(form))) {
		void context.globalState.update(openForm, undefined);
		void showForm(form);
	}
	return vscode.Disposable.from(
		vscode.window.registerCustomEditorProvider(FormDesigner.type, new FormDesigner(context), { webviewOptions: { retainContextWhenHidden: true } }),
		// In place of the text
		vscode.commands.registerCommand('parma.showForm', () => vscode.commands.executeCommand('workbench.action.toggleEditorType')),
		command('parma.newWindowProgram', newWindowProgram),
		command('parma.newForm', newForm));
}
