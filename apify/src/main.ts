import { Actor, log } from 'apify';

import { ACTORS, actorNameFromEnv } from './actors.js';
import { ACTOR_EVENTS } from './billing.js';
import type { Json } from './importly.js';
import type { ApifyBilling, RunState } from './run.js';
import { runActor } from './run.js';

const STATE_KEY = 'RUN_STATE';

await Actor.init();

const name = actorNameFromEnv(process.env);
const actor = name ? ACTORS[name] : undefined;
if (!actor) {
	await Actor.fail(
		`Unknown Actor "${name ?? ''}". Set IMPORTLY_ACTOR to one of: ${Object.keys(ACTORS).join(', ')}`,
	);
} else {
	const input = ((await Actor.getInput()) ?? {}) as Json;
	const paidThroughApify = apifyBilling(actor.name);
	const isFreeApifyPlan = Boolean(paidThroughApify) && !isPaying();
	const summary = await runActor(actor, {
		input,
		apiKeyFromEnv: process.env.IMPORTLY_API_KEY,
		billing: isFreeApifyPlan ? undefined : paidThroughApify,
		isFreeApifyPlan,
		state: (await Actor.getValue<RunState>(STATE_KEY)) ?? undefined,
		saveState: async (state) => {
			await Actor.setValue(STATE_KEY, state);
		},
		pushItem: async (item) => {
			await Actor.pushData(item);
		},
		setStatus: async (message) => {
			await Actor.setStatusMessage(message);
		},
		log: (message) => log.info(message),
	});

	if (summary.failMessage) {
		await Actor.fail(summary.failMessage);
	} else if (summary.apiKeyMissing) {
		await Actor.exit('Add your Importly API key to run this Actor (see the dataset item).');
	} else {
		await Actor.exit(
			`Done: ${summary.succeeded} of ${summary.total} links succeeded` +
				(summary.failed ? `, ${summary.failed} failed (see the "error" field in the dataset)` : '') +
				(summary.limitReached ? ". Stopped at the run's maximum charge: raise it to process the rest" : ''),
		);
	}
}

/**
 * Apify pays us nothing for users on its free plan, so they bring their own key.
 * Our own account is on that plan: IMPORTLY_TEST_USER_ID lets it test the paid path.
 */
function isPaying(): boolean {
	const { userIsPaying, userId } = Actor.getEnv();
	if (['1', 'true'].includes(String(userIsPaying).toLowerCase())) return true;
	return Boolean(userId) && userId === process.env.IMPORTLY_TEST_USER_ID;
}

/** Only when the Store pricing covers every event, so a job on our account is never free. */
function apifyBilling(actorName: string): ApifyBilling | undefined {
	const apiKey = process.env.IMPORTLY_SHARED_API_KEY?.trim();
	if (!apiKey) return undefined;
	const manager = Actor.getChargingManager();
	const { isPayPerEvent, maxTotalChargeUsd, perEventPrices } = manager.getPricingInfo();
	const events = ACTOR_EVENTS[actorName];
	if (!isPayPerEvent || !events.every((event) => perEventPrices[event] > 0)) return undefined;
	return {
		apiKey,
		maxTotalUsd: maxTotalChargeUsd,
		spentUsd: events.reduce(
			(sum, event) => sum + manager.getChargedEventCount(event) * perEventPrices[event],
			0,
		),
		prices: perEventPrices,
		charge: async (eventName, count, idempotencyKey) =>
			(await Actor.charge({ eventName, count, idempotencyKey })).chargedCount,
	};
}
