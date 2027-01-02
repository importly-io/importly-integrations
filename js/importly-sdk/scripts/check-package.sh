#!/usr/bin/env bash
# Installs the packed package in empty projects, the way a user gets it, and loads it from ESM, CommonJS and TypeScript.
set -euo pipefail

package_dir="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$package_dir"
npm run --silent build
npm pack --silent --pack-destination "$work" > /dev/null
cd "$work"
npm init -y > /dev/null
npm install --silent --no-fund --no-audit ./importly-sdk-*.tgz
test "$(ls node_modules)" = "importly-sdk" || { echo "It installed dependencies"; exit 1; }

check='const i = new Importly({ apiKey: "k", fetch: async () => Response.json({ success: true, data: { balance: 1, currency: "USD" } }) });
i.balance().then(({ balance }) => { if (balance !== 1 || !(new JobFailedError("x") instanceof Error) || typeof verifyWebhook !== "function") process.exit(1); console.log(process.argv[1].split("/").pop(), "ok"); });'
echo "import { Importly, JobFailedError, verifyWebhook } from 'importly-sdk'; $check" > esm.mjs
echo "const { Importly, JobFailedError, verifyWebhook } = require('importly-sdk'); $check" > cjs.cjs
node esm.mjs
node cjs.cjs

cat > types.mts <<'TS'
import { Importly, JobFailedError, verifyWebhook, type Transcript } from 'importly-sdk'
const importly = new Importly()
const transcript: Transcript = await importly.transcribe('https://example.com', { mode: 'auto', maxCostDollars: 0.5 })
const first: number = transcript.data.segments[0].start
const url: string = (await importly.clip('https://example.com', { start: '38:26', end: '38:50' })).mediaUrl
for await (const page of importly.collection('https://example.com')) page.items.map((item) => item.url)
const { data } = await verifyWebhook({ payload: '', signature: null, secret: '' })
if (data.status === 'completed' && data.type === 'transcribe') data.text.trim()
// @ts-expect-error not a mode
importly.transcribe('https://example.com', { mode: 'fast' })
export { first, url, JobFailedError }
TS
sed 's/^const transcript/async function main() { const transcript/; s/^export .*/return [first, url] }\nvoid main; void JobFailedError/' types.mts > types.cts

npm install --silent --no-fund --no-audit --no-save typescript@5.9 @types/node@22
npx tsc --noEmit --strict --target es2022 --lib es2022 --types node --module nodenext --skipLibCheck false types.mts types.cts
echo '{"compilerOptions":{"noEmit":true,"strict":true,"target":"es2022","lib":["es2022","dom"],"types":[],"module":"esnext","moduleResolution":"bundler","skipLibCheck":false},"files":["types.mts"]}' > tsconfig.json
npx tsc -p tsconfig.json
echo "types ok (Node ESM, Node CommonJS, bundler without Node types)"
