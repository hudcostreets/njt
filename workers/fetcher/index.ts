/** Forwards a request, unchanged, to NJT's API from a US-placed isolate (see wrangler.toml). */

const HOST = 'pcsdata.njtransit.com';

export default {
	async fetch(request): Promise<Response> {
		const { protocol, hostname } = new URL(request.url);
		if (protocol !== 'https:' || hostname !== HOST) return new Response('Host not allowed\n', { status: 403 });
		return fetch(request);
	},
} satisfies ExportedHandler;
