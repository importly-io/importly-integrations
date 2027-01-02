import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };
import { VERSION } from '../src/client.js';
import {
	APIConnectionError,
	APIError,
	AuthenticationError,
	Importly,
	ImportlyError,
	InsufficientBalanceError,
	JobFailedError,
	RateLimitError,
	WaitTimeoutError,
	type ImportClipsResult,
	type ImportOptions,
	type ImportResult,
	type JobStatus,
	type Transcript,
} from '../src/index.js';

const URL_ = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const JOB = '95be812f-4a2c-410a-9fcb-3ca5b445cc44';

type Reply = { heldMs?: number; status?: number; body?: unknown; headers?: Record<string, string> } | Error | 'hang';
type Call = { at: number; method: string; path: string; headers: Headers; body: any; signal: AbortSignal };
let calls: Call[];

/** Answers each request with the next reply, and the last one from then on. */
const api = (...replies: Reply[]) => {
	calls = [];
	const startedAt = Date.now();
	const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
		calls.push({
			at: Date.now() - startedAt,
			method: init.method!,
			path: String(input).replace('https://api.importly.io', ''),
			headers: init.headers as Headers,
			body: init.body ? JSON.parse(String(init.body)) : undefined,
			signal: init.signal!,
		});
		const reply = replies[Math.min(calls.length, replies.length) - 1];
		if (reply === 'hang') {
			return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
		}
		if (reply instanceof Error) throw reply;
		if (reply.heldMs) await new Promise((resolve) => setTimeout(resolve, reply.heldMs));
		const payload = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
		return new Response(payload, { status: reply.status ?? 200, headers: reply.headers });
	};
	vi.stubGlobal('fetch', vi.fn(fetch));
};
const job = (data: object, headers?: Record<string, string>): Reply => ({ body: { success: true, data: { jobId: JOB, ...data } }, headers });
const queued = job({ status: 'queued', message: 'Queued.' });
const running = job({ status: 'running' });
const transcript = { text: 'All right', source: 'platform_captions', language: 'en', duration: 19, data: { segments: [{ start: 1.2, end: 3.36, text: 'All right' }] } };
const transcribed = job({ status: 'completed', result: transcript });
const file = { mediaUrl: 'https://storage.example.com/file.mp4', duration: 5 };
const imported = job({ status: 'completed', result: file });
const refused = (status: number, body: object = {}, headers?: Record<string, string>): Reply => ({ status, headers, body: { success: false, error: 'No.', ...body } });

/** Runs every timer, so waits take no time. */
const settle = async <T>(promise: PromiseLike<T>): Promise<T> => {
	const outcome = Promise.resolve(promise).then((value) => () => value, (error: unknown) => () => { throw error; });
	await vi.runAllTimersAsync();
	return (await outcome)();
};
const failure = async (promise: PromiseLike<unknown>): Promise<ImportlyError> =>
	settle(Promise.resolve(promise).then(() => { throw new Error('It should have failed'); }, (error) => error));

let importly: Importly;
beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(Math, 'random').mockReturnValue(0.5); // no jitter
	vi.stubEnv('IMPORTLY_API_KEY', 'test-key');
	vi.stubEnv('IMPORTLY_BASE_URL', '');
	importly = new Importly();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe('one call, finished result', () => {
	it('transcribes in one request when the job ends within the wait', async () => {
		api(transcribed);
		const result = await settle(importly.transcribe(URL_, { mode: 'captions', maxCostDollars: 0.01 }));
		expect(result).toEqual({ ...transcript, jobId: JOB });
		expectTypeOf(result).toEqualTypeOf<Transcript>();
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ method: 'POST', path: '/transcribe', body: { url: URL_, mode: 'captions', maxCostDollars: 0.01, wait: 30 } });
		expect(calls[0].headers.get('authorization')).toBe('Bearer test-key');
		expect(calls[0].headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
		expect(calls[0].headers.get('user-agent')).toBe(`importly-sdk/${packageJson.version}`);
	});

	it('checks again on a transcript that outlives the wait', async () => {
		api(running, running, transcribed);
		expect((await settle(importly.transcribe(URL_))).text).toBe('All right');
		expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /transcribe', `GET /transcribe/status?id=${JOB}&wait=30`, `GET /transcribe/status?id=${JOB}&wait=30`]);
	});

	it.each([
		['import', '/import', () => importly.import(URL_, { videoQuality: '1080p' }), { videoQuality: '1080p' }],
		['clip', '/import', () => importly.clip(URL_, { start: '38:26', end: 2330.5, maxCostDollars: 0.05 }), { clip: { start: '38:26', end: 2330.5 }, maxCostDollars: 0.05 }],
		['metadata', '/metadata', () => importly.metadata(URL_), {}],
		['basicMetadata', '/metadata/basic', () => importly.basicMetadata(URL_), {}],
		['collection', '/collection', () => importly.collection(URL_, { limit: 5 }), { limit: 5 }],
	])('%s submits, then checks its status, and asks the API to wait each time', async (_name, path, call, body) => {
		api(queued, running, job({ status: 'completed', result: { title: 'A title' } }));
		expect(await settle(call() as Promise<unknown>)).toEqual({ title: 'A title', jobId: JOB });
		expect(calls[0]).toMatchObject({ method: 'POST', path });
		expect(calls[0].body).toEqual({ url: URL_, ...body, wait: 30 });
		expect(calls.slice(1).map((c) => c.path)).toEqual([`${path}/status?id=${JOB}&wait=30`, `${path}/status?id=${JOB}&wait=30`]);
		expect(calls.slice(1).every((c) => !c.headers.has('idempotency-key'))).toBe(true);
	});

	it('returns every clip of an import with clips', async () => {
		const clips = [
			{ jobId: 'a', clip: { start: 0, end: 5 }, status: 'completed', result: file },
			{ jobId: 'b', clip: { start: 900, end: 930 }, status: 'failed', code: 'CLIP_OUT_OF_RANGE', message: 'Past the end.' },
		];
		api(queued, job({ status: 'running', clips: [] }), job({ status: 'completed', clips, failedClips: 1, totalCostInDollars: 0.01 }));
		const result = await settle(importly.import(URL_, { clips: [{ start: 0, end: 5 }, { start: 900, end: 930 }] }));
		expectTypeOf(result).toEqualTypeOf<ImportClipsResult>();
		expect(result).toEqual({ jobId: JOB, clips, failedClips: 1, totalCostInDollars: 0.01 });
	});

	it('types an import by what it was sent', async () => {
		api(imported);
		expectTypeOf(await settle(importly.import(URL_))).toEqualTypeOf<ImportResult>();
		expectTypeOf(await settle(importly.import(URL_, { videoQuality: '720p' }))).toEqualTypeOf<ImportResult>();
		expectTypeOf(await settle(importly.clip(URL_, { start: 1 }))).toEqualTypeOf<ImportResult>();
		const options: ImportOptions = {};
		expectTypeOf(await settle(importly.import(URL_, options))).toEqualTypeOf<ImportResult | ImportClipsResult>();
		// @ts-expect-error A quality the API doesn't have
		await settle(importly.import(URL_, { videoQuality: '8k' }));
	});

	it('waits for an import’s transcript, and returns the file without it when time runs out', async () => {
		const withoutText = job({ status: 'completed', result: { ...file, transcript: { status: 'running' } } });
		api(queued, withoutText, job({ status: 'completed', result: { ...file, transcript: { status: 'completed', ...transcript } } }));
		const done = await settle(importly.import(URL_, { includeTranscript: true }));
		expect(done.transcript).toMatchObject({ status: 'completed', text: 'All right' });

		api(queued, withoutText);
		const partial = await settle(importly.import(URL_, { includeTranscript: true, timeoutMs: 20_000 }));
		expect(partial).toMatchObject({ mediaUrl: file.mediaUrl, transcript: { status: 'running' } });
	});

	it('reads the balance', async () => {
		api({ body: { success: true, data: { balance: 2.97, currency: 'USD' } } });
		expect(await settle(importly.balance())).toEqual({ balance: 2.97, currency: 'USD' });
	});
});

describe('wait', () => {
	it('checks again a second after a request the API held, however long the job takes', async () => {
		const held = { ...(running as object), heldMs: 30_000 } as Reply;
		api(held, held, held, held, held, imported);
		await settle(importly.import(URL_));
		expect(calls.slice(1).map((call, index) => call.at - calls[index].at)).toEqual(Array(5).fill(31_000));
	});

	it('is shorter than the caller’s own timeout, and left out when that’s very short', async () => {
		api(transcribed);
		await settle(importly.transcribe(URL_, { timeoutMs: 15_000 }));
		expect(calls[0].body.wait).toBe(10);
		api(transcribed);
		await settle(importly.transcribe(URL_, { timeoutMs: 4_000 }));
		expect(calls[0].body).not.toHaveProperty('wait');
	});
});

describe('by job id', () => {
	it('start() returns the job at once, without wait', async () => {
		api(queued);
		const started = await settle(importly.start('transcribe', URL_, { mode: 'ai', webhookUrl: 'https://example.com/hook' }));
		expect(started).toEqual({ jobId: JOB, status: 'queued', message: 'Queued.' });
		expect(calls[0].body).toEqual({ url: URL_, mode: 'ai', webhookUrl: 'https://example.com/hook' });
	});

	it('get() returns a failed job instead of throwing it', async () => {
		api(job({ status: 'failed', code: 'VIDEO_PRIVATE', message: 'Private.' }));
		const status = await settle(importly.get('import', JOB));
		expectTypeOf(status).toEqualTypeOf<JobStatus<'import'>>();
		expect(status).toMatchObject({ status: 'failed', code: 'VIDEO_PRIVATE' });
	});

	it('wait() checks at once, then returns the result', async () => {
		api(running, transcribed);
		const result = await settle(importly.wait('transcribe', JOB));
		expectTypeOf(result).toEqualTypeOf<Transcript>();
		expect(result.text).toBe('All right');
		expect(calls[0].at).toBe(0);
	});
});

describe('polling', () => {
	it('slows down from 1 second to 10', async () => {
		api(queued, ...Array<Reply>(9).fill(running), imported);
		await settle(importly.import(URL_));
		const gaps = calls.slice(1).map((call, index) => call.at - calls[index].at);
		expect(gaps[0]).toBe(1000);
		expect(gaps[1]).toBe(1500);
		expect(gaps.at(-1)).toBe(10_000);
		expect([...gaps].sort((a, b) => a - b)).toEqual(gaps);
	});

	it('drops to its slowest when few status checks are left', async () => {
		api(queued, job({ status: 'running' }, { 'x-ratelimit-remaining': '12' }), imported);
		await settle(importly.import(URL_));
		expect(calls[2].at - calls[1].at).toBe(10_000);
	});

	it('waits out a rate limit for as long as it lasts', async () => {
		api(queued, ...Array<Reply>(8).fill(refused(429, { code: 'RATE_LIMITED', retryAfterSeconds: 20 })), imported);
		expect((await settle(importly.import(URL_))).mediaUrl).toBe(file.mediaUrl);
		expect(calls[3].at - calls[2].at).toBe(20_000);
	});

	it('survives a short outage', async () => {
		api(queued, refused(502), new TypeError('fetch failed'), refused(503), refused(503), imported);
		expect((await settle(importly.import(URL_))).mediaUrl).toBe(file.mediaUrl);
	});

	it('names the running job when it gives up on an outage', async () => {
		api(queued, refused(500, { code: 'INTERNAL_ERROR', requestId: 'req_1' }));
		expect(await failure(importly.import(URL_))).toMatchObject({ name: 'APIError', status: 500, jobId: JOB, requestId: 'req_1', retryable: true });
	});
});

describe('errors', () => {
	it('throws a failed job with everything the API said', async () => {
		api(queued, job({ status: 'failed', code: 'MAX_COST_EXCEEDED', message: 'Too much.', documentationUrl: 'https://www.importly.io/docs/errors/max-cost-exceeded', retryable: false, estimatedCostDollars: 0.42 }));
		const error = await failure(importly.import(URL_, { maxCostDollars: 0.05 }));
		expect(error).toBeInstanceOf(JobFailedError);
		expect(error).toMatchObject({ name: 'JobFailedError', message: 'Too much.', code: 'MAX_COST_EXCEEDED', retryable: false, jobId: JOB, documentationUrl: 'https://www.importly.io/docs/errors/max-cost-exceeded', details: { estimatedCostDollars: 0.42 } });
	});

	it('keeps retryable and retryAfterSeconds of a failed job, and doesn’t run it again', async () => {
		api(job({ status: 'failed', code: 'SOURCE_THROTTLED', message: 'Busy.', retryable: true, retryAfterSeconds: 600 }));
		expect(await failure(importly.transcribe(URL_))).toMatchObject({ retryable: true, retryAfterSeconds: 600 });
		expect(calls).toHaveLength(1);
	});

	it.each([
		[400, 'INVALID_URL', APIError],
		[401, 'UNAUTHORIZED', AuthenticationError],
		[402, 'INSUFFICIENT_BALANCE', InsufficientBalanceError],
		[404, 'NOT_FOUND', APIError],
		[422, 'IDEMPOTENCY_KEY_REUSED', APIError],
	])('%i %s is thrown at once', async (status, code, ErrorClass) => {
		api(refused(status, { code, documentationUrl: 'https://www.importly.io/docs/errors/x' }));
		const error = await failure(importly.import(URL_));
		expect(error).toBeInstanceOf(ErrorClass);
		expect(error).toBeInstanceOf(ImportlyError);
		expect(error).toMatchObject({ message: 'No.', code, status, retryable: false, documentationUrl: 'https://www.importly.io/docs/errors/x' });
		expect(calls).toHaveLength(1);
	});

	it('explains a missing key only when it’s needed, so a build without one works', async () => {
		vi.stubEnv('IMPORTLY_API_KEY', '');
		api(imported);
		const error = await failure(new Importly().import(URL_));
		expect(error).toBeInstanceOf(AuthenticationError);
		expect(error.message).toMatch(/Set IMPORTLY_API_KEY/);
		expect(calls).toHaveLength(0);
	});

	it('refuses NaN, which JSON would turn into no cap at all', async () => {
		api(imported);
		const error = await failure(importly.import(URL_, { maxCostDollars: Number(undefined) }));
		expect(error.message).toBe('maxCostDollars must be a number, not NaN.');
		expect((await failure(importly.clip(URL_, { start: NaN, end: 5 }))).message).toMatch(/clip\.start/);
		expect(calls).toHaveLength(0);
	});

	it('refuses a clip with no times, which would be the whole file', async () => {
		api(imported);
		expect((await failure(importly.clip(URL_, {}))).code).toBe('INVALID_REQUEST');
		expect(calls).toHaveLength(0);
	});

	it('says so when something else answers', async () => {
		api({ body: '<html>Welcome</html>' });
		expect(await failure(importly.balance())).toMatchObject({ name: 'APIConnectionError', status: 200 });
	});

	it('never shows the key', async () => {
		api(refused(401));
		const error = await failure(importly.balance());
		expect(inspect(importly, { depth: 9, showHidden: true }) + inspect(error, { depth: 9 }) + JSON.stringify(importly)).not.toContain('test-key');
	});
});

describe('retries', () => {
	it.each<[string, Reply]>([
		['a dropped connection', new TypeError('fetch failed')],
		['a 500', refused(500)],
		['a 503', refused(503)],
		['a request that never answers', 'hang'],
	])('sends a submit again after %s, with the same key and body', async (_name, reply) => {
		api(reply, transcribed);
		await settle(importly.transcribe(URL_));
		expect(calls).toHaveLength(2);
		expect(calls[1].headers.get('idempotency-key')).toBe(calls[0].headers.get('idempotency-key'));
		expect(calls[1].body).toEqual(calls[0].body);
	});

	it('uses a new key for each call, or the caller’s', async () => {
		api(transcribed);
		await settle(importly.transcribe(URL_));
		await settle(importly.transcribe(URL_));
		await settle(importly.transcribe(URL_, { idempotencyKey: 'row-42' }));
		const keys = calls.map((call) => call.headers.get('idempotency-key'));
		expect(keys[0]).not.toBe(keys[1]);
		expect(keys[2]).toBe('row-42');
		expect(calls[2].body).not.toHaveProperty('idempotencyKey');
	});

	it('gives up after maxRetries', async () => {
		api(new TypeError('fetch failed'));
		const error = await failure(importly.import(URL_));
		expect(error).toBeInstanceOf(APIConnectionError);
		expect(error).toMatchObject({ retryable: true, cause: expect.any(TypeError) });
		expect(calls).toHaveLength(3);
		api(refused(500));
		await failure(new Importly({ maxRetries: 0 }).import(URL_));
		expect(calls).toHaveLength(1);
	});

	it('waits Retry-After before submitting again', async () => {
		api(refused(429, { code: 'RATE_LIMITED' }, { 'retry-after': '7' }), transcribed);
		await settle(importly.transcribe(URL_));
		expect(calls[1].at).toBe(7000);
	});

	it('leaves a long rate limit to the caller', async () => {
		api(refused(429, { code: 'RATE_LIMITED', retryAfterSeconds: 300 }));
		const error = await failure(importly.transcribe(URL_));
		expect(error).toBeInstanceOf(RateLimitError);
		expect(error).toMatchObject({ retryable: true, retryAfterSeconds: 300 });
		expect(calls).toHaveLength(1);
	});
});

describe('timeoutMs and signal', () => {
	it('gives up waiting after timeoutMs and names the job', async () => {
		api(queued, running);
		const error = await failure(importly.import(URL_, { timeoutMs: 30_000 }));
		expect(error).toBeInstanceOf(WaitTimeoutError);
		expect(error).toMatchObject({ code: 'WAIT_TIMEOUT', jobId: JOB });
		expect(calls.at(-1)!.at).toBeLessThan(30_000);
	});

	it.each<[string, Reply]>([
		['a hanging status check', 'hang'],
		['a rate limit', refused(429, { retryAfterSeconds: 60 })],
	])('ends on time during %s', async (_name, reply) => {
		api(queued, reply);
		const startedAt = Date.now();
		expect(await failure(importly.import(URL_, { timeoutMs: 20_000 }))).toBeInstanceOf(WaitTimeoutError);
		expect(Date.now() - startedAt).toBe(20_000);
	});

	it('takes a default from the client', async () => {
		api(queued, running);
		const startedAt = Date.now();
		await failure(new Importly({ timeoutMs: 5_000 }).import(URL_));
		expect(Date.now() - startedAt).toBe(5_000);
	});

	it('stops with the signal’s reason, during a request, a pause, or before', async () => {
		for (const reply of ['hang', running] as Reply[]) {
			api(queued, reply);
			const controller = new AbortController();
			setTimeout(() => controller.abort(new Error('User left')), 1_500);
			const error = await failure(importly.import(URL_, { signal: controller.signal }));
			expect(error.message).toBe('User left');
			expect(calls.length).toBe(2);
		}
		api(queued);
		expect(await failure(importly.import(URL_, { signal: AbortSignal.abort() }))).toMatchObject({ name: 'AbortError' });
		expect(calls).toHaveLength(0);
	});
});

describe('collection', () => {
	const item = (id: string) => ({ id, url: `https://example.com/${id}`, title: id, duration: null, isLive: null, isCollection: false });
	const page = (ids: string[], nextCursor: string | null) => job({ status: 'completed', result: { collection: {}, items: ids.map(item), nextCursor, truncated: false, costInDollars: 0.003 } });
	const pages = () => api(queued, page(['a', 'b'], 'next'), queued, page(['c'], null));

	it('goes through every page', async () => {
		pages();
		const sizes = await settle((async () => {
			const found: number[] = [];
			for await (const { items } of importly.collection(URL_, { limit: 2 })) found.push(items.length);
			return found;
		})());
		expect(sizes).toEqual([2, 1]);
		const submits = calls.filter((call) => call.method === 'POST');
		expect(submits.map((call) => call.body)).toEqual([{ url: URL_, limit: 2, wait: 30 }, { url: URL_, limit: 2, cursor: 'next', wait: 30 }]);
		expect(submits[0].headers.get('idempotency-key')).not.toBe(submits[1].headers.get('idempotency-key'));
	});

	it('fetches only the pages you use', async () => {
		pages();
		const first = await settle((async () => {
			for await (const found of importly.collection(URL_).items()) return found.id;
			return undefined;
		})());
		expect(first).toBe('a');
		expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
	});

	it('awaits to one page, paid once however often it’s used', async () => {
		pages();
		const list = importly.collection(URL_, { cursor: 'here' });
		expect((await settle(list)).items).toHaveLength(2);
		expect((await settle(list)).nextCursor).toBe('next');
		expect(calls.filter((call) => call.method === 'POST').map((call) => call.body)).toEqual([{ url: URL_, cursor: 'here', wait: 30 }]);
	});
});

describe('runtimes', () => {
	it('calls a custom fetch on its own, not as a method', async () => {
		api(transcribed);
		const original = globalThis.fetch;
		let calledOn: unknown = 'never called';
		const strict = function (this: unknown, ...args: Parameters<typeof fetch>) {
			calledOn = this;
			return original(...args);
		};
		await settle(new Importly({ apiKey: ' other-key\n', fetch: strict }).transcribe(URL_));
		expect(calledOn).toBeUndefined();
		expect(calls[0].headers.get('authorization')).toBe('Bearer other-key');
	});

	it('has the package’s version', () => {
		expect(VERSION).toBe(packageJson.version);
	});
});
