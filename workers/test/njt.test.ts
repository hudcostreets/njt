import { beforeEach, expect, test, vi } from 'vitest';
import type { NjtEnv } from '../lib/njt';

/** A fake NJT that accepts only `valid`, issues `fresh` on login, and logs calls as `endpoint(token)`. */
function setup({ stored, valid, fresh = 'fresh', loginOk = true, outage = false }: { stored: string | null; valid: string; fresh?: string; loginOk?: boolean; outage?: boolean }) {
	const calls: string[] = [];
	const kv = new Map(stored ? [['njt/GTFSG2/token', stored]] : []);
	const fetch = async (url: string, { body }: { body: FormData }) => {
		const endpoint = url.split('/').at(-1);
		if (endpoint === 'authenticateUser') {
			calls.push('login');
			return Response.json(loginOk ? { Authenticated: 'True', UserToken: fresh } : { Authenticated: 'False' });
		}
		calls.push(`${endpoint}(${body.get('token')})`);
		if (outage) return new Response('<h1>Bad gateway</h1>', { status: 502 });
		if (body.get('token') !== valid) return Response.json({ errorMessage: 'Invalid token.' });
		return new Response('data', { headers: { 'content-type': 'application/octet-stream' } });
	};
	const env = {
		FETCH: { fetch },
		STATE: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) },
		NJT_API_USERNAME: 'u',
		NJT_API_PASSWORD: 'p',
	} as unknown as NjtEnv;
	return { calls, kv, env };
}

// A fresh module per test: it remembers the last good token
const load = async (env: NjtEnv) => new (await import('../lib/njt')).NjtClient(env);
beforeEach(() => vi.resetModules());

test('uses the stored token, without logging in', async () => {
	const { calls, env } = setup({ stored: 'old', valid: 'old' });
	expect(await (await (await load(env)).fetch('getAlerts')).text()).toBe('data');
	expect(calls).toEqual(['getAlerts(old)']);
});

test('logs in when the stored token is rejected, and stores the new one', async () => {
	const { calls, kv, env } = setup({ stored: 'old', valid: 'fresh' });
	const client = await load(env);
	await client.fetch('getAlerts');
	await client.fetch('getAlerts');
	expect(calls).toEqual(['getAlerts(old)', 'login', 'getAlerts(fresh)', 'getAlerts(fresh)']);
	expect([...kv]).toEqual([['njt/GTFSG2/token', 'fresh']]);
});

test('concurrent feeds share one login', async () => {
	const { calls, env } = setup({ stored: null, valid: 'fresh' });
	const client = await load(env);
	await Promise.all(['a', 'b', 'c'].map((e) => client.fetch(e)));
	expect(calls).toEqual(['login', 'a(fresh)', 'b(fresh)', 'c(fresh)']);
});

test('a rejected login is tried once per invocation', async () => {
	const { calls, env } = setup({ stored: null, valid: 'fresh', loginOk: false });
	const client = await load(env);
	await expect(client.fetch('a')).rejects.toThrow(new Error('NJT login rejected (Authenticated=False)'));
	await expect(client.fetch('b')).rejects.toThrow(new Error('NJT login rejected (Authenticated=False)'));
	expect(calls).toEqual(['login']);
});

test('an NJT outage does not trigger logins', async () => {
	const { calls, env } = setup({ stored: 'old', valid: 'old', outage: true });
	await expect((await load(env)).fetch('a')).rejects.toThrow(new Error('a: HTTP 502: <h1>Bad gateway</h1>'));
	expect(calls).toEqual(['a(old)']);
});
