import type { Feed } from './keys';

/** One poll of one feed. Times are epoch seconds. */
export interface Sample {
	/** Our clock, when the request was sent */
	polled_at: number;
	/** The feed's own `FeedHeader.timestamp` */
	header_ts?: number;
	bytes?: number;
	/** Cloudflare location NJT's API was reached through, e.g. `IAD`: shows where our fetch ran */
	colo?: string;
	/** `unchanged`: entities byte-identical to the last write (the header timestamp may still have advanced) */
	outcome: 'written' | 'unchanged' | 'error';
	key?: string;
	error?: string;
}

/** What one cron tick of the poller did (`ticks/{date}/{HH-MM}.json`). */
export interface Tick {
	scheduled_at: number;
	started_at: number;
	ended_at: number;
	samples: Record<Feed, Sample[]>;
}
