// Copyright (c) 2026 Andrew Christison. MIT licence, see LICENSE.
import './media/lisa.css';
import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

const font = `'Pascal Workshop', Menlo, Monaco, 'Courier New', monospace`;

/**
 * What the settings are with the Lisa look, for users who haven't chosen something else. The settings that nobody
 * can change are in platform/configuration/common/fixedSettings.ts (patch 0006).
 */
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerDefaultConfigurations([{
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
		'window.dialogStyle': 'custom'
	}
}]);
