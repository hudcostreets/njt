import { expect, test } from 'vitest';
import { feedVersion, readMember } from '../lib/zip';

async function member(name: string, text: string, flags = 0): Promise<Uint8Array> {
	const raw = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
	const nameBytes = new TextEncoder().encode(name);
	const out = new Uint8Array(30 + nameBytes.length + raw.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x04034b50, true);
	view.setUint16(6, flags, true);
	view.setUint16(8, 8, true);
	view.setUint32(18, raw.length, true);
	view.setUint32(22, text.length, true);
	view.setUint16(26, nameBytes.length, true);
	out.set(nameBytes, 30);
	out.set(raw, 30 + nameBytes.length);
	return out;
}

async function zipHead(members: [string, string][], flags = 0): Promise<Uint8Array> {
	const parts = await Promise.all(members.map(([name, text]) => member(name, text, flags)));
	return new Uint8Array(await new Blob(parts).arrayBuffer());
}

const AGENCY: [string, string] = ['agency.txt', 'agency_id\nNJT\n'];
const FEED_INFO: [string, string] = ['feed_info.txt', '\uFEFFfeed_publisher_name,feed_version,feed_lang\r\n"NJ TRANSIT","20261218-1523-B",en\r\n'];

test('reads `feed_version` from a later member', async () => {
	expect(await feedVersion(await zipHead([AGENCY, FEED_INFO]))).toBe('20261218-1523-B');
});

test('reads a member verbatim', async () => {
	expect(await readMember(await zipHead([AGENCY, FEED_INFO]), 'agency.txt')).toBe('agency_id\nNJT\n');
});

test('null when `feed_info.txt` is absent, cut off, or not locatable', async () => {
	const full = await zipHead([AGENCY, FEED_INFO]);
	expect([
		await feedVersion(await zipHead([AGENCY])),
		await feedVersion(full.subarray(0, full.length - 5)),
		await feedVersion(await zipHead([AGENCY, FEED_INFO], 8)),
	]).toEqual([null, null, null]);
});
