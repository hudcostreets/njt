/**
 * Ferry operators whose vendor, Connexionz, publishes their vessels' positions, predictions and alerts as GTFS-RT, and
 * their schedules as GTFS. Seastreak's GTFS has no live feed; the Staten Island Ferry publishes neither.
 */
import type { Agency, Feed } from './keys';

export interface Operator {
	name: string;
	host: string;
}

export const OPERATORS: Record<Agency, Operator> = {
	nyww: { name: 'NY Waterway', host: 'https://nywaterway.connexionz.net' },
	nycferry: { name: 'NYC Ferry', host: 'https://nycferry.connexionz.net' },
};
export const AGENCIES = Object.keys(OPERATORS) as Agency[];

/** `tripupdate2` predicts every stop ahead; `tripupdate`, only the next */
const PATHS: Record<Feed, string> = { vehicles: 'vehicleposition', trips: 'tripupdate2', alerts: 'alert' };

export const rtUrl = (agency: Agency, feed: Feed): string => `${OPERATORS[agency].host}/rtt/public/utility/gtfsrealtime.aspx/${PATHS[feed]}`;
/** Rebuilt daily, with a rolling calendar */
export const gtfsUrl = (agency: Agency): string => `${OPERATORS[agency].host}/rtt/public/resource/gtfs.zip`;
