import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadAssets } from './assets.mjs';

const root = new URL('../', import.meta.url);
const server = new URL('dist/server/', root);
const hosting = new URL('dist/.openai/', root);
let manifest;
try {
  manifest = JSON.parse(await readFile(new URL('.openai/hosting.json', root), 'utf8'));
  if (!manifest.project_id || manifest.static) throw Error('Invalid Sites Worker manifest.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const app = await readFile(new URL('src/receipt.mjs', root), 'utf8');
const assets = await loadAssets();
const artifact = new URL('index.js', server);
await mkdir(server, { recursive: true });
await writeFile(artifact, app + '\nexport default { fetch: createApp(' + JSON.stringify(assets) + ') };\n');
if (manifest) {
  await mkdir(hosting, { recursive: true });
  await writeFile(new URL('hosting.json', hosting), JSON.stringify(manifest, null, 2) + '\n');
}

const { default: built } = await import(artifact);
const response = await built.fetch(new Request('https://receipt-watch-build.invalid/'));
if (!response.ok || !(await response.text()).includes('Review a USDC payment')) {
  throw Error('Built Worker failed its page check.');
}
console.log('Verified dist/server/index.js');
