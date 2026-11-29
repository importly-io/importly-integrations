/**
 * The shared run loop: read the input, run one Importly job per link (a few at
 * a time), push one dataset item per link. A link that fails gets an item with
 * `status: "failed"` and the reason; a bad key or empty balance stops the run.
 */
import type { ActorDefinition } from './actors.js';
import { inConsoleTerms, isHttpUrl, readUrls } from './actors.js';
import type { Json } from './importly.js';
import { ImportlyClient, ImportlyError, SIGNUP_URL } from './importly.js';

export interface RunContext {
	input: Json;
	apiKeyFromEnv?: string;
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
}

const MAX_CONCURRENCY = 10;

/** The link prefilled in each Actor's input. */
export const SAMPLE_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

export const API_KEY_REQUIRED_MESSAGE = `Add your Importly API key to run this Actor. Free to try, no card required: ${SIGNUP_URL} Then copy your key from https://www.importly.io/dashboard/api-key into "Importly API key".`;

export async function runActor(actor: ActorDefinition, context: RunContext): Promise<RunSummary> {
	const { input } = context;
	const apiKey = String(input.apiKey ?? context.apiKeyFromEnv ?? '').trim();
	const urls = readUrls(input);

	// No key: explain how to get one in the dataset and finish successfully. A run
	// with the default input (Apify's daily Store test) has no key and lands here.
	if (!apiKey) {
		const message = API_KEY_REQUIRED_MESSAGE;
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
		client: `importly-apify/${actor.name}`,
		...context.clientOptions,
	});
	const timeoutSecs = positiveNumber(input.timeoutSecs, actor.defaultTimeoutSecs);
	const concurrency = Math.min(MAX_CONCURRENCY, positiveNumber(input.maxConcurrency, 3));
	const kind = actor.kind(input);

	let succeeded = 0;
	let failed = 0;
	let fatal: ImportlyError | undefined;
	let firstError: string | undefined;
	let next = 0;

	const processUrl = async (url: string): Promise<void> => {
		if (!isHttpUrl(url)) {
			failed++;
			firstError ??= `${url}: not a link`;
			await context.pushItem({
				url,
				status: 'failed',
				errorCode: 'INVALID_URL',
				error: 'Not a link. Use a full public URL starting with https://',
			});
			return;
		}
		try {
			const final = await client.runJob(kind, actor.buildBody(url, input), { timeoutSecs });
			await context.pushItem(actor.toItem(url, final, input));
			succeeded++;
			context.log(`Done: ${url}`);
		} catch (error) {
			const importlyError =
				error instanceof ImportlyError
					? error
					: new ImportlyError((error as Error).message, { code: 'INTERNAL_ERROR' });
			if (importlyError.fatal) {
				fatal ??= importlyError;
				return;
			}
			failed++;
			const item = errorItem(url, importlyError);
			firstError ??= `${url}: ${item.error}`;
			context.log(`Failed: ${url} (${importlyError.code}) ${item.error}`);
			await context.pushItem(item);
		}
	};

	const worker = async (): Promise<void> => {
		while (!fatal && next < urls.length) {
			const url = urls[next++];
			await processUrl(url);
			await context.setStatus(
				`${succeeded + failed} of ${urls.length} links processed (${failed} failed)`,
			);
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));

	const summary: RunSummary = { total: urls.length, succeeded, failed };
	if (fatal) {
		summary.failMessage = fatal.message;
	} else if (succeeded === 0) {
		summary.failMessage = `All ${urls.length} links failed. First error: ${firstError}`;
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

function positiveNumber(value: unknown, fallback: number): number {
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : fallback;
}
