/**
 * What each Actor sends to Importly and what it writes to the dataset.
 * Pure functions, so they're tested without Apify or the network.
 */
import type { JobKind, Json } from './importly.js';

export interface ActorDefinition {
	name: string;
	/** The job for this input (metadata picks basic or full). */
	kind: (input: Json) => JobKind;
	buildBody: (url: string, input: Json) => Json;
	toItem: (url: string, final: Json, input: Json) => Json;
	defaultTimeoutSecs: number;
}

function copyIfSet(from: Json, to: Json, mapping: Record<string, string>): void {
	for (const [inputKey, bodyKey] of Object.entries(mapping)) {
		const value = from[inputKey];
		if (value === undefined || value === null || value === '') continue;
		to[bodyKey] = typeof value === 'string' ? value.trim() : value;
	}
}

/** The cap is a text field in the Console ("0.50"); the API wants a number. */
function setMaxCost(input: Json, body: Json): void {
	const value = Number.parseFloat(String(input.maxCostDollars ?? '').replace('$', ''));
	if (Number.isFinite(value) && value > 0) body.maxCostDollars = value;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export const download: ActorDefinition = {
	name: 'importly-download',
	kind: () => 'import',
	defaultTimeoutSecs: 900,
	buildBody(url, input) {
		const body: Json = { url };
		if (input.mediaType === 'audio') body.includeVideo = false;
		if (input.mediaType === 'videoOnly') body.includeAudio = false;
		if (input.mediaType !== 'audio') copyIfSet(input, body, { videoQuality: 'videoQuality' });
		if (input.mediaType !== 'videoOnly') copyIfSet(input, body, { audioQuality: 'audioQuality' });
		// The API takes audioFormat on audio-only imports only (a 400 with video).
		if (input.mediaType === 'audio') copyIfSet(input, body, { audioFormat: 'audioFormat' });
		if (input.compatibleCodecs === true) body.compatibleCodecs = true;
		if (input.fitQualityToBalance === true) body.fitQualityToBalance = true;
		setMaxCost(input, body);
		if (input.includeTranscript === true) {
			body.includeTranscript = true;
			copyIfSet(input, body, {
				transcriptMode: 'transcriptMode',
				transcriptLanguage: 'transcriptLanguage',
			});
			if (input.transcriptSpeakerLabels === true) body.transcriptSpeakerLabels = true;
		}
		return body;
	},
	toItem(url, final) {
		const result = (final.result ?? {}) as Json;
		const completedAt = typeof final.completedAt === 'string' ? Date.parse(final.completedAt) : NaN;
		const item: Json = {
			url,
			status: 'completed',
			jobId: final.jobId,
			title: result.title,
			mediaUrl: result.mediaUrl,
			mediaUrlExpiresAt: Number.isNaN(completedAt)
				? undefined
				: new Date(completedAt + SEVEN_DAYS_MS).toISOString(),
			filename: result.filename,
			mimeType: result.mimeType,
			fileSizeBytes: result.fileSizeBytes,
			duration: result.duration,
			videoCodec: result.videoCodec,
			audioCodec: result.audioCodec,
			videoQuality: result.videoQuality,
			requestedVideoQuality: result.requestedVideoQuality,
			thumbnailUrl: result.thumbnailUrl,
			transcript: result.transcript,
			costInDollars: result.costInDollars,
			totalCostInDollars: result.totalCostInDollars ?? result.costInDollars,
		};
		return dropUndefined(item);
	},
};

export const transcript: ActorDefinition = {
	name: 'importly-transcript',
	kind: () => 'transcript',
	defaultTimeoutSecs: 900,
	buildBody(url, input) {
		const body: Json = { url, mode: input.mode ?? 'auto' };
		copyIfSet(input, body, { language: 'language' });
		if (input.speakerLabels === true) body.speakerLabels = true;
		setMaxCost(input, body);
		return body;
	},
	toItem(url, final, input) {
		const result = (final.result ?? {}) as Json;
		const data = (result.data ?? {}) as Json;
		const item: Json = {
			url,
			status: 'completed',
			jobId: final.jobId,
			text: result.text,
			language: result.language,
			duration: result.duration,
			source: result.source === 'platform_captions' ? 'captions' : 'speech-to-text',
			captionKind: result.captionKind ?? undefined,
			segments: input.includeSegments === false ? undefined : (data.segments ?? []),
			costInDollars: result.costInDollars,
		};
		return dropUndefined(item);
	},
};

/** The fields most people want from the ~80-field full metadata. */
export const STANDARD_METADATA_FIELDS = [
	'id',
	'title',
	'description',
	'uploader',
	'uploader_id',
	'channel',
	'channel_url',
	'upload_date',
	'timestamp',
	'duration',
	'view_count',
	'like_count',
	'comment_count',
	'thumbnail',
	'tags',
	'categories',
	'webpage_url',
	'extractor_key',
	'is_live',
];

/**
 * The site a link is on, e.g. "youtube.com". The API doesn't return
 * `extractor_key`, so this comes from `webpage_url_domain` or `webpage_url`.
 */
function platformOf(result: Json): string | undefined {
	if (typeof result.webpage_url_domain === 'string' && result.webpage_url_domain) {
		return result.webpage_url_domain;
	}
	if (typeof result.webpage_url === 'string') {
		try {
			return new URL(result.webpage_url).hostname.replace(/^(www|m)\./, '');
		} catch {
			// not a URL: no platform
		}
	}
	return typeof result.extractor_key === 'string' ? result.extractor_key : undefined;
}

export const metadata: ActorDefinition = {
	name: 'importly-metadata',
	kind: (input) => (input.detail === 'basic' ? 'basicMetadata' : 'metadata'),
	defaultTimeoutSecs: 180,
	buildBody(url) {
		return { url };
	},
	toItem(url, final, input) {
		const result = (final.result ?? {}) as Json;
		let fields: Json;
		if (input.detail === 'full' || input.detail === 'basic') {
			fields = { ...result };
		} else {
			fields = {};
			for (const key of STANDARD_METADATA_FIELDS) {
				if (result[key] !== undefined && result[key] !== null) fields[key] = result[key];
			}
		}
		const platform = platformOf(result);
		if (platform) fields.platform = platform;
		delete fields.extractor_key;
		// Raw metadata can carry its own `url` or `status`; the item's own fields win.
		for (const key of ['url', 'status', 'jobId']) delete fields[key];
		return dropUndefined({ url, status: 'completed', jobId: final.jobId, ...fields });
	},
};

export const ACTORS: Record<string, ActorDefinition> = {
	[download.name]: download,
	[transcript.name]: transcript,
	[metadata.name]: metadata,
};

function dropUndefined(item: Json): Json {
	for (const key of Object.keys(item)) {
		if (item[key] === undefined) delete item[key];
	}
	return item;
}

/**
 * The links to process: `urls` accepts strings or `{ url }` objects (the
 * Console's request list format). Trims, drops blanks and duplicates.
 */
export function readUrls(input: Json): string[] {
	const raw: unknown[] = [];
	if (Array.isArray(input.urls)) raw.push(...input.urls);
	if (typeof input.url === 'string') raw.push(input.url);

	const seen = new Set<string>();
	const urls: string[] = [];
	for (const entry of raw) {
		const value =
			typeof entry === 'string'
				? entry
				: entry && typeof entry === 'object' && typeof (entry as Json).url === 'string'
					? ((entry as Json).url as string)
					: '';
		const url = value.trim();
		if (!url || seen.has(url)) continue;
		seen.add(url);
		urls.push(url);
	}
	return urls;
}

export function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
}

/** Picks the Actor from its folder in the monorepo (actors/<name>), or IMPORTLY_ACTOR. */
export function actorNameFromEnv(env: NodeJS.ProcessEnv): string | undefined {
	if (env.IMPORTLY_ACTOR) return env.IMPORTLY_ACTOR;
	const path = env.ACTOR_PATH_IN_DOCKER_CONTEXT;
	if (!path) return undefined;
	return path.replace(/\/+$/, '').split('/').pop();
}

/**
 * API error messages name REST parameters (`includeVideo: false`,
 * `"provider": "importly"`); an Actor user sets fields in the input form, so
 * say those instead.
 */
const CONSOLE_TERMS: [RegExp, string][] = [
	[/set includeVideo: false for audio only/g, 'pick "Audio only" in "What to download"'],
	[/set includeVideo: false/g, 'pick "Audio only" in "What to download"'],
	[/drop includeTranscript/g, 'turn off "Also get the transcript"'],
	[/set videoQuality to/g, 'set "Video quality" to'],
	[/\bvideoQuality\b/g, '"Video quality"'],
	[/\bfitQualityToBalance\b/g, '"Lower the quality to fit my balance"'],
	[/your maxCostDollars/g, 'your "Max cost per link"'],
	[/\bmaxCostDollars\b/g, '"Max cost per link"'],
];

export function inConsoleTerms(code: string, message: string, details: Json = {}): string {
	if (code === 'TRANSCRIPTION_PROVIDER_REQUIRED' || code === 'CAPTIONS_NOT_AVAILABLE') {
		const quote = (details.quote ?? {}) as Json;
		const cost =
			typeof quote.estimatedCostDollars === 'number'
				? ` (about $${quote.estimatedCostDollars} for this one)`
				: '';
		return `This video has no captions. Set "Transcript source" to "Captions, or speech-to-text when there are none" to transcribe it with speech-to-text${cost}.`;
	}
	let text = message;
	for (const [pattern, replacement] of CONSOLE_TERMS) text = text.replace(pattern, replacement);
	return text;
}
