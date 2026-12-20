import { expect, test } from 'vitest';
import type { Sample, Tick } from '../lib/tick';
import { missingHours, summarizeHour, type DayHistory } from '../monitor/history';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-19T20:00:00Z');

const sample = (outcome: Sample['outcome'], bytes = 0): Sample => ({ polled_at: 0, outcome, bytes });
const tick = (vehicles: Sample[]): Tick => ({
	scheduled_at: 0,
	started_at: 0,
	ended_at: 0,
	samples: { vehicles, trips: [sample('written', 1000)], alerts: [sample('unchanged', 5)] },
});

test('summarizes an hour with a skipped minute, a died tick and a failed poll', () => {
	// 4 minutes expected; minute 2 never started, minute 3 started but died
	const beats = new Set([T0, T0 + MIN, T0 + 3 * MIN]);
	const ticks = new Map([
		[T0, tick([sample('written', 10), sample('unchanged', 10)])],
		[T0 + MIN, tick([sample('written', 20), sample('error')])],
	]);
	expect(summarizeHour(4, beats, ticks)).toEqual({
		expected: 4,
		ticks: 2,
		skipped: 1,
		died: 1,
		feeds: {
			vehicles: { samples: 4, written: 2, errors: 1, bytes: 30 },
			trips: { samples: 2, written: 2, errors: 0, bytes: 2000 },
			alerts: { samples: 2, written: 0, errors: 0, bytes: 0 },
		},
	});
});

test('finds finished hours with no summary, across midnight, and never the current hour', () => {
	const done = summarizeHour(60, new Set(), new Map());
	const days = new Map<string, DayHistory>([
		['2026-12-19', { date: '2026-12-19', hours: { 22: done } }],
		['2026-12-20', { date: '2026-12-20', hours: {} }],
	]);
	const missing = missingHours(days, T0 + 40 * MIN, T0 + 6 * HOUR + 4 * MIN);
	expect(missing.map((t) => new Date(t).toISOString().slice(0, 13))).toEqual([
		'2026-12-19T20', '2026-12-19T21', '2026-12-19T23', '2026-12-20T00', '2026-12-20T01',
	]);
});
