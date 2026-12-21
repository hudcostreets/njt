/** Tests run in Node and read fixtures from disk; the Workers types (`tsconfig.json`) don't include Node's. */
declare module 'node:fs' {
	export function readFileSync(path: URL): Uint8Array;
	export function readdirSync(path: URL): string[];
}
