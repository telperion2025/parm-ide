/** A change of whole lines: `count` lines from `start` become `lines`. */
export interface LineEdit {
	readonly start: number;
	readonly count: number;
	readonly lines: string[];
}

/**
 * The changes that make one text into another, line by line. Small ones, so that the cursor,
 * breakpoints and folded parts stay where they are.
 */
export function lineEdits(before: string[], after: string[]): LineEdit[] {
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) {
		start++;
	}
	let oldEnd = before.length, newEnd = after.length;
	while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	const rows = oldEnd - start, columns = newEnd - start;
	if (!rows && !columns) {
		return [];
	}
	if (!rows || !columns || rows * columns > 4_000_000) {
		return [{ start, count: rows, lines: after.slice(start, newEnd) }];
	}
	// The longest common part, by the usual table
	const width = columns + 1;
	const common = new Uint32Array((rows + 1) * width);
	for (let row = rows - 1; row >= 0; row--) {
		for (let column = columns - 1; column >= 0; column--) {
			common[row * width + column] = before[start + row] === after[start + column]
				? common[(row + 1) * width + column + 1] + 1
				: Math.max(common[(row + 1) * width + column], common[row * width + column + 1]);
		}
	}
	const edits: LineEdit[] = [];
	for (let row = 0, column = 0; row < rows || column < columns;) {
		if (row < rows && column < columns && before[start + row] === after[start + column]) {
			row++;
			column++;
			continue;
		}
		const from = { row, column };
		while ((row < rows || column < columns) && !(row < rows && column < columns && before[start + row] === after[start + column])) {
			if (column >= columns || (row < rows && common[(row + 1) * width + column] >= common[row * width + column + 1])) {
				row++;
			} else {
				column++;
			}
		}
		edits.push({ start: start + from.row, count: row - from.row, lines: after.slice(start + from.column, start + column) });
	}
	return edits;
}
