/** The kinds of job. The same names as `type` in a webhook. */
export type JobType = 'import' | 'transcribe' | 'metadata' | 'basic-metadata' | 'collection';

export type VideoQuality =
	| 'lowest'
	| '144p'
	| '240p'
	| '360p'
	| '480p'
	| '720p'
	| '1080p'
	| '1440p'
	| '2160p'
	| 'best';
export type AudioQuality = 'lowest' | 'low' | 'medium' | 'high' | 'best';
export type AudioFormat = 'original' | 'mp3' | 'm4a' | 'opus' | 'wav' | 'flac';
/**
 * Where a transcript comes from. `auto` (the default) uses the media's captions, or speech-to-text when it
 * has none. `captions` never runs speech-to-text. `ai` always does.
 */
export type TranscriptMode = 'auto' | 'captions' | 'ai';

/** Part of the media. Times are seconds (`75.5`) or strings like `"1:15.5"` and `"1:02:15"`. */
export interface ClipRange {
	/** Default: the beginning. */
	start?: number | string;
	/** Default: the end of the media. */
	end?: number | string;
}

/** Where a clip starts and ends in the media, in seconds. */
export interface ClipTimes {
	start: number;
	end: number;
}

interface SubmitFields {
	/**
	 * A public `https://` URL that gets a signed webhook when the job ends. Mostly for `start()`: the other
	 * methods already wait for the result.
	 */
	webhookUrl?: string;
}

export interface ImportOptions extends SubmitFields {
	/** Import just this part. You pay for the part, not the whole video. */
	clip?: ClipRange;
	/** Up to 20 parts of one video, each as its own file. Can't be combined with `clip` or `includeTranscript`. */
	clips?: ClipRange[];
	/** `false` for audio only. Default `true`. */
	includeVideo?: boolean;
	/** `false` for video only. Default `true`. */
	includeAudio?: boolean;
	/** The highest resolution to download. Default `720p`. */
	videoQuality?: VideoQuality;
	/** Default `medium`. */
	audioQuality?: AudioQuality;
	/** Only with `includeVideo: false`. Default `mp3`. */
	audioFormat?: AudioFormat;
	/** H.264 video and AAC audio, which play everywhere, up to 1080p. */
	compatibleCodecs?: boolean;
	/** The most this import may cost in US dollars, transcript included. At least 0.01, or 0.01 for each of `clips`. */
	maxCostDollars?: number;
	/** Download at the highest quality your balance and the size limit allow, instead of failing. */
	allowLowerQuality?: boolean;
	/** Also transcribe the media: the result gains `transcript`. */
	includeTranscript?: boolean;
	transcriptMode?: TranscriptMode;
	/** The spoken language, e.g. `es`. Leave it out to have it detected. */
	transcriptLanguage?: string;
	transcriptSpeakerLabels?: boolean;
	transcriptSpeakersExpected?: number;
	transcriptWordTimestamps?: boolean;
	/** Also copy the file to your own S3-compatible bucket, set up in the dashboard. */
	store?: boolean;
	storagePath?: string;
	storageFilename?: string;
	storageBucket?: string;
	storageClass?: string;
}

export interface TranscribeOptions extends SubmitFields {
	/** Default `auto`. */
	mode?: TranscriptMode;
	/** The spoken language, e.g. `es`. Leave it out to have it detected. */
	language?: string;
	/** Transcribe just this part. Times in the transcript then start from 0 at the clip's start. */
	clip?: ClipRange;
	/** Say who is speaking: each segment gains `speaker`. Always uses speech-to-text. */
	speakerLabels?: boolean;
	/** With `speakerLabels`, the most people who speak. */
	speakersExpected?: number;
	/** Each word's start and end time: each segment gains `words`. Always uses speech-to-text. */
	wordTimestamps?: boolean;
	/** The most this transcript may cost, in US dollars. Over it, the job fails and nothing is charged. */
	maxCostDollars?: number;
}

export type MetadataOptions = SubmitFields;

export interface CollectionOptions extends SubmitFields {
	/** Items per page, from 1 to 200. Default 50. Each page costs the same, so a higher limit costs less per item. */
	limit?: number;
	/** Start from this page: a `nextCursor` from an earlier page of the same link. */
	cursor?: string;
}

/** What each job type takes. */
export interface JobOptions {
	import: ImportOptions;
	transcribe: TranscribeOptions;
	metadata: MetadataOptions;
	'basic-metadata': MetadataOptions;
	collection: CollectionOptions;
}

export interface TranscriptWord {
	text: string;
	start: number;
	end: number;
	confidence?: number;
	speaker?: string;
}

export interface TranscriptSegment {
	/** Seconds. */
	start: number;
	/** Seconds. */
	end: number;
	text: string;
	/** `A`, `B`, ... with `speakerLabels`. */
	speaker?: string;
	/** With `wordTimestamps`. */
	words?: TranscriptWord[];
	startsBeforeClip?: true;
	endsAfterClip?: true;
}

export interface TranscriptFields {
	/** The whole transcript as plain text. */
	text: string;
	source: 'platform_captions' | 'importly';
	captionKind?: 'manual' | 'auto' | null;
	notice?: string;
	language: string | null;
	/** Seconds. */
	duration: number | null;
	data: { segments: TranscriptSegment[] };
	costInDollars?: number;
	/** With `clip`: where the part is in the media. */
	clip?: ClipTimes;
	/** With `clip`: the whole media's length in seconds. */
	sourceDuration?: number | null;
}

/** What speech-to-text would cost. */
export interface TranscriptQuote {
	estimatedMinutes?: number;
	estimatedCostDollars?: number;
}

/** The transcript of an import with `includeTranscript`. Check `status` first. */
export type ImportTranscript =
	| (TranscriptFields & { status: 'completed'; transcribeJobId?: string })
	| {
			status: 'skipped';
			reason: string;
			code?: string;
			quote?: TranscriptQuote;
			retryable?: boolean;
			retryAfterSeconds?: number;
			heldDollars?: number;
			availableCaptionLanguages?: string[];
			costInDollars?: number;
			transcribeJobId?: string;
	  }
	| { status: 'running'; transcribeJobId?: string };

export interface ImportFields {
	/** A signed link to the file, valid for 7 days. */
	mediaUrl: string;
	title?: string;
	/** The file's length in seconds. */
	duration?: number;
	clip?: ClipTimes;
	sourceDuration?: number | null;
	thumbnailUrl?: string;
	filename?: string;
	mimeType?: string;
	fileSizeBytes?: number;
	downloadedBytes?: number;
	videoCodec?: string;
	audioCodec?: string;
	costInDollars?: number;
	/** What the job cost in all, the download plus any transcript. */
	totalCostInDollars?: number;
	transcript?: ImportTranscript;
	s3Storage?: { url?: string; bucket?: string; key?: string };
	s3StorageError?: string;
	videoQuality?: string;
	requestedVideoQuality?: string;
}

interface ClipJob {
	jobId: string;
	/** The range you asked for, in seconds. `result.clip` has the file's exact times. */
	clip: Partial<ClipTimes>;
}

/** One of an import's `clips`. Check `status` first. */
export type ImportedClip =
	| (ClipJob & { status: 'completed'; result: ImportFields })
	| (ClipJob & { status: 'failed'; code?: string; message?: string; duration?: number })
	| (ClipJob & { status: 'queued' | 'running' });

export interface ImportClipsFields {
	/** In the order you sent them. At least one is `completed`; check each one's `status`. */
	clips: ImportedClip[];
	failedClips?: number;
	totalCostInDollars?: number;
}

export interface VideoDownloadOption {
	videoQuality: VideoQuality;
	alsoMatches?: VideoQuality[];
	default?: true;
	width: number | null;
	height: number | null;
	fps: number | null;
	ext: string | null;
	h264: boolean;
	estimatedBytes: number | null;
	estimatedCost: number | null;
}

export interface AudioDownloadOption {
	audioQuality: AudioQuality;
	alsoMatches?: AudioQuality[];
	default?: true;
	bitrateKbps: number | null;
	estimatedBytes: number | null;
	estimatedCost: number | null;
}

/** The source's own metadata. Which fields exist varies by site. */
export interface MetadataFields {
	id?: string;
	title?: string;
	description?: string;
	duration?: number;
	uploader?: string;
	uploader_id?: string;
	/** `YYYYMMDD` */
	upload_date?: string;
	view_count?: number;
	like_count?: number;
	thumbnail?: string;
	thumbnails?: { url?: string; [key: string]: unknown }[];
	/** The file each quality would get you, and what it would cost. */
	downloadOptions?: { video: VideoDownloadOption[]; audio: AudioDownloadOption[] };
	tags?: string[];
	categories?: string[];
	webpage_url?: string;
	[key: string]: unknown;
}

export interface BasicMetadataFields {
	title: string | null;
	/** Seconds. `null` for a live stream. */
	duration: number | null;
	thumbnail: string | null;
	isLive: boolean;
}

export interface CollectionItem {
	id: string;
	/** Ready to send to `import`, `transcribe` or `metadata`, unless `isCollection` is `true`. */
	url: string;
	title: string | null;
	duration: number | null;
	isLive: boolean | null;
	/** `true` when the item is itself a collection: list it with `collection`. */
	isCollection: boolean;
}

export interface CollectionFields {
	collection: {
		id: string | null;
		url: string;
		title: string | null;
		uploader: string | null;
		itemCount: number | null;
	};
	items: CollectionItem[];
	/** `null` on the last page. */
	nextCursor: string | null;
	truncated: boolean;
	costInDollars: number;
}

/** Every result carries the id of the job that made it. */
export type WithJobId<T> = T & { jobId: string };

export type Transcript = WithJobId<TranscriptFields>;
export type ImportResult = WithJobId<ImportFields>;
export type ImportClipsResult = WithJobId<ImportClipsFields>;
export type Metadata = WithJobId<MetadataFields>;
export type BasicMetadata = WithJobId<BasicMetadataFields>;
export type CollectionPage = WithJobId<CollectionFields>;

/** What each job type resolves to. An import has `clips` when it was sent `clips`, and the file otherwise. */
export interface JobResults {
	import: ImportResult | ImportClipsResult;
	transcribe: Transcript;
	metadata: Metadata;
	'basic-metadata': BasicMetadata;
	collection: CollectionPage;
}

export type JobStatusValue = 'queued' | 'running' | 'completed' | 'failed';

/** A submitted job. Keep `jobId` to read the result later. */
export interface SubmittedJob {
	jobId: string;
	status: JobStatusValue;
	message?: string;
}

/** Why a job failed. Some codes add fields of their own, such as `estimatedCostDollars`. */
export interface FailureFields {
	code?: string;
	message?: string;
	documentationUrl?: string;
	/** Whether sending the same request again can succeed. */
	retryable?: boolean;
	retryAfterSeconds?: number;
	quote?: TranscriptQuote;
	estimatedCostDollars?: number | null;
	[key: string]: unknown;
}

/** A job's state, as the API returns it: the result is in `result` (or `clips`), and a failure isn't thrown. */
export interface JobStatus<T extends JobType = JobType> extends FailureFields {
	jobId: string;
	status: JobStatusValue;
	/** When `completed`. An import with `clips` has `clips` instead. */
	result?: JobFields[T];
	/** Only for an import with `clips`: each one, filled in as it finishes. */
	clips?: ImportedClip[];
}

interface JobFields {
	import: ImportFields;
	transcribe: TranscriptFields;
	metadata: MetadataFields;
	'basic-metadata': BasicMetadataFields;
	collection: CollectionFields;
}

export interface Balance {
	/** US dollars. */
	balance: number;
	currency: 'USD';
}

/** Settings for how long a call waits. */
export interface WaitOptions {
	/** Give up waiting after this many milliseconds. The job itself keeps running. Default 10 minutes. */
	timeoutMs?: number;
	/** Stop waiting when this aborts. The job itself keeps running. */
	signal?: AbortSignal;
}

/** Settings for a call that starts a job. */
export interface RequestOptions extends WaitOptions {
	/**
	 * Sending the same key again within 24 hours returns the first job instead of starting another. The client
	 * already makes one for its own retries; set yours to also cover retries of your own code.
	 */
	idempotencyKey?: string;
}

type Completed<K extends JobType, F> = F & { jobId: string; type: K; status: 'completed' };

export type WebhookData =
	| Completed<'import', ImportFields | ImportClipsFields>
	| Completed<'transcribe', TranscriptFields>
	| Completed<'metadata', MetadataFields>
	| Completed<'basic-metadata', BasicMetadataFields>
	| Completed<'collection', CollectionFields>
	| (FailureFields & { jobId: string; type: JobType; status: 'failed'; clips?: ImportedClip[] });

/** A webhook's body. Result fields are directly in `data`. */
export interface WebhookEvent {
	success: boolean;
	data: WebhookData;
}
