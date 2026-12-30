/**
 * The interface of the `youtube-transcript` npm package, served by the Importly API.
 * Same functions, result shape (times in milliseconds) and error names, so changing the import is enough.
 */

const VERSION = '0.1.0';
const DEFAULT_BASE_URL = 'https://api.importly.io';
const SIGNUP_URL =
	'https://www.importly.io/login?mode=signup&utm_source=npm&utm_medium=error&utm_campaign=youtube-transcript';

/** How long the first request may wait for the transcript, in seconds. */
const WAIT_SECONDS = 30;
/** One HTTP request's limit: longer than WAIT_SECONDS. */
const REQUEST_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 2_000;
const JOB_TIMEOUT_MS = 300_000;
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 60_000;

const RE_YOUTUBE =
	/(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i;

export class YoutubeTranscriptError extends Error {
	constructor(message: string) {
		super(`[YoutubeTranscript] 🚨 ${message}`);
	}
}

/** Never thrown here: your server doesn't contact YouTube. Exported so existing `instanceof` checks compile. */
export class YoutubeTranscriptTooManyRequestError extends YoutubeTranscriptError {
	constructor() {
		super('YouTube is receiving too many requests from this IP and now requires solving a captcha to continue');
	}
}

export class YoutubeTranscriptVideoUnavailableError extends YoutubeTranscriptError {
	constructor(videoId: string) {
		super(`The video is no longer available (${videoId})`);
	}
}

export class YoutubeTranscriptDisabledError extends YoutubeTranscriptError {
	constructor(videoId: string) {
		super(`Transcript is disabled on this video (${videoId})`);
	}
}

export class YoutubeTranscriptNotAvailableError extends YoutubeTranscriptError {
	constructor(videoId: string) {
		super(`No transcripts are available for this video (${videoId})`);
	}
}

export class YoutubeTranscriptNotAvailableLanguageError extends YoutubeTranscriptError {
	constructor(lang: string, availableLangs: string[], videoId: string) {
		super(
			`No transcripts are available in ${lang} this video (${videoId}). Available languages: ${availableLangs.join(', ')}`,
		);
	}
}

/**
 * A problem with the request to Importly rather than with the video: a missing or wrong API key, no credit
 * left, a rate limit, or no connection. Not a `YoutubeTranscriptError`, so it isn't mistaken for a video
 * without captions.
 */
export class ImportlyError extends Error {
	/** The API's error code, e.g. `UNAUTHORIZED`, `INSUFFICIENT_BALANCE` or `RATE_LIMITED`. */
	readonly code?: string;
	/** The HTTP status, when there was a response. */
	readonly status?: number;

	constructor(message: string, options: { code?: string; status?: number; cause?: unknown } = {}) {
		super(message, options.cause === undefined ? undefined : { cause: options.cause });
		this.name = 'ImportlyError';
		this.code = options.code;
		this.status = options.status;
	}
}

export interface TranscriptConfig {
	/** Language code, e.g. `en`. Without it you get the video's main captions. */
	lang?: string;
	/** Accepted so existing code runs, and not used. */
	fetch?: typeof globalThis.fetch;
	/** Your Importly API key. Defaults to `process.env.IMPORTLY_API_KEY`. */
	apiKey?: string;
}

export interface TranscriptResponse {
	text: string;
	/** Milliseconds. */
	duration: number;
	/** Start of the line, in milliseconds. */
	offset: number;
	lang?: string;
}

/** Fetch a video's captions. $0.003, and free when it has none. Never runs speech-to-text. */
export async function fetchTranscript(videoId: string, config: TranscriptConfig = {}): Promise<TranscriptResponse[]> {
	const url = `https://www.youtube.com/watch?v=${retrieveVideoId(videoId)}`;
	const apiKey = config.apiKey || readEnv('IMPORTLY_API_KEY');
	if (!apiKey) {
		throw new ImportlyError(
			`No Importly API key. Set IMPORTLY_API_KEY or pass { apiKey }. Get one at ${SIGNUP_URL} (free to try, no card required).`,
			{ code: 'UNAUTHORIZED' },
		);
	}

	let job = await request(apiKey, 'POST', '/transcribe', {
		url,
		mode: 'captions',
		wait: WAIT_SECONDS,
		...(config.lang ? { language: config.lang } : {}),
	});
	const deadline = Date.now() + JOB_TIMEOUT_MS;
	while (job.status !== 'completed' && job.status !== 'failed') {
		if (Date.now() > deadline) {
			throw new YoutubeTranscriptError(`Timed out waiting for the transcript (${videoId}). It may still finish.`);
		}
		await sleep(POLL_INTERVAL_MS);
		job = await request(apiKey, 'GET', `/transcribe/status?id=${encodeURIComponent(String(job.jobId))}`);
	}
	if (job.status === 'failed') throw errorForFailedJob(job, videoId, config.lang);

	const result = isRecord(job.result) ? job.result : {};
	const segments = isRecord(result.data) && Array.isArray(result.data.segments) ? result.data.segments : [];
	const lang = typeof result.language === 'string' ? result.language : config.lang;
	return segments.map((segment: { start: number; end: number; text: string }) => {
		const offset = Math.round(segment.start * 1000);
		return { text: segment.text, duration: Math.round(segment.end * 1000) - offset, offset, lang };
	});
}

/** Kept for code written against older versions of youtube-transcript. */
export class YoutubeTranscript {
	static fetchTranscript(videoId: string, config?: TranscriptConfig): Promise<TranscriptResponse[]> {
		return fetchTranscript(videoId, config);
	}
}

type Json = Record<string, unknown>;

const UNAVAILABLE_CODES = new Set(['VIDEO_UNAVAILABLE', 'VIDEO_PRIVATE']);
const NO_CAPTIONS_CODES = new Set(['CAPTIONS_NOT_AVAILABLE', 'TRANSCRIPTION_PROVIDER_REQUIRED']);
/** Job failures about the account, not the video. */
const ACCOUNT_CODES = new Set(['INSUFFICIENT_BALANCE', 'MAX_COST_EXCEEDED', 'BILLING_UNAVAILABLE']);

function errorForFailedJob(job: Json, videoId: string, lang: string | undefined): Error {
	const code = typeof job.code === 'string' ? job.code : undefined;
	const message = typeof job.message === 'string' ? job.message : 'The transcript could not be fetched.';
	if (code && UNAVAILABLE_CODES.has(code)) return new YoutubeTranscriptVideoUnavailableError(videoId);
	if (code && NO_CAPTIONS_CODES.has(code)) {
		const available = Array.isArray(job.availableCaptionLanguages) ? job.availableCaptionLanguages.map(String) : [];
		return lang && available.length > 0
			? new YoutubeTranscriptNotAvailableLanguageError(lang, available, videoId)
			: new YoutubeTranscriptDisabledError(videoId);
	}
	if (code && ACCOUNT_CODES.has(code)) return new ImportlyError(message, { code });
	return new YoutubeTranscriptError(`${message} (${videoId})`);
}

/** One API call. The idempotency key makes a repeated POST return the first job, so retrying never charges twice. */
async function request(apiKey: string, method: 'GET' | 'POST', path: string, body?: Json): Promise<Json> {
	const url = (readEnv('IMPORTLY_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/, '') + path;
	const headers: Record<string, string> = {
		Authorization: `Bearer ${apiKey}`,
		'User-Agent': `youtube-transcript-importly/${VERSION}`,
		...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': globalThis.crypto.randomUUID() } : {}),
	};
	for (let attempt = 0; ; attempt++) {
		const backoffMs = 1_000 * 2 ** attempt;
		let response: Response;
		let data: unknown;
		try {
			response = await fetch(url, {
				method,
				headers,
				body: body && JSON.stringify(body),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				cache: 'no-store',
			});
			data = await response.json().catch(() => undefined);
		} catch (cause) {
			if (attempt < MAX_RETRIES) {
				await sleep(backoffMs);
				continue;
			}
			throw new ImportlyError('Could not reach the Importly API.', { cause });
		}
		if (response.ok && isRecord(data) && isRecord(data.data)) return data.data;

		const error = isRecord(data) ? data : {};
		const retryAfterMs = Number(error.retryAfterSeconds ?? response.headers.get('retry-after') ?? NaN) * 1000;
		const waitMs = response.status === 429 && retryAfterMs >= 0 ? retryAfterMs : backoffMs;
		const isRetryable = response.status === 429 || response.status >= 500;
		if (isRetryable && attempt < MAX_RETRIES && waitMs <= MAX_RETRY_WAIT_MS) {
			await sleep(waitMs);
			continue;
		}
		throw new ImportlyError(typeof error.error === 'string' ? error.error : `HTTP ${response.status}`, {
			code: typeof error.code === 'string' ? error.code : undefined,
			status: response.status,
		});
	}
}

function retrieveVideoId(videoId: string): string {
	if (/^[\w-]{11}$/.test(videoId)) return videoId;
	const match = videoId.match(RE_YOUTUBE);
	if (match) return match[1];
	throw new YoutubeTranscriptError('Impossible to retrieve Youtube video ID.');
}

function readEnv(name: string): string | undefined {
	return typeof process !== 'undefined' && process.env ? process.env[name] || undefined : undefined;
}

function isRecord(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
