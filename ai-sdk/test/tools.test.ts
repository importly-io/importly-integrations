import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	AuthenticationError,
	ImportlyClient,
	InvalidURLError,
	JobFailedError,
	JobTimeoutError,
	MissingAPIKeyError,
	compactTranscript,
	getMetadataTool,
	getTranscriptTool,
	importMediaTool,
	importlyTools,
} from '../src/index.js';

interface Call {
	method: string;
	url: URL;
	headers: Record<string, string>;
	body?: Record<string, unknown>;
}

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };

/** A fetch that answers from a queue of replies and records every request. */
const mockFetch = (...replies: Reply[]) => {
	const calls: Call[] = [];
	const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		calls.push({
			method: init?.method ?? 'GET',
			url: new URL(String(input)),
			headers: init?.headers as Record<string, string>,
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
		});
		const reply = replies.shift();
		if (!reply) throw new Error('unexpected request');
		return new Response(JSON.stringify(reply.body), {
			status: reply.status ?? 200,
			headers: { 'Content-Type': 'application/json', ...reply.headers },
		});
	});
	return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
};

const run = <T = any>(t: { execute?: (input: never, options: never) => unknown }, input: unknown): Promise<T> =>
	t.execute!(input as never, { toolCallId: 'call-1', messages: [], context: {} } as never) as Promise<T>;

const JOB = 'a824760e-ece1-4415-8838-ce2a7785ea6b';
const queued = { body: { success: true, data: { jobId: JOB, status: 'queued', message: 'queued' } } };
const running = { body: { success: true, data: { jobId: JOB, status: 'running' } } };
const base = { apiKey: 'test-key', pollIntervalMs: 0 };

describe('importMedia', () => {
	it('submits the import, polls until completed and returns the file', async () => {
		const { fetch, calls } = mockFetch(queued, running, {
			body: {
				success: true,
				data: {
					jobId: JOB,
					status: 'completed',
					result: {
						mediaUrl: 'https://storage.example.com/a.mp3?sig=1',
						title: 'Try something new for 30 days',
						duration: 207,
						filename: 'Try something new for 30 days.mp3',
						fileSizeBytes: 2353053,
						downloadedBytes: 2862445,
						audioCodec: 'mp3',
						mimeType: 'audio/mpeg',
						costInDollars: 0.01,
						totalCostInDollars: 0.01,
					},
				},
			},
		});
		const output = await run<Record<string, unknown>>(importMediaTool({ ...base, fetch }), {
			url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
			includeVideo: false,
		});

		expect(output).toEqual({
			jobId: JOB,
			mediaUrl: 'https://storage.example.com/a.mp3?sig=1',
			title: 'Try something new for 30 days',
			duration: 207,
			filename: 'Try something new for 30 days.mp3',
			fileSizeBytes: 2353053,
			audioCodec: 'mp3',
			mimeType: 'audio/mpeg',
			costInDollars: 0.01,
			totalCostInDollars: 0.01,
		});
		expect(calls.map((c) => `${c.method} ${c.url.pathname}${c.url.search}`)).toEqual([
			'POST /import',
			`GET /import/status?id=${JOB}`,
			`GET /import/status?id=${JOB}`,
		]);
		expect(calls[0].url.origin).toBe('https://api.importly.io');
		expect(calls[0].headers.Authorization).toBe('Bearer test-key');
		expect(calls[0].headers['Content-Type']).toBe('application/json');
		expect(calls[0].body).toEqual({ url: 'https://www.youtube.com/watch?v=UNP03fDSj1U', includeVideo: false });
	});

	it('passes clip through to the API unchanged', async () => {
		const { fetch, calls } = mockFetch(queued, {
			body: {
				success: true,
				data: {
					jobId: JOB,
					status: 'completed',
					result: {
						mediaUrl: 'https://storage.example.com/clip.mp4',
						duration: 85.25,
						clip: { start: 3735.25, end: 3820.5 },
						sourceDuration: 12601,
					},
				},
			},
		});
		const output = await run<Record<string, unknown>>(importMediaTool({ ...base, fetch }), {
			url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
			videoQuality: '1080p',
			clip: { start: 3735.25, end: '1:03:40.5' },
		});

		expect(calls[0].body).toEqual({
			url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
			videoQuality: '1080p',
			clip: { start: 3735.25, end: '1:03:40.5' },
		});
		expect(output.clip).toEqual({ start: 3735.25, end: 3820.5 });
		expect(output.sourceDuration).toBe(12601);
	});

	it('rejects keys in clip other than start and end', async () => {
		const t = importMediaTool({ ...base, fetch: mockFetch().fetch });
		const schema = t.inputSchema as unknown as { safeParse: (v: unknown) => { success: boolean } };
		expect(schema.safeParse({ url: 'https://x.com/a/status/1', clip: { start: 1, end: 2 } }).success).toBe(true);
		expect(schema.safeParse({ url: 'https://x.com/a/status/1', clip: { from: 1 } }).success).toBe(false);
		expect(schema.safeParse({ url: 'https://x.com/a/status/1', clip: { start: -1 } }).success).toBe(false);
	});

	it('throws JobFailedError with the code when the job fails', async () => {
		const { fetch } = mockFetch(queued, {
			body: {
				success: true,
				data: {
					jobId: JOB,
					status: 'failed',
					message: 'Source video is unavailable.',
					code: 'VIDEO_UNAVAILABLE',
					documentationUrl: 'https://www.importly.io/docs/errors/media-unavailable',
					retryable: false,
				},
			},
		});
		const error = await run(importMediaTool({ ...base, fetch }), { url: 'https://www.youtube.com/watch?v=gone' }).catch(
			(e) => e,
		);

		expect(error).toBeInstanceOf(JobFailedError);
		expect(error.code).toBe('VIDEO_UNAVAILABLE');
		expect(error.jobId).toBe(JOB);
		expect(error.jobType).toBe('import');
		expect(error.retryable).toBe(false);
		expect(error.message).toContain('Source video is unavailable.');
		expect(error.message).toContain('https://www.importly.io/docs/errors/media-unavailable');
	});

	it('throws JobTimeoutError when the job is still running at the deadline', async () => {
		const { fetch } = mockFetch(queued, running);
		const error = await run(importMediaTool({ ...base, fetch, timeoutMs: 0, pollIntervalMs: 1 }), {
			url: 'https://www.youtube.com/watch?v=slow',
		}).catch((e) => e);
		expect(error).toBeInstanceOf(JobTimeoutError);
		expect(error.jobId).toBe(JOB);
	});
});

describe('errors', () => {
	it('maps a 401 to AuthenticationError and does not retry it', async () => {
		const { fetch, calls } = mockFetch({
			status: 401,
			body: {
				success: false,
				error: 'Invalid API key',
				code: 'UNAUTHORIZED',
				documentationUrl: 'https://www.importly.io/docs/errors/unauthorized',
			},
		});
		const error = await run(getMetadataTool({ ...base, fetch }), { url: 'https://vimeo.com/76979871' }).catch((e) => e);

		expect(error).toBeInstanceOf(AuthenticationError);
		expect(error.status).toBe(401);
		expect(error.code).toBe('UNAUTHORIZED');
		expect(error.message).toContain('Invalid API key');
		expect(calls).toHaveLength(1);
	});

	it('maps a 400 INVALID_URL to InvalidURLError', async () => {
		const { fetch } = mockFetch({
			status: 400,
			body: { success: false, error: 'Invalid URL format', code: 'INVALID_URL' },
		});
		const error = await run(getMetadataTool({ ...base, fetch }), { url: 'https://example.com/not-media' }).catch(
			(e) => e,
		);
		expect(error).toBeInstanceOf(InvalidURLError);
	});

	it('throws MissingAPIKeyError when there is no key, without calling the API', async () => {
		vi.stubEnv('IMPORTLY_API_KEY', '');
		const { fetch, calls } = mockFetch();
		const error = await run(getMetadataTool({ fetch, pollIntervalMs: 0 }), { url: 'https://vimeo.com/76979871' }).catch(
			(e) => e,
		);
		expect(error).toBeInstanceOf(MissingAPIKeyError);
		expect(calls).toHaveLength(0);
		vi.unstubAllEnvs();
	});

	it('reads the key from IMPORTLY_API_KEY', async () => {
		vi.stubEnv('IMPORTLY_API_KEY', 'env-key');
		const { fetch, calls } = mockFetch(queued, {
			body: { success: true, data: { jobId: JOB, status: 'completed', result: { title: 'A' } } },
		});
		await run(getMetadataTool({ fetch, pollIntervalMs: 0 }), { url: 'https://vimeo.com/76979871' });
		expect(calls[0].headers.Authorization).toBe('Bearer env-key');
		vi.unstubAllEnvs();
	});
});

describe('retries', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('retries a 429 after retryAfterSeconds, for a POST too', async () => {
		const { fetch, calls } = mockFetch(
			{
				status: 429,
				body: { success: false, error: 'Rate limit exceeded', code: 'RATE_LIMITED', retryAfterSeconds: 2 },
			},
			{ body: { success: true, data: { jobId: JOB, status: 'completed', result: { title: 'A' } } } },
		);
		const client = new ImportlyClient({ ...base, fetch });
		const promise = client.start('metadata', { url: 'https://vimeo.com/76979871' });
		await vi.advanceTimersByTimeAsync(2_000);
		await expect(promise).resolves.toMatchObject({ jobId: JOB });
		expect(calls).toHaveLength(2);
	});

	it('retries a 5xx on a status poll but not on a POST', async () => {
		const serverError = {
			status: 500,
			body: { success: false, error: 'Internal server error', code: 'INTERNAL_ERROR' },
		};
		const post = mockFetch(serverError);
		await expect(
			new ImportlyClient({ ...base, fetch: post.fetch }).start('metadata', { url: 'https://vimeo.com/1' }),
		).rejects.toThrow('Internal server error');
		expect(post.calls).toHaveLength(1);

		const get = mockFetch(serverError, running);
		const promise = new ImportlyClient({ ...base, fetch: get.fetch }).getJob('metadata', JOB);
		await vi.advanceTimersByTimeAsync(500);
		await expect(promise).resolves.toMatchObject({ status: 'running' });
		expect(get.calls).toHaveLength(2);
	});
});

describe('getTranscript', () => {
	it('returns text and compact segments', async () => {
		const { fetch, calls } = mockFetch(
			{
				body: {
					success: true,
					data: { jobId: JOB, status: 'queued', message: 'Transcription has been queued for processing.' },
				},
			},
			{
				body: {
					success: true,
					data: {
						jobId: JOB,
						status: 'completed',
						result: {
							text: 'a few years ago I felt like I was stuck\nin a rut',
							source: 'platform_captions',
							captionKind: 'auto',
							language: 'en',
							duration: 207,
							data: {
								segments: [
									{ start: 16.119, end: 19, text: 'a few years ago I felt like I was stuck' },
									{ start: 19, end: 21.72, text: 'in a rut', words: [{ text: 'in', start: 19, end: 19.2 }] },
								],
							},
							costInDollars: 0.003,
						},
					},
				},
			},
		);
		const output = await run<Record<string, unknown>>(getTranscriptTool({ ...base, fetch }), {
			url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
			clip: { start: 60, end: '2:00' },
			language: 'en',
		});

		expect(calls[0].url.pathname).toBe('/transcribe');
		expect(calls[0].body).toEqual({
			url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
			clip: { start: 60, end: '2:00' },
			language: 'en',
		});
		expect(calls[1].url.pathname).toBe('/transcribe/status');
		expect(output).toEqual({
			jobId: JOB,
			text: 'a few years ago I felt like I was stuck\nin a rut',
			segments: [
				{ start: 16.12, end: 19, text: 'a few years ago I felt like I was stuck' },
				{ start: 19, end: 21.72, text: 'in a rut' },
			],
			language: 'en',
			duration: 207,
			source: 'platform_captions',
			costInDollars: 0.003,
		});
	});

	it('uses the result in the POST response when the job already finished', async () => {
		const { fetch, calls } = mockFetch({
			body: {
				success: true,
				data: {
					jobId: JOB,
					status: 'completed',
					result: {
						text: 'hi',
						source: 'importly',
						language: 'en',
						duration: 1,
						data: { segments: [{ start: 0, end: 1, text: 'hi', speaker: 'A' }] },
					},
				},
			},
		});
		const output = await run<Record<string, unknown>>(getTranscriptTool({ ...base, fetch }), {
			url: 'https://example.com/a.mp3',
			speakerLabels: true,
		});
		expect(calls).toHaveLength(1);
		expect(output.segments).toEqual([{ start: 0, end: 1, text: 'hi', speaker: 'A' }]);
	});

	it('throws JobFailedError for a failed transcription', async () => {
		const { fetch } = mockFetch(queued, {
			body: {
				success: true,
				data: {
					jobId: JOB,
					status: 'failed',
					message: 'This media has no captions.',
					code: 'TRANSCRIPTION_PROVIDER_REQUIRED',
					quote: { estimatedMinutes: 12, estimatedCostDollars: 0.12 },
					retryable: false,
				},
			},
		});
		const error = await run(getTranscriptTool({ ...base, fetch }), {
			url: 'https://www.youtube.com/watch?v=x',
			mode: 'captions',
		}).catch((e) => e);
		expect(error).toBeInstanceOf(JobFailedError);
		expect(error.code).toBe('TRANSCRIPTION_PROVIDER_REQUIRED');
		expect(error.raw.quote).toEqual({ estimatedMinutes: 12, estimatedCostDollars: 0.12 });
	});

	it('cuts long transcripts at maxTranscriptChars', () => {
		const segments = Array.from({ length: 10 }, (_, i) => ({ start: i, end: i + 1, text: `line ${i}` }));
		const output = compactTranscript(JOB, { text: segments.map((s) => s.text).join('\n'), data: { segments } }, 20);
		expect(output.text).toHaveLength(20);
		expect(output.segments).toHaveLength(2);
		expect(output.truncated).toEqual({ shownChars: 20, totalChars: 69, shownSegments: 2, totalSegments: 10 });
	});
});

describe('getMetadata', () => {
	it('returns the main fields in camelCase', async () => {
		const { fetch, calls } = mockFetch(queued, running, {
			body: {
				success: true,
				data: {
					jobId: JOB,
					status: 'completed',
					result: {
						id: 'UNP03fDSj1U',
						title: 'Try something new for 30 days - Matt Cutts',
						description: 'x'.repeat(3000),
						uploader: 'TED-Ed',
						uploader_id: '@TEDEd',
						upload_date: '20130405',
						duration: 207,
						view_count: 2653836,
						like_count: 32004,
						thumbnail: 'https://i.ytimg.com/vi/UNP03fDSj1U/maxresdefault.jpg',
						thumbnails: [{ id: '41', url: 'https://i.ytimg.com/a.webp' }],
						formats: [{ format_id: '18' }],
						subtitles: { en: [{ ext: 'vtt' }], live_chat: [] },
						chapters: [{ start_time: 0, end_time: 60.5, title: 'Intro' }],
						tags: ['goals'],
						categories: ['Education'],
						webpage_url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
						downloadOptions: { video: [], audio: [] },
					},
				},
			},
		});
		const output = await run<Record<string, unknown>>(getMetadataTool({ ...base, fetch }), {
			url: 'https://www.youtube.com/watch?v=UNP03fDSj1U',
		});

		expect(calls[0].url.pathname).toBe('/metadata');
		expect(calls[0].body).toEqual({ url: 'https://www.youtube.com/watch?v=UNP03fDSj1U' });
		expect(output).toMatchObject({
			jobId: JOB,
			id: 'UNP03fDSj1U',
			title: 'Try something new for 30 days - Matt Cutts',
			uploader: 'TED-Ed',
			uploaderId: '@TEDEd',
			uploadDate: '20130405',
			duration: 207,
			viewCount: 2653836,
			likeCount: 32004,
			captionLanguages: ['en'],
			chapters: [{ start: 0, end: 60.5, title: 'Intro' }],
			downloadOptions: { video: [], audio: [] },
		});
		expect((output.description as string).length).toBe(2001);
		expect(output).not.toHaveProperty('formats');
		expect(output).not.toHaveProperty('thumbnails');
	});
});

describe('importlyTools', () => {
	it('returns the three tools with descriptions and schemas', () => {
		const tools = importlyTools({ apiKey: 'k' });
		expect(Object.keys(tools)).toEqual(['importMedia', 'getTranscript', 'getMetadata']);
		for (const t of Object.values(tools)) {
			expect(typeof t.description).toBe('string');
			expect(t.inputSchema).toBeDefined();
			expect(typeof t.execute).toBe('function');
		}
	});

	it('uses baseUrl', async () => {
		const { fetch, calls } = mockFetch({
			body: { success: true, data: { jobId: JOB, status: 'completed', result: { title: 'A' } } },
		});
		await run(importlyTools({ ...base, fetch, baseUrl: 'https://staging.example.com/' }).getMetadata, {
			url: 'https://vimeo.com/1',
		});
		expect(calls[0].url.href).toBe('https://staging.example.com/metadata');
	});
});
