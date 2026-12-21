/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Numeric, five-field cron in the computer's local time zone. */
function values(field: string, minimum: number, maximum: number): Set<number> {
	const allowed = new Set<number>();
	for (const part of field.split(',')) {
		const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
		if (!match || (match[1] === '*' && match[2])) {
			throw new Error('Use numbers, *, ranges, lists and positive steps in the update schedule.');
		}
		const start = match[1] === '*' ? minimum : Number(match[1]);
		const end = match[2] ? Number(match[2]) : match[1] === '*' || match[3] ? maximum : start;
		const step = match[3] === undefined ? 1 : Number(match[3]);
		if (start < minimum || end < start || end > maximum || !Number.isSafeInteger(step) || step < 1) {
			throw new Error(`Schedule values must be within ${minimum}–${maximum} with positive steps.`);
		}
		for (let value = start; value <= end; value += step) {
			allowed.add(value);
		}
	}
	return allowed;
}

export function parseSchedule(input: string): (date: Date) => boolean {
	const fields = input.trim().split(/\s+/);
	if (fields.length !== 5 || input.length > 256) {
		throw new Error('Enter five schedule fields: minute, hour, day of month, month and day of week.');
	}
	const minute = values(fields[0], 0, 59);
	const hour = values(fields[1], 0, 23);
	const day = values(fields[2], 1, 31);
	const month = values(fields[3], 1, 12);
	const weekday = values(fields[4], 0, 7);
	return date => {
		const byDay = day.has(date.getDate());
		const byWeek = weekday.has(date.getDay()) || (date.getDay() === 0 && weekday.has(7));
		const match = fields[2].startsWith('*') || fields[4].startsWith('*') ? byDay && byWeek : byDay || byWeek;
		return minute.has(date.getMinutes()) && hour.has(date.getHours()) && month.has(date.getMonth() + 1) && match;
	};
}
