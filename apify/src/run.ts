/**
 * The shared run loop: read the input, run one Importly job per link (a few at
 * a time), push one dataset item per link. A link that fails gets an item with
 * `status: "failed"` and the reason; a bad key or empty balance stops the run.
 */
import type { ActorDefinition } from './actors.js';
import { inConsoleTerms, isHttpUrl, readUrls } from './actors.js';
import type { ChargeEvent, Charges } from './billing.js';
import {
	apifyEstimate,
	chargesForError,
	chargesForResult,
	importlyCap,
	minimumUsd,
	RunBudget,
} from './billing.js';
import type { JobKind, Json } from './importly.js';
import { ImportlyClient, ImportlyError, SIGNUP_URL } from './importly.js';

/** Lets a run without a key use our Importly account and charge the user's Apify account. */
export interface ApifyBilling {
	apiKey: string;
	/** The most this run may charge. Infinity when the user set no limit. */
	maxTotalUsd: number;
	/** Already charged by this run, before a restart. */
	spentUsd: number;
	prices: Record<string, number>;
	/** Returns how many were charged. */
	charge: (event: ChargeEvent, count: number, idempotencyKey: string) => Promise<number>;
}

/** What the run has done, kept so a restarted run doesn't redo or recharge it. */
export interface RunState {
	done: Record<string, 'succeeded' | 'failed'>;
	jobs: Record<string, string>;
}

export interface RunContext {
	input: Json;
	apiKeyFromEnv?: string;
	/** Set when this run may go without an Importly key. */
	billing?: ApifyBilling;
	/** Runs on Apify's free plan can't be billed there, so the message says why a key is needed. */
	isFreeApifyPlan?: boolean;
	state?: RunState;
	saveState?: (state: RunState) => Promise<void>;
	pushItem: (item: Json) => Promise<void>;
	setStatus: (message: string) => Promise<void>;
	log: (message: string) => void;
	clientOptions?: Partial<ConstructorParameters<typeof ImportlyClient>[0]>;
}

export interface RunSummary {
	total: number;
	succeeded: number;
	failed: number;
	/** Set when the run must fail: no links, a fatal API error, or every link failed. */
	failMessage?: string;
	/** No API key: the run pushed one item explaining how to get one, and succeeds. */
	apiKeyMissing?: boolean;
	/** The run stopped early: what's left of its maximum charge doesn't cover another link. */
	limitReached?: boolean;
}

const MAX_CONCURRENCY = 10;

/** The link prefilled in each Actor's input. */
export const SAMPLE_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

const GET_KEY = `Free to try, no card required: ${SIGNUP_URL} Then copy your key from https://www.importly.io/dashboard/api-key into "Importly API key".`;

export const API_KEY_REQUIRED_MESSAGE = `Add your Importly API key to run this Actor. ${GET_KEY}`;

export const FREE_PLAN_MESSAGE = `Add your Importly API key to run this Actor on Apify's free plan. ${GET_KEY} On a paid Apify plan you can leave the key empty and pay with your Apify account.`;

const UNAVAILABLE_MESSAGE =
	"This Actor can't start new jobs on your Apify account right now. Links that weren't processed aren't charged. Try again later, or run it with your own Importly API key. Questions: support@importly.io";

export async function runActor(actor: ActorDefinition, context: RunContext): Promise<RunSummary> {
	const { input } = context;
	const ownKey = String(input.apiKey ?? '').trim() || String(context.apiKeyFromEnv ?? '').trim();
	const billing = ownKey ? undefined : context.billing;
	const apiKey = ownKey || (billing?.apiKey ?? '');
	const urls = readUrls(input);

	// No key: explain how to get one in the dataset and finish successfully. A run
	// with the default input (Apify's daily Store test) has no key and lands here.
	if (!apiKey) {
		const message = context.isFreeApifyPlan ? FREE_PLAN_MESSAGE : API_KEY_REQUIRED_MESSAGE;
		context.log(message);
		await context.pushItem({ url: urls[0] ?? SAMPLE_URL, status: 'api_key_required', message });
		await context.setStatus(message);
		return { total: 0, succeeded: 0, failed: 0, apiKeyMissing: true };
	}

	if (urls.length === 0) {
		return {
			total: 0,
			succeeded: 0,
			failed: 0,
			failMessage: `Add at least one link in "Links", e.g. ${SAMPLE_URL}`,
		};
	}

	const client = new ImportlyClient({
		apiKey,
		client: `importly-apify/${actor.name}${billing ? ' (billed by Apify)' : ''}`,
		...context.clientOptions,
	});
	const requestedTimeout = positiveNumber(input.timeoutSecs, actor.defaultTimeoutSecs);
	// A job we stop waiting for still costs us, and its user couldn't read it later.
	const timeoutSecs = billing
		? Math.max(requestedTimeout, actor.defaultTimeoutSecs)
		: requestedTimeout;
	const concurrency = Math.min(MAX_CONCURRENCY, positiveNumber(input.maxConcurrency, 3));
	const kind = actor.kind(input);
	const budget = billing && new RunBudget(billing.maxTotalUsd, billing.spentUsd);
	const state: RunState = context.state ?? { done: {}, jobs: {} };
	const saveState = async () => context.saveState?.(state);

	const pending = urls.filter((url) => !state.done[url]);
	let succeeded = urls.filter((url) => state.done[url] === 'succeeded').length;
	let failed = urls.length - pending.length - succeeded;
	let fatal: ImportlyError | undefined;
	let firstError: string | undefined;
	let limitReached = false;
	let next = 0;
	let inFlight = 0;

	const finish = async (url: string, outcome: 'succeeded' | 'failed', item: Json) => {
		await context.pushItem(item);
		state.done[url] = outcome;
		delete state.jobs[url];
		await saveState();
		if (outcome === 'succeeded') succeeded++;
		else {
			failed++;
			firstError ??= `${url}: ${item.error}`;
		}
	};

	const chargeAll = async (charges: Charges, jobId: string): Promise<number> => {
		let total = 0;
		for (const [event, count] of Object.entries(charges) as [ChargeEvent, number][]) {
			const charged = await billing!.charge(event, count, `${jobId}:${event}`);
			total += charged * (billing!.prices[event] ?? 0);
		}
		return total;
	};

	const processUrl = async (url: string): Promise<void> => {
		if (!isHttpUrl(url)) {
			await finish(url, 'failed', {
				url,
				status: 'failed',
				errorCode: 'INVALID_URL',
				error: 'Not a link. Use a full public URL starting with https://',
			});
			return;
		}

		const body = actor.buildBody(url, input);
		const userLimit = typeof body.maxCostDollars === 'number' ? body.maxCostDollars : Infinity;
		let reservation = 0;
		let spent = 0;
		if (budget) {
			delete body.fitQualityToBalance; // our balance, not the user's
			const minimum = minimumUsd(kind, body);
			if (userLimit < minimum) {
				await finish(url, 'failed', {
					url,
					status: 'failed',
					errorCode: 'MAX_COST_TOO_LOW',
					error: `"Max cost per link" must be at least ${money(minimum)} for these settings. Nothing was charged.`,
				});
				return;
			}
			const slots = Math.min(concurrency - inFlight, pending.length - next + 1);
			const reserved = budget.reserve(slots, minimum, userLimit);
			if (reserved === undefined) {
				limitReached = true;
				return;
			}
			reservation = reserved;
			if (reserved !== Infinity && (kind === 'import' || kind === 'transcript')) {
				body.maxCostDollars = importlyCap(kind, body, reserved);
			}
		}

		inFlight++;
		try {
			const final = await client.runJob(kind, body, {
				timeoutSecs,
				jobId: state.jobs[url],
				waitForTranscript: Boolean(billing),
				onStarted: async (jobId) => {
					state.jobs[url] = jobId;
					await saveState();
				},
			});
			let item = actor.toItem(url, final, input);
			if (billing) {
				spent = await chargeAll(chargesForResult(kind, final), String(final.jobId));
				item = withApifyCost(item, spent);
			}
			await finish(url, 'succeeded', item);
			context.log(`Done: ${url}`);
		} catch (error) {
			const importlyError =
				error instanceof ImportlyError
					? error
					: new ImportlyError((error as Error).message, { code: 'INTERNAL_ERROR' });
			if (billing && ['UNAUTHORIZED', 'INSUFFICIENT_BALANCE'].includes(importlyError.code)) {
				// Our account's problem. The log is the user's too, so it says no more than that.
				fatal ??= new ImportlyError(UNAVAILABLE_MESSAGE, { code: 'UNAVAILABLE', fatal: true });
				return;
			}
			if (importlyError.fatal) {
				fatal ??= importlyError;
				return;
			}
			let item: Json;
			if (billing) {
				const jobId = importlyError.jobId;
				if (jobId) spent = await chargeAll(chargesForError(kind, importlyError), jobId);
				item = apifyErrorItem(url, importlyError, {
					kind,
					body,
					spent,
					limit: reservation,
					isOwnLimit: reservation === userLimit,
				});
			} else {
				item = errorItem(url, importlyError);
			}
			context.log(`Failed: ${url} (${importlyError.code}) ${item.error}`);
			await finish(url, 'failed', item);
		} finally {
			inFlight--;
			budget?.settle(reservation, spent);
		}
	};

	const worker = async (): Promise<void> => {
		while (!fatal && !limitReached && next < pending.length) {
			const url = pending[next++];
			await processUrl(url);
			await context.setStatus(
				`${succeeded + failed} of ${urls.length} links processed (${failed} failed)`,
			);
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));

	const summary: RunSummary = { total: urls.length, succeeded, failed };
	if (limitReached) summary.limitReached = true;
	if (fatal) {
		summary.failMessage = fatal.message;
	} else if (succeeded === 0 && failed === 0 && limitReached) {
		summary.failMessage =
			"This run's maximum charge is too low for one link. Raise it in the run options and run again. Nothing was charged.";
	} else if (succeeded === 0) {
		summary.failMessage = limitReached
			? `No link succeeded before the run reached its maximum charge. First error: ${firstError}`
			: `All ${urls.length} links failed. First error: ${firstError}`;
	}
	return summary;
}

function errorItem(url: string, error: ImportlyError): Json {
	const item: Json = {
		url,
		status: 'failed',
		errorCode: error.code,
		error: inConsoleTerms(error.code, error.message, error.details),
	};
	if (error.jobId) item.jobId = error.jobId;
	if (error.documentationUrl) item.documentationUrl = error.documentationUrl;
	for (const [key, value] of Object.entries(error.details)) {
		if (!(key in item)) item[key] = value;
	}
	return item;
}

/** Importly's own prices would only confuse someone who pays on Apify. */
function withApifyCost(item: Json, spent: number): Json {
	const { costInDollars: _cost, totalCostInDollars: _total, ...rest } = item;
	if (rest.transcript && typeof rest.transcript === 'object') {
		const { costInDollars: _transcriptCost, ...transcript } = rest.transcript as Json;
		rest.transcript = transcript;
	}
	return { ...rest, chargedUsd: round(spent) };
}

function apifyErrorItem(
	url: string,
	error: ImportlyError,
	job: { kind: JobKind; body: Json; spent: number; limit: number; isOwnLimit: boolean },
): Json {
	const estimate = (value: unknown) =>
		typeof value === 'number' ? apifyEstimate(job.kind, job.body, value) : undefined;
	const details: Json = {};
	if (error.details.retryable !== undefined) details.retryable = error.details.retryable;
	const quote = (error.details.quote ?? {}) as Json;
	const speechEstimate =
		typeof quote.estimatedCostDollars === 'number' ? round(quote.estimatedCostDollars / 0.8) : undefined;
	if (speechEstimate !== undefined) details.quote = { estimatedCostDollars: speechEstimate };

	let message = error.message;
	if (error.code === 'MAX_COST_EXCEEDED') {
		const cost = estimate(error.details.estimatedCostDollars) ?? speechEstimate;
		const limit = job.isOwnLimit
			? `your "Max cost per link" of ${money(job.limit)}. Raise it, or pick a lower quality or audio only`
			: `the ${money(job.limit)} this run had left for it. Raise the run's maximum charge, or lower "Links at once"`;
		const charged = job.spent > 0 ? `Charged ${money(job.spent)}.` : 'Nothing was charged.';
		message = `This link would cost ${cost ? `about ${money(cost)}, ` : ''}more than ${limit}. ${charged}`;
	} else if (error.code === 'JOB_TIMEOUT') {
		message = 'This link took too long, so the run stopped waiting for it. Nothing was charged.';
	}
	const item = errorItem(
		url,
		new ImportlyError(message, {
			code: error.code,
			jobId: error.jobId,
			documentationUrl: error.documentationUrl,
			details,
		}),
	);
	delete item.quote;
	return { ...item, chargedUsd: round(job.spent) };
}

const round = (value: number): number => Math.round(value * 1e6) / 1e6;

/** At least 2 decimals, at most 4: $0.50, $0.0125. */
const money = (value: number): string =>
	`$${value.toFixed(4).replace(/(\.\d\d\d?)0+$/, '$1').replace(/(\.\d\d)0$/, '$1')}`;

function positiveNumber(value: unknown, fallback: number): number {
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : fallback;
}
