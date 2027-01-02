import { describe, expect, it } from 'vitest';
import { Importly, JobFailedError } from '../src/index.js';

// Real calls, about $0.06 in all: IMPORTLY_API_KEY=... npm run test:live
// (IMPORTLY_BASE_URL picks another server). Skipped everywhere else.
const VIDEO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'; // 19 seconds
const PLAYLIST = 'https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI';

describe.skipIf(!process.env.IMPORTLY_LIVE_TESTS).concurrent('the real API', { timeout: 300_000 }, () => {
	const importly = new Importly({ timeoutMs: 280_000 });

	it('transcribes, and returns the same job for the same key', async () => {
		const idempotencyKey = crypto.randomUUID();
		const options = { mode: 'captions', maxCostDollars: 0.01, idempotencyKey } as const;
		const first = await importly.transcribe(VIDEO, options);
		expect(first.text).toMatch(/elephants/i);
		expect(first.data.segments[0].end).toBeGreaterThan(first.data.segments[0].start);
		expect((await importly.transcribe(VIDEO, options)).jobId).toBe(first.jobId);
	});

	it('cuts a clip whose file downloads', async () => {
		const clip = await importly.clip(VIDEO, { start: 2, end: '0:05', videoQuality: '360p', maxCostDollars: 0.02 });
		expect(clip.duration).toBeCloseTo(3, 0);
		expect(clip.clip).toEqual({ start: 2, end: 5 });
		const file = await fetch(clip.mediaUrl);
		expect(file.status).toBe(200);
		expect((await file.arrayBuffer()).byteLength).toBe(clip.fileSizeBytes);
	});

	it('cuts several clips, and reports the one that failed', async () => {
		const clips = [{ start: 0, end: 2 }, { start: 900, end: 930 }];
		const result = await importly.import(VIDEO, { clips, videoQuality: '360p', maxCostDollars: 0.03 });
		expect(result.clips).toMatchObject([
			{ status: 'completed', result: { mediaUrl: expect.stringMatching(/^https:/) } },
			{ status: 'failed', code: 'CLIP_OUT_OF_RANGE' },
		]);
	});

	it('starts an audio import, then waits for it by id', async () => {
		const { jobId } = await importly.start('import', VIDEO, { includeVideo: false, maxCostDollars: 0.02 });
		const file = await importly.wait('import', jobId);
		expect(file).toMatchObject({ jobId, mimeType: 'audio/mpeg' });
		expect((await importly.get('import', jobId)).status).toBe('completed');
	});

	it('reads metadata', async () => {
		const [full, basic] = await Promise.all([importly.metadata(VIDEO), importly.basicMetadata(VIDEO)]);
		expect(full.title).toBe('Me at the zoo');
		expect(full.downloadOptions?.video.length).toBeGreaterThan(0);
		expect(basic).toMatchObject({ title: 'Me at the zoo', isLive: false });
	});

	it('pages through a playlist', async () => {
		const ids = new Set<string>();
		let pages = 0;
		for await (const page of importly.collection(PLAYLIST, { limit: 3 })) {
			for (const item of page.items) ids.add(item.id);
			if (++pages === 2) break;
		}
		expect(ids.size).toBe(6);
	});

	it('throws typed errors', async () => {
		const failed = await importly.transcribe(VIDEO, { mode: 'captions', clip: { start: 900 } }).catch((error) => error);
		expect(failed).toBeInstanceOf(JobFailedError);
		expect(failed).toMatchObject({ code: 'CLIP_OUT_OF_RANGE', retryable: false, jobId: expect.any(String), documentationUrl: expect.stringContaining('/docs/errors/') });

		await expect(importly.import('not a link')).rejects.toMatchObject({ status: 400, code: 'INVALID_URL' });
		await expect(new Importly({ apiKey: 'wrong' }).balance()).rejects.toMatchObject({ name: 'AuthenticationError', code: 'UNAUTHORIZED' });
		await expect(importly.get('import', crypto.randomUUID())).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
	});

	it('reads the balance', async () => {
		expect((await importly.balance()).balance).toBeGreaterThan(0);
	});
});
