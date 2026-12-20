import { describe, expect, test } from 'vitest';
import { parseHeader } from '../lib/gtfsrt';

const VERSION = [0x0a, 0x03, 0x32, 0x2e, 0x30]; // 1: "2.0"
const INCREMENTALITY = [0x10, 0x00]; // 2: FULL_DATASET
const TIMESTAMP = [0x18, 0xe4, 0xfc, 0x96, 0xca, 0x06]; // 3: 1766178404
const ENTITY = [0x12, 0x03, 0x0a, 0x01, 0x31]; // FeedMessage.entity {id: "1"}

const message = (header: number[], ...rest: number[]) => new Uint8Array([0x0a, header.length, ...header, ...rest]);

describe('parseHeader', () => {
	test('returns the timestamp, and the entities as `body`', () => {
		const { timestamp, body } = parseHeader(message([...VERSION, ...INCREMENTALITY, ...TIMESTAMP], ...ENTITY));
		expect({ timestamp, body: [...body] }).toEqual({ timestamp: 1766178404, body: ENTITY });
	});

	test('rejects a header without a timestamp', () => {
		expect(() => parseHeader(message(VERSION, ...ENTITY))).toThrow(new Error('FeedHeader has no timestamp'));
	});

	test('rejects a truncated message', () => {
		expect(() => parseHeader(message([...VERSION, ...TIMESTAMP]).subarray(0, 8))).toThrow(new Error('Truncated field 1 at byte 0'));
	});

	test('rejects a message that does not start with a header', () => {
		expect(() => parseHeader(new Uint8Array(ENTITY))).toThrow(new Error('Expected FeedMessage.header first, got field 2'));
	});
});
