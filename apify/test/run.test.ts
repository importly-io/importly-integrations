import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	actorNameFromEnv,
	download,
	inConsoleTerms,
	metadata,
	readUrls,
	transcript,
} from '../src/actors.js';
import type { Json } from '../src/importly.js';
import { runActor } from '../src/run.js';

type Reply = { status: number; body: Json };

/** A fake Importly API: replies are taken in order per "METHOD path". */
function fakeApi(replies: Record<string, Reply[]>) {
	const calls: { method: string; path: string; body?: Json; auth?: string }[] = [];
	const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
		const url = new URL(String(input));
		const key = `${init?.method} ${url.pathname}`;
		calls.push({
			method: init?.method ?? 'GET',
			path: url.pathname + url.search,
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
			auth: (init?.headers as Record<string, string>)?.Authorization,
		});
		const queue = replies[key];
		const reply = queue && queue.length > 1 ? queue.shift()! : queue?.[0];
		if (!reply) throw new Error(`unexpected call ${key}`);
		return new Response(JSON.stringify(reply.body), { status: reply.status });
	}) as typeof fetch;
	return { fetchImpl, calls };
}

function context(input: Json, fetchImpl: typeof fetch) {
	const items: Json[] = [];
	let clock = 0;
	return {
		items,
		ctx: {
			input,
			pushItem: async (item: Json) => {
				items.push(item);
			},
			setStatus: async () => {},
			log: () => {},
			clientOptions: {
				fetch: fetchImpl,
				sleep: async (ms: number) => {
					clock += ms;
				},
				now: () => clock,
			},
		},
	};
}

const queued = (jobId: string): Reply => ({
	status: 200,
	body: { success: true, data: { jobId, status: 'queued' } },
});

test('download: sends the options, polls, and pushes one item per link', async () => {
	const api = fakeApi({
		'POST /import': [queued('job-1')],
		'GET /import/status': [
			{ status: 200, body: { success: true, data: { jobId: 'job-1', status: 'running' } } },
			{
				status: 200,
				body: {
					success: true,
					data: {
						jobId: 'job-1',
						status: 'completed',
						completedAt: '2026-11-27T10:00:00.000Z',
						result: {
							mediaUrl: 'https://storage.example.com/a.mp3',
							title: 'Me at the zoo',
							filename: 'Me at the zoo.mp3',
							fileSizeBytes: 120621,
							costInDollars: 0.01,
							totalCostInDollars: 0.01,
						},
					},
				},
			},
		],
	});
	const { items, ctx } = context(
		{
			apiKey: 'imp_live_test',
			urls: [' https://youtu.be/jNQXAC9IVRw ', 'https://youtu.be/jNQXAC9IVRw'],
			mediaType: 'audio',
			videoQuality: '1080p',
			audioQuality: 'high',
			audioFormat: 'original',
		},
		api.fetchImpl,
	);
	const summary = await runActor(download, ctx);

	assert.equal(summary.failMessage, undefined);
	assert.deepEqual(summary, { total: 1, succeeded: 1, failed: 0 });
	assert.deepEqual(api.calls[0].body, {
		url: 'https://youtu.be/jNQXAC9IVRw',
		includeVideo: false,
		audioQuality: 'high',
		audioFormat: 'original',
	});
	assert.equal(api.calls[0].auth, 'Bearer imp_live_test');
	assert.equal(api.calls[1].path, '/import/status?id=job-1');
	assert.equal(items.length, 1);
	assert.equal(items[0].status, 'completed');
	assert.equal(items[0].mediaUrl, 'https://storage.example.com/a.mp3');
	assert.equal(items[0].mediaUrlExpiresAt, '2026-12-04T10:00:00.000Z');
});

test('download: audio file type only with audio only; transcript options only with the transcript', () => {
	assert.deepEqual(
		download.buildBody('https://a.example/1', {
			mediaType: 'video',
			audioFormat: 'mp3',
			transcriptMode: 'captions',
			transcriptSpeakerLabels: true,
		}),
		{ url: 'https://a.example/1' },
	);
	assert.deepEqual(
		download.buildBody('https://a.example/1', {
			includeTranscript: true,
			transcriptMode: 'captions',
			transcriptLanguage: ' es ',
			transcriptSpeakerLabels: true,
		}),
		{
			url: 'https://a.example/1',
			includeTranscript: true,
			transcriptMode: 'captions',
			transcriptLanguage: 'es',
			transcriptSpeakerLabels: true,
		},
	);
	assert.equal(
		download.toItem('https://a.example/1', { jobId: 'j', result: { mimeType: 'audio/mpeg' } }, {})
			.mimeType,
		'audio/mpeg',
	);
});

test('transcript: sends mode auto by default and speaker labels when asked', () => {
	assert.deepEqual(transcript.buildBody('https://a.example/1', {}), {
		url: 'https://a.example/1',
		mode: 'auto',
	});
	assert.deepEqual(transcript.buildBody('https://a.example/1', { mode: 'ai', speakerLabels: true }), {
		url: 'https://a.example/1',
		mode: 'ai',
		speakerLabels: true,
	});
});

test('a bad API key stops the run with a clear message', async () => {
	const api = fakeApi({
		'POST /metadata': [
			{
				status: 401,
				body: { success: false, error: 'Invalid API key', code: 'UNAUTHORIZED' },
			},
		],
	});
	const { items, ctx } = context(
		{ apiKey: 'nope', urls: ['https://a.example/1', 'https://a.example/2'] },
		api.fetchImpl,
	);
	const summary = await runActor(metadata, ctx);

	assert.match(summary.failMessage ?? '', /rejected the API key/);
	assert.match(summary.failMessage ?? '', /utm_source=apify/);
	assert.equal(items.length, 0);
});

test('an empty balance stops the run', async () => {
	const api = fakeApi({
		'POST /transcribe': [
			{
				status: 402,
				body: { success: false, error: 'Insufficient balance', code: 'INSUFFICIENT_BALANCE' },
			},
		],
	});
	const { ctx } = context({ apiKey: 'k', urls: ['https://a.example/1'] }, api.fetchImpl);
	const summary = await runActor(transcript, ctx);
	assert.match(summary.failMessage ?? '', /balance is too low/);
});

test('a failed job becomes a failed item, and other links still run', async () => {
	const api = fakeApi({
		'POST /transcribe': [queued('bad'), queued('good')],
		'GET /transcribe/status': [
			{
				status: 200,
				body: {
					success: true,
					data: {
						jobId: 'bad',
						status: 'failed',
						message: 'Source video is unavailable.',
						code: 'VIDEO_UNAVAILABLE',
						documentationUrl: 'https://www.importly.io/docs/errors/media-unavailable',
						retryable: false,
					},
				},
			},
			{
				status: 200,
				body: {
					success: true,
					data: {
						jobId: 'good',
						status: 'completed',
						result: {
							text: 'hello',
							source: 'platform_captions',
							captionKind: 'manual',
							language: 'en',
							duration: 19,
							data: { segments: [{ start: 0, end: 1, text: 'hello' }] },
							costInDollars: 0.003,
						},
					},
				},
			},
		],
	});
	const { items, ctx } = context(
		{
			apiKey: 'k',
			urls: [{ url: 'https://a.example/gone' }, 'not a link', 'https://a.example/ok'],
			mode: 'captions',
			language: 'en',
			maxCostDollars: '$0.50',
			maxConcurrency: 1,
		},
		api.fetchImpl,
	);
	const summary = await runActor(transcript, ctx);

	assert.deepEqual(summary, { total: 3, succeeded: 1, failed: 2 });
	assert.deepEqual(api.calls[0].body, {
		url: 'https://a.example/gone',
		mode: 'captions',
		language: 'en',
		maxCostDollars: 0.5,
	});
	assert.equal(items[0].errorCode, 'VIDEO_UNAVAILABLE');
	assert.equal(items[0].jobId, 'bad');
	assert.equal(items[0].retryable, false);
	assert.equal(items[1].errorCode, 'INVALID_URL');
	assert.equal(items[2].source, 'captions');
	assert.deepEqual(items[2].segments, [{ start: 0, end: 1, text: 'hello' }]);
});

test('waits out a short rate limit, then gives up on a job that runs past the timeout', async () => {
	const api = fakeApi({
		'POST /metadata/basic': [
			{ status: 429, body: { success: false, code: 'RATE_LIMITED', retryAfter: 5 } },
			queued('slow'),
		],
		'GET /metadata/basic/status': [
			{ status: 200, body: { success: true, data: { jobId: 'slow', status: 'running' } } },
		],
	});
	const { items, ctx } = context(
		{ apiKey: 'k', urls: ['https://a.example/1'], detail: 'basic', timeoutSecs: 30 },
		api.fetchImpl,
	);
	const summary = await runActor(metadata, ctx);

	assert.equal(api.calls.filter((c) => c.method === 'POST').length, 2);
	assert.equal(items[0].errorCode, 'JOB_TIMEOUT');
	assert.equal(items[0].jobId, 'slow');
	assert.match(summary.failMessage ?? '', /All 1 links failed/);
});

test('metadata keeps the standard fields unless full detail is asked for', () => {
	const final = {
		jobId: 'm',
		result: {
			title: 'T',
			duration: 19,
			formats: [{}],
			view_count: 5,
			webpage_url: 'https://www.youtube.com/watch?v=x',
			webpage_url_domain: 'youtube.com',
			url: 'https://rr1.example/stream.webm',
			status: 'raw',
		},
	};
	const standard = metadata.toItem('https://a.example', final, {});
	assert.deepEqual(standard, {
		url: 'https://a.example',
		status: 'completed',
		jobId: 'm',
		title: 'T',
		duration: 19,
		view_count: 5,
		webpage_url: 'https://www.youtube.com/watch?v=x',
		platform: 'youtube.com',
	});
	const full = metadata.toItem('https://a.example', final, { detail: 'full' });
	assert.deepEqual(full.formats, [{}]);
	// The raw result's own url/status don't replace the item's.
	assert.equal(full.url, 'https://a.example');
	assert.equal(full.status, 'completed');

	// No webpage_url_domain (e.g. basic detail): the host of webpage_url.
	const basic = metadata.toItem(
		'https://a.example',
		{ jobId: 'b', result: { title: 'T', webpage_url: 'https://m.tiktok.com/@a/video/1' } },
		{ detail: 'basic' },
	);
	assert.equal(basic.platform, 'tiktok.com');
});

test('no API key: one item explaining how to get one, and the run succeeds', async () => {
	const noCalls = (async () => {
		throw new Error('no calls expected');
	}) as typeof fetch;
	for (const actor of [download, transcript, metadata]) {
		// Empty input, as in Apify's daily test of the default input.
		const empty = context({}, noCalls);
		const summary = await runActor(actor, empty.ctx);
		assert.equal(summary.failMessage, undefined);
		assert.equal(summary.apiKeyMissing, true);
		assert.equal(empty.items.length, 1);
		assert.equal(empty.items[0].status, 'api_key_required');
		assert.equal(empty.items[0].url, 'https://www.youtube.com/watch?v=jNQXAC9IVRw');
		assert.match(String(empty.items[0].message), /Add your Importly API key/);
		assert.match(String(empty.items[0].message), /no card required/);
		assert.match(String(empty.items[0].message), /utm_source=apify/);
	}
	const withUrl = context({ urls: ['https://a.example/1', 'https://a.example/2'] }, noCalls);
	await runActor(download, withUrl.ctx);
	assert.deepEqual(
		withUrl.items.map((item) => item.url),
		['https://a.example/1'],
	);
});

test('readUrls and actorNameFromEnv', () => {
	assert.deepEqual(readUrls({ urls: ['a', { url: 'b' }, '', 'a'], url: 'c' }), ['a', 'b', 'c']);
	assert.equal(
		actorNameFromEnv({ ACTOR_PATH_IN_DOCKER_CONTEXT: 'actors/importly-transcript' }),
		'importly-transcript',
	);
	assert.equal(actorNameFromEnv({ IMPORTLY_ACTOR: 'importly-metadata' }), 'importly-metadata');
});

test('error messages name the input fields, not REST parameters', async () => {
	const api = fakeApi({
		'POST /transcribe': [queued('t')],
		'GET /transcribe/status': [
			{
				status: 200,
				body: {
					success: true,
					data: {
						jobId: 't',
						status: 'failed',
						code: 'TRANSCRIPTION_PROVIDER_REQUIRED',
						message:
							'This video has no captions. Add "provider": "importly" to transcribe it with AI speech-to-text.',
						quote: { provider: 'importly', estimatedMinutes: 1, estimatedCostDollars: 0.01 },
					},
				},
			},
		],
	});
	const { items, ctx } = context(
		{ apiKey: 'k', urls: ['https://a.example/1'], mode: 'captions' },
		api.fetchImpl,
	);
	const summary = await runActor(transcript, ctx);
	assert.equal(
		items[0].error,
		'This video has no captions. Set "Transcript source" to "Captions, or speech-to-text when there are none" to transcribe it with speech-to-text (about $0.01 for this one).',
	);
	assert.doesNotMatch(summary.failMessage ?? '', /provider/);

	assert.equal(
		inConsoleTerms(
			'MAX_COST_EXCEEDED',
			"This import would cost about $0.044, more than your maxCostDollars of $0.01, so it wasn't downloaded. Charged $0.003 for the price check. Lower videoQuality, set includeVideo: false for audio only, drop includeTranscript, or raise maxCostDollars.",
		),
		'This import would cost about $0.044, more than your "Max cost per link" of $0.01, so it wasn\'t downloaded. Charged $0.003 for the price check. Lower "Video quality", pick "Audio only" in "What to download", turn off "Also get the transcript", or raise "Max cost per link".',
	);
	assert.equal(
		inConsoleTerms(
			'INSUFFICIENT_BALANCE',
			'Insufficient balance for estimated cost: this import needs about $0.40 and your balance is $0.10. At 360p it would cost about $0.08: set videoQuality to "360p", or add credits.',
		),
		'Insufficient balance for estimated cost: this import needs about $0.40 and your balance is $0.10. At 360p it would cost about $0.08: set "Video quality" to "360p", or add credits.',
	);
});
