/** A zip of `files`, each deflated unless named in `stored` (CRCs left 0: `GtfsZip` doesn't check them) */
export async function makeZip(files: [string, Uint8Array][], stored: string[] = []): Promise<Uint8Array> {
	const locals: Uint8Array[] = [];
	const centrals: Uint8Array[] = [];
	let offset = 0;
	for (const [name, bytes] of files) {
		const method = stored.includes(name) ? 0 : 8;
		const data = method ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : bytes;
		const n = new TextEncoder().encode(name);
		const local = new Uint8Array(30 + n.length + data.length);
		const lv = new DataView(local.buffer);
		lv.setUint32(0, 0x04034b50, true);
		lv.setUint16(8, method, true);
		lv.setUint32(18, data.length, true);
		lv.setUint32(22, bytes.length, true);
		lv.setUint16(26, n.length, true);
		local.set(n, 30);
		local.set(data, 30 + n.length);
		const central = new Uint8Array(46 + n.length);
		const cv = new DataView(central.buffer);
		cv.setUint32(0, 0x02014b50, true);
		cv.setUint16(10, method, true);
		cv.setUint32(20, data.length, true);
		cv.setUint32(24, bytes.length, true);
		cv.setUint16(28, n.length, true);
		cv.setUint32(42, offset, true);
		central.set(n, 46);
		locals.push(local);
		centrals.push(central);
		offset += local.length;
	}
	const dirSize = centrals.reduce((s, c) => s + c.length, 0);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	ev.setUint32(0, 0x06054b50, true);
	ev.setUint16(8, files.length, true);
	ev.setUint16(10, files.length, true);
	ev.setUint32(12, dirSize, true);
	ev.setUint32(16, offset, true);
	return new Uint8Array(await new Blob([...locals, ...centrals, end]).arrayBuffer());
}
