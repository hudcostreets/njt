/** Read a small member near the front of a zip, from just its first bytes. */

const LOCAL_HEADER = 0x04034b50;

async function inflate(raw: Uint8Array): Promise<string> {
	return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

/** Contents of `name`, if it lies entirely within `head` (a prefix of the zip); else null. */
export async function readMember(head: Uint8Array, name: string): Promise<string | null> {
	const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
	let pos = 0;
	while (pos + 30 <= head.length && view.getUint32(pos, true) === LOCAL_HEADER) {
		const flags = view.getUint16(pos + 6, true);
		const method = view.getUint16(pos + 8, true);
		const size = view.getUint32(pos + 18, true);
		const nameLen = view.getUint16(pos + 26, true);
		const start = pos + 30 + nameLen + view.getUint16(pos + 28, true);
		const end = start + size;
		// Bit 3: sizes are only known after the data, so members can't be skipped over
		if (flags & 8) return null;
		if (new TextDecoder().decode(head.subarray(pos + 30, pos + 30 + nameLen)) === name) {
			if (end > head.length) return null;
			const raw = head.subarray(start, end);
			return method === 0 ? new TextDecoder().decode(raw) : inflate(raw);
		}
		pos = end;
	}
	return null;
}

/** `feed_version` from a GTFS zip's `feed_info.txt`. */
export async function feedVersion(head: Uint8Array): Promise<string | null> {
	const text = await readMember(head, 'feed_info.txt');
	if (text === null) return null;
	const [cols, vals] = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.split(',').map((s) => s.trim().replace(/^"|"$/g, '')));
	return vals?.[cols.indexOf('feed_version')] || null;
}
