import { Actor, log } from 'apify';

import { ACTORS, actorNameFromEnv } from './actors.js';
import type { Json } from './importly.js';
import { runActor } from './run.js';

await Actor.init();

const name = actorNameFromEnv(process.env);
const actor = name ? ACTORS[name] : undefined;
if (!actor) {
	await Actor.fail(
		`Unknown Actor "${name ?? ''}". Set IMPORTLY_ACTOR to one of: ${Object.keys(ACTORS).join(', ')}`,
	);
} else {
	const input = ((await Actor.getInput()) ?? {}) as Json;
	const summary = await runActor(actor, {
		input,
		apiKeyFromEnv: process.env.IMPORTLY_API_KEY,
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
				(summary.failed ? `, ${summary.failed} failed (see the "error" field in the dataset)` : ''),
		);
	}
}
