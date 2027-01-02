import assert from 'node:assert/strict';
import { test } from 'node:test';

import { download, metadata, transcript } from '../src/actors.js';
import type { ChargeEvent } from '../src/billing.js';
import { ACTOR_EVENTS, EVENTS, importlyCap, minimumUsd, RunBudget } from '../src/billing.js';
import type { Json } from '../src/importly.js';
import type { RunContext, RunState } from '../src/run.js';
import { runActor } from '../src/run.js';

const SHARED_KEY = 'imp_live_shared_secret';
const prices = Object.fromEntries(Object.entries(EVENTS).map(([name, event]) => [name, event.usd]));

/** A fake Importly API. `jobs` maps a link to its final status; `inFlight` tracks overlap. */
function setup(
	input: Json,
	jobs: Record<string, Json | Json[]>,
	options: { maxTotalUsd?: number; spentUsd?: number; start?: { status: number; body: Json }; state?: RunState } = {},
) {
	const items: Json[] = [];
	const logs: string[] = [];
	const charges: [ChargeEvent, number, string][] = [];
	const bodies: Json[] = [];
	const auth = new Set<string>();
	let clock = 0;
	let saved: RunState | undefined;
	const fetchImpl = (async (target: URL | string, init?: RequestInit) => {
		const url = new URL(String(target));
		auth.add((init?.headers as Record<string, string>).Authorization);
		if (init?.method === 'POST') {
			if (options.start) {
				return new Response(JSON.stringify(options.start.body), { status: options.start.status });
			}
			const body = JSON.parse(String(init.body)) as Json;
			bodies.push(body);
			return Response.json({ success: true, data: { jobId: `job:${body.url}` } });
		}
		const jobId = url.searchParams.get('id')!;
		const job = jobs[jobId.slice(4)];
		const status = Array.isArray(job) ? (job.length > 1 ? job.shift() : job[0]) : job;
		return Response.json({ success: true, data: { jobId, ...status } });
	}) as typeof fetch;
	const context: RunContext = {
		input,
		billing: {
			apiKey: SHARED_KEY,
			maxTotalUsd: options.maxTotalUsd ?? Infinity,
			spentUsd: options.spentUsd ?? 0,
			prices,
			charge: async (event, count, key) => {
				charges.push([event, count, key]);
				return count;
			},
		},
		state: options.state,
		saveState: async (state) => {
			saved = structuredClone(state);
		},
		pushItem: async (item) => {
			items.push(item);
		},
		setStatus: async (message) => {
			logs.push(message);
		},
		log: (message) => {
			logs.push(message);
		},
		clientOptions: {
			fetch: fetchImpl,
			sleep: async (ms) => {
				clock += ms;
			},
			now: () => clock,
		},
	};
	return { context, items, logs, charges, bodies, auth, saved: () => saved };
}

const file = (cost: number, extra: Json = {}): Json => ({
	status: 'completed',
	result: { title: 'T', mediaUrl: 'https://f', costInDollars: cost, totalCostInDollars: cost, ...extra },
});
const A = 'https://a.example/1';
const B = 'https://a.example/2';
const C = 'https://a.example/3';

test('every price leaves at least our own after Apify keeps 20%', () => {
	for (const [name, event] of Object.entries(EVENTS)) {
		assert.ok(event.usd * 0.8 >= event.importlyUsd - 1e-9, name);
	}
	assert.deepEqual(Object.keys(ACTOR_EVENTS), [download.name, transcript.name, metadata.name]);
});

test('no key: charges the file by MB on Apify and hides our own prices', async () => {
	const run = setup({ urls: [A] }, { [A]: file(0.154) });
	const summary = await runActor(download, run.context);
	assert.deepEqual(summary, { total: 1, succeeded: 1, failed: 0 });
	assert.deepEqual(run.charges, [['downloaded-mb', 77, `job:${A}:downloaded-mb`]]);
	assert.equal(run.items[0].chargedUsd, 0.1925);
	assert.equal(run.items[0].costInDollars, undefined);
	assert.equal(run.items[0].totalCostInDollars, undefined);
	assert.equal(run.bodies[0].maxCostDollars, undefined);
	assert.deepEqual([...run.auth], [`Bearer ${SHARED_KEY}`]);
});

test('your own key is never charged on Apify, and its cap is sent as it is', async () => {
	const run = setup({ urls: [A], apiKey: 'imp_live_mine', maxCostDollars: '0.50' }, { [A]: file(0.154) }, { maxTotalUsd: 0.01 });
	await runActor(download, run.context);
	assert.deepEqual(run.charges, []);
	assert.deepEqual([...run.auth], ['Bearer imp_live_mine']);
	assert.equal(run.bodies[0].maxCostDollars, 0.5);
	assert.equal(run.items[0].costInDollars, 0.154);
});

test('an import waits for its transcript and charges both', async () => {
	const speech = { status: 'completed', source: 'importly', text: 'hi', costInDollars: 0.03 };
	const run = setup(
		{ urls: [A], includeTranscript: true },
		{ [A]: [file(0.01, { transcript: { status: 'running' } }), file(0.01, { transcript: speech })] },
	);
	await runActor(download, run.context);
	assert.deepEqual(run.charges.map(([event, count]) => [event, count]), [['downloaded-mb', 5], ['speech-minute', 3]]);
	assert.equal(run.items[0].chargedUsd, 0.05);
	assert.deepEqual(run.items[0].transcript, { status: 'completed', source: 'importly', text: 'hi' });
});

test('transcripts and metadata charge their own events', async () => {
	const captions = setup({ urls: [A] }, { [A]: { status: 'completed', result: { text: 'x', source: 'platform_captions', costInDollars: 0.003 } } });
	await runActor(transcript, captions.context);
	assert.deepEqual(captions.charges.map(([event, count]) => [event, count]), [['caption-transcript', 1]]);
	const lookup = setup({ urls: [A] }, { [A]: { status: 'completed', result: { title: 'T' } } });
	await runActor(metadata, lookup.context);
	assert.deepEqual(lookup.charges.map(([event, count]) => [event, count]), [['metadata-lookup', 1]]);
	assert.equal(lookup.items[0].chargedUsd, 0.004);
});

test('the cap we send never lets a job cost more than the run may charge', async () => {
	const run = setup({ urls: [A, B], maxConcurrency: 2 }, { [A]: file(0.4), [B]: file(0.4) }, { maxTotalUsd: 1.5, spentUsd: 0.5 });
	await runActor(download, run.context);
	assert.deepEqual(run.bodies.map((body) => body.maxCostDollars), [0.4, 0.4]);
	assert.equal(run.charges.reduce((sum, [event, count]) => sum + count * EVENTS[event].usd, 0), 1);
});

test('the lowest cap of every job type is one the API accepts', () => {
	const floors: ['import' | 'transcript', Json, number][] = [
		['import', {}, 0.01],
		['import', { includeTranscript: true }, 0.013],
		['import', { includeTranscript: true, transcriptMode: 'ai' }, 0.02],
		['import', { includeTranscript: true, transcriptSpeakerLabels: true }, 0.02],
		['transcript', { mode: 'auto' }, 0.003],
		['transcript', { mode: 'ai' }, 0.01],
		['transcript', { mode: 'auto', speakerLabels: true }, 0.01],
	];
	for (const [kind, body, floor] of floors) {
		const cap = importlyCap(kind, body, minimumUsd(kind, body));
		assert.ok(cap >= floor && cap < floor + 0.001, `${kind} ${JSON.stringify(body)}: ${cap}`);
	}
});

test('stops before a link the run can no longer pay for', async () => {
	const run = setup({ urls: [A, B, C], maxConcurrency: 1 }, { [A]: file(0.024), [B]: file(0.01), [C]: file(0.01) }, { maxTotalUsd: 0.04 });
	const summary = await runActor(download, run.context);
	assert.equal(run.bodies.length, 1);
	assert.equal(summary.limitReached, true);
	assert.equal(summary.succeeded, 1);
	assert.equal(summary.failMessage, undefined);

	const tooLow = setup({ urls: [A] }, {}, { maxTotalUsd: 0.005 });
	const refused = await runActor(download, tooLow.context);
	assert.match(refused.failMessage ?? '', /maximum charge is too low for one link/);
	assert.equal(tooLow.bodies.length, 0);
});

test('a link over the limit costs the price check, and says so in Apify prices', async () => {
	const over = {
		status: 'failed',
		code: 'MAX_COST_EXCEEDED',
		message: 'This import would cost about $0.128, more than your maxCostDollars of $0.01.',
		estimatedCostDollars: 0.128,
		costInDollars: 0.003,
	};
	const own = setup({ urls: [A], maxCostDollars: '0.05' }, { [A]: over });
	await runActor(download, own.context);
	assert.equal(own.bodies[0].maxCostDollars, 0.04);
	assert.deepEqual(own.charges.map(([event, count]) => [event, count]), [['price-check', 1]]);
	assert.equal(
		own.items[0].error,
		'This link would cost about $0.16, more than your "Max cost per link" of $0.05. Raise it, or pick a lower quality or audio only. Charged $0.004.',
	);
	assert.equal(own.items[0].estimatedCostDollars, undefined);

	const run = setup({ urls: [A] }, { [A]: over }, { maxTotalUsd: 0.1 });
	await runActor(download, run.context);
	assert.match(String(run.items[0].error), /more than the \$0\.10 this run had left for it/);
});

test('other failures are free', async () => {
	const run = setup({ urls: [A] }, { [A]: { status: 'failed', code: 'VIDEO_UNAVAILABLE', message: 'Gone.' } });
	await runActor(download, run.context);
	assert.deepEqual(run.charges, []);
	assert.equal(run.items[0].chargedUsd, 0);
});

test('a cap below the cheapest job fails without starting one', async () => {
	const run = setup({ urls: [A], maxCostDollars: '0.01' }, {});
	await runActor(download, run.context);
	assert.equal(run.bodies.length, 0);
	assert.match(String(run.items[0].error), /at least \$0\.0125/);
});

test("trouble with our account stops the run without showing the key or our balance", async () => {
	for (const start of [
		{ status: 402, body: { success: false, error: 'Insufficient balance: $0.02 left', code: 'INSUFFICIENT_BALANCE' } },
		{ status: 401, body: { success: false, error: 'Invalid API key', code: 'UNAUTHORIZED' } },
	]) {
		const run = setup({ urls: [A, B] }, {}, { start });
		const summary = await runActor(download, run.context);
		assert.match(summary.failMessage ?? '', /can't start new jobs/);
		assert.deepEqual(run.charges, []);
		assert.doesNotMatch(JSON.stringify([summary, run.items, run.logs]), /0\.02|imp_live_shared|rejected/);
	}
});

test("free plan: a key is needed, and the message says what a paid plan changes", async () => {
	const run = setup({ urls: [A] }, {});
	await runActor(download, { ...run.context, billing: undefined, isFreeApifyPlan: true });
	assert.equal(run.bodies.length, 0);
	assert.equal(run.items[0].status, 'api_key_required');
	assert.match(String(run.items[0].message), /Apify's free plan/);
});

test('a restarted run skips finished links and picks up the job in flight', async () => {
	const state: RunState = { done: { [A]: 'succeeded' }, jobs: { [B]: `job:${B}` } };
	const run = setup({ urls: [A, B] }, { [B]: file(0.01) }, { state });
	const summary = await runActor(download, run.context);
	assert.equal(run.bodies.length, 0);
	assert.deepEqual(run.items.map((item) => item.url), [B]);
	assert.deepEqual(summary, { total: 2, succeeded: 2, failed: 0 });
	assert.deepEqual(run.saved(), { done: { [A]: 'succeeded', [B]: 'succeeded' }, jobs: {} });
});

test('billed runs wait the full time, so a job we pay for is never dropped early', async () => {
	const running = Array.from({ length: 20 }, () => ({ status: 'running' }) as Json);
	const run = setup({ urls: [A], timeoutSecs: 10 }, { [A]: [...running, file(0.01)] });
	const summary = await runActor(download, run.context);
	assert.equal(summary.succeeded, 1);
});

test('the budget keeps reservations apart', () => {
	const budget = new RunBudget(1);
	assert.equal(budget.reserve(2, 0.01), 0.5);
	assert.equal(budget.reserve(1, 0.01), 0.5);
	assert.equal(budget.reserve(1, 0.01), undefined);
	budget.settle(0.5, 0.1);
	assert.ok(Math.abs(budget.reserve(1, 0.01)! - 0.4) < 1e-9);
});
