// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
// Measures how long a built PARMA IDE takes to start, and to show what is typed, with a large Pascal file open.
// Usage: node speed.mjs <app> [folder to open]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, locate } from './app.mjs';

const app = locate(process.argv[2]);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'parma-ide-')));
const empty = path.join(temp, 'folder');
fs.mkdirSync(empty);
const file = path.join(temp, 'large.pas');
const routine = index => `procedure Step${index}(var Total: Integer; const Name: string);
var
  Index: Integer;
begin
  for Index := 0 to 10 do
    Total := Total + Index * ${index}; // count
  if Total > 1000 then
    WriteLn(Name, ' has ', Total);
end;
`;
fs.writeFileSync(file, `unit Large;\n\n{$mode objfpc}{$H+}\n\ninterface\n\nimplementation\n\n${Array.from({ length: 1000 }, (_, index) => routine(index)).join('\n')}\nend.\n`);

const start = Date.now();
const run = await launch(app, temp, [process.argv[3] ? path.resolve(process.argv[3]) : empty, file]);
try {
	const page = await run.firstWindow();
	await page.waitForSelector('.monaco-workbench .statusbar', { timeout: 60000 });
	console.log(`window ready after ${Date.now() - start} ms`);
	await page.locator('.monaco-editor .view-line span span').first().waitFor();
	console.log(`file shown after ${Date.now() - start} ms`);
	await page.locator('.monaco-editor .view-lines').first().click();

	const type = async name => {
		await page.evaluate(() => {
			globalThis.delays = [];
			globalThis.measure ??= addEventListener('keydown', () => {
				const pressed = performance.now();
				requestAnimationFrame(() => setTimeout(() => globalThis.delays.push(performance.now() - pressed)));
			}, true) ?? true;
		});
		await page.keyboard.type('  Total := Total + Index; WriteLn(Name); ', { delay: 90 });
		await page.waitForTimeout(300);
		const delays = (await page.evaluate(() => globalThis.delays)).sort((a, b) => a - b);
		console.log(`${name}: a typed letter shows after ${delays[delays.length >> 1].toFixed(0)} ms, at worst ${delays.at(-1).toFixed(0)} ms`);
	};
	await type('just started');
	await page.waitForTimeout(20000);
	await type('20 s later');
	console.log(`screen reader mode: ${await run.evaluate(({ app }) => app.accessibilitySupportEnabled)}, graphics: ${await run.evaluate(({ app }) => app.getGPUFeatureStatus().gpu_compositing)}`);
} finally {
	await run.close();
	fs.rmSync(temp, { recursive: true, force: true });
}
