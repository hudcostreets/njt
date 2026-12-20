import { expect, test } from 'vitest';
import { heartbeatKey, parseMinute, tickKey, walKey } from '../lib/keys';
import { httpVersion } from '../monitor/static';

const T = Date.UTC(2026, 11, 19, 4, 5, 6);

test('key layout', () => {
	expect([walKey('trips', T / 1000, 'abcdef0123456789'), heartbeatKey(T), tickKey(T)]).toEqual([
		'wal/trips/2026-12-19/040506Z-abcdef01.pb',
		'heartbeat/2026-12-19/04-05.txt',
		'ticks/2026-12-19/04-05.json',
	]);
});

test('`parseMinute` inverts minute keys', () => {
	expect([parseMinute(heartbeatKey(T)), parseMinute(tickKey(T))]).toEqual([T - 6000, T - 6000]);
});

test('`httpVersion` combines Last-Modified and ETag', async () => {
	const headers = { 'last-modified': 'Tue, 08 Dec 2026 20:43:15 GMT', etag: '"6b186be3-2f8bde0"' };
	expect([await httpVersion(new Response('', { headers })), await httpVersion(new Response(''))]).toEqual(['20261208T204315Z-6b186be3-2f8bde0', null]);
});
