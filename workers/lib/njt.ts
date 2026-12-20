/** NJ TRANSIT Developer API (bus GTFS G2) client. Tokens last ~24h, and are shared between Workers via KV. */

const BASE = 'https://pcsdata.njtransit.com/api/GTFSG2';
const TOKEN_KEY = 'njt/GTFSG2/token';

export interface NjtEnv {
	STATE: KVNamespace;
	/** `njt-fetch`: makes the request from the US (see `../fetcher`) */
	FETCH: Fetcher;
	NJT_API_USERNAME: string;
	NJT_API_PASSWORD: string;
}

// Survives between invocations that land on the same isolate
let memo: string | null = null;

function post(env: NjtEnv, endpoint: string, fields: Record<string, string>, timeoutMs: number): Promise<Response> {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) body.set(k, v);
	return env.FETCH.fetch(`${BASE}/${endpoint}`, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) });
}

/** Feeds return protobuf / zip bytes on success, and JSON like `{"errorMessage": "Invalid token."}` on failure. */
const isJson = (res: Response): boolean => (res.headers.get('content-type') ?? '').includes('json');

/** Make one per invocation: in-flight promises can't be shared across invocations. */
export class NjtClient {
	private renewing: Promise<string> | null = null;

	constructor(private env: NjtEnv) {}

	/** Log in for a new token. Memoized (including failures), so a bad password costs one attempt per invocation. */
	private renew(): Promise<string> {
		this.renewing ??= (async () => {
			const res = await post(this.env, 'authenticateUser', {
				username: this.env.NJT_API_USERNAME,
				password: this.env.NJT_API_PASSWORD,
			}, 20_000);
			if (!res.ok) throw new Error(`NJT login: HTTP ${res.status}`);
			const { Authenticated, UserToken } = await res.json<{ Authenticated?: string; UserToken?: string }>();
			if (Authenticated !== 'True' || !UserToken) throw new Error(`NJT login rejected (Authenticated=${Authenticated})`);
			await this.env.STATE.put(TOKEN_KEY, UserToken);
			return UserToken;
		})();
		return this.renewing;
	}

	/** Fetch an endpoint, trying the in-memory token, then KV's (the other Worker may have renewed it), then a new login. */
	async fetch(endpoint: string, timeoutMs = 20_000): Promise<Response> {
		const sources = [
			async () => memo,
			() => this.env.STATE.get(TOKEN_KEY),
			() => this.renew(),
		];
		const tried = new Set<string>();
		let lastError = 'no token';
		for (const source of sources) {
			const token = await source();
			if (!token || tried.has(token)) continue;
			tried.add(token);
			const res = await post(this.env, endpoint, { token }, timeoutMs);
			if (res.ok && !isJson(res)) {
				memo = token;
				return res;
			}
			const text = (await res.text()).slice(0, 200);
			lastError = `HTTP ${res.status}: ${text}`;
			// Only a rejected token is worth retrying with another one. NJT's wording for those isn't documented, so go by shape.
			if (!isJson(res) && res.status !== 401 && res.status !== 403) break;
		}
		throw new Error(`${endpoint}: ${lastError}`);
	}
}
