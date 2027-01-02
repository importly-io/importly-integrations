import { createHmac } from 'node:crypto';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { verifyWebhook, WebhookVerificationError } from '../src/index.js';

const secret = 'whsec_test';
const payload = JSON.stringify({ success: true, data: { jobId: 'job-1', type: 'transcribe', status: 'completed', text: 'Olá', data: { segments: [] } } });
const now = () => Math.floor(Date.now() / 1000);
const hmac = (body: string, time: number, key = secret) => createHmac('sha256', key).update(`${time}.${body}`).digest('hex');
const sign = (body = payload, time = now(), key = secret) => `t=${time},v1=${hmac(body, time, key)}`;

describe('verifyWebhook', () => {
	it('returns the body of a signed webhook, from a string or bytes', async () => {
		const bytes = new TextEncoder().encode(payload);
		for (const body of [payload, bytes, Buffer.from(payload), bytes.buffer as ArrayBuffer]) {
			expect(await verifyWebhook({ payload: body, signature: sign(), secret })).toEqual(JSON.parse(payload));
		}
	});

	it('narrows the result by status and type', async () => {
		const { data } = await verifyWebhook({ payload, signature: sign(), secret });
		if (data.status === 'failed') expectTypeOf(data.code).toEqualTypeOf<string | undefined>();
		else if (data.type === 'transcribe') expectTypeOf(data.text).toEqualTypeOf<string>();
		else if (data.type === 'import' && 'mediaUrl' in data) expectTypeOf(data.mediaUrl).toEqualTypeOf<string>();
	});

	it('takes either signature while a secret is being rotated', async () => {
		const time = now();
		const signature = `t=${time},v1=${hmac(payload, time, 'whsec_new')},v1=${hmac(payload, time)}`;
		await expect(verifyWebhook({ payload, signature, secret })).resolves.toBeDefined();
		await expect(verifyWebhook({ payload, signature, secret: 'whsec_new' })).resolves.toBeDefined();
	});

	it.each<[string, Partial<Parameters<typeof verifyWebhook>[0]>]>([
		['a changed body', { payload: payload.replace('job-1', 'job-2'), signature: sign() }],
		['another secret', { signature: sign(payload, now(), 'whsec_other') }],
		['an old request', { signature: sign(payload, now() - 301) }],
		['a request from the future', { signature: sign(payload, now() + 302) }],
		['a changed time', { signature: sign(payload, now() - 400).replace(/t=\d+/, `t=${now()}`) }],
		['no header', { signature: undefined }],
		['a null header', { signature: null }],
		['a malformed header', { signature: `t=${now()},v1=abc` }],
		['no secret', { signature: sign(), secret: '' }],
		['parsed JSON', { payload: JSON.parse(payload), signature: sign() }],
	])('refuses %s', async (_name, options) => {
		const promise = verifyWebhook({ payload, signature: sign(), secret, ...options });
		await expect(promise).rejects.toBeInstanceOf(WebhookVerificationError);
		await expect(promise).rejects.toMatchObject({ code: 'INVALID_WEBHOOK', retryable: false });
	});

	it('matches the example in the API reference’s format', async () => {
		const signature = `t=1763726400,v1=${hmac(payload, 1763726400)}`;
		await expect(verifyWebhook({ payload, signature, secret, toleranceSeconds: Infinity })).resolves.toBeDefined();
	});
});
