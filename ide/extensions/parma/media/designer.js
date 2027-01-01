// The form designer's screen. What a form looks like, and every change to it, comes from
// the helper program, through src/designer.ts.
// @ts-check
(() => {
	'use strict';

	const host = acquireVsCodeApi();
	const mac = navigator.platform.startsWith('Mac');
	const GRID = 8;

	// --- asking the helper program ---

	const waiting = new Map();
	let last = 0;
	const ask = (method, parameters = {}) => new Promise((resolve, reject) => {
		waiting.set(++last, { resolve, reject });
		host.postMessage({ id: last, method, parameters });
	});
	window.addEventListener('message', ({ data }) => {
		if (data.id) {
			const waiter = waiting.get(data.id);
			waiting.delete(data.id);
			if (data.error !== undefined) {
				waiter?.reject(new Error(data.error));
			} else {
				waiter?.resolve(data.result);
			}
		} else if (data.state) {
			take(data.state);
		} else if (data.problem) {
			fail(data.problem);
		}
	});

	// --- building the page ---

	/** @returns {any} */
	function make(tag, properties = {}, ...children) {
		const { style, ...rest } = properties;
		const element = Object.assign(document.createElement(tag), rest);
		Object.assign(element.style, style);
		element.append(...children);
		return element;
	}
	const at = (x, y, w, h) => ({ left: x + 'px', top: y + 'px', ...w !== undefined && { width: w + 'px', height: h + 'px' } });

	const palette = make('div', { id: 'palette' });
	const tools = make('div', { className: 'scroll' });
	const toolFilter = make('input', { placeholder: 'Find a control', type: 'search', oninput: showPalette });
	palette.append(make('div', { className: 'filter' }, toolFilter), tools);
	const bar = make('div', { id: 'bar' });
	const canvas = make('div', { id: 'canvas', tabIndex: 0 });
	const message = make('div', { id: 'message', hidden: true });
	message.setAttribute('role', 'status');
	const ownMenu = JSON.stringify({ preventDefaultContextMenuItems: true });
	const tree = make('div', { id: 'tree' });
	for (const element of [canvas, tree]) {
		element.dataset.vscodeContext = ownMenu;
	}
	const tabs = make('div', { id: 'tabs' });
	const rows = make('div', { className: 'scroll' });
	const rowFilter = make('input', { placeholder: 'Find', type: 'search', oninput: showRows });
	const side = make('div', { id: 'side' }, tree, tabs, make('div', { className: 'filter' }, rowFilter), rows);
	document.body.append(palette, bar, canvas, message, side);

	// --- what is known of the form ---

	/** The components in the order of the form file, the form first */
	let items = [];
	let byName = new Map();
	let image = '', scale = 1;
	/** The names of the selected components. The last one is the one that others are aligned to. */
	let selection = [];
	let kinds = [];
	let icons = new Map();
	/** The class that the next click on the form adds */
	let tool;
	let tab = 'properties';
	let properties = [];
	const opened = new Set();

	const root = () => items[0];
	const isRoot = name => name === root()?.name;
	const inner = item => isRoot(item.name) ? { x: 0, y: 0 } : { x: item.cx ?? item.x, y: item.cy ?? item.y };
	const isControl = item => !item.hidden;
	const childrenOf = name => items.filter(item => item.parent === name);
	const chosen = () => selection.map(name => byName.get(name)).filter(Boolean);
	const within = (name, outer) => {
		for (let item = byName.get(name); item; item = byName.get(item.parent)) {
			if (item.name === outer) {
				return true;
			}
		}
		return false;
	};
	/** Without those that are inside another one of them */
	const outermost = names => names.filter(name => !names.some(other => other !== name && within(name, other)));

	function take(state) {
		if (!state?.tree) {
			return;
		}
		items = state.tree;
		// A module has no picture
		if (root().w === undefined) {
			root().w = Math.max(480, ...items.map(item => (item.x ?? 0) + 100));
			root().h = Math.max(300, ...items.map(item => (item.y ?? 0) + 80));
			root().module = true;
		}
		byName = new Map(items.map(item => [item.name, item]));
		image = state.image ?? '';
		scale = state.scale ?? 1;
		if (state.select) {
			selection = state.select;
		}
		selection = selection.filter(name => byName.has(name));
		if (!selection.length) {
			selection = [root().name];
		}
		say(state.warnings?.length ? state.warnings.join('\n') : '');
		showAll();
	}

	/** Changes go one after the other, each from what the last one left. */
	let busy = Promise.resolve();
	function act(action) {
		const turn = busy.then(action).catch(error => {
			say(error.message, true);
			// Show again what there really is
			return showAll();
		});
		busy = turn;
		return turn;
	}
	const change = (method, parameters) => act(async () => take(await ask(method, typeof parameters === 'function' ? parameters() : parameters)));

	function say(text, error) {
		message.hidden = !text;
		message.className = error ? 'error' : '';
		message.replaceChildren(make('div', { textContent: text }), make('button', { textContent: '✕', title: 'Close', onclick: () => message.hidden = true }));
	}

	function fail(text) {
		items = [];
		byName = new Map();
		selection = [];
		properties = [];
		say('');
		showAll();
		canvas.replaceChildren(make('div', { className: 'problem' },
			make('p', { textContent: 'This form can\'t be shown.' }), make('p', { textContent: text }),
			make('button', { className: 'main', textContent: 'Open as Text', onclick: () => ask('showText') }), ' ',
			make('button', { className: 'plain', textContent: 'Try Again', onclick: open })));
	}

	// --- the palette ---

	const short = name => name.replace(/^T(?=[A-Z])/, '');
	const icon = name => make('img', { src: icons.get(name) ?? icons.get('TPanel') ?? '', alt: '', draggable: false });

	function showPalette() {
		const words = toolFilter.value.trim().toLowerCase();
		const found = kinds.filter(kind => kind.class.toLowerCase().includes(words));
		const pages = [...new Set(found.map(kind => kind.page))];
		const scroll = tools.scrollTop;
		tools.replaceChildren(...pages.flatMap(page => [
			make('div', { className: 'group', textContent: page }),
			...found.filter(kind => kind.page === page).map(kind => {
				const element = make('div', { className: 'tool' + (tool === kind.class ? ' on' : ''), title: `${kind.class}: click here and then on the form, or drag it there` }, icon(kind.class), short(kind.class));
				element.dataset.class = kind.class;
				element.onpointerdown = event => pick(event, element, kind);
				element.ondblclick = () => {
					arm(undefined);
					addTo(kind.class);
				};
				return element;
			})
		]));
		tools.scrollTop = scroll;
	}

	function arm(name) {
		tool = name;
		for (const element of tools.querySelectorAll('.tool')) {
			element.classList.toggle('on', element.dataset.class === name);
		}
		document.getElementById('surface')?.classList.toggle('place', !!name);
	}

	/** A click takes the control, for the next click on the form. It can be dragged there as well. */
	function pick(event, element, kind) {
		if (event.button !== 0) {
			return;
		}
		event.preventDefault();
		const was = tool === kind.class;
		const from = { x: event.clientX, y: event.clientY };
		let ghost;
		drag(event, element, {
			move: event => {
				if (!ghost && Math.hypot(event.clientX - from.x, event.clientY - from.y) > 4) {
					ghost = make('div', { className: 'ghost' }, icon(kind.class));
					document.body.append(ghost);
				}
				if (ghost) {
					Object.assign(ghost.style, at(event.clientX + 6, event.clientY + 6));
					const place = overSurface(event);
					mark(place && !kind.hidden ? holderAt(place.x, place.y, []) : undefined);
				}
			},
			end: (event, done) => {
				ghost?.remove();
				mark(undefined);
				const place = overSurface(event);
				if (!ghost) {
					arm(was ? undefined : kind.class);
				} else if (done && place) {
					add(kind.class, snapped(place.x), snapped(place.y));
				}
			}
		});
	}

	function overSurface(event) {
		const surface = document.getElementById('surface');
		if (!surface) {
			return undefined;
		}
		const box = surface.getBoundingClientRect(), outer = canvas.getBoundingClientRect();
		const x = event.clientX - box.left, y = event.clientY - box.top;
		return x >= 0 && y >= 0 && x < box.width && y < box.height && event.clientX >= outer.left && event.clientX < outer.right && event.clientY >= outer.top && event.clientY < outer.bottom ? { x, y } : undefined;
	}

	const kindOf = name => kinds.find(kind => kind.class === name);

	function add(name, x, y, w = 0, h = 0) {
		arm(undefined);
		const parent = kindOf(name)?.hidden ? root() : holderAt(x, y, []);
		const from = inner(parent);
		change('add', { class: name, parent: parent.name, x: Math.round(x - from.x), y: Math.round(y - from.y), w, h });
		canvas.focus();
	}

	/** Adds a control without a place: in the selected one if that can hold it. */
	function addTo(name) {
		let parent = chosen().at(-1) ?? root();
		while (parent && !holds(parent)) {
			parent = byName.get(parent.parent);
		}
		parent ??= root();
		parent = pageOf(parent) ?? parent;
		const taken = childrenOf(parent.name);
		const from = inner(parent);
		let x = GRID * 2, y = GRID * 2;
		// The first free place on the diagonal
		while (taken.some(item => Math.abs(item.x - from.x - x) < GRID && Math.abs(item.y - from.y - y) < GRID)) {
			x += GRID * 2;
			y += GRID * 2;
		}
		change('add', { class: name, parent: parent.name, x, y });
	}

	// --- where things are ---

	const holds = item => item.container || item.tabs;
	const pageOf = item => item.tabs ? childrenOf(item.name).find(child => child.shown && child.container) : undefined;
	const snapped = value => Math.round(value / GRID) * GRID;

	/** The control at a place. Controls with a window of their own are in front of those without. */
	function itemAt(x, y, without = [], accept = () => true) {
		const look = parent => {
			const inside = childrenOf(parent.name).filter(item => isControl(item) && item.shown && !without.includes(item.name) && x >= item.x && y >= item.y && x < item.x + item.w && y < item.y + item.h);
			for (const item of [...inside.filter(item => item.cx === undefined), ...inside.filter(item => item.cx !== undefined)].reverse()) {
				const found = look(item);
				if (found) {
					return found;
				}
			}
			return accept(parent) ? parent : undefined;
		};
		return look(root());
	}
	const holderAt = (x, y, without) => itemAt(x, y, without, item => item.container && !item.tabs) ?? root();

	// --- the form ---

	const handles = [['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5], ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5]];

	function showForm() {
		if (!items.length) {
			return;
		}
		const form = root();
		const scroll = [canvas.scrollLeft, canvas.scrollTop];
		const surface = make('div', { id: 'surface', className: (form.module ? 'grid' : '') + (tool ? ' place' : ''), style: { width: form.w + 'px', height: form.h + 'px' } });
		if (image) {
			surface.append(make('img', { className: 'form', alt: '', draggable: false, src: 'data:image/png;base64,' + image }));
		}
		for (const item of items.filter(item => item.hidden && item.x !== undefined)) {
			const part = make('div', { className: 'part' + (selection.includes(item.name) ? ' on' : ''), title: `${item.name}: ${item.class}`, style: at(...partPlace(item)) }, icon(item.class), make('span', { textContent: item.name }));
			part.dataset.name = item.name;
			surface.append(part);
		}
		surface.onpointerdown = press;
		surface.ondblclick = event => {
			const name = targetOf(event)?.name;
			if (name && !tool) {
				writeCode(name);
			}
		};
		const title = make('div', { id: 'title', className: selection.includes(form.name) ? 'on' : '', textContent: form.caption ?? form.name, title: form.name, onpointerdown: () => select([form.name]) });
		const menu = items.find(item => item.class === 'TMainMenu');
		const entries = menu ? childrenOf(menu.name) : [];
		canvas.replaceChildren(make('div', { id: 'window' }, title,
			...entries.length ? [make('div', { id: 'menu' }, ...entries.map(item => make('div', { textContent: (item.caption || item.name).replace(/&(.)/g, '$1'), className: selection.includes(item.name) ? 'on' : '', onpointerdown: event => pressed(event, item.name), ondblclick: () => writeCode(item.name) })))] : [],
			surface));
		[canvas.scrollLeft, canvas.scrollTop] = scroll;
		showSelection();
	}
	const partPlace = item => [Math.min(Math.max(item.x, 0), root().w - 28), Math.min(Math.max(item.y, 0), root().h - 28)];

	/** The frames around what is selected. Places can be given for while something is being moved. */
	function showSelection(places = new Map()) {
		const surface = document.getElementById('surface');
		if (!surface) {
			return;
		}
		surface.querySelectorAll('.box, .handle').forEach(element => element.remove());
		const controls = chosen().filter(item => isControl(item) && (item.shown || isRoot(item.name)) && item.w !== undefined);
		for (const item of controls) {
			const { x, y, w, h } = places.get(item.name) ?? item;
			if (!isRoot(item.name)) {
				surface.append(make('div', { className: 'box' + (item.name === selection.at(-1) ? '' : ' more'), style: at(x - 1, y - 1, w + 2, h + 2) }));
			}
			if (controls.length > 1 || item.fixed || item.module) {
				continue;
			}
			for (const [side, left, top] of handles) {
				if (isRoot(item.name) && /[nw]/.test(side)) {
					continue;
				}
				const handle = make('div', { className: 'handle', style: { ...at(x + left * w - 3.5, y + top * h - 3.5), cursor: side + '-resize' } });
				handle.dataset.side = side;
				surface.append(handle);
			}
		}
		for (const part of surface.querySelectorAll('.part')) {
			const place = places.get(part.dataset.name);
			if (place) {
				Object.assign(part.style, at(place.x, place.y));
			}
		}
	}

	function mark(item) {
		const surface = document.getElementById('surface');
		surface?.querySelectorAll('.into').forEach(element => element.remove());
		if (surface && item) {
			surface.append(make('div', { className: 'into', style: at(item.x, item.y, item.w, item.h) }));
		}
	}

	function targetOf(event) {
		const name = event.target.dataset?.name;
		const place = overSurface(event);
		return name ? byName.get(name) : place && itemAt(place.x, place.y);
	}

	/** Follows the pointer until the button goes up, or Esc. */
	function drag(event, element, { move, end }) {
		element.setPointerCapture(event.pointerId);
		const finish = done => event => {
			element.removeEventListener('pointermove', move);
			element.removeEventListener('pointerup', up);
			element.removeEventListener('pointercancel', cancel);
			window.removeEventListener('keydown', key, true);
			end(event, done);
		};
		const up = finish(true), cancel = finish(false);
		const key = event => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				cancel(event);
			}
		};
		element.addEventListener('pointermove', move);
		element.addEventListener('pointerup', up);
		element.addEventListener('pointercancel', cancel);
		window.addEventListener('keydown', key, true);
	}

	function pressed(event, name) {
		if (event.shiftKey || event.ctrlKey || event.metaKey) {
			const rest = selection.filter(other => other !== name && !isRoot(other));
			select(selection.includes(name) && rest.length ? rest : [...rest, name]);
		} else if (!selection.includes(name)) {
			select([name]);
		} else if (selection.at(-1) !== name) {
			select([...selection.filter(other => other !== name), name]);
		}
	}

	function press(event) {
		if (event.button !== 0) {
			return;
		}
		event.preventDefault();
		closePopup();
		canvas.focus();
		const surface = event.currentTarget;
		const start = overSurface(event);
		if (event.target.dataset.side) {
			return resize(event, surface, event.target.dataset.side);
		}
		if (!start) {
			return;
		}
		if (tool) {
			return marquee(event, surface, start, area => area
				? add(tool, snapped(area.x), snapped(area.y), Math.max(GRID, snapped(area.w)), Math.max(GRID, snapped(area.h)))
				: add(tool, snapped(start.x), snapped(start.y)));
		}
		const target = targetOf(event);
		if (isRoot(target.name)) {
			const before = event.shiftKey || event.ctrlKey || event.metaKey ? selection.filter(name => !isRoot(name)) : [];
			return marquee(event, surface, start, area => {
				const touched = area ? childrenOf(target.name).filter(item => item.x !== undefined && item.shown !== false && item.x < area.x + area.w && item.y < area.y + area.h && item.x + (item.w ?? 28) > area.x && item.y + (item.h ?? 28) > area.y).map(item => item.name) : [];
				const all = [...new Set([...before, ...touched])];
				select(all.length ? all : [target.name]);
			});
		}
		pressed(event, target.name);
		// A click on a tab shows its page
		const click = () => {
			if (!event.shiftKey && !event.ctrlKey && !event.metaKey && selection.length > 1) {
				select([target.name]);
			}
			if (target.tabs) {
				change('page', { names: [target.name], x: Math.round(start.x - inner(target).x), y: Math.round(start.y - inner(target).y) });
			}
		};
		moveSelection(event, surface, start, click);
	}

	/** Draws a rectangle. Gives nothing if it was only a click. */
	function marquee(event, surface, start, then) {
		const box = make('div', { className: 'marquee' });
		let area;
		drag(event, surface, {
			move: event => {
				const edge = surface.getBoundingClientRect();
				const x = Math.min(Math.max(event.clientX - edge.left, 0), edge.width), y = Math.min(Math.max(event.clientY - edge.top, 0), edge.height);
				if (area || Math.hypot(x - start.x, y - start.y) > 4) {
					area = { x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) };
					Object.assign(box.style, at(area.x, area.y, area.w, area.h));
					surface.append(box);
				}
			},
			end: (_, done) => {
				box.remove();
				if (done) {
					then(area);
				}
			}
		});
	}

	// --- moving and resizing ---

	/** Lines up with the edges of a neighbour if one is near, and otherwise with the grid. */
	function lineUp(edges, lines, origin, free) {
		if (free) {
			return { by: 0 };
		}
		let best;
		for (const edge of edges) {
			for (const line of lines) {
				if (Math.abs(line - edge) <= 4 && (!best || Math.abs(line - edge) < Math.abs(best.by))) {
					best = { by: line - edge, line };
				}
			}
		}
		return best ?? { by: origin + snapped(edges[0] - origin) - edges[0] };
	}
	const neighbours = names => {
		const parent = byName.get(names[0])?.parent;
		return childrenOf(parent).filter(item => isControl(item) && item.shown && !names.includes(item.name));
	};
	const linesOf = (names, along) => neighbours(names).flatMap(item => along === 'x' ? [item.x, item.x + item.w] : [item.y, item.y + item.h]);

	function guides(surface, x, y, text, place) {
		surface.querySelectorAll('.guide, .size').forEach(element => element.remove());
		if (x !== undefined) {
			surface.append(make('div', { className: 'guide', style: at(x, 0, 1, root().h) }));
		}
		if (y !== undefined) {
			surface.append(make('div', { className: 'guide', style: at(0, y, root().w, 1) }));
		}
		if (text) {
			surface.append(make('div', { className: 'size', textContent: text, style: at(place.x, place.y) }));
		}
	}

	function moveSelection(event, surface, start, click) {
		const names = outermost(selection.filter(name => !isRoot(name) && byName.get(name).x !== undefined && !byName.get(name).fixed));
		if (!names.length) {
			click();
			return;
		}
		const moving = names.map(name => byName.get(name));
		const lead = byName.get(names.includes(selection.at(-1)) ? selection.at(-1) : names[0]);
		const loose = moving.every(isControl) && moving.every(item => item.parent === moving[0].parent);
		const xs = linesOf(names, 'x'), ys = linesOf(names, 'y');
		let places, into;
		drag(event, surface, {
			move: event => {
				const edge = surface.getBoundingClientRect();
				const px = event.clientX - edge.left, py = event.clientY - edge.top;
				if (!places && Math.hypot(px - start.x, py - start.y) <= 3) {
					return;
				}
				let dx = px - start.x, dy = py - start.y;
				const from = inner(byName.get(lead.parent) ?? root());
				const w = lead.w ?? 28, h = lead.h ?? 28;
				const x = lineUp([lead.x + dx, lead.x + dx + w], xs, from.x, event.altKey), y = lineUp([lead.y + dy, lead.y + dy + h], ys, from.y, event.altKey);
				dx = Math.round(dx + x.by);
				dy = Math.round(dy + y.by);
				places = new Map(moving.map(item => [item.name, { x: item.x + dx, y: item.y + dy, w: item.w, h: item.h }]));
				showSelection(places);
				const over = loose && px >= 0 && py >= 0 && px < edge.width && py < edge.height ? holderAt(px, py, names) : undefined;
				into = over && over.name !== lead.parent ? over : undefined;
				mark(into);
				guides(surface, x.line, y.line, `${lead.x + dx - from.x}, ${lead.y + dy - from.y}`, { x: lead.x + dx, y: lead.y + dy + h + 4 });
			},
			end: (_, done) => {
				guides(surface);
				mark(undefined);
				if (done && places) {
					change('bounds', {
						items: moving.map(item => {
							const from = isControl(item) ? inner(into ?? byName.get(item.parent)) : { x: 0, y: 0 };
							const place = places.get(item.name);
							return { name: item.name, x: place.x - from.x, y: place.y - from.y, ...into && { parent: into.name } };
						})
					});
				} else if (places) {
					showForm();
				} else if (done) {
					click();
				}
			}
		});
	}

	function resize(event, surface, side) {
		const item = chosen().find(item => isControl(item) && item.w !== undefined);
		const from = isRoot(item.name) ? { x: 0, y: 0 } : inner(byName.get(item.parent));
		const start = { x: event.clientX, y: event.clientY };
		const xs = isRoot(item.name) ? [] : linesOf([item.name], 'x'), ys = isRoot(item.name) ? [] : linesOf([item.name], 'y');
		let place;
		drag(event, surface, {
			move: event => {
				let left = item.x, top = item.y, right = item.x + item.w, bottom = item.y + item.h;
				const dx = event.clientX - start.x, dy = event.clientY - start.y;
				let x, y;
				if (side.includes('w')) {
					x = lineUp([left + dx], xs, from.x, event.altKey);
					left = Math.min(Math.round(left + dx + x.by), right - 1);
				} else if (side.includes('e')) {
					x = lineUp([right + dx], xs, from.x, event.altKey);
					right = Math.max(Math.round(right + dx + x.by), left + 1);
				}
				if (side.includes('n')) {
					y = lineUp([top + dy], ys, from.y, event.altKey);
					top = Math.min(Math.round(top + dy + y.by), bottom - 1);
				} else if (side.includes('s')) {
					y = lineUp([bottom + dy], ys, from.y, event.altKey);
					bottom = Math.max(Math.round(bottom + dy + y.by), top + 1);
				}
				place = { x: left, y: top, w: right - left, h: bottom - top };
				if (isRoot(item.name)) {
					surface.style.width = place.w + 'px';
					surface.style.height = place.h + 'px';
				}
				showSelection(new Map([[item.name, place]]));
				guides(surface, x?.line, y?.line, `${place.w} × ${place.h}`, { x: left, y: bottom + 6 });
			},
			end: (_, done) => {
				guides(surface);
				if (done && place) {
					change('bounds', { items: [{ name: item.name, x: place.x - from.x, y: place.y - from.y, w: place.w, h: place.h }] });
				} else if (place) {
					showForm();
				}
			}
		});
	}

	/** The selected controls that can be moved or made another size */
	const movable = () => outermost(selection.filter(name => !isRoot(name))).map(name => byName.get(name)).filter(item => item && item.x !== undefined && !item.fixed);

	function nudge(dx, dy, size) {
		change('bounds', () => ({
			items: (size && isRoot(selection[0]) && !root().module ? [root()] : movable()).map(item => {
				const from = isControl(item) && !isRoot(item.name) ? inner(byName.get(item.parent)) : { x: 0, y: 0 };
				return size ? { name: item.name, x: item.x - from.x, y: item.y - from.y, ...item.w !== undefined && { w: Math.max(1, item.w + dx), h: Math.max(1, item.h + dy) } }
					: { name: item.name, x: item.x - from.x + dx, y: item.y - from.y + dy };
			})
		}));
	}

	function align(how) {
		change('bounds', () => {
			const all = movable().filter(isControl);
			const lead = all.at(-1);
			const place = new Map(all.map(item => [item, { x: item.x, y: item.y, w: item.w, h: item.h }]));
			const spread = (from, size) => {
				const row = [...all].sort((a, b) => a[from] - b[from]);
				const end = row.at(-1);
				const room = (end[from] - row[0][from] - row.slice(0, -1).reduce((sum, item) => sum + item[size], 0)) / (row.length - 1);
				let next = row[0][from];
				for (const item of row) {
					place.get(item)[from] = Math.round(next);
					next += item[size] + room;
				}
			};
			for (const to of place.values()) {
				switch (how) {
					case 'left': to.x = lead.x; break;
					case 'center': to.x = Math.round(lead.x + (lead.w - to.w) / 2); break;
					case 'right': to.x = lead.x + lead.w - to.w; break;
					case 'top': to.y = lead.y; break;
					case 'middle': to.y = Math.round(lead.y + (lead.h - to.h) / 2); break;
					case 'bottom': to.y = lead.y + lead.h - to.h; break;
					case 'width': to.w = lead.w; break;
					case 'height': to.h = lead.h; break;
				}
			}
			if (how === 'across') {
				spread('x', 'w');
			} else if (how === 'down') {
				spread('y', 'h');
			}
			return { items: [...place].map(([item, to]) => ({ name: item.name, x: to.x - inner(byName.get(item.parent)).x, y: to.y - inner(byName.get(item.parent)).y, w: to.w, h: to.h })) };
		});
	}

	// --- commands ---

	function select(names) {
		selection = names;
		showSelectionEverywhere();
	}
	const removable = () => outermost(selection.filter(name => !isRoot(name)));

	const remove = () => removable().length && change('delete', () => ({ names: removable() }));
	const copy = () => removable().length && act(() => ask('copy', { names: removable() }));
	async function cut() {
		if (removable().length) {
			await copy();
			remove();
		}
	}
	/** Where pasted controls go: into the selected panel, or else beside the selected control */
	function pasteInto() {
		const item = chosen().at(-1) ?? root();
		return (pageOf(item) ?? (holds(item) ? item : byName.get(item.parent)) ?? root()).name;
	}
	const paste = text => change('paste', () => ({ parent: pasteInto(), offset: GRID * 2, text }));
	const duplicate = () => removable().length && change('duplicate', () => ({ names: removable(), parent: byName.get(removable()[0]).parent }));
	const writeCode = name => change('event', { names: [name] });
	const all = () => {
		const parent = chosen().at(-1)?.parent || root().name;
		const names = childrenOf(parent).filter(item => item.shown !== false).map(item => item.name);
		if (names.length) {
			select(names);
		}
	};

	const key = text => mac ? '⌘' + text : 'Ctrl+' + text;

	function openMenu(event) {
		event.preventDefault();
		if (!items.length) {
			return;
		}
		const name = event.target.closest?.('[data-name]')?.dataset.name ?? (document.getElementById('surface')?.contains(event.target) ? targetOf(event)?.name : undefined);
		if (name && !selection.includes(name)) {
			select([name]);
		}
		const some = removable().length > 0, several = movable().filter(isControl).length > 1;
		const item = chosen().at(-1);
		popup(event.clientX, event.clientY, [
			{ text: 'Write Code for It', key: 'Enter', run: () => writeCode(item.name), off: selection.length !== 1 },
			...item?.add ? [{ text: `Add ${short(item.add)}`, run: () => change('add', { class: item.add, parent: item.name }) }] : [],
			undefined,
			{ text: 'Cut', key: key('X'), run: cut, off: !some },
			{ text: 'Copy', key: key('C'), run: copy, off: !some },
			{ text: 'Paste', key: key('V'), run: () => paste() },
			{ text: 'Duplicate', key: key('D'), run: duplicate, off: !some },
			{ text: 'Delete', key: mac ? '⌫' : 'Del', run: remove, off: !some },
			undefined,
			{ text: 'Bring to Front', run: () => change('order', { names: removable(), front: true }), off: !some },
			{ text: 'Send to Back', run: () => change('order', { names: removable(), front: false }), off: !some },
			...several ? [undefined, ...aligns.map(([how, text]) => ({ text, run: () => align(how) }))] : [],
			undefined,
			{ text: 'Select the One Around It', key: 'Esc', run: selectOuter, off: !item || isRoot(item.name) },
			{ text: 'Show the Code', key: 'F12', run: showCode }
		]);
	}
	const selectOuter = () => {
		const item = chosen().at(-1);
		if (item?.parent) {
			select([item.parent]);
		}
	};
	const showCode = () => act(() => ask('showCode'));

	const aligns = [
		['left', 'Align Left Sides', 'M2 1v14M5 4h9v3H5zM5 9h5v3H5z'],
		['center', 'Align Centres', 'M8 1v14M2 4h12v3H2zM5 9h6v3H5z'],
		['right', 'Align Right Sides', 'M14 1v14M2 4h9v3H2zM6 9h5v3H6z'],
		['top', 'Align Tops', 'M1 2h14M4 5h3v9H4zM9 5h3v5H9z'],
		['middle', 'Align Middles', 'M1 8h14M4 2h3v12H4zM9 5h3v6H9z'],
		['bottom', 'Align Bottoms', 'M1 14h14M4 2h3v9H4zM9 6h3v5H9z'],
		['width', 'Same Width', 'M2 3v10M14 3v10M4 8h8M6 6L4 8l2 2M10 6l2 2-2 2'],
		['height', 'Same Height', 'M3 2h10M3 14h10M8 4v8M6 6l2-2 2 2M6 10l2 2 2-2'],
		['across', 'Space Evenly Across', 'M1 5h3v6H1zM6.5 5h3v6h-3zM12 5h3v6h-3z'],
		['down', 'Space Evenly Down', 'M5 1h6v3H5zM5 6.5h6v3H5zM5 12h6v3H5z']
	];

	function showBar() {
		const several = movable().filter(isControl).length;
		bar.replaceChildren(
			...several > 1 ? aligns.filter(([how]) => several > 2 || !['across', 'down'].includes(how)).map(([how, text, drawing]) => {
				const button = make('button', { title: text, onclick: () => align(how) });
				button.setAttribute('aria-label', text);
				button.innerHTML = `<svg viewBox="0 0 16 16"><path d="${drawing}"/></svg>`;
				return button;
			}) : [],
			make('div', { className: 'space' }),
			make('button', { textContent: 'Show Code', title: 'Go to the Pascal code of this form (F12)', onclick: showCode, disabled: !items.length }),
			make('button', { textContent: 'Form as Text', title: 'Open the form file as text', onclick: () => ask('showText') }));
	}

	// --- the list of components ---

	function showTree() {
		const scroll = tree.scrollTop;
		const depth = item => item.parent ? depth(byName.get(item.parent)) + 1 : 0;
		tree.replaceChildren(...items.map(item => {
			const element = make('div', { className: 'node' + (selection.includes(item.name) ? ' on' : ''), title: `${item.name}: ${item.class}`, style: { paddingLeft: 8 + depth(item) * 14 + 'px' } },
				icon(isRoot(item.name) ? 'TForm' : item.class), make('span', { textContent: item.name }), make('span', { className: 'dim', textContent: item.caption && !isRoot(item.name) ? `“${item.caption}”` : short(item.class) }));
			element.dataset.name = item.name;
			const button = (text, title, run) => element.append(make('button', { textContent: text, title, onpointerdown: event => event.stopPropagation(), ondblclick: event => event.stopPropagation(), onclick: run }));
			if (byName.get(item.parent)?.add === item.class) {
				button('↑', 'Move up', () => change('move', { names: [item.name], step: -1 }));
				button('↓', 'Move down', () => change('move', { names: [item.name], step: 1 }));
			}
			if (item.add) {
				button('+', `Add ${short(item.add)}`, () => change('add', { class: item.add, parent: item.name }));
			}
			element.onpointerdown = event => {
				if (event.button === 0) {
					if (event.shiftKey || event.ctrlKey || event.metaKey) {
						pressed(event, item.name);
					} else {
						select([item.name]);
					}
					if (!item.shown && isControl(item) && !isRoot(item.name)) {
						// On a page that isn't in front
						for (let page = item; page; page = byName.get(page.parent)) {
							if (byName.get(page.parent)?.tabs) {
								change('page', { names: [page.name] });
							}
						}
					}
				}
			};
			element.ondblclick = () => writeCode(item.name);
			return element;
		}));
		tree.scrollTop = scroll;
	}

	// --- properties and events ---

	const common = ['Name', 'Caption', 'Text', 'Left', 'Top', 'Width', 'Height', 'Align', 'Anchors', 'Color', 'Font', 'Enabled', 'Visible', 'Checked', 'Items', 'Lines', 'Columns', 'Picture', 'Value', 'Interval', 'Position', 'ReadOnly', 'Hint'];

	let wanted = 0;
	async function refresh() {
		const mine = ++wanted;
		const names = selection;
		const answer = names.length ? await ask('props', { names }) : { items: [] };
		if (mine === wanted) {
			properties = answer.items;
			showRows();
		}
	}

	function showTabs() {
		const one = chosen().length === 1 ? chosen()[0] : undefined;
		tabs.replaceChildren(
			...[['properties', 'Properties'], ['events', 'Events']].map(([id, text]) => make('button', { textContent: text, className: tab === id ? 'on' : '', onclick: () => { tab = id; showTabs(); showRows(); } })),
			make('div', { id: 'who', textContent: one ? one.name : selection.length ? `${selection.length} controls` : '', title: one ? `${one.name}: ${one.class}` : '' }));
	}

	function showRows() {
		const scroll = rows.scrollTop;
		const active = document.activeElement?.closest?.('.row');
		const focused = active?.dataset.path;
		const words = rowFilter.value.trim().toLowerCase();
		const mine = properties.filter(item => (item.kind === 'event') === (tab === 'events'));
		const shown = [];
		const list = (items, depth) => {
			for (const item of items) {
				shown.push(row(item, depth));
				if (opened.has(item.path)) {
					if (item.children) {
						list(item.children, depth + 1);
					} else if (item.items) {
						collection(item, depth + 1, shown, list);
					}
				}
			}
		};
		if (words) {
			list(mine.filter(item => item.name.toLowerCase().includes(words)), 0);
		} else if (tab === 'events') {
			list(mine, 0);
		} else {
			const first = common.map(name => mine.find(item => item.name === name)).filter(Boolean);
			if (first.length) {
				shown.push(make('div', { className: 'group', textContent: 'Most used' }));
				list(first, 0);
				shown.push(make('div', { className: 'group', textContent: 'All others' }));
			}
			list(mine.filter(item => !first.includes(item)), 0);
		}
		if (!shown.length) {
			const one = chosen().length === 1 ? chosen()[0] : undefined;
			shown.push(make('p', { style: { padding: '0 12px', opacity: .75 }, textContent: one?.unknown ? `The designer doesn't know ${one.class}. It comes from a package that isn't part of it. What the form file says about it stays as it is.` : 'Nothing to show.' }));
		}
		rows.replaceChildren(...shown);
		rows.scrollTop = scroll;
		if (focused) {
			shown.find(element => element.dataset.path === focused)?.querySelector('input, button')?.focus();
		}
	}

	function collection(item, depth, shown, list) {
		const alter = (action, index) => change('collection', { names: selection, path: item.path, action, index });
		item.items.forEach((parts, index) => {
			const path = `${item.path}[${index}]`;
			const title = parts.find(part => ['Caption', 'Text', 'Title', 'Name', 'DisplayName'].includes(part.name) && part.value)?.value;
			const element = row({ name: title ? `${index}: ${title}` : String(index), path, kind: 'none', children: parts }, depth);
			element.querySelector('.value').append(make('div', { style: { flex: 1 } }),
				make('button', { textContent: '↑', title: 'Move up', disabled: !index, onclick: () => alter('up', index) }),
				make('button', { textContent: '↓', title: 'Move down', disabled: index === item.items.length - 1, onclick: () => alter('down', index) }),
				make('button', { textContent: '✕', title: 'Delete', onclick: () => alter('delete', index) }));
			shown.push(element);
			if (opened.has(path)) {
				list(parts, depth + 1);
			}
		});
		shown.push(make('div', { className: 'row' }, make('div', { className: 'label' }), make('div', { className: 'value' }, make('button', { textContent: '+ Add', onclick: () => alter('add') }))));
	}

	function row(item, depth) {
		const label = make('div', { className: 'label', textContent: item.name, title: item.name, style: { paddingLeft: 20 + depth * 14 + 'px' } });
		if (item.children?.length || item.items) {
			label.classList.add('open');
			label.prepend(make('span', { className: 'twist', textContent: opened.has(item.path) ? '▾' : '▸' }));
			label.onclick = () => {
				opened.has(item.path) ? opened.delete(item.path) : opened.add(item.path);
				showRows();
			};
		}
		const value = make('div', { className: 'value' });
		const element = make('div', { className: 'row' }, label, value);
		element.dataset.path = item.path;
		const set = text => change('set', { names: selection, path: item.path, value: text });
		switch (item.kind) {
			case 'none':
				break;
			case 'boolean':
				value.append(make('input', { type: 'checkbox', ariaLabel: item.name, checked: item.value === 'True', indeterminate: !!item.mixed, disabled: !!item.readOnly, onchange: event => set(event.target.checked ? 'True' : 'False') }));
				break;
			case 'strings':
				value.append(make('div', { className: 'fixed', textContent: (item.value ?? '').trim().replace(/\n/g, ' ⏎ ') }), make('button', { textContent: '…', title: 'Change the text', onclick: () => editLines(item, set) }));
				break;
			case 'picture':
				value.append(make('div', { className: 'fixed', textContent: item.value ?? '' }),
					make('button', { textContent: 'Choose…', onclick: () => change('picture', { names: selection, path: item.path }) }),
					make('button', { textContent: '✕', title: 'No picture', onclick: () => change('picture', { names: selection, path: item.path, clear: true }) }));
				break;
			case 'collection':
				value.append(make('div', { className: 'fixed', textContent: item.value ?? '' }));
				break;
			case 'event': {
				const write = text => change('event', { names: selection, path: item.path, ...text !== undefined && { value: text } });
				field(value, item, text => text === '' ? write('') : write(text), () => ask('methods', { names: selection, path: item.path }));
				value.firstChild.ondblclick = () => write();
				value.append(make('button', { textContent: '→', title: item.value ? 'Go to the code' : 'Write code for this event', onclick: () => write() }));
				break;
			}
			default:
				if (item.kind === 'color') {
					value.append(make('button', { className: 'swatch', title: 'Choose a color', style: { background: item.css && !['clDefault', 'clNone'].includes(item.value) ? item.css : 'transparent' }, onclick: () => pickColor(item, set) }));
				}
				if (item.readOnly && item.kind !== 'choice') {
					value.append(make('div', { className: 'fixed', textContent: item.value ?? '' }));
				} else {
					field(value, item, set, ['choice', 'list', 'color'].includes(item.kind) ? () => ask('values', { names: selection, path: item.path }) : undefined);
				}
		}
		return element;
	}

	/** An input, and a list of values to choose from if there is one. */
	function field(into, item, set, values) {
		const before = item.value ?? '';
		const input = make('input', { value: before, spellcheck: false, placeholder: item.mixed ? '(different)' : '' });
		input.setAttribute('aria-label', item.name);
		let done = false;
		const commit = () => {
			if (!done && input.value !== before) {
				done = true;
				set(input.value);
			}
		};
		let list;
		const show = async all => {
			const { items: found } = await values();
			if (!input.isConnected) {
				return;
			}
			const box = into.getBoundingClientRect();
			const words = all ? '' : input.value.toLowerCase();
			const fitting = found.filter(text => text.toLowerCase().includes(words));
			list = fitting.length ? popup(box.left, box.bottom, fitting.map(text => ({
				text: text || '(none)', on: text === before, run: () => {
					input.value = text;
					commit();
				}
			})), box) : closePopup();
		};
		input.onkeydown = event => {
			if (event.key === 'Enter') {
				if (list?.isConnected && list.choose()) {
					return;
				}
				commit();
			} else if (event.key === 'Escape') {
				event.stopPropagation();
				if (list?.isConnected) {
					closePopup();
				} else {
					input.value = before;
					input.select();
				}
			} else if (values && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
				event.preventDefault();
				if (list?.isConnected) {
					list.step(event.key === 'ArrowDown' ? 1 : -1);
				} else {
					act(() => show(true));
				}
			}
		};
		input.onblur = commit;
		input.onfocus = () => input.select();
		if (values) {
			input.oninput = () => show(false).catch(() => { });
		}
		into.append(input);
		if (values) {
			into.append(make('button', {
				textContent: '▾', title: 'Choose', tabIndex: -1, onpointerdown: event => event.preventDefault(), onclick: () => {
					if (list?.isConnected) {
						closePopup();
					} else {
						input.focus();
						act(() => show(true));
					}
				}
			}));
		}
	}

	function pickColor(item, set) {
		const input = make('input', { type: 'color', value: item.css ?? '#000000', style: { position: 'fixed', opacity: 0, pointerEvents: 'none' } });
		document.body.append(input);
		input.onchange = () => {
			const [, red, green, blue] = /#(..)(..)(..)/.exec(input.value);
			input.remove();
			set(`$00${blue}${green}${red}`.toUpperCase());
		};
		input.click();
	}

	function editLines(item, set) {
		const text = make('textarea', { value: item.value ?? '', spellcheck: false });
		const dialog = make('dialog', {}, make('div', { textContent: `${item.name}, one on each line` }), text, make('div', { className: 'buttons' },
			make('button', { className: 'plain', textContent: 'Cancel', onclick: () => dialog.close() }),
			make('button', { className: 'main', textContent: 'OK', onclick: () => { dialog.close(); set(text.value); } })));
		dialog.onclose = () => dialog.remove();
		document.body.append(dialog);
		dialog.showModal();
	}

	// --- lists that pop up ---

	let current;
	function closePopup() {
		current?.remove();
		current = undefined;
	}
	/** @returns {any} */
	function popup(x, y, entries, under) {
		closePopup();
		const choices = [];
		const list = make('div', { className: 'popup' }, ...entries.map(entry => {
			if (!entry) {
				return make('hr');
			}
			const element = make('div', { className: (entry.off ? 'off' : '') + (entry.on ? ' on' : ''), onpointerdown: event => event.preventDefault(), onclick: () => { closePopup(); entry.run(); } },
				make('span', { textContent: entry.text }), ...entry.key ? [make('span', { className: 'key', textContent: entry.key })] : []);
			if (!entry.off) {
				choices.push(element);
			}
			return element;
		}));
		document.body.append(list);
		if (under) {
			list.style.minWidth = under.width + 'px';
		}
		const size = list.getBoundingClientRect();
		const top = y + size.height > innerHeight ? Math.max(0, (under?.top ?? innerHeight) - size.height) : y;
		Object.assign(list.style, at(Math.max(0, Math.min(x, innerWidth - size.width - 4)), top));
		let index = choices.findIndex(element => element.classList.contains('on'));
		choices[index]?.scrollIntoView({ block: 'nearest' });
		list.step = by => {
			choices[index]?.classList.remove('on');
			index = (index + by + choices.length) % choices.length;
			choices[index]?.classList.add('on');
			choices[index]?.scrollIntoView({ block: 'nearest' });
			list.stepped = true;
		};
		list.choose = () => {
			if (list.stepped) {
				choices[index].click();
			}
			return !!list.stepped;
		};
		current = list;
		return list;
	}

	// --- all of it ---

	function showSelectionEverywhere() {
		document.getElementById('title')?.classList.toggle('on', selection.includes(root()?.name));
		for (const part of document.querySelectorAll('.part, .node')) {
			part.classList.toggle('on', selection.includes(/** @type {any} */(part).dataset.name));
		}
		tree.querySelector('.node.on')?.scrollIntoView({ block: 'nearest' });
		showSelection();
		showBar();
		showTabs();
		refresh().catch(error => say(error.message, true));
	}

	function showAll() {
		showForm();
		showTree();
		showSelectionEverywhere();
	}

	window.addEventListener('pointerdown', event => {
		if (current && !current.contains(event.target)) {
			closePopup();
		}
	}, true);
	window.addEventListener('blur', closePopup);
	window.addEventListener('contextmenu', event => {
		if (canvas.contains(/** @type {any} */(event.target)) || tree.contains(/** @type {any} */(event.target))) {
			openMenu(event);
		}
	});
	canvas.addEventListener('pointerdown', event => {
		if (event.target === canvas && items.length) {
			select([root().name]);
		}
	});

	const typing = () => /INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '');
	// The Edit menu and the keys both end up here
	for (const [name, run] of /** @type {[string, (event: any) => void][]} */([['copy', copy], ['cut', cut], ['paste', event => paste(event.clipboardData.getData('text/plain'))]])) {
		document.addEventListener(name, event => {
			if (!typing() && items.length) {
				event.preventDefault();
				run(event);
			}
		});
	}
	window.addEventListener('keydown', event => {
		if (event.key === 'F12') {
			event.preventDefault();
			showCode();
			return;
		}
		if (typing() || !items.length || document.querySelector('dialog')) {
			return;
		}
		const command = mac ? event.metaKey : event.ctrlKey;
		const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
		if (arrows) {
			const by = command ? GRID : 1;
			if (event.shiftKey ? isRoot(selection[0]) || movable().length : movable().length) {
				nudge(arrows[0] * by, arrows[1] * by, event.shiftKey);
			}
		} else if (event.key === 'Delete' || event.key === 'Backspace') {
			remove();
		} else if (event.key === 'Escape') {
			if (current) {
				closePopup();
			} else if (tool) {
				arm(undefined);
			} else {
				selectOuter();
			}
		} else if (event.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
			writeCode(selection.at(-1));
		} else if (command && event.key.toLowerCase() === 'd') {
			duplicate();
		} else if (command && event.key.toLowerCase() === 'a') {
			all();
		} else {
			return;
		}
		event.preventDefault();
	});

	async function open() {
		try {
			if (!kinds.length) {
				kinds = (await ask('palette')).items;
				icons = new Map(kinds.filter(kind => kind.icon).map(kind => [kind.class, 'data:image/png;base64,' + kind.icon]));
				showPalette();
			}
			take(await ask('open'));
		} catch (error) {
			fail(error.message);
		}
	}
	open();
})();
