#!/usr/bin/env node
// @ts-check
/**
 * `node scripts/smoke.mjs <project folder> [verb…]`: each verb run against the real service, as OpenFilm's plugin host
 * runs it (`service.run(verb, args, ctx)`), its files written under the folder. The key is OPENALCHEMY_API_KEY; with
 * none, set OPENFILM_OPENALCHEMY_URL=http://127.0.0.1:20289 to use OpenAlchemy Studio's own server (signed in as the
 * desktop app). It spends credits: a picture, a line of voice-over, a song and a 2-second clip.
 *
 * Verbs, in order (each later one uses what an earlier made): voice image tts asr music video.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import provider from '../openalchemy.mjs';

const root = resolve(process.argv[2] ?? '');
if (!process.argv[2]) { console.error('usage: node scripts/smoke.mjs <project folder> [voice image tts asr music video]'); process.exit(2); }
const verbs = process.argv.slice(3).length ? process.argv.slice(3) : ['voice', 'image', 'tts', 'asr', 'music', 'video'];

/** @param {string} verb @param {Record<string, unknown>} args @param {string} [model] */
async function run(verb, args, model) {
  const started = Date.now();
  /** @type {any} */
  const ctx = {
    key: process.env.OPENALCHEMY_API_KEY ?? '', model, root, signal: AbortSignal.timeout(30 * 60_000),
    say: (/** @type {string} */ line) => console.log(`  ${line}`),
    read: async (/** @type {string} */ path) => new Uint8Array(await readFile(join(root, path))),
    checkpoint: async (/** @type {unknown} */ job) => console.log(`  job ${JSON.stringify(job)}`),
  };
  console.log(`${verb}${model ? ` (${model})` : ''} …`);
  const result = await provider.run(/** @type {any} */ (verb), args, ctx);
  for (const file of result.files) {
    if (!('bytes' in file)) continue;
    await mkdir(dirname(join(root, file.path)), { recursive: true });
    await writeFile(join(root, file.path), file.bytes);
  }
  const { voices, ...receipt } = /** @type {any} */ (result.receipt);
  console.log(`  ${((Date.now() - started) / 1000).toFixed(1)} s`, JSON.stringify(receipt), voices ? `${voices.length} voices: ${voices.map((/** @type {any} */ v) => v.voiceId).join(', ')}` : '');
  return result;
}

for (const verb of verbs) {
  try {
    if (verb === 'voice') await run('voice', { language: 'en', limit: 5 });
    if (verb === 'image') await run('image', { out: 'lighthouse', prompt: 'A lighthouse on a rocky coast at dusk, warm light in its windows, waves below, cinematic', ratio: '16:9' });
    if (verb === 'tts') await run('tts', { out: 'hello', voice: 'en_alice', text: 'Hello from OpenAlchemy. This line was made through the OpenFilm plugin.' });
    if (verb === 'asr') await run('asr', { src: 'assets/audio/vo/hello.wav' });
    if (verb === 'music') await run('music', { out: 'bed', prompt: 'Calm instrumental lofi piano with soft drums, 80 BPM, warm and gentle' });
    if (verb === 'video') await run('video', { out: 'lighthouse', prompt: 'Waves roll in below the lighthouse; the camera slowly pushes in.', 'first-frame': 'assets/image/lighthouse.png', duration: 2 }, 'kantoku-i2v');
  } catch (e) {
    console.log(`  failed: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
