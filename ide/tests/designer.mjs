// Makes a program with a window in a built PARMA IDE, like a user would: designs the form, writes the code,
// builds, runs and debugs it. Needs PARMA, see the setting parma.path, and on Linux libqt5pas-dev.
// Usage: node designer.mjs <app> [screenshot folder]
// The first build compiles Lazarus's controls, which takes minutes. To skip that, give a folder in
// PARMA_LAZARUS: the test keeps the compiled controls there.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, locate } from './app.mjs';

const app = locate(process.argv[2]);
const shots = process.argv[3] && path.resolve(process.argv[3]);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'parma-ide-')));
const folder = path.join(temp, 'Greeter');
const sign = path.join(temp, 'sign.txt');
const read = name => fs.readFileSync(path.join(folder, name), 'utf8');
const key = app.mac ? 'Meta' : 'Control';

const storage = path.join(temp, 'user', 'User', 'globalStorage', 'parma.parma');
if (process.env.PARMA_LAZARUS) {
	// Not the folder 'lazarus' in it: the extension removes that before it unpacks the controls, and then the link is gone
	fs.mkdirSync(path.dirname(storage), { recursive: true });
	fs.mkdirSync(path.resolve(process.env.PARMA_LAZARUS), { recursive: true });
	fs.symlinkSync(path.resolve(process.env.PARMA_LAZARUS), storage);
}

const run = await launch(app, temp, [], { 'terminal.integrated.gpuAcceleration': 'off', 'workbench.secondarySideBar.defaultVisibility': 'hidden' });
const page = await run.firstWindow();
page.setDefaultTimeout(15000);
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
/** Tries until it works. */
const until = async (test, time = 10000) => {
	for (const end = Date.now() + time; ;) {
		try {
			const result = await test();
			if (result) {
				return result;
			}
		} catch (error) {
			if (Date.now() > end) {
				throw error;
			}
		}
		if (Date.now() > end) {
			throw new Error(`not in time: ${test}`);
		}
		await page.waitForTimeout(100);
	}
};
const command = async name => {
	await page.keyboard.press('F1');
	await page.keyboard.type(name);
	await page.getByRole('option', { name }).first().click();
};
const tab = name => page.locator('.tab.active', { hasText: name }).waitFor();

// --- the designer, a page inside the page ---
let form;
const findDesigner = name => until(async () => {
	for (const frame of page.frames()) {
		if (await frame.locator(`.node[data-name="${name}"]`).first().isVisible().catch(() => false)) {
			form = frame;
			return true;
		}
	}
	return false;
}, 20000);
const tool = name => form.locator(`.tool[data-class="T${name}"]`);
const node = name => form.locator(`.node[data-name="${name}"]`);
const names = async () => (await form.locator('.node').evaluateAll(nodes => nodes.map(node => node.dataset.name))).join(' ');
const at = async (x, y) => {
	const box = await form.locator('#surface').boundingBox();
	return [box.x + x, box.y + y];
};
const place = async (kind, x, y, name) => {
	await tool(kind).click();
	await page.mouse.click(...await at(x, y));
	await node(name).waitFor();
};
const property = name => form.locator(`.row[data-path="${name}"]`).first();
const set = async (name, value) => {
	const input = property(name).locator('input');
	await input.fill(value);
	await input.press('Enter');
	await until(async () => await property(name).locator('input').inputValue() === value);
};
/** Saves until the files are right: a change takes a moment to get into them. */
const save = test => until(async () => {
	await page.keyboard.press(`${key}+s`);
	await page.waitForTimeout(200);
	return test();
});

try {
	await page.waitForSelector('.monaco-workbench .statusbar', { timeout: 60000 });

	await check('a new window program opens in the designer', async () => {
		await run.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, folder);
		await command('Pascal: New Window Program');
		await findDesigner('Form1');
		assert.deepEqual(fs.readdirSync(folder).sort(), ['greeter.lpi', 'greeter.lpr', 'unit1.lfm', 'unit1.pas']);
		// Room for the whole form
		await page.keyboard.press(`${key}+B`);
		await page.locator('.part.sidebar').waitFor({ state: 'hidden' });
	});

	await check('controls come from the palette by clicking, drawing and dragging', async () => {
		await place('Edit', 24, 24, 'Edit1');
		await tool('Memo').click();
		await page.mouse.move(...await at(24, 72));
		await page.mouse.down();
		await page.mouse.move(...await at(304, 232), { steps: 4 });
		await page.mouse.up();
		await node('Memo1').waitFor();
		const from = await tool('Button').boundingBox();
		await page.mouse.move(from.x + 20, from.y + 10);
		await page.mouse.down();
		await page.mouse.move(...await at(328, 24), { steps: 5 });
		await page.mouse.up();
		await node('Button1').waitFor();
		await save(() => /Memo1: TMemo;/.test(read('unit1.pas')) && /Button1: TButton;/.test(read('unit1.pas')) && /object Button1: TButton/.test(read('unit1.lfm')));
		assert.match(read('unit1.lfm'), /object Memo1: TMemo\n    Left = 24\n    Height = 160\n    Top = 72\n    Width = 280/);
		assert.match(read('unit1.pas'), /StdCtrls;/);
	});

	await check('properties change the form', async () => {
		await set('Caption', 'Greet');
		await node('Form1').click();
		await set('Caption', 'Greeter');
		await save(() => /Caption = 'Greet'/.test(read('unit1.lfm')) && /Caption = 'Greeter'/.test(read('unit1.lfm')));
	});

	await check('the form file shows as text, and as a form again', async () => {
		await form.getByText('Form as Text').click();
		const text = page.locator('.monaco-editor .view-lines').first();
		await text.getByText('Greeter').first().waitFor();
		await page.getByRole('button', { name: 'Show in Form Designer' }).first().click();
		await findDesigner('Form1');
	});

	await check('undo and redo take the code along', async () => {
		const before = read('unit1.pas'), all = await names();
		await form.locator('#canvas').focus();
		await place('Panel', 328, 120, 'Panel1');
		await page.keyboard.press(`${key}+z`);
		await until(async () => await names() === all);
		await save(() => read('unit1.pas') === before);
		await page.keyboard.press(`${key}+Shift+z`);
		await node('Panel1').waitFor();
		await page.keyboard.press(`${key}+z`);
		await until(async () => await names() === all);
	});

	await check('a control moves into a panel, and can be copied and deleted', async () => {
		const all = await names();
		await place('Panel', 24, 240, 'Panel1');
		await place('CheckBox', 328, 80, 'CheckBox1');
		await page.mouse.move(...await at(340, 90));
		await page.mouse.down();
		await page.mouse.move(...await at(60, 260), { steps: 8 });
		await page.mouse.up();
		await save(() => /object Panel1: TPanel[^]*?\n    object CheckBox1/.test(read('unit1.lfm')));
		await node('Panel1').click();
		await form.locator('#canvas').focus();
		await page.keyboard.press(`${key}+c`);
		await node('Form1').click();
		await form.locator('#canvas').focus();
		await page.keyboard.press(`${key}+v`);
		await node('CheckBox2').waitFor();
		await page.keyboard.press('Delete');
		await until(async () => !/Panel2/.test(await names()));
		await node('Panel1').click();
		await form.locator('#canvas').focus();
		await page.keyboard.press('Delete');
		await until(async () => await names() === all);
		await save(() => !/Panel|CheckBox/.test(read('unit1.lfm') + read('unit1.pas').replace(/uses[^;]*;/, '')));
	});

	await check('a double-click writes an event, with completion for the controls', async () => {
		await node('Button1').dblclick();
		await tab('unit1.pas');
		// The editor closes brackets once it has looked at the code above, and nothing on the page says when it has
		await page.waitForTimeout(500);
		await page.keyboard.type('Memo1.Lines.Add(\'Hello, \' + Edit1.Te');
		await page.locator('.suggest-widget.visible .monaco-list-row', { hasText: /^Text/ }).first().waitFor();
		await page.keyboard.press('Escape');
		await page.keyboard.type('xt');
		await save(() => /\n  Memo1\.Lines\.Add\('Hello, ' \+ Edit1\.Text\);?\)?/.test(read('unit1.pas')));
	});

	await check('another form comes into the program', async () => {
		await command('Pascal: New Form');
		await findDesigner('Form2');
		assert.match(read('greeter.lpr'), /Unit1, Unit2;[^]*CreateForm\(TForm1, Form1\);\s*Application\.CreateForm\(TForm2, Form2\);/);
		assert.match(read('greeter.lpi'), /<Filename Value="unit2\.pas"\/>/);
	});

	await check('the program is built with PARMA, and its window runs', async () => {
		await page.locator('.tab', { hasText: 'unit1.lfm' }).click();
		await findDesigner('Form1');
		await place('Timer', 400, 260, 'Timer1');
		await set('Interval', '300');
		await node('Timer1').dblclick();
		await tab('unit1.pas');
		await page.keyboard.type(`Edit1.Text := 'Ada'; Button1.Click;`);
		await page.keyboard.press('Enter');
		await page.keyboard.type(`Memo1.Lines.SaveToFile('${sign}'); Close;`);
		await page.locator('.tab', { hasText: 'unit1.lfm' }).click();
		await form.locator('#canvas').focus();
		await shoot('designer');
		await page.keyboard.press('Control+F5');
		await until(() => fs.existsSync(sign) && /Hello, Ada/.test(fs.readFileSync(sign, 'utf8')), 10 * 60000);
	});

	await check('debugging stops in the code of a form', async () => {
		await node('Button1').dblclick();
		await tab('unit1.pas');
		await page.keyboard.press('F9');
		await page.locator('.codicon-debug-breakpoint').first().waitFor();
		await page.locator('.tab', { hasText: 'unit1.lfm' }).click();
		await form.locator('#canvas').focus();
		await page.keyboard.press('F5');
		await page.locator('.codicon-debug-stackframe').first().waitFor({ timeout: 90000 });
		await page.locator('.debug-top-stack-frame-line').first().waitFor();
		await shoot('debugging');
		await page.keyboard.press('Shift+F5');
	});
} finally {
	await run.close();
	fs.rmSync(temp, { recursive: true, force: true });
}
console.log('The form designer works');
