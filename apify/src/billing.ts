/**
 * Runs without an Importly key, paid through the user's Apify account
 * (pay per event). The jobs run on our own Importly account, so a run must
 * never start a job its user's limit can't pay for.
 *
 * Apify keeps 20%. Each price leaves at least Importly's own price after that.
 */
import type { JobKind, Json } from './importly.js';
import type { ImportlyError } from './importly.js';

export type ChargeEvent =
	| 'downloaded-mb'
	| 'caption-transcript'
	| 'speech-minute'
	| 'price-check'
	| 'metadata-lookup';

/** What the user pays on Apify, and what the same work costs on Importly. */
export const EVENTS: Record<
	ChargeEvent,
	{ usd: number; importlyUsd: number; title: string; description: string }
> = {
	'downloaded-mb': {
		usd: 0.0025,
		importlyUsd: 0.002,
		title: 'Downloaded MB',
		description: 'Each MB of a downloaded video or audio file, at least 5 MB per file.',
	},
	'caption-transcript': {
		usd: 0.004,
		importlyUsd: 0.003,
		title: 'Transcript from captions',
		description: "One transcript from the video's own captions.",
	},
	'speech-minute': {
		usd: 0.0125,
		importlyUsd: 0.01,
		title: 'Speech-to-text minute',
		description: 'Each started minute transcribed with speech-to-text.',
	},
	'price-check': {
		usd: 0.004,
		importlyUsd: 0.003,
		title: 'Price check',
		description: 'A file that was not downloaded because it would cost more than your limit.',
	},
	'metadata-lookup': {
		usd: 0.004,
		importlyUsd: 0.003,
		title: 'Metadata lookup',
		description: 'The details of one video or audio link.',
	},
};

/** The events each Actor can charge. The Store pricing is published from this. */
export const ACTOR_EVENTS: Record<string, ChargeEvent[]> = {
	'importly-download': ['downloaded-mb', 'caption-transcript', 'speech-minute', 'price-check'],
	'importly-transcript': ['caption-transcript', 'speech-minute'],
	'importly-metadata': ['metadata-lookup'],
};

export type Charges = Partial<Record<ChargeEvent, number>>;

const units = (dollars: unknown, event: ChargeEvent): number => {
	const value = Number(dollars);
	if (!Number.isFinite(value) || value <= 0) return 0;
	return Math.max(1, Math.round(value / EVENTS[event].importlyUsd));
};

function transcriptCharges(transcript: Json): Charges {
	if (!(Number(transcript.costInDollars) > 0)) return {};
	return transcript.source === 'platform_captions'
		? { 'caption-transcript': 1 }
		: { 'speech-minute': units(transcript.costInDollars, 'speech-minute') };
}

/** What a finished job costs the user, from what Importly charged for it. */
export function chargesForResult(kind: JobKind, final: Json): Charges {
	const result = (final.result ?? {}) as Json;
	if (kind === 'metadata' || kind === 'basicMetadata') return { 'metadata-lookup': 1 };
	if (kind === 'transcript') return transcriptCharges(result);
	const megabytes = units(result.costInDollars, 'downloaded-mb');
	return {
		...(megabytes ? { 'downloaded-mb': megabytes } : {}),
		...transcriptCharges((result.transcript ?? {}) as Json),
	};
}

/** Most failures are free. Imports stopped by a cost limit aren't. */
export function chargesForError(kind: JobKind, error: ImportlyError): Charges {
	const cost = Number(error.details.costInDollars);
	if (kind !== 'import' || !(cost > 0)) return {};
	if (error.code === 'MAX_COST_EXCEEDED' && cost <= EVENTS['price-check'].importlyUsd) {
		return { 'price-check': 1 };
	}
	return { 'downloaded-mb': units(cost, 'downloaded-mb') };
}

const usesCaptions = (kind: JobKind, body: Json): boolean =>
	kind === 'transcript'
		? body.mode !== 'ai' && body.speakerLabels !== true
		: body.includeTranscript === true &&
			body.transcriptMode !== 'ai' &&
			body.transcriptSpeakerLabels !== true;

/** The share of the user's money that's left for Importly's price, at the job's dearest markup. */
const importlyShare = (kind: JobKind, body: Json): number =>
	usesCaptions(kind, body) ? 0.003 / 0.004 : 0.8;

/** The least the job can cost the user. */
export function minimumUsd(kind: JobKind, body: Json): number {
	if (kind === 'metadata' || kind === 'basicMetadata') return EVENTS['metadata-lookup'].usd;
	const captions = usesCaptions(kind, body);
	const transcript = captions ? EVENTS['caption-transcript'].usd : EVENTS['speech-minute'].usd;
	if (kind === 'transcript') return transcript;
	const file = 5 * EVENTS['downloaded-mb'].usd;
	if (body.includeTranscript !== true) return file;
	// The API's floor for the cap is $0.013; at the captions markup that's $0.0174.
	return captions ? 0.0174 : file + transcript;
}

/** The user's limit for a link, as the cap Importly's API takes. Rounded down. */
export function importlyCap(kind: JobKind, body: Json, limitUsd: number): number {
	return Math.floor(limitUsd * importlyShare(kind, body) * 10_000 + 1e-6) / 10_000;
}

/** An Importly estimate as the user would pay it. Rounded up. */
export function apifyEstimate(kind: JobKind, body: Json, importlyDollars: number): number {
	return Math.ceil((importlyDollars / importlyShare(kind, body)) * 1000 - 1e-6) / 1000;
}

/** Keeps the jobs in flight within what the run may still charge. */
export class RunBudget {
	private reserved = 0;

	constructor(
		private readonly maxUsd: number,
		private spentUsd = 0,
	) {}

	/** An even share of what's left for one of `slots` jobs, or undefined when `minimum` doesn't fit. */
	reserve(slots: number, minimum: number, limit = Infinity): number | undefined {
		if (this.maxUsd === Infinity) return limit;
		const left = this.maxUsd - this.spentUsd - this.reserved;
		if (left + 1e-9 < minimum) return undefined;
		const amount = Math.min(limit, left, Math.max(left / Math.max(1, slots), minimum));
		this.reserved += amount;
		return amount;
	}

	settle(reservation: number, spent: number): void {
		if (this.maxUsd !== Infinity) this.reserved -= reservation;
		this.spentUsd += spent;
	}
}
