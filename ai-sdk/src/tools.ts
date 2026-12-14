import { tool, type Tool } from 'ai';
import { z } from 'zod';
import { ImportlyClient, type ImportlyToolsOptions, type Json } from './client.js';
import { isRecord } from './errors.js';

/** Longest transcript text a tool result carries by default, in characters (about 10k tokens). */
export const DEFAULT_MAX_TRANSCRIPT_CHARS = 40_000;
/** Longest metadata description a tool result carries, in characters. */
const MAX_DESCRIPTION_CHARS = 2_000;

export interface ImportlyToolOptions extends ImportlyToolsOptions {
	/** A client to share between tools. Built from the other options when left out. */
	client?: ImportlyClient;
}

export interface GetTranscriptToolOptions extends ImportlyToolOptions {
	/** Cut the transcript text (and its segments) after this many characters. Default 40000. */
	maxTranscriptChars?: number;
}

const clientFor = (options: ImportlyToolOptions): ImportlyClient => options.client ?? new ImportlyClient(options);

const time = z.union([z.number().min(0), z.string()]);

/** The API's `clip` object: one range, in seconds or as "H:MM:SS(.mmm)" / "MM:SS(.mmm)". */
const clipSchema = z
	.object({
		start: time
			.optional()
			.describe(
				'Where the part starts: seconds from the start of the media (e.g. 3735.25) or "H:MM:SS" / "MM:SS". Leave out to start at the beginning.',
			),
		end: time
			.optional()
			.describe('Where the part ends, in seconds or as "H:MM:SS" / "MM:SS". Leave out to run to the end.'),
	})
	.strict();

const urlSchema = z
	.string()
	.url()
	.describe(
		'Public link to a video or audio page or file, e.g. a YouTube, TikTok, X, Instagram, Vimeo or podcast episode link.',
	);

// -- helpers ------------------------------------------------------------

const pick = (source: Json, keys: readonly string[]): Json => {
	const out: Json = {};
	for (const key of keys) {
		const value = source[key];
		if (value !== undefined && value !== null) out[key] = value;
	}
	return out;
};

const withoutUndefined = (source: Json): Json =>
	Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined));

const round = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined;

// -- importMedia ----------------------------------------------------------

const importInput = z.object({
	url: urlSchema,
	clip: clipSchema
		.optional()
		.describe(
			'Get just this part of the media instead of the whole thing, cut exactly to the frame. You pay for the clip only.',
		),
	includeVideo: z.boolean().optional().describe('Set to false for an audio-only file. Default true.'),
	includeAudio: z.boolean().optional().describe('Set to false for a video file with no sound. Default true.'),
	videoQuality: z
		.enum(['lowest', '144p', '240p', '360p', '480p', '720p', '1080p', '1440p', '2160p', 'best'])
		.optional()
		.describe('Highest video resolution to get. Default 720p.'),
	audioQuality: z
		.enum(['lowest', 'low', 'medium', 'high', 'best'])
		.optional()
		.describe('Highest audio bitrate to get (low up to 64 kbps, medium up to 128, high up to 192). Default medium.'),
	audioFormat: z
		.enum(['original', 'mp3', 'm4a', 'opus', 'wav', 'flac'])
		.optional()
		.describe(
			'Audio-only files (includeVideo false) only: the file format. Default mp3. "original" keeps the source audio as it is.',
		),
	allowLowerQuality: z
		.boolean()
		.optional()
		.describe(
			'If the balance or the file size rules out videoQuality, get the highest lower quality that works instead of failing.',
		),
	maxCostDollars: z
		.number()
		.min(0.01)
		.optional()
		.describe('The most this download may cost, in US dollars (at least 0.01). It fails instead of going over.'),
});

export type ImportMediaInput = z.infer<typeof importInput>;

export interface ImportMediaOutput {
	jobId: string;
	/** Signed download link for the file, valid for 7 days. */
	mediaUrl?: string;
	filename?: string;
	mimeType?: string;
	fileSizeBytes?: number;
	/** Length of the file in seconds (the clip's length with `clip`). */
	duration?: number;
	title?: string;
	thumbnailUrl?: string;
	videoCodec?: string;
	audioCodec?: string;
	clip?: { start: number; end: number };
	sourceDuration?: number | null;
	videoQuality?: string;
	requestedVideoQuality?: string;
	costInDollars?: number;
	totalCostInDollars?: number;
	s3Storage?: Json;
	s3StorageError?: string;
}

const IMPORT_RESULT_KEYS = [
	'mediaUrl',
	'filename',
	'mimeType',
	'fileSizeBytes',
	'duration',
	'title',
	'thumbnailUrl',
	'videoCodec',
	'audioCodec',
	'clip',
	'sourceDuration',
	'videoQuality',
	'requestedVideoQuality',
	'costInDollars',
	'totalCostInDollars',
	's3Storage',
	's3StorageError',
] as const;

/** The `importMedia` tool: download a link's video or audio and get a link to the file. */
export const importMediaTool = (options: ImportlyToolOptions = {}): Tool<ImportMediaInput, ImportMediaOutput> => {
	const client = clientFor(options);
	return tool({
		description:
			'Download the video or audio at a link (YouTube, TikTok, X, Instagram, Vimeo, podcasts and 1,000+ other sites) ' +
			'and get a download URL for the file, valid for 7 days, with its filename, type, size and duration. ' +
			'Set includeVideo to false for audio only, or clip to get just part of it. ' +
			'Costs $0.002 per MB downloaded ($0.01 minimum); a minute of 720p video is a few MB.',
		inputSchema: importInput,
		execute: async (input, { abortSignal }): Promise<ImportMediaOutput> => {
			const { jobId, result } = await client.run('import', withoutUndefined(input), abortSignal);
			return { jobId, ...pick(result, IMPORT_RESULT_KEYS) } as ImportMediaOutput;
		},
	});
};

// -- getTranscript --------------------------------------------------------

const transcriptInput = z.object({
	url: urlSchema,
	clip: clipSchema
		.optional()
		.describe('Transcribe just this part of the media. Segment times then start from 0 at the clip start.'),
	language: z
		.string()
		.optional()
		.describe('Spoken language code, e.g. "en", "es" or "pt-BR". Leave out to use the media\'s own language.'),
	mode: z
		.enum(['auto', 'captions', 'ai'])
		.optional()
		.describe(
			'Where the text comes from. "auto" (default): the media\'s captions, else speech-to-text. "captions": captions only. "ai": always speech-to-text. Leave out unless asked.',
		),
	speakerLabels: z
		.boolean()
		.optional()
		.describe('Label who is speaking (A, B, ...) on each segment. Always uses speech-to-text.'),
	maxCostDollars: z
		.number()
		.min(0.003)
		.optional()
		.describe('The most this transcript may cost, in US dollars. It fails instead of going over.'),
});

export type GetTranscriptInput = z.infer<typeof transcriptInput>;

export interface TranscriptSegment {
	/** Seconds from the start of the media (or of the clip). */
	start: number;
	end: number;
	text: string;
	speaker?: string;
}

export interface GetTranscriptOutput {
	jobId: string;
	text: string;
	segments: TranscriptSegment[];
	language?: string | null;
	/** Length of the media (or clip) in seconds. */
	duration?: number | null;
	/** `platform_captions` or `importly` (speech-to-text). */
	source?: string;
	clip?: { start: number; end: number };
	costInDollars?: number;
	/** Set when the text was cut at `maxTranscriptChars`. */
	truncated?: { shownChars: number; totalChars: number; shownSegments: number; totalSegments: number };
}

/** Shorten the API's transcript for a model's context: rounded times, no per-word data, capped length. */
export const compactTranscript = (jobId: string, result: Json, maxChars: number): GetTranscriptOutput => {
	const text = typeof result.text === 'string' ? result.text : '';
	const data = isRecord(result.data) ? result.data : {};
	const rawSegments = Array.isArray(data.segments) ? data.segments.filter(isRecord) : [];
	const segments: TranscriptSegment[] = rawSegments.map((segment) => {
		const out: TranscriptSegment = {
			start: round(segment.start) ?? 0,
			end: round(segment.end) ?? 0,
			text: typeof segment.text === 'string' ? segment.text : '',
		};
		if (typeof segment.speaker === 'string') out.speaker = segment.speaker;
		return out;
	});

	const output: GetTranscriptOutput = {
		jobId,
		text,
		segments,
		...(pick(result, ['language', 'duration', 'source', 'clip', 'costInDollars']) as Partial<GetTranscriptOutput>),
	};
	if (text.length <= maxChars) return output;

	let used = 0;
	let shownSegments = 0;
	for (const segment of segments) {
		used += segment.text.length + 1;
		if (used > maxChars) break;
		shownSegments++;
	}
	output.text = text.slice(0, maxChars);
	output.segments = segments.slice(0, shownSegments);
	output.truncated = {
		shownChars: output.text.length,
		totalChars: text.length,
		shownSegments,
		totalSegments: segments.length,
	};
	return output;
};

/** The `getTranscript` tool: the text of a video or audio link, with timestamped segments. */
export const getTranscriptTool = (
	options: GetTranscriptToolOptions = {},
): Tool<GetTranscriptInput, GetTranscriptOutput> => {
	const client = clientFor(options);
	const maxChars = options.maxTranscriptChars ?? DEFAULT_MAX_TRANSCRIPT_CHARS;
	return tool({
		description:
			'Get the transcript of a video or audio link (YouTube, TikTok, X, Instagram, Vimeo, podcasts and 1,000+ other sites): ' +
			'the full text plus timestamped segments (start and end in seconds). ' +
			"Uses the media's captions when it has them and speech-to-text when it doesn't, so it works for media without captions. " +
			'Set clip to transcribe just part of it. Costs $0.003 from captions, or $0.01 per minute of speech-to-text.',
		inputSchema: transcriptInput,
		execute: async (input, { abortSignal }): Promise<GetTranscriptOutput> => {
			const { jobId, result } = await client.run('transcribe', withoutUndefined(input), abortSignal);
			return compactTranscript(jobId, result, maxChars);
		},
	});
};

// -- getMetadata ----------------------------------------------------------

const metadataInput = z.object({ url: urlSchema });

export type GetMetadataInput = z.infer<typeof metadataInput>;

export interface GetMetadataOutput {
	jobId: string;
	id?: string;
	title?: string;
	description?: string;
	duration?: number;
	uploader?: string;
	uploaderId?: string;
	uploaderUrl?: string;
	/** Language of the media, when the source says. */
	language?: string;
	channel?: string;
	uploadDate?: string;
	viewCount?: number;
	likeCount?: number;
	commentCount?: number;
	thumbnail?: string;
	tags?: string[];
	categories?: string[];
	webpageUrl?: string;
	isLive?: boolean;
	/** The media's chapters, with start and end in seconds. */
	chapters?: { start: number; end: number; title: string }[];
	/** Languages of the captions the uploader added. */
	captionLanguages?: string[];
	/** What `importMedia` would get and cost at each quality. */
	downloadOptions?: Json;
}

const METADATA_FIELDS: Record<string, keyof GetMetadataOutput> = {
	id: 'id',
	title: 'title',
	description: 'description',
	duration: 'duration',
	uploader: 'uploader',
	uploader_id: 'uploaderId',
	uploader_url: 'uploaderUrl',
	language: 'language',
	channel: 'channel',
	upload_date: 'uploadDate',
	view_count: 'viewCount',
	like_count: 'likeCount',
	comment_count: 'commentCount',
	thumbnail: 'thumbnail',
	tags: 'tags',
	categories: 'categories',
	webpage_url: 'webpageUrl',
	is_live: 'isLive',
	downloadOptions: 'downloadOptions',
};

/** Keep the fields a model needs from the source's raw metadata (about 70 fields on YouTube). */
export const compactMetadata = (jobId: string, result: Json): GetMetadataOutput => {
	const output: Json = { jobId };
	for (const [from, to] of Object.entries(METADATA_FIELDS)) {
		const value = result[from];
		if (value !== undefined && value !== null && value !== '') output[to] = value;
	}
	if (typeof output.description === 'string' && output.description.length > MAX_DESCRIPTION_CHARS) {
		output.description = `${output.description.slice(0, MAX_DESCRIPTION_CHARS)}…`;
	}
	if (isRecord(result.subtitles)) {
		const languages = Object.keys(result.subtitles).filter((code) => code !== 'live_chat');
		if (languages.length > 0) output.captionLanguages = languages.slice(0, 50);
	}
	if (Array.isArray(result.chapters) && result.chapters.length > 0) {
		output.chapters = result.chapters.filter(isRecord).map((chapter) => ({
			start: round(chapter.start_time) ?? 0,
			end: round(chapter.end_time) ?? 0,
			title: typeof chapter.title === 'string' ? chapter.title : '',
		}));
	}
	return output as unknown as GetMetadataOutput;
};

/** The `getMetadata` tool: a link's title, duration, uploader and more, without downloading it. */
export const getMetadataTool = (options: ImportlyToolOptions = {}): Tool<GetMetadataInput, GetMetadataOutput> => {
	const client = clientFor(options);
	return tool({
		description:
			'Get the details of a video or audio link (YouTube, TikTok, X, Instagram, Vimeo, podcasts and 1,000+ other sites) ' +
			'without downloading it: title, description, duration in seconds, uploader, upload date, view and like counts, ' +
			'thumbnail, tags, caption languages, and the file size and price of each download quality. Costs $0.003.',
		inputSchema: metadataInput,
		execute: async ({ url }, { abortSignal }): Promise<GetMetadataOutput> => {
			const { jobId, result } = await client.run('metadata', { url }, abortSignal);
			return compactMetadata(jobId, result);
		},
	});
};

// -- all tools ------------------------------------------------------------

/**
 * All Importly tools, ready for `tools` in `generateText` / `streamText`:
 * `importMedia`, `getTranscript` and `getMetadata`.
 */
export interface ImportlyTools {
	importMedia: Tool<ImportMediaInput, ImportMediaOutput>;
	getTranscript: Tool<GetTranscriptInput, GetTranscriptOutput>;
	getMetadata: Tool<GetMetadataInput, GetMetadataOutput>;
}

export const importlyTools = (options: GetTranscriptToolOptions = {}): ImportlyTools => {
	const shared = { ...options, client: clientFor(options) };
	return {
		importMedia: importMediaTool(shared),
		getTranscript: getTranscriptTool(shared),
		getMetadata: getMetadataTool(shared),
	};
};
