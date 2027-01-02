export interface ImportlyErrorOptions {
	code?: string;
	retryable?: boolean;
	retryAfterSeconds?: number;
	documentationUrl?: string;
	jobId?: string;
	status?: number;
	requestId?: string;
	details?: Record<string, unknown>;
	cause?: unknown;
}

/** Every error this package throws, except an aborted `signal`'s own reason. */
export class ImportlyError extends Error {
	override name = 'ImportlyError';
	/** A stable code to branch on, e.g. `INSUFFICIENT_BALANCE` or `VIDEO_PRIVATE`. */
	readonly code?: string;
	/** Whether sending the same request again can succeed. */
	readonly retryable: boolean;
	/** How long to wait before that, when known. */
	readonly retryAfterSeconds?: number;
	/** A page that explains the error and how to fix it. */
	readonly documentationUrl?: string;
	/** The job, when one was started. */
	readonly jobId?: string;
	/** The HTTP status, when the API refused the request. */
	readonly status?: number;
	/** Quote this to support@importly.io. Only on server errors. */
	readonly requestId?: string;
	/** Everything the API said, including a code's own fields such as `estimatedCostDollars` or `quote`. */
	readonly details: Record<string, unknown>;

	constructor(message: string, options: ImportlyErrorOptions = {}) {
		super(message, options.cause === undefined ? undefined : { cause: options.cause });
		this.code = options.code;
		this.retryable = options.retryable ?? false;
		this.retryAfterSeconds = options.retryAfterSeconds;
		this.documentationUrl = options.documentationUrl;
		this.jobId = options.jobId;
		this.status = options.status;
		this.requestId = options.requestId;
		this.details = options.details ?? {};
	}
}

/** The API answered with an error. */
export class APIError extends ImportlyError {
	override name = 'APIError';
}

/** 401: the API key is missing or wrong. */
export class AuthenticationError extends APIError {
	override name = 'AuthenticationError';
}

/** 402: your balance is below what the job needs to start. */
export class InsufficientBalanceError extends APIError {
	override name = 'InsufficientBalanceError';
}

/** 429: too many requests, or too many jobs at once. Wait `retryAfterSeconds`. */
export class RateLimitError extends APIError {
	override name = 'RateLimitError';
}

/** The API couldn't be reached, or didn't answer in time. */
export class APIConnectionError extends ImportlyError {
	override name = 'APIConnectionError';
}

/** The job started and then failed. `code` says why, and `retryable` whether trying again can help. */
export class JobFailedError extends ImportlyError {
	override name = 'JobFailedError';
}

/** The job was still running when `timeoutMs` ran out. It keeps running: read it later with `wait()` and `jobId`. */
export class WaitTimeoutError extends ImportlyError {
	override name = 'WaitTimeoutError';
}

/** The request isn't a genuine, recent Importly webhook. Answer it with a 401. */
export class WebhookVerificationError extends ImportlyError {
	override name = 'WebhookVerificationError';
}
