import { expect, test } from 'vitest';
import type { Health } from '../monitor/health';
import { feedHealth } from '../monitor/health';
import { RULES } from '../monitor/rules';
import { SOURCES } from '../monitor/static';
import type { Tick } from '../lib/tick';

const NOW = 1_766_000_000;
const feed = (age: number, okAge = age) => ({ header_ts: NOW - age, ok_at: NOW - okAge, samples: 60, written: 30, errors: 0, last_error: null });
const stat = (age: number) => ({ checked_at: NOW - age, stored_at: NOW - age, version: 'v', key: 'k', bytes: 1, error: null });
const healthy: Health = {
	computed_at: NOW,
	poller: { started_at: NOW - 86_400, last_tick: NOW - 120, window_min: 60, skipped: 2, died: 0 },
	// An old `alerts` header timestamp is normal
	feeds: { vehicles: feed(90), trips: feed(120), alerts: feed(5065, 120) },
	static: Object.fromEntries(SOURCES.map(({ name }) => [name, stat(3000)])),
};
const firing = (h: Health) => Object.fromEntries(RULES.flatMap((r) => { const text = r.check(h); return text ? [[r.id, text]] : []; }));

test('no rule fires when healthy', () => {
	expect(firing(healthy)).toEqual({});
});

test('no rule fires in an archive\'s first minutes', () => {
	const none = { ...stat(0), checked_at: null };
	const h = {
		...healthy,
		poller: { started_at: NOW - 240, last_tick: NOW - 180, window_min: 2, skipped: 0, died: 1 },
		static: Object.fromEntries(SOURCES.map(({ name }) => [name, none])),
	};
	expect(firing(h)).toEqual({});
});

test('a dead poller is one alert, not one per feed', () => {
	const h = { ...healthy, poller: { ...healthy.poller, last_tick: NOW - 3600, skipped: 58 }, feeds: { vehicles: feed(3600), trips: feed(3600), alerts: feed(3600) } };
	expect(firing(h)).toEqual({ 'poller-down': ':rotating_light: *NJT poller down*: last completed tick 60 min ago' });
});

test('stale feed, missing minutes and failed schedule checks', () => {
	const h: Health = {
		...healthy,
		poller: { ...healthy.poller, skipped: 5, died: 1 },
		feeds: { ...healthy.feeds, trips: { ...feed(600), errors: 10, last_error: 'HTTP 500: `oops`' }, alerts: feed(600) },
		static: { ...healthy.static, 'bus-g2': { ...stat(0), checked_at: null, error: 'no zip' }, nyww: { ...stat(8 * 3600), error: 'HTTP 503' } },
	};
	expect(firing(h)).toEqual({
		'minutes-missing': ':warning: *NJT poller gaps*: 6 of the last 60 minutes missing (5 skipped by Cloudflare, 1 died partway)',
		'feed-stale-trips': ":rotating_light: *NJT `trips` feed stale*: last feed timestamp 10 min ago. Latest error: `HTTP 500: 'oops'`",
		'feed-stale-alerts': ':rotating_light: *NJT `alerts` feed stale*: last successful poll 10 min ago',
		'static-stale-bus-g2': ':warning: *NJT `bus-g2` schedule not checked*: last success never. Latest error: `no zip`',
		'static-stale-nyww': ':warning: *NY Waterway `nyww` schedule not checked*: last success 8.0h ago. Latest error: `HTTP 503`',
	});
});

test('`feedHealth` summarizes samples across ticks', () => {
	const tick = (samples: Tick['samples']['trips']): Tick => ({ scheduled_at: 0, started_at: 0, ended_at: 0, samples: { vehicles: [], trips: samples, alerts: [] } });
	expect(feedHealth([
		tick([{ polled_at: 10, header_ts: 5, bytes: 1, outcome: 'written', key: 'k' }]),
		tick([{ polled_at: 70, header_ts: 5, bytes: 1, outcome: 'unchanged' }]),
		tick([{ polled_at: 130, outcome: 'error', error: 'boom' }]),
	], 'trips')).toEqual({ header_ts: 5, ok_at: 70, samples: 3, written: 1, errors: 1, last_error: 'boom' });
});
