/** Writes a `tables.ts` table as parquet, one row group at a time, so a big table never sits in memory as JS arrays. */
import { ByteWriter, ParquetWriter } from 'hyparquet-writer';
import type { SchemaElement } from 'hyparquet';
import type { Column, Kind, Table } from './tables';

/** Rows per row group: about 100k is what readers expect, and caps the arrays built at once */
export const ROW_GROUP = 100_000;

const element = (c: Column): SchemaElement => {
	const repetition_type = c.nullable ? 'OPTIONAL' : 'REQUIRED';
	const types: Record<Kind, Omit<SchemaElement, 'name'>> = {
		string: { type: 'BYTE_ARRAY', converted_type: 'UTF8' },
		// Epoch seconds: unsigned, so good until 2106
		u32: { type: 'INT32', converted_type: 'UINT_32' },
		i32: { type: 'INT32' },
		bool: { type: 'BOOLEAN' },
	};
	return { name: c.name, repetition_type, ...types[c.kind] };
};

/** Integers that change little from row to row (times, sequences) shrink most by delta encoding */
const encoding = (c: Column): 'DELTA_BINARY_PACKED' | undefined => (c.kind === 'u32' || c.kind === 'i32' ? 'DELTA_BINARY_PACKED' : undefined);

export function toParquet(table: Table, kvMetadata: Record<string, string> = {}): Uint8Array {
	const writer = new ByteWriter();
	const pq = new ParquetWriter({
		writer,
		schema: [{ name: 'root', num_children: table.columns.length }, ...table.columns.map(element)],
		kvMetadata: Object.entries(kvMetadata).map(([key, value]) => ({ key, value })),
		createdBy: 'njt workers/lib/parquet.ts',
	});
	for (let start = 0; start < table.rows; start += ROW_GROUP) {
		const n = Math.min(ROW_GROUP, table.rows - start);
		const columnData = table.columns.map((c) => ({
			name: c.name,
			data: Array.from({ length: n }, (_, j) => c.at(start + j)),
			encoding: encoding(c),
		}));
		pq.write({ columnData, rowGroupSize: n });
	}
	pq.finish();
	return new Uint8Array(writer.getBuffer());
}
