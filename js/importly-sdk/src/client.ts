import { PATHS } from './endpoints.js';
import {
	APIConnectionError,
	APIError,
	AuthenticationError,
	ImportlyError,
	InsufficientBalanceError,
	JobFailedError,
	RateLimitError,
	WaitTimeoutError,
} from './errors.js';
import type {
	Balance,
	BasicMetadata,
	ClipRange,
	CollectionOptions,
	CollectionPage,
	ImportClipsResult,
	ImportOptions,
	ImportResult,
	JobOptions,
	JobResults,
	JobStatus,
	JobType,
	Metadata,
	MetadataOptions,
	RequestOptions,
	SubmittedJob,
	TranscribeOptions,
	Transcript,
	WaitOptions,
} from './types.js';

export const VERSION = '0.1.1';
const DEFAULT_BASE_URL = 'https://api.importly.io';
const KEY_URL =
	'https://www.importly.io/login?mode=signup&utm_source=npm&utm_medium=error&utm_campaign=importly-sdk';

const DEFAULT_TIMEOUT_MS = 600_000;
/** One HTTP request's limit, on top of the time it asks the API to wait. */
const REQUEST_TIMEOUT_MS = 30_000;
/** How long one request asks the API to wait for a job. */
const WAIT_SECONDS = 30;
/** Time left over after a `wait`, so its answer arrives before the caller's timeout. */
const WAIT_MARGIN_MS = 5_000;
const FIRST_POLL_MS = 1_000;
const MAX_POLL_MS = 10_000;
/** With fewer status checks than this left, polling drops to its slowest. */
const FEW_CHECKS_LEFT = 50;
/** A short outage shouldn't lose a job that's been running for minutes. */
const MIN_POLL_RETRIES = 5;
/** Longer waits than this are the caller's decision: the error says how long. */
const MAX_RETRY_WAIT_MS = 60_000;

export interface ImportlyOptions {
	/** Your API key. Default: the `IMPORTLY_API_KEY` environment variable. */
	apiKey?: string;
	/** Default: `https://api.importly.io`. */
	baseUrl?: string;
	/** How long a call waits for its job, in milliseconds. Default 10 minutes. */
	timeoutMs?: number;
	/** How often a refused or dropped request is sent again. Default 2. */
	maxRetries?: number;
	/** Use this instead of the global `fetch`. */
	fetch?: typeof globalThis.fetch;
}

type Json = Record<string, unknown>;

/** When to give up: the caller's time limit and abort signal. */
interface Limits {
	deadline: number;
	signal?: AbortSignal;
}

interface ApiRequest {
	method: 'GET' | 'POST';
	path: string;
	body?: Json;
	idempotencyKey?: string;
	/** Seconds the API was asked to hold the request. */
	waitSeconds?: number;
	/** Be patient: the job is running anyway, and giving up would lose it. Rate limits are waited out until the deadline. */
	isPoll?: boolean;
}

interface ApiResponse {
	data: Json;
	headers: Headers;
}

/**
 * The Importly API client. Use it on a server: your API key must never reach a browser or an app's users.
 *
 * ```ts
 * const importly = new Importly() // reads IMPORTLY_API_KEY
 * const { text } = await importly.transcribe(videoUrl)
 * ```
 */
export class Importly {
	// Private, so logging the client never prints the key
	readonly #apiKey: string | undefined;
	readonly #baseUrl: string;
	readonly #timeoutMs: number;
	readonly #maxRetries: number;
	readonly #fetch: typeof globalThis.fetch;

	constructor(options: ImportlyOptions = {}) {
		this.#apiKey = (options.apiKey ?? readEnv('IMPORTLY_API_KEY'))?.trim() || undefined;
		this.#baseUrl = (options.baseUrl ?? readEnv('IMPORTLY_BASE_URL') ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
		this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.#maxRetries = options.maxRetries ?? 2;
		// Called on its own, never as a method: some runtimes refuse a fetch with another `this`
		const customFetch = options.fetch;
		this.#fetch = (input, init) => (customFetch ?? globalThis.fetch)(input, init);
	}

	/** Turn a video or audio link into text, with the time of every line in `data.segments`. */
	transcribe(url: string, options: TranscribeOptions & RequestOptions = {}): Promise<Transcript> {
		return this.#run('transcribe', url, options);
	}

	/** Get the video or audio file: `mediaUrl` is a link valid for 7 days. With `clips`, one file for each part. */
	import(
		url: string,
		options: ImportOptions & RequestOptions & { clips: ClipRange[] },
	): Promise<ImportClipsResult>;
	import(url: string, options?: ImportOptions & RequestOptions & { clips?: undefined }): Promise<ImportResult>;
	import(url: string, options: ImportOptions & RequestOptions): Promise<JobResults['import']>;
	import(url: string, options: ImportOptions & RequestOptions = {}): Promise<JobResults['import']> {
		return this.#run('import', url, options);
	}

	/** Get just part of a video or audio file, cut to the frame. You pay for the part, not the whole file. */
	async clip(
		url: string,
		{ start, end, ...options }: ClipRange & Omit<ImportOptions, 'clip' | 'clips'> & RequestOptions,
	): Promise<ImportResult> {
		if (start === undefined && end === undefined) {
			throw invalidRequest('clip() needs a start or an end. For the whole file, use import().');
		}
		return this.#run('import', url, { ...options, clip: { start, end } }) as Promise<ImportResult>;
	}

	/** Title, description, uploader, stats and the cost of each download quality, without downloading. */
	metadata(url: string, options: MetadataOptions & RequestOptions = {}): Promise<Metadata> {
		return this.#run('metadata', url, options);
	}

	/** Just the title, duration, thumbnail and whether it's live. Faster than `metadata`. */
	basicMetadata(url: string, options: MetadataOptions & RequestOptions = {}): Promise<BasicMetadata> {
		return this.#run('basic-metadata', url, options);
	}

	/**
	 * List a playlist, channel, profile, album or podcast feed. `await` it for one page, or go through them all
	 * with `for await`. Each page is charged when it's fetched, so stopping early costs less.
	 */
	collection(url: string, options: CollectionOptions & WaitOptions = {}): CollectionPages {
		return new CollectionPages((cursor) => this.#run('collection', url, { ...options, cursor }), options.cursor);
	}

	/** Your remaining credit. */
	async balance(options: WaitOptions = {}): Promise<Balance> {
		const { data } = await this.#request({ method: 'GET', path: '/balance' }, this.#limits(options));
		return data as unknown as Balance;
	}

	/**
	 * Start a job and return its `jobId` without waiting for the result. Read it later with `wait` or `get`, or
	 * pass a `webhookUrl`.
	 */
	async start<T extends JobType>(
		type: T,
		url: string,
		options: JobOptions[T] & RequestOptions = {} as JobOptions[T],
	): Promise<SubmittedJob> {
		return (await this.#submit(type, url, options, this.#limits(options), 0)) as unknown as SubmittedJob;
	}

	/** A job's state right now. A failed job is returned, not thrown. */
	async get<T extends JobType>(type: T, jobId: string, options: WaitOptions = {}): Promise<JobStatus<T>> {
		const { data } = await this.#request(statusRequest(type, jobId), this.#limits(options));
		return data as unknown as JobStatus<T>;
	}

	/** Wait for a job you started, and return its result. */
	async wait<T extends JobType>(type: T, jobId: string, options: WaitOptions = {}): Promise<JobResults[T]> {
		return this.#finish(type, jobId, this.#limits(options));
	}

	async #run<T extends JobType>(
		type: T,
		url: string,
		options: JobOptions[T] & RequestOptions,
	): Promise<JobResults[T]> {
		const limits = this.#limits(options);
		const job = await this.#submit(type, url, options, limits, waitSecondsWithin(limits));
		return this.#finish(type, String(job.jobId), limits, job);
	}

	async #submit(type: JobType, url: string, options: object, limits: Limits, waitSeconds: number): Promise<Json> {
		// What's left over are the API's own fields, so ones newer than this version still get through
		const { timeoutMs, signal, idempotencyKey, wait, ...fields } = options as RequestOptions & { wait?: unknown };
		const body: Json = { ...fields, url, ...(waitSeconds > 0 ? { wait: waitSeconds } : {}) };
		refuseBadNumbers(body);
		const { data } = await this.#request(
			{
				method: 'POST',
				path: PATHS[type],
				body,
				// The same key on every attempt, so a repeat returns the first job and never charges twice
				idempotencyKey: idempotencyKey ?? globalThis.crypto.randomUUID(),
				waitSeconds,
			},
			limits,
		);
		return data;
	}

	/** Check the job, less and less often, until it ends or the time is up. */
	async #finish<T extends JobType>(type: T, jobId: string, limits: Limits, job?: Json): Promise<JobResults[T]> {
		let pollMs = FIRST_POLL_MS;
		for (;;) {
			if (job?.status === 'failed') throw jobFailed(type, jobId, job);
			if (job?.status === 'completed' && !isTranscriptRunning(job)) return resultOf(type, jobId, job);

			if (job) await sleep(Math.min(pollMs * (0.9 + Math.random() * 0.2), timeLeft(limits)), limits.signal);
			if (timeLeft(limits) <= 0) {
				// The file is there; only its transcript isn't, and its status says so
				if (job?.status === 'completed') return resultOf(type, jobId, job);
				throw waitTimedOut(type, jobId);
			}

			const waitSeconds = waitSecondsWithin(limits);
			const askedAt = Date.now();
			try {
				const response = await this.#request({ ...statusRequest(type, jobId, waitSeconds), isPoll: true }, limits);
				job = response.data;
				const checksLeft = Number(response.headers.get('x-ratelimit-remaining') ?? Infinity);
				// Slow down only when the API answers at once: a request it held is already a slow check
				const wasHeld = Date.now() - askedAt >= MAX_POLL_MS;
				pollMs = checksLeft < FEW_CHECKS_LEFT ? MAX_POLL_MS : wasHeld ? FIRST_POLL_MS : Math.min(pollMs * 1.5, MAX_POLL_MS);
			} catch (error) {
				if (!(error instanceof ImportlyError)) throw error;
				if (timeLeft(limits) > 0) throw withJobId(error, jobId);
				job ??= {};
			}
		}
	}

	/** One API call, sent again when that's safe and can help. */
	async #request(request: ApiRequest, limits: Limits): Promise<ApiResponse> {
		if (!this.#apiKey) {
			throw new AuthenticationError(
				`No Importly API key. Set IMPORTLY_API_KEY or pass { apiKey }. Get one at ${KEY_URL} (free to try, no card required).`,
				{ code: 'UNAUTHORIZED', documentationUrl: 'https://www.importly.io/docs/errors/unauthorized' },
			);
		}
		// Built outside the retries: a bad key, URL or body is a mistake in the code, not a dropped connection
		const url = new URL(this.#baseUrl + request.path).toString();
		const headers = new Headers({
			Authorization: `Bearer ${this.#apiKey}`,
			Accept: 'application/json',
			'User-Agent': `importly-sdk/${VERSION}`,
		});
		if (request.body) headers.set('Content-Type', 'application/json');
		if (request.idempotencyKey !== undefined) headers.set('Idempotency-Key', request.idempotencyKey);
		const init: RequestInit = {
			method: request.method,
			headers,
			body: request.body && JSON.stringify(request.body),
			...noStore(),
		};

		for (let attempt = 0; ; attempt++) {
			limits.signal?.throwIfAborted();
			const timeoutMs = Math.min(REQUEST_TIMEOUT_MS + (request.waitSeconds ?? 0) * 1000, timeLeft(limits));
			let error: ImportlyError;
			try {
				return await this.#send(url, init, timeoutMs, limits.signal);
			} catch (thrown) {
				if (!(thrown instanceof ImportlyError)) throw thrown;
				error = thrown;
			}

			if (!error.retryable) throw error;
			const isOutwaited = request.isPoll === true && error instanceof RateLimitError;
			const maxRetries = request.isPoll ? Math.max(this.#maxRetries, MIN_POLL_RETRIES) : this.#maxRetries;
			if (attempt >= maxRetries && !isOutwaited) throw error;

			const backoffMs = Math.min(500 * 2 ** attempt, MAX_POLL_MS) * (0.75 + Math.random() * 0.5);
			const delayMs = Math.max(backoffMs, (error.retryAfterSeconds ?? 0) * 1000);
			if (delayMs >= timeLeft(limits)) {
				// A poll ends as a timeout, which says the job is still running
				if (isOutwaited) await sleep(timeLeft(limits), limits.signal);
				throw error;
			}
			if (delayMs > MAX_RETRY_WAIT_MS && !isOutwaited) throw error;
			await sleep(delayMs, limits.signal);
		}
	}

	/** One HTTP request. Throws an `ImportlyError`, or the signal's reason when the caller aborted. */
	async #send(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<ApiResponse> {
		const controller = new AbortController();
		const abort = () => controller.abort(signal?.reason);
		signal?.addEventListener('abort', abort, { once: true });
		const timer = setTimeout(() => controller.abort(new Error('Timed out')), Math.max(timeoutMs, 0));
		let response: Response;
		let text: string;
		try {
			response = await this.#fetch(url, { ...init, signal: controller.signal });
			text = await response.text();
		} catch (cause) {
			signal?.throwIfAborted();
			throw connectionError(controller.signal.aborted ? "The Importly API didn't answer in time." : 'Could not reach the Importly API.', { cause });
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
		}

		const body = parseJson(text);
		if (!response.ok || body?.success === false) throw apiError(response, body ?? {});
		if (!isRecord(body?.data)) {
			throw connectionError("The response wasn't from the Importly API. Check baseUrl.", { status: response.status });
		}
		return { data: body.data, headers: response.headers };
	}

	#limits({ timeoutMs = this.#timeoutMs, signal }: WaitOptions): Limits {
		if (Number.isNaN(timeoutMs)) throw invalidRequest('timeoutMs must be a number of milliseconds.');
		return { deadline: Date.now() + timeoutMs, signal };
	}
}

/** A collection's pages: `await` for the first one, `for await` for all of them. */
export class CollectionPages implements PromiseLike<CollectionPage>, AsyncIterable<CollectionPage> {
	readonly #fetchPage: (cursor?: string) => Promise<CollectionPage>;
	readonly #cursor: string | undefined;
	#first: Promise<CollectionPage> | undefined;

	constructor(fetchPage: (cursor?: string) => Promise<CollectionPage>, cursor?: string) {
		this.#fetchPage = fetchPage;
		this.#cursor = cursor;
	}

	then<A = CollectionPage, B = never>(
		onFulfilled?: ((page: CollectionPage) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.#firstPage().then(onFulfilled, onRejected);
	}

	async *[Symbol.asyncIterator](): AsyncGenerator<CollectionPage, void, undefined> {
		let page = await this.#firstPage();
		yield page;
		while (page.nextCursor) {
			page = await this.#fetchPage(page.nextCursor);
			yield page;
		}
	}

	/** Every item of every page, fetching the next page when it's needed. */
	async *items(): AsyncGenerator<CollectionPage['items'][number], void, undefined> {
		for await (const page of this) yield* page.items;
	}

	// Fetched once, so using the same object twice isn't charged twice
	#firstPage(): Promise<CollectionPage> {
		this.#first ??= this.#fetchPage(this.#cursor);
		return this.#first;
	}
}

function statusRequest(type: JobType, jobId: string, waitSeconds = 0): ApiRequest {
	const query = new URLSearchParams({ id: jobId, ...(waitSeconds > 0 ? { wait: String(waitSeconds) } : {}) });
	return { method: 'GET', path: `${PATHS[type]}/status?${query}`, waitSeconds };
}

function apiError(response: Response, body: Json): APIError {
	const { status } = response;
	const ErrorClass =
		status === 401
			? AuthenticationError
			: status === 402
				? InsufficientBalanceError
				: status === 429
					? RateLimitError
					: APIError;
	const message = text(body.error) ?? text(body.message) ?? `The Importly API answered with HTTP ${status}.`;
	return new ErrorClass(message, {
		code: text(body.code),
		retryable: typeof body.retryable === 'boolean' ? body.retryable : status === 408 || status === 429 || status >= 500,
		retryAfterSeconds: seconds(body.retryAfterSeconds) ?? seconds(response.headers.get('retry-after')),
		documentationUrl: text(body.documentationUrl),
		jobId: text(body.jobId),
		status,
		requestId: text(body.requestId) ?? (status >= 500 ? (response.headers.get('x-request-id') ?? undefined) : undefined),
		details: body,
	});
}

function connectionError(message: string, options: { cause?: unknown; status?: number }): APIConnectionError {
	return new APIConnectionError(message, { code: 'CONNECTION_ERROR', retryable: true, ...options });
}

function invalidRequest(message: string): ImportlyError {
	return new ImportlyError(message, { code: 'INVALID_REQUEST' });
}

function jobFailed(type: JobType, jobId: string, job: Json): JobFailedError {
	return new JobFailedError(text(job.message) ?? `The ${type} job failed.`, {
		code: text(job.code),
		retryable: job.retryable === true,
		retryAfterSeconds: seconds(job.retryAfterSeconds),
		documentationUrl: text(job.documentationUrl),
		jobId,
		details: job,
	});
}

function waitTimedOut(type: JobType, jobId: string): WaitTimeoutError {
	return new WaitTimeoutError(
		`The ${type} job is still running after timeoutMs. It keeps going: get its result later with wait('${type}', '${jobId}').`,
		{ code: 'WAIT_TIMEOUT', jobId },
	);
}

/** The same error, naming the job that was being checked: it's still running. */
function withJobId(error: ImportlyError, jobId: string): ImportlyError {
	if (error.jobId) return error;
	return Object.defineProperty(error, 'jobId', { value: jobId, enumerable: true });
}

function resultOf<T extends JobType>(type: T, jobId: string, job: Json): JobResults[T] {
	if (isRecord(job.result)) return { ...job.result, jobId } as unknown as JobResults[T];
	if (type === 'import' && Array.isArray(job.clips)) {
		const { clips, failedClips, totalCostInDollars } = job;
		return { jobId, clips, failedClips, totalCostInDollars } as unknown as JobResults[T];
	}
	throw new ImportlyError(`The ${type} job completed without a result.`, { code: 'INTERNAL_ERROR', jobId, details: job });
}

/** An import's file can be ready before its transcript, which then shows up in the same status. */
function isTranscriptRunning(job: Json): boolean {
	return isRecord(job.result) && isRecord(job.result.transcript) && job.result.transcript.status === 'running';
}

/**
 * JSON turns NaN and Infinity into null, which the API reads as "not sent": a `maxCostDollars` of
 * `Number(undefined)` would silently mean no limit.
 */
function refuseBadNumbers(value: unknown, path = ''): void {
	if (typeof value === 'number' && !Number.isFinite(value)) throw invalidRequest(`${path} must be a number, not ${value}.`);
	if (typeof value !== 'object' || value === null) return;
	for (const [key, child] of Object.entries(value)) refuseBadNumbers(child, path ? `${path}.${key}` : key);
}

function timeLeft(limits: Limits): number {
	return limits.deadline - Date.now();
}

/** How long to ask the API to wait, leaving time for the answer to arrive. */
function waitSecondsWithin(limits: Limits): number {
	return Math.max(0, Math.min(WAIT_SECONDS, Math.floor((timeLeft(limits) - WAIT_MARGIN_MS) / 1000)));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const abort = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', abort);
			resolve();
		}, Math.max(ms, 0));
		signal?.addEventListener('abort', abort, { once: true });
	});
}

let noStoreInit: RequestInit | undefined;

/** Frameworks that cache fetch would answer every status check with the first one. Some runtimes refuse the option. */
function noStore(): RequestInit {
	if (!noStoreInit) {
		try {
			new Request('https://api.importly.io', { cache: 'no-store' });
			noStoreInit = { cache: 'no-store' };
		} catch {
			noStoreInit = {};
		}
	}
	return noStoreInit;
}

function readEnv(name: string): string | undefined {
	try {
		return globalThis.process?.env?.[name] || undefined;
	} catch {
		// Deno without permission to read the environment
		return undefined;
	}
}

function parseJson(value: string): Json | undefined {
	try {
		const parsed: unknown = JSON.parse(value);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function isRecord(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value !== '' ? value : undefined;
}

function seconds(value: unknown): number | undefined {
	if (value === null || value === undefined || value === '') return undefined;
	const number = Number(value);
	return Number.isFinite(number) && number >= 0 ? number : undefined;
}
