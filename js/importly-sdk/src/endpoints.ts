import type { JobType } from './types.js';

/** Each job type's path. Its status is at `<path>/status`. */
export const PATHS: Record<JobType, string> = {
	import: '/import',
	transcribe: '/transcribe',
	metadata: '/metadata',
	'basic-metadata': '/metadata/basic',
	collection: '/collection',
};
