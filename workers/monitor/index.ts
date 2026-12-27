/**
 * Everything around the NJT poller that isn't polling: static GTFS snapshots (hourly; for ferries, what changed), and health
 * plus Slack alerts (every 5 min), and an hourly history of both. Separate from `../poller` so that nothing here can slow it down.
 *
 * GET / or /health: the latest health snapshot. Its `computed_at` going stale means this Worker is down.
 */
import { SlackClient } from '@open-athena/thrds';
import { putJson, runAlerts, serveHealth, slackSync, withChecks } from 'tk-cfw';
import { ALERTS_KEY, HEALTH_KEY } from '../lib/keys';
import { NjtClient, type NjtEnv } from '../lib/njt';
import { computeHealth, type Health } from './health';
import { updateHistory } from './history';
import { RULES } from './rules';
import { checkSource, readStaticState, SOURCES } from './static';
import { scheduleChanges } from './timetables';

interface Env extends NjtEnv {
	BUCKET: R2Bucket;
	/** Absent ⇒ alerts are skipped */
	SLACK_BOT_TOKEN?: string;
}

// Must match `crons` in wrangler.toml
const HEALTH_CRON = '*/5 * * * *';
const STATIC_CRON = '7 * * * *';
const HISTORY_CRON = '4 * * * *';

/** #njtransit-data */
const SLACK_CHANNEL = 'C0CU1URGTD3';

async function alert(env: Env, health: Health): Promise<void> {
	if (!env.SLACK_BOT_TOKEN) {
		console.log('SLACK_BOT_TOKEN not set; skipping alerts');
		return;
	}
	const slack = new SlackClient({ token: env.SLACK_BOT_TOKEN, channel: SLACK_CHANNEL });
	await runAlerts(env.BUCKET, ALERTS_KEY, RULES, health, slackSync(slack));
}

export default {
	async scheduled(event, env): Promise<void> {
		if (event.cron === STATIC_CRON) {
			const client = new NjtClient(env);
			const failed: unknown[] = [];
			// One at a time, to bound memory
			for (const source of SOURCES) {
				const prev = await readStaticState(env.BUCKET, source.name);
				const next = await checkSource(source, client, env.BUCKET);
				if (!source.agency) continue;
				try {
					const changes = await scheduleChanges(env.BUCKET, source.agency, prev, next);
					if (changes) console.log(`${source.name}: ${changes.lines.length ? changes.lines.join('\n') : 'no changes for riders'}`);
				} catch (e) {
					console.error(`${source.name} changes: ${e}`);
					failed.push(e);
				}
			}
			// After every source has had its turn
			if (failed.length) throw new AggregateError(failed, 'Comparing schedule versions failed');
		} else if (event.cron === HEALTH_CRON) {
			const health = await computeHealth(env.BUCKET);
			await putJson(env.BUCKET, HEALTH_KEY, withChecks(RULES, health));
			await alert(env, health);
		} else if (event.cron === HISTORY_CRON) {
			console.log('history:', await updateHistory(env.BUCKET));
		} else {
			throw new Error(`Unknown cron: ${event.cron}`);
		}
	},

	async fetch(request, env): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname !== '/' && pathname !== '/health') return new Response('Not found\n', { status: 404 });
		return serveHealth(env.BUCKET, HEALTH_KEY);
	},
} satisfies ExportedHandler<Env>;
