/**
 * A small client for the Importly REST API. Every job is async: a POST starts it and returns a `jobId`,
 * then GET `<endpoint>/status?id=…` is polled until the status is `completed` or `failed`.
 * Polling, timeouts, retries and error mapping follow the Python SDK (`importly` on PyPI).
 */
import {
	APIConnectionError,
	ImportlyError,
	InternalServerError,
	JobTimeoutError,
	MissingAPIKeyError,
	RateLimitError,
	errorFromResponse,
	isRecord,
	jobFailedError,
	type JobType,
} from './errors.js';

export const VERSION = '0.1.0';
export const DEFAULT_BASE_URL = 'https://api.importly.io';
/** How long a tool call waits for its job, in ms. */
export const DEFAULT_TIMEOUT_MS = 600_000;
/** How long one HTTP request may take, in ms. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** Longest 429 wait that is retried rather than thrown, in ms. */
export const MAX_RETRY_WAIT_MS = 60_000;

export const SIGNUP_URL =
	'https://www.importly.io/login?mode=signup&utm_source=npm&utm_medium=readme&utm_campaign=ai-sdk';

const ENDPOINTS: Record<JobType, { start: string; status: string }> = {
	import: { start: '/import', status: '/import/status' },
	transcribe: { start: '/transcribe', status: '/transcribe/status' },
	metadata: { start: '/metadata', status: '/metadata/status' },
};

/** Poll intervals per job type, in ms (the Python SDK's defaults). */
const DEFAULT_POLL_INTERVAL_MS: Record<JobType, number> = {
	import: 3_000,
	transcribe: 3_000,
	metadata: 2_000,
};

const FINAL_STATUSES = new Set(['completed', 'failed']);

export interface ImportlyToolsOptions {
	/** Your Importly API key. Defaults to `process.env.IMPORTLY_API_KEY`. */
	apiKey?: string;
	/** Defaults to `process.env.IMPORTLY_BASE_URL`, then `https://api.importly.io`. */
	baseUrl?: string;
	/** How long a tool call waits for its job to finish, in ms. Default 600000 (10 minutes). */
	timeoutMs?: number;
	/** How often to check a running job, in ms. Default 3000 (2000 for metadata). */
	pollIntervalMs?: number;
	/** How long one HTTP request may take, in ms. Default 30000. */
	requestTimeoutMs?: number;
	/** Retries for rate limits, server errors and dropped connections. Default 2. */
	maxRetries?: number;
	/** A `fetch` to use instead of the global one. */
	fetch?: typeof globalThis.fetch;
}

export type Json = Record<string, unknown>;

export interface JobStatus extends Json {
	jobId: string;
	status: 'queued' | 'running' | 'completed' | 'failed';
	result?: unknown;
}

interface RequestOptions {
	query?: Record<string, string>;
	body?: Json;
	signal?: AbortSignal;
}

const readEnv = (name: string): string | undefined =>
	typeof process !== 'undefined' && process.env ? process.env[name] || undefined : undefined;

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
	new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		if (ms <= 0) return resolve();
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal?.reason);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});

/** Connection failures where nothing reached the server, so even a POST is safe to send again. */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

const causeCode = (error: unknown): string | undefined => {
	const cause = isRecord(error) ? (error as { cause?: unknown }).cause : undefined;
	return isRecord(cause) && typeof cause.code === 'string' ? cause.code : undefined;
};

export class ImportlyClient {
	private readonly options: ImportlyToolsOptions;

	constructor(options: ImportlyToolsOptions = {}) {
		this.options = options;
	}

	private get apiKey(): string {
		const key = this.options.apiKey || readEnv('IMPORTLY_API_KEY');
		if (!key) {
			throw new MissingAPIKeyError(
				`No Importly API key. Pass apiKey to importlyTools() or set IMPORTLY_API_KEY. Get one at ${SIGNUP_URL} (free to try, no card required).`,
				{ code: 'UNAUTHORIZED' },
			);
		}
		return key;
	}

	private get baseUrl(): string {
		return (this.options.baseUrl || readEnv('IMPORTLY_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/, '');
	}

	private get fetchImpl(): typeof globalThis.fetch {
		return this.options.fetch ?? globalThis.fetch;
	}

	/** One request, retried like the Python SDK: 429 for any method, 5xx and dropped connections for GET only. */
	async request(method: 'GET' | 'POST', path: string, { query, body, signal }: RequestOptions = {}): Promise<Json> {
		const apiKey = this.apiKey;
		const url = new URL(this.baseUrl + path);
		for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
		const maxRetries = Math.max(0, this.options.maxRetries ?? 2);
		const requestTimeoutMs = this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

		for (let attempt = 0; ; attempt++) {
			let error: unknown;
			try {
				return await this.send(method, url, apiKey, body, requestTimeoutMs, signal);
			} catch (caught) {
				error = caught;
			}
			if (signal?.aborted) throw signal.reason ?? error;
			const delay = attempt < maxRetries ? retryDelayMs(error, attempt, method) : undefined;
			if (delay === undefined) {
				if (error instanceof ImportlyError) throw error;
				throw new APIConnectionError(`Could not reach the Importly API: ${errorMessage(error)}`, { cause: error });
			}
			await sleep(delay, signal);
		}
	}

	private async send(
		method: string,
		url: URL,
		apiKey: string,
		body: Json | undefined,
		requestTimeoutMs: number,
		signal: AbortSignal | undefined,
	): Promise<Json> {
		const timeout = AbortSignal.timeout(requestTimeoutMs);
		const response = await this.fetchImpl(url, {
			method,
			headers: {
				Authorization: `Bearer ${apiKey}`,
				Accept: 'application/json',
				'User-Agent': `importly-ai-sdk/${VERSION}`,
				...(body ? { 'Content-Type': 'application/json' } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		});
		const text = await response.text();
		let parsed: unknown;
		try {
			parsed = text ? JSON.parse(text) : {};
		} catch {
			parsed = { error: text.slice(0, 500) || `HTTP ${response.status}` };
		}
		if (response.status >= 400 || (isRecord(parsed) && parsed.success === false)) {
			const data = isRecord(parsed) ? { ...parsed } : {};
			const retryAfter = response.headers.get('retry-after');
			if (data.retryAfterSeconds === undefined && retryAfter && Number.isFinite(Number(retryAfter))) {
				data.retryAfterSeconds = Number(retryAfter);
			}
			throw errorFromResponse(response.status >= 400 ? response.status : 500, data);
		}
		if (isRecord(parsed) && isRecord(parsed.data)) return parsed.data;
		return isRecord(parsed) ? parsed : {};
	}

	/** Start a job. Returns the `data` of the response: `jobId`, `status` and, for some jobs, the finished result. */
	async start(jobType: JobType, body: Json, signal?: AbortSignal): Promise<JobStatus> {
		const data = await this.request('POST', ENDPOINTS[jobType].start, { body, signal });
		if (typeof data.jobId !== 'string') {
			throw new ImportlyError(`Importly didn't return a jobId for the ${jobType} job.`);
		}
		return data as JobStatus;
	}

	async getJob(jobType: JobType, jobId: string, signal?: AbortSignal): Promise<JobStatus> {
		const data = await this.request('GET', ENDPOINTS[jobType].status, { query: { id: jobId }, signal });
		return { jobId, ...data } as JobStatus;
	}

	/** Poll until the job is final. Returns `result` or throws `JobFailedError` / `JobTimeoutError`. */
	async waitForJob(jobType: JobType, jobId: string, signal?: AbortSignal): Promise<Json> {
		const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const pollIntervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS[jobType];
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const status = await this.getJob(jobType, jobId, signal);
			if (FINAL_STATUSES.has(status.status)) return resultOrThrow(jobType, status);
			if (Date.now() + pollIntervalMs > deadline) {
				throw new JobTimeoutError(
					`The ${jobType} job ${jobId} is still ${status.status} after ${Math.round(timeoutMs / 1000)}s. It may still finish; try again later.`,
					{ jobId, jobType },
				);
			}
			await sleep(pollIntervalMs, signal);
		}
	}

	/** Start a job and wait for its result. */
	async run(jobType: JobType, body: Json, signal?: AbortSignal): Promise<{ jobId: string; result: Json }> {
		const job = await this.start(jobType, body, signal);
		if (FINAL_STATUSES.has(job.status)) return { jobId: job.jobId, result: resultOrThrow(jobType, job) };
		return { jobId: job.jobId, result: await this.waitForJob(jobType, job.jobId, signal) };
	}
}

const resultOrThrow = (jobType: JobType, status: JobStatus): Json => {
	if (status.status === 'failed') throw jobFailedError(jobType, status.jobId, status);
	return isRecord(status.result) ? status.result : {};
};

/** Ms to wait before retrying, or undefined to give up. */
const retryDelayMs = (error: unknown, attempt: number, method: string): number | undefined => {
	if (error instanceof RateLimitError) {
		const seconds = error.retryAfterSeconds;
		const wait = seconds !== undefined ? seconds * 1000 : 2 ** attempt * 1000;
		return wait <= MAX_RETRY_WAIT_MS ? wait : undefined;
	}
	const backoff = Math.min(500 * 2 ** attempt, 8_000);
	if (error instanceof ImportlyError) {
		// A POST that reached the server may already have started a (billed) job, so only GET retries a 5xx.
		return method === 'GET' && error instanceof InternalServerError ? backoff : undefined;
	}
	const code = causeCode(error);
	if (code && NOT_SENT_CODES.has(code)) return backoff;
	return method === 'GET' ? backoff : undefined;
};

const errorMessage = (error: unknown): string => {
	if (error instanceof Error) {
		const code = causeCode(error);
		return code ? `${error.message} (${code})` : error.message;
	}
	return String(error);
};
