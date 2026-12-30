import * as original from 'youtube-transcript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as dropIn from '../src/index.js';

const { fetchTranscript, YoutubeTranscript, ImportlyError } = dropIn;

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;
let calls: { url: string; init: RequestInit & { headers: Record<string, string> } }[];

const api = (...replies: Reply[]) => {
	calls = [];
	vi.stubGlobal('fetch', async (url: string, init: (typeof calls)[number]['init']) => {
		calls.push({ url, init });
		const reply = replies[Math.min(calls.length, replies.length) - 1];
		if (reply instanceof Error) throw reply;
		return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: reply.headers });
	});
};
const job = (data: object): Reply => ({ body: { success: true, data: { jobId: 'job-1', ...data } } });
const done = job({
	status: 'completed',
	result: { language: 'en', data: { segments: [{ start: 1.2, end: 3.36, text: 'All right' }, { start: 5.318, end: 7.974, text: 'the cool thing' }] } },
});
const failed = (code: string, more: object = {}) => job({ status: 'failed', code, message: 'What went wrong.', ...more });
const body = (index = 0) => JSON.parse(String(calls[index].init.body));

// Run waits at once
const settle = async <T>(promise: Promise<T>): Promise<T> => {
	const outcome = promise.then((value) => () => value, (error: unknown) => () => { throw error; });
	await vi.runAllTimersAsync();
	return (await outcome)();
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubEnv('IMPORTLY_API_KEY', 'test-key');
	vi.stubEnv('IMPORTLY_BASE_URL', '');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('same interface as youtube-transcript', () => {
	it('exports everything the original does', () => {
		expect(Object.keys(dropIn)).toEqual(expect.arrayContaining(Object.keys(original)));
	});

	it('type-checks where the original does', () => {
		const swap: typeof original.fetchTranscript = fetchTranscript;
		const swapClass: Pick<typeof original.YoutubeTranscript, 'fetchTranscript'> = YoutubeTranscript;
		expect([swap, swapClass]).toHaveLength(2);
	});

	it('has the same error messages', () => {
		expect(new dropIn.YoutubeTranscriptTooManyRequestError().message).toBe(new original.YoutubeTranscriptTooManyRequestError().message);
		for (const name of ['YoutubeTranscriptVideoUnavailableError', 'YoutubeTranscriptDisabledError', 'YoutubeTranscriptNotAvailableError'] as const) {
			expect(new dropIn[name]('abc').message).toBe(new original[name]('abc').message);
		}
		expect(new dropIn.YoutubeTranscriptNotAvailableLanguageError('fr', ['en'], 'abc').message).toBe(
			new original.YoutubeTranscriptNotAvailableLanguageError('fr', ['en'], 'abc').message,
		);
	});

	it('returns the lines with times in milliseconds', async () => {
		api(done);
		expect(await fetchTranscript('jNQXAC9IVRw')).toEqual([
			{ text: 'All right', offset: 1200, duration: 2160, lang: 'en' },
			{ text: 'the cool thing', offset: 5318, duration: 2656, lang: 'en' },
		]);
		expect(await YoutubeTranscript.fetchTranscript('jNQXAC9IVRw')).toHaveLength(2);
	});
});

describe('the request', () => {
	it('asks for captions only, never speech-to-text', async () => {
		api(done);
		await fetchTranscript('jNQXAC9IVRw', { lang: 'de', apiKey: 'other-key' });
		expect(calls[0].url).toBe('https://api.importly.io/transcribe');
		expect(calls[0].init.headers.Authorization).toBe('Bearer other-key');
		expect(body()).toEqual({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', mode: 'captions', wait: 30, language: 'de' });
	});

	it.each([
		'https://www.youtube.com/watch?v=jNQXAC9IVRw&t=3',
		'https://youtu.be/jNQXAC9IVRw?si=x',
		'https://www.youtube.com/shorts/jNQXAC9IVRw',
		'https://www.youtube.com/embed/jNQXAC9IVRw',
	])('takes %s', async (url) => {
		api(done);
		await fetchTranscript(url);
		expect(body().url).toBe('https://www.youtube.com/watch?v=jNQXAC9IVRw');
	});

	it('refuses anything else before sending it', async () => {
		api(done);
		await expect(fetchTranscript('not a video')).rejects.toThrow(dropIn.YoutubeTranscriptError);
		expect(calls).toHaveLength(0);
	});

	it('does not use a fetch that was passed for YouTube', async () => {
		api(done);
		const proxied = vi.fn();
		await fetchTranscript('jNQXAC9IVRw', { fetch: proxied });
		expect(proxied).not.toHaveBeenCalled();
	});

	it('polls when the job needs longer than the first request', async () => {
		api(job({ status: 'queued' }), job({ status: 'running' }), done);
		expect(await settle(fetchTranscript('jNQXAC9IVRw'))).toHaveLength(2);
		expect(calls[2].url).toBe('https://api.importly.io/transcribe/status?id=job-1');
	});

	it('gives up on a job that never finishes', async () => {
		api(job({ status: 'running' }));
		await expect(settle(fetchTranscript('jNQXAC9IVRw'))).rejects.toThrow('Timed out');
	});
});

describe('errors about the video', () => {
	it.each([
		['VIDEO_UNAVAILABLE', {}, undefined, dropIn.YoutubeTranscriptVideoUnavailableError],
		['VIDEO_PRIVATE', {}, undefined, dropIn.YoutubeTranscriptVideoUnavailableError],
		['CAPTIONS_NOT_AVAILABLE', {}, undefined, dropIn.YoutubeTranscriptDisabledError],
		['CAPTIONS_NOT_AVAILABLE', {}, 'fr', dropIn.YoutubeTranscriptDisabledError],
		['CAPTIONS_NOT_AVAILABLE', { availableCaptionLanguages: ['en', 'de'] }, 'fr', dropIn.YoutubeTranscriptNotAvailableLanguageError],
		['AGE_RESTRICTED', {}, undefined, dropIn.YoutubeTranscriptError],
		['SOURCE_THROTTLED', {}, undefined, dropIn.YoutubeTranscriptError],
	])('%s %o with lang %s', async (code, more, lang, expected) => {
		api(failed(code, more));
		const error = await fetchTranscript('jNQXAC9IVRw', { lang }).catch((caught: unknown) => caught);
		expect((error as Error).constructor).toBe(expected);
		if (expected === dropIn.YoutubeTranscriptNotAvailableLanguageError) expect((error as Error).message).toContain('en, de');
		if (expected === dropIn.YoutubeTranscriptError) expect((error as Error).message).toContain('What went wrong.');
	});
});

describe('errors about the account or connection', () => {
	const caught = (promise: Promise<unknown>) => settle(promise).catch((error: unknown) => error as InstanceType<typeof ImportlyError>);

	it('says where to get a key when there is none', async () => {
		vi.stubEnv('IMPORTLY_API_KEY', '');
		api(done);
		await expect(fetchTranscript('jNQXAC9IVRw')).rejects.toThrow(/IMPORTLY_API_KEY.*importly\.io\/login/);
		expect(calls).toHaveLength(0);
	});

	it.each([[401, 'UNAUTHORIZED'], [402, 'INSUFFICIENT_BALANCE']])('%i is not a video without captions, and is not retried', async (status, code) => {
		api({ status, body: { success: false, error: 'No.', code } });
		const error = await caught(fetchTranscript('jNQXAC9IVRw'));
		expect(error).toBeInstanceOf(ImportlyError);
		expect(error).not.toBeInstanceOf(dropIn.YoutubeTranscriptError);
		expect(error).toMatchObject({ status, code, message: 'No.' });
		expect(calls).toHaveLength(1);
	});

	it('waits as long as a rate limit says', async () => {
		api({ status: 429, body: { error: 'Slow down', code: 'RATE_LIMITED', retryAfterSeconds: 7 } }, done);
		const start = Date.now();
		expect(await settle(fetchTranscript('jNQXAC9IVRw'))).toHaveLength(2);
		expect(Date.now() - start).toBeGreaterThanOrEqual(7_000);
	});

	it('does not wait minutes for a rate limit', async () => {
		api({ status: 429, body: { error: 'Slow down', code: 'RATE_LIMITED', retryAfterSeconds: 600 } });
		expect(await caught(fetchTranscript('jNQXAC9IVRw'))).toMatchObject({ code: 'RATE_LIMITED' });
		expect(calls).toHaveLength(1);
	});

	it('retries a dropped connection with the same idempotency key, so it is charged once', async () => {
		api(new TypeError('fetch failed'), { status: 502, body: {} }, done);
		expect(await settle(fetchTranscript('jNQXAC9IVRw'))).toHaveLength(2);
		const keys = calls.map((call) => call.init.headers['Idempotency-Key']);
		expect(keys[0]).toBeTruthy();
		expect(new Set(keys).size).toBe(1);
	});

	it('reports a connection that stays down', async () => {
		api(new TypeError('fetch failed'));
		expect(await caught(fetchTranscript('jNQXAC9IVRw'))).toBeInstanceOf(ImportlyError);
		expect(calls).toHaveLength(3);
	});
});

it('sends the version it is published as', async () => {
	api(done);
	await fetchTranscript('jNQXAC9IVRw');
	const { default: pkg } = await import('../package.json', { with: { type: 'json' } });
	expect(calls[0].init.headers['User-Agent']).toBe(`youtube-transcript-importly/${pkg.version}`);
});
