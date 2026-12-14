/**
 * Errors thrown by the Importly tools.
 *
 * Every error is an `ImportlyError`. Request errors (the API said no) are `APIError` subclasses chosen
 * by HTTP status and `code`. A job that was accepted but failed later throws `JobFailedError`.
 * When a tool throws, the AI SDK passes the message back to the model as the tool's error result.
 */

export type JobType = 'import' | 'transcribe' | 'metadata';

export class ImportlyError extends Error {
	readonly code?: string;
	readonly documentationUrl?: string;

	constructor(message: string, options: { code?: string; documentationUrl?: string; cause?: unknown } = {}) {
		const parts = [message];
		if (options.code) parts.push(`[${options.code}]`);
		if (options.documentationUrl) parts.push(`See ${options.documentationUrl}`);
		super(parts.join(' '), options.cause === undefined ? undefined : { cause: options.cause });
		this.name = new.target.name;
		this.code = options.code;
		this.documentationUrl = options.documentationUrl;
	}
}

/** No API key was passed and `IMPORTLY_API_KEY` is not set. */
export class MissingAPIKeyError extends ImportlyError {}

/** The request never got an HTTP response (DNS, TLS, timeout, reset). */
export class APIConnectionError extends ImportlyError {}

/** The API answered with an error status. */
export class APIError extends ImportlyError {
	readonly status: number;
	readonly body: Record<string, unknown>;

	constructor(
		message: string,
		options: { status: number; code?: string; documentationUrl?: string; body?: Record<string, unknown> },
	) {
		super(message, options);
		this.status = options.status;
		this.body = options.body ?? {};
	}
}

/** 400: a parameter is missing or invalid. Fix the request; don't retry it. */
export class InvalidRequestError extends APIError {}

/** 400 with `INVALID_URL` or `PLAYLIST_NOT_SUPPORTED`: the media URL was rejected. */
export class InvalidURLError extends InvalidRequestError {}

/** 401: the API key is missing or invalid. */
export class AuthenticationError extends APIError {}

/** 402: the balance is below what the job needs to start. Add credits, then retry. */
export class InsufficientBalanceError extends APIError {}

/** 404: no job with that id belongs to this account. */
export class NotFoundError extends APIError {}

/** 429: over the rate limit, or too many jobs queued or running. */
export class RateLimitError extends APIError {
	/** Seconds to wait before retrying, when the API said. */
	get retryAfterSeconds(): number | undefined {
		const value = this.body.retryAfterSeconds ?? this.body.retryAfter;
		return typeof value === 'number' ? value : undefined;
	}
}

/** 5xx: something broke on Importly's side. Safe to retry with backoff. */
export class InternalServerError extends APIError {}

/** A job was accepted but failed, e.g. `VIDEO_PRIVATE`, `MAX_COST_EXCEEDED` or `CLIP_OUT_OF_RANGE`. */
export class JobFailedError extends ImportlyError {
	readonly jobId: string;
	readonly jobType: JobType;
	readonly raw: Record<string, unknown>;

	constructor(
		message: string,
		options: {
			jobId: string;
			jobType: JobType;
			code?: string;
			documentationUrl?: string;
			raw?: Record<string, unknown>;
		},
	) {
		super(message, options);
		this.jobId = options.jobId;
		this.jobType = options.jobType;
		this.raw = options.raw ?? {};
	}

	/** Whether sending the same request again can succeed (undefined when the API didn't say). */
	get retryable(): boolean | undefined {
		return typeof this.raw.retryable === 'boolean' ? this.raw.retryable : undefined;
	}
}

/** The job was still running when the wait ran out. It may still finish. */
export class JobTimeoutError extends ImportlyError {
	readonly jobId: string;
	readonly jobType: JobType;

	constructor(message: string, options: { jobId: string; jobType: JobType }) {
		super(message);
		this.jobId = options.jobId;
		this.jobType = options.jobType;
	}
}

/** Map an error response to the matching `APIError` subclass. */
export const errorFromResponse = (status: number, body: unknown): APIError => {
	const data = isRecord(body) ? body : {};
	const message = String(data.error ?? data.message ?? `HTTP ${status}`);
	const code = typeof data.code === 'string' ? data.code : undefined;
	const options = {
		status,
		code,
		documentationUrl: typeof data.documentationUrl === 'string' ? data.documentationUrl : undefined,
		body: data,
	};
	if (status === 401) return new AuthenticationError(message, options);
	if (status === 402) return new InsufficientBalanceError(message, options);
	if (status === 404) return new NotFoundError(message, options);
	if (status === 429) return new RateLimitError(message, options);
	if (status === 400) {
		if (code === 'INVALID_URL' || code === 'PLAYLIST_NOT_SUPPORTED') return new InvalidURLError(message, options);
		return new InvalidRequestError(message, options);
	}
	if (status >= 500) return new InternalServerError(message, options);
	return new APIError(message, options);
};

/** Build the error for a job whose status is `failed`. */
export const jobFailedError = (jobType: JobType, jobId: string, data: Record<string, unknown>): JobFailedError =>
	new JobFailedError(String(data.message ?? `${jobType} job ${jobId} failed`), {
		jobId,
		jobType,
		code: typeof data.code === 'string' ? data.code : undefined,
		documentationUrl: typeof data.documentationUrl === 'string' ? data.documentationUrl : undefined,
		raw: data,
	});

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
