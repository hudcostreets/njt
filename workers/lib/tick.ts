import type { Feed } from './keys';

/** One poll of one feed. Times are epoch seconds. */
export interface Sample {
	/** Our clock, when the request was sent */
	polled_at: number;
	/** The feed's own `FeedHeader.timestamp` */
	header_ts?: number;
	bytes?: number;
	/** Cloudflare location the feed was reached through, e.g. `IAD`, when it says: shows where our fetch ran */
	colo?: string;
	/** `unchanged`: entities byte-identical to the last write (the header timestamp may still have advanced) */
	outcome: 'written' | 'unchanged' | 'error';
	key?: string;
	error?: string;
}

/** What one cron tick of a poller did: NJT's (`ticks/{date}/{HH-MM}.json`, by feed), or the ferries'
 *  (`ferries/ticks/{date}/{HH-MM}.json`, by `{agency}/{feed}`). */
export interface Tick<K extends string = Feed> {
	scheduled_at: number;
	started_at: number;
	ended_at: number;
	samples: Record<K, Sample[]>;
}
