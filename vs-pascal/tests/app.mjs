// Finds and starts a built VS-Pascal, for the tests. Playwright comes from the VS Code source next to the app.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** @param file VSCode-darwin-arm64/VS-Pascal.app or VSCode-linux-x64 */
export function locate(file) {
	const app = path.resolve(file);
	const mac = app.endsWith('.app');
	const resources = path.join(app, mac ? 'Contents/Resources/app' : 'resources/app');
	return {
		mac, resources,
		executable: mac ? path.join(app, 'Contents/MacOS/VS-Pascal') : path.join(app, 'vs-pascal'),
		source: path.join(app, mac ? '../..' : '..', 'vscode'),
		testBuild: JSON.parse(fs.readFileSync(path.join(resources, 'product.json'), 'utf8')).testBuild === true
	};
}

/** Opens a folder, or a list of a folder and files, with an empty profile in the folder temp. */
export function launch(app, temp, folder, settings = {}, env = {}) {
	const user = path.join(temp, 'user', 'User');
	fs.mkdirSync(user, { recursive: true });
	fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ 'workbench.startupEditor': 'none', 'security.workspace.trust.enabled': false, ...settings }));
	const { _electron } = createRequire(path.join(app.source, 'package.json'))('playwright-core');
	const environment = { ...process.env, ...env };
	delete environment.ELECTRON_RUN_AS_NODE;
	return _electron.launch({
		executablePath: app.executable, env: environment, timeout: 60000,
		args: [...[folder].flat(), '--user-data-dir', path.join(temp, 'user'), '--extensions-dir', path.join(temp, 'extensions'), '--shared-data-dir', path.join(temp, 'shared'), '--disable-updates', '--skip-release-notes', '--skip-welcome',
			// A test build does this by itself. Without it, macOS asks for the login keychain.
			...(app.testBuild ? [] : ['--use-inmemory-secretstorage', '--use-mock-keychain']),
			...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])]
	});
}
