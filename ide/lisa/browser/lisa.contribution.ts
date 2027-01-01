// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import './media/lisa.css';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Extensions, IConfigurationDefaults, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchThemeService } from '../../../services/themes/common/workbenchThemeService.js';

const font = `'Pascal Workshop', Menlo, Monaco, 'Courier New', monospace`;

/** What the settings are with the Lisa theme, for users who haven't chosen something else. */
const defaults: IConfigurationDefaults[] = [{
	overrides: {
		'editor.fontFamily': font,
		// The font is drawn in pixels, for this size
		'editor.fontSize': 13,
		'editor.lineHeight': 17,
		'editor.minimap.enabled': false,
		'editor.scrollbar.vertical': 'visible',
		'editor.scrollbar.horizontal': 'visible',
		'editor.scrollbar.verticalScrollbarSize': 15,
		'editor.scrollbar.horizontalScrollbarSize': 15,
		'terminal.integrated.fontFamily': font,
		'terminal.integrated.fontSize': 13,
		'window.dialogStyle': 'custom',
		'workbench.modernUIFrostedGlass': false
	}
}];

/** Changes the defaults of settings along with the theme, which can only say colours itself. */
class LisaTheme extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.lisaTheme';

	private active = false;

	constructor(@IWorkbenchThemeService private readonly themeService: IWorkbenchThemeService) {
		super();
		this.update();
		this._register(themeService.onDidColorThemeChange(() => this.update()));
		this._register(toDisposable(() => this.set(false)));
	}

	private update(): void {
		this.set(this.themeService.getColorTheme().settingsId === 'Lisa');
	}

	private set(active: boolean): void {
		if (this.active !== active) {
			this.active = active;
			const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
			registry.deltaConfiguration(active ? { addedDefaults: defaults } : { removedDefaults: defaults });
		}
	}
}

registerWorkbenchContribution2(LisaTheme.ID, LisaTheme, WorkbenchPhase.BlockStartup);
