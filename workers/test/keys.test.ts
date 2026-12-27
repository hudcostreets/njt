import { expect, test } from 'vitest';
import { AGENCIES, gtfsUrl, rtUrl } from '../lib/ferries';
import { ferryStatic, ferryTickKey, heartbeatKey, parseMinute, scheduleId, scheduleKey, staticKey, tickKey, walKey } from '../lib/keys';
import { httpVersion } from '../monitor/static';

const T = Date.UTC(2026, 11, 19, 4, 5, 6);

test('key layout', () => {
	expect([walKey('trips', T / 1000, 'abcdef0123456789'), heartbeatKey(T), tickKey(T)]).toEqual([
		'wal/trips/2026-12-19/040506Z-abcdef01.pb',
		'heartbeat/2026-12-19/04-05.txt',
		'ticks/2026-12-19/04-05.json',
	]);
});

test('a schedule build is named for its bus and rail versions and the builder revision', () => {
	const id = scheduleId('20261218-1523-B', '20261203T192509Z-6b11c215-317771');
	expect([id, scheduleKey(id, 'rail-stations')]).toEqual([
		'20261218-1523-B_20261203T192509Z-6b11c215-317771_r2',
		'derived/schedule/v1/20261218-1523-B_20261203T192509Z-6b11c215-317771_r2/rail-stations.json',
	]);
});

test('`parseMinute` inverts minute keys', () => {
	expect([parseMinute(heartbeatKey(T)), parseMinute(tickKey(T))]).toEqual([T - 6000, T - 6000]);
});

test('`httpVersion` combines Last-Modified and ETag', async () => {
	const headers = { 'last-modified': 'Tue, 08 Dec 2026 20:43:15 GMT', etag: '"6b186be3-2f8bde0"' };
	expect([await httpVersion(new Response('', { headers })), await httpVersion(new Response(''))]).toEqual(['20261208T204315Z-6b186be3-2f8bde0', null]);
});

test('ferry layout: everything under `ferries/`, which the site\'s files API doesn\'t serve', () => {
	expect([ferryTickKey(T), ...AGENCIES.map((a) => staticKey(a, '20261227T082510Z-7f33afc9db95dd10', ferryStatic(a))), staticKey('bus-public', 'v1')]).toEqual([
		'ferries/ticks/2026-12-19/04-05.json',
		'ferries/nyww/static/20261227T082510Z-7f33afc9db95dd10.zip',
		'ferries/nycferry/static/20261227T082510Z-7f33afc9db95dd10.zip',
		'static/bus-public/v1.zip',
	]);
});

test('ferry feeds and schedules come from each operator\'s Connexionz host', () => {
	expect([rtUrl('nyww', 'vehicles'), rtUrl('nycferry', 'trips'), rtUrl('nyww', 'alerts'), gtfsUrl('nycferry')]).toEqual([
		'https://nywaterway.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/vehicleposition',
		'https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/tripupdate2',
		'https://nywaterway.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/alert',
		'https://nycferry.connexionz.net/rtt/public/resource/gtfs.zip',
	]);
});
