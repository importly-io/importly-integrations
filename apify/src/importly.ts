/**
 * A small client for the Importly REST API (https://api.importly.io), shared by
 * the three Actors. Every job is async: POST starts it, GET <kind>/status polls it.
 * Responses use `{ success, data }` or `{ success: false, error, code, documentationUrl }`.
 */

export const BASE_URL = 'https://api.importly.io';

export const SIGNUP_URL =
	'https://www.importly.io/?utm_source=apify&utm_medium=store&utm_campaign=apify-actors';

export type JobKind = 'import' | 'transcript' | 'metadata' | 'basicMetadata';

export const JOB_ENDPOINTS: Record<JobKind, { start: string; status: string }> = {
	import: { start: '/import', status: '/import/status' },
	transcript: { start: '/transcribe', status: '/transcribe/status' },
	metadata: { start: '/metadata', status: '/metadata/status' },
	basicMetadata: { start: '/metadata/basic', status: '/metadata/basic/status' },
};

export type Json = Record<string, unknown>;

export interface ClientOptions {
	apiKey: string;
	/** Sent as the User-Agent, so the API can tell Actor traffic apart. */
	client: string;
	baseUrl?: string;
	fetch?: typeof fetch;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}

/**
 * An error from the API or a failed job. `fatal` errors (bad key, no balance)
 * would fail every other link the same way, so the run stops on them.
 */
export class ImportlyError extends Error {
	readonly code: string;
	readonly httpStatus?: number;
	readonly documentationUrl?: string;
	readonly jobId?: string;
	readonly fatal: boolean;
	readonly details: Json;

	constructor(
		message: string,
		options: {
			code: string;
			httpStatus?: number;
			documentationUrl?: string;
			jobId?: string;
			fatal?: boolean;
			details?: Json;
		},
	) {
		super(message);
		this.name = 'ImportlyError';
		this.code = options.code;
		this.httpStatus = options.httpStatus;
		this.documentationUrl = options.documentationUrl;
		this.jobId = options.jobId;
		this.fatal = options.fatal ?? false;
		this.details = options.details ?? {};
	}
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The longest we wait out a rate limit before giving up on a link. */
const MAX_RATE_LIMIT_WAIT_MS = 120_000;
const MAX_SERVER_ERROR_RETRIES = 3;

export class ImportlyClient {
	private readonly apiKey: string;
	private readonly client: string;
	private readonly baseUrl: string;
	private readonly fetchImpl: typeof fetch;
	readonly sleep: (ms: number) => Promise<void>;
	readonly now: () => number;

	constructor(options: ClientOptions) {
		this.apiKey = options.apiKey;
		this.client = options.client;
		this.baseUrl = options.baseUrl ?? BASE_URL;
		this.fetchImpl = options.fetch ?? fetch;
		this.sleep = options.sleep ?? defaultSleep;
		this.now = options.now ?? Date.now;
	}

	/** Calls the API and returns `data`. Retries rate limits and server errors a few times. */
	async request(
		method: 'GET' | 'POST',
		path: string,
		options: { body?: Json; query?: Record<string, string> } = {},
	): Promise<Json> {
		const url = new URL(path, this.baseUrl);
		for (const [key, value] of Object.entries(options.query ?? {})) {
			url.searchParams.set(key, value);
		}

		let serverErrors = 0;
		let rateLimitWaitedMs = 0;
		while (true) {
			let response: Response;
			try {
				response = await this.fetchImpl(url, {
					method,
					headers: {
						Authorization: `Bearer ${this.apiKey}`,
						'Content-Type': 'application/json',
						Accept: 'application/json',
						'User-Agent': this.client,
					},
					body: options.body ? JSON.stringify(options.body) : undefined,
				});
			} catch (error) {
				if (serverErrors++ < MAX_SERVER_ERROR_RETRIES) {
					await this.sleep(2000 * serverErrors);
					continue;
				}
				throw new ImportlyError(`Couldn't reach the Importly API: ${(error as Error).message}`, {
					code: 'NETWORK_ERROR',
				});
			}

			const body = (await response.json().catch(() => ({}))) as Json;

			if (response.ok && body.success !== false) return (body.data ?? {}) as Json;

			if (response.status === 429) {
				const retryAfterMs = Math.max(1, Number(body.retryAfter ?? 10)) * 1000;
				if (rateLimitWaitedMs + retryAfterMs <= MAX_RATE_LIMIT_WAIT_MS) {
					rateLimitWaitedMs += retryAfterMs;
					await this.sleep(retryAfterMs);
					continue;
				}
			}

			if (response.status >= 500 && serverErrors++ < MAX_SERVER_ERROR_RETRIES) {
				await this.sleep(2000 * serverErrors);
				continue;
			}

			throw apiError(response.status, body);
		}
	}

	async startJob(kind: JobKind, body: Json): Promise<string> {
		const data = await this.request('POST', JOB_ENDPOINTS[kind].start, { body });
		const jobId = data.jobId;
		if (typeof jobId !== 'string' || !jobId) {
			throw new ImportlyError('The Importly API did not return a job ID', {
				code: 'INTERNAL_ERROR',
			});
		}
		return jobId;
	}

	async getStatus(kind: JobKind, jobId: string): Promise<Json> {
		return this.request('GET', JOB_ENDPOINTS[kind].status, { query: { id: jobId } });
	}

	/**
	 * Starts a job and polls it until it's `completed` (returns the status data)
	 * or `failed` (throws). Throws JOB_TIMEOUT, with the job ID, when it runs past the timeout.
	 * With `jobId` it picks up that job instead of starting one.
	 */
	async runJob(
		kind: JobKind,
		body: Json,
		options: {
			timeoutSecs: number;
			pollIntervalSecs?: number;
			jobId?: string;
			onStarted?: (jobId: string) => Promise<void>;
			/** An import can finish before its transcript does: wait for that too. */
			waitForTranscript?: boolean;
		},
	): Promise<Json> {
		const jobId = options.jobId ?? (await this.startJob(kind, body));
		if (!options.jobId) await options.onStarted?.(jobId);
		const deadline = this.now() + options.timeoutSecs * 1000;
		// Short jobs (captions, metadata) usually finish in a few seconds.
		let intervalMs = 2000;
		const maxIntervalMs = (options.pollIntervalSecs ?? 5) * 1000;

		while (true) {
			const status = await this.getStatus(kind, jobId);
			if (status.status === 'completed') {
				const result = (status.result ?? {}) as Json;
				const isTranscribing =
					options.waitForTranscript && ((result.transcript ?? {}) as Json).status === 'running';
				if (!isTranscribing || this.now() + intervalMs > deadline) return { ...status, jobId };
			}
			if (status.status === 'failed') throw jobFailedError(jobId, status);

			if (this.now() + intervalMs > deadline) {
				throw new ImportlyError(
					`The job was still running after ${options.timeoutSecs} seconds. It keeps running on Importly: raise "Timeout per link" and run again, or read it later from GET ${BASE_URL}${JOB_ENDPOINTS[kind].status}?id=${jobId}.`,
					{ code: 'JOB_TIMEOUT', jobId },
				);
			}
			await this.sleep(intervalMs);
			intervalMs = Math.min(intervalMs * 1.5, maxIntervalMs);
		}
	}
}

function apiError(httpStatus: number, body: Json): ImportlyError {
	const code = typeof body.code === 'string' ? body.code : `HTTP_${httpStatus}`;
	const documentationUrl =
		typeof body.documentationUrl === 'string' ? body.documentationUrl : undefined;
	const apiMessage =
		typeof body.error === 'string' ? body.error : `Importly returned ${httpStatus}`;

	if (httpStatus === 401) {
		return new ImportlyError(
			`Importly rejected the API key (${apiMessage}). Copy your key from https://www.importly.io/dashboard/api-key and paste it into "Importly API key". No key yet? Importly is free to try, no card required: ${SIGNUP_URL}`,
			{ code: 'UNAUTHORIZED', httpStatus, documentationUrl, fatal: true },
		);
	}
	if (httpStatus === 402) {
		return new ImportlyError(
			`Your Importly balance is too low to start this job (${apiMessage}). Add credits at https://www.importly.io/dashboard/billing and run again.`,
			{ code: 'INSUFFICIENT_BALANCE', httpStatus, documentationUrl, fatal: true },
		);
	}
	if (code === 'INVALID_URL') {
		return new ImportlyError(
			`${apiMessage}. Use a full public link, e.g. https://www.youtube.com/watch?v=...`,
			{
				code,
				httpStatus,
				documentationUrl,
			},
		);
	}
	return new ImportlyError(apiMessage, { code, httpStatus, documentationUrl });
}

function jobFailedError(jobId: string, status: Json): ImportlyError {
	const code = typeof status.code === 'string' ? status.code : 'JOB_FAILED';
	const message = typeof status.message === 'string' ? status.message : 'The Importly job failed';
	const details: Json = {};
	for (const key of [
		'retryable',
		'costInDollars',
		'estimatedCostDollars',
		'balanceDollars',
		'affordableVideoQuality',
		'quote',
	]) {
		if (status[key] !== undefined) details[key] = status[key];
	}
	return new ImportlyError(message, {
		code,
		jobId,
		documentationUrl:
			typeof status.documentationUrl === 'string' ? status.documentationUrl : undefined,
		details,
	});
}
