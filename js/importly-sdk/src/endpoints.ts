import type { JobType } from './types.js';

/** Each job type's path. Its status is at `<path>/status`. */
export const PATHS: Record<JobType, string> = {
	import: '/import',
	transcribe: '/transcribe',
	metadata: '/metadata',
	'basic-metadata': '/metadata/basic',
	collection: '/collection',
};

/**
 * Where the API takes `wait`, which holds a request open until the job ends. Everything else is polled.
 * When the API takes it in more places, add their job types here; nothing else has to change.
 */
export const WAIT_SUPPORT: Record<'submit' | 'status', JobType[]> = { submit: ['transcribe'], status: [] };
