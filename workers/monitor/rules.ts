import type { Rule } from 'tk-cfw';
import { FEEDS } from '../lib/keys';
import type { Health } from './health';
import { SOURCES } from './static';

const POLLER_DOWN_MIN = 8;
const FEED_STALE_MIN = 6;
/** Cloudflare skips ~1-4% of minutes in `ctbk`, so a couple an hour is normal. */
const MISSING_MAX = 6;
const STATIC_STALE_H = 6;

const ago = (now: number, then: number | null): number => (then === null ? Infinity : now - then);
const fmt = (secs: number): string => {
	if (secs === Infinity) return 'never';
	return secs < 5400 ? `${Math.round(secs / 60)} min ago` : `${(secs / 3600).toFixed(1)}h ago`;
};

const pollerDown = ({ computed_at, poller }: Health): boolean => ago(computed_at, poller.last_tick ?? poller.started_at) > POLLER_DOWN_MIN * 60;

export const RULES: Rule<Health>[] = [
	{
		id: 'poller-down',
		description: 'poller is completing ticks',
		check: (h) => (pollerDown(h) ? `:rotating_light: *NJT poller down*: last completed tick ${fmt(ago(h.computed_at, h.poller.last_tick))}` : null),
	},
	{
		id: 'minutes-missing',
		description: 'few missing minutes in the last hour',
		check: (h) => {
			const { skipped, died, window_min } = h.poller;
			if (pollerDown(h) || skipped + died < MISSING_MAX) return null;
			return `:warning: *NJT poller gaps*: ${skipped + died} of the last ${window_min} minutes missing (${skipped} skipped by Cloudflare, ${died} died partway)`;
		},
	},
	...FEEDS.map((feed): Rule<Health> => ({
		id: `feed-stale-${feed}`,
		description: `\`${feed}\` feed is current`,
		check: (h) => {
			const { header_ts, ok_at, last_error } = h.feeds[feed];
			// `alerts`' header timestamp can legitimately sit still for an hour or more, so judge it by whether polls succeed
			const [age, what] = feed === 'alerts' ? [ago(h.computed_at, ok_at), 'successful poll'] : [ago(h.computed_at, header_ts), 'feed timestamp'];
			if (pollerDown(h) || age <= FEED_STALE_MIN * 60) return null;
			return `:rotating_light: *NJT \`${feed}\` feed stale*: last ${what} ${fmt(age)}${last_error ? `. Latest error: \`${last_error.replaceAll('`', "'")}\`` : ''}`;
		},
	})),
	...SOURCES.map(({ name, label }): Rule<Health> => ({
		id: `static-stale-${name}`,
		description: `\`${name}\` schedule checks are working`,
		check: (h) => {
			const { checked_at, error } = h.static[name];
			if (ago(h.computed_at, checked_at ?? h.poller.started_at) <= STATIC_STALE_H * 3600) return null;
			return `:warning: *${label} \`${name}\` schedule not checked*: last success ${fmt(ago(h.computed_at, checked_at))}${error ? `. Latest error: \`${error.replaceAll('`', "'")}\`` : ''}`;
		},
	})),
];
