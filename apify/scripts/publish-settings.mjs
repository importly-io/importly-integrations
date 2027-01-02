#!/usr/bin/env node
// Publishes each Actor's title and description from this repo, and with --prices
// its Apify prices from src/billing.ts, the same table the code charges from.
//
//   npm run build && APIFY_TOKEN=... node scripts/publish-settings.mjs          # show what would change
//   npm run build && APIFY_TOKEN=... node scripts/publish-settings.mjs --apply
//   npm run build && APIFY_TOKEN=... node scripts/publish-settings.mjs --prices --apply
//
// Apify makes price increases and new events wait 14 days once an Actor has
// paying users, allows one such change a month, and can't cancel one.
import { readFile } from 'node:fs/promises';

import { ACTOR_EVENTS, EVENTS } from '../dist/src/billing.js';

const token = process.env.APIFY_TOKEN;
if (!token) throw new Error('Set APIFY_TOKEN');
const shouldApply = process.argv.includes('--apply');
const withPrices = process.argv.includes('--prices');

const api = async (method, path, body) => {
	const response = await fetch(`https://api.apify.com/v2${path}`, {
		method,
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: body && JSON.stringify(body),
	});
	const json = await response.json();
	if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(json.error)}`);
	return json.data;
};

for (const [name, events] of Object.entries(ACTOR_EVENTS)) {
	const spec = JSON.parse(await readFile(new URL(`../actors/${name}/.actor/actor.json`, import.meta.url)));
	const id = `importly~${name}`;
	const actor = await api('GET', `/acts/${id}`);
	const actorChargeEvents = Object.fromEntries(
		events.map((event, index) => [
			event,
			{
				eventTitle: EVENTS[event].title,
				eventDescription: EVENTS[event].description,
				eventPriceUsd: EVENTS[event].usd,
				...(index === 0 ? { isPrimaryEvent: true } : {}),
			},
		]),
	);
	const current = actor.pricingInfos?.at(-1)?.pricingPerEvent?.actorChargeEvents ?? {};
	const hasSamePrices =
		Object.keys(current).length === events.length &&
		events.every((event) => current[event]?.eventPriceUsd === EVENTS[event].usd);

	const change = {};
	if (actor.title !== spec.title) change.title = spec.title;
	if (actor.description !== spec.description) change.description = spec.description;
	if (withPrices && !hasSamePrices) {
		change.pricingInfos = [
			...(actor.pricingInfos ?? []),
			{ pricingModel: 'PAY_PER_EVENT', pricingPerEvent: { actorChargeEvents } },
		];
	}
	console.log(name, Object.keys(change).length ? JSON.stringify(change, null, 2) : 'up to date');
	if (shouldApply && Object.keys(change).length) {
		const updated = await api('PUT', `/acts/${id}`, change);
		console.log('  applied:', updated.title, JSON.stringify(updated.pricingInfos?.at(-1)));
	}
}
