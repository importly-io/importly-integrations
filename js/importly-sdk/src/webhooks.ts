import { WebhookVerificationError } from './errors.js';
import type { WebhookEvent } from './types.js';

export interface VerifyWebhookOptions {
	/** The request body exactly as it arrived. JSON that was parsed and stringified again won't match. */
	payload: string | Uint8Array | ArrayBuffer;
	/** The `Importly-Signature` header. */
	signature: string | null | undefined;
	/** Your signing secret (`whsec_...`), from the API key page in the dashboard. */
	secret: string;
	/** How old a request may be, in seconds. Default 300. */
	toleranceSeconds?: number;
}

/**
 * Check that a webhook came from Importly, and return its body. Throws `WebhookVerificationError` when it
 * didn't.
 *
 * A delivery can arrive more than once: skip an `Importly-Webhook-Id` you've already handled.
 */
export async function verifyWebhook({
	payload,
	signature,
	secret,
	toleranceSeconds = 300,
}: VerifyWebhookOptions): Promise<WebhookEvent> {
	if (!secret) throw failure('No webhook signing secret. Copy it from https://www.importly.io/dashboard/api-key.');
	if (typeof payload !== 'string' && !(payload instanceof Uint8Array) && !(payload instanceof ArrayBuffer)) {
		throw failure('payload must be the raw request body (a string or bytes), not parsed JSON.');
	}

	const { timestamp, signatures } = parseHeader(signature ?? '');
	if (timestamp === undefined || signatures.length === 0) {
		throw failure('The Importly-Signature header is missing or malformed.');
	}
	if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= toleranceSeconds)) {
		throw failure('The webhook is too old, or this server’s clock is wrong.');
	}

	const encoder = new TextEncoder();
	const body = typeof payload === 'string' ? encoder.encode(payload) : new Uint8Array(payload);
	const prefix = encoder.encode(`${timestamp}.`);
	const signed = new Uint8Array(prefix.length + body.length);
	signed.set(prefix);
	signed.set(body, prefix.length);

	const { subtle } = globalThis.crypto;
	const key = await subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
	// verify() compares in constant time. There are two signatures for a day after the secret is rotated.
	const matches = await Promise.all(signatures.map((bytes) => subtle.verify('HMAC', key, bytes, signed)));
	if (!matches.includes(true)) {
		throw failure('The signature doesn’t match. Check the signing secret, and that payload is the raw body.');
	}

	try {
		return JSON.parse(new TextDecoder().decode(body)) as WebhookEvent;
	} catch (cause) {
		throw new WebhookVerificationError('The webhook body isn’t JSON.', { code: 'INVALID_WEBHOOK', cause });
	}
}

/** `t=<unix seconds>,v1=<hex>[,v1=<hex>]` */
function parseHeader(header: string) {
	let timestamp: string | undefined;
	const signatures: Uint8Array<ArrayBuffer>[] = [];
	for (const part of header.split(',')) {
		const [, name, value] = /^\s*(\w+)=(\w+)\s*$/.exec(part) ?? [];
		if (name === 't' && /^\d+$/.test(value)) timestamp = value;
		if (name === 'v1' && /^[0-9a-f]{64}$/i.test(value)) {
			signatures.push(Uint8Array.from(value.match(/../g)!, (byte) => Number.parseInt(byte, 16)));
		}
	}
	return { timestamp, signatures };
}

function failure(message: string): WebhookVerificationError {
	return new WebhookVerificationError(message, { code: 'INVALID_WEBHOOK' });
}
