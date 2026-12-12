import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wav } from 'openfilm/service';
import openalchemy, { polling } from './openalchemy.mjs';

const KEY = 'oa-sk-live-test0123456789abcdef';
/** A fake OpenAlchemy on 127.0.0.1: `reply` answers each request; `seen` keeps them. */
let server, base;
let reply = () => [404, {}];
const seen = [];

before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const call = { method: req.method, url: new URL(req.url, 'http://x'), headers: req.headers, body: Buffer.concat(chunks) };
    seen.push(call);
    const [status, body, headers = {}] = await reply(call);
    const binary = Buffer.isBuffer(body) || body instanceof Uint8Array;
    res.writeHead(status, { 'content-type': binary ? 'application/octet-stream' : 'application/json', ...headers }).end(binary ? Buffer.from(body) : JSON.stringify(body));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
  /* the desktop app's address is written with its /v1: both are taken */
  process.env.OPENFILM_OPENALCHEMY_URL = `${base}/v1`;
  polling.ms = { image: 5, video: 5, music: 5 };
});
after(() => server.close());

const ctx = (files = {}, more = {}) => ({ key: KEY, root: '/project', signal: new AbortController().signal, say: () => {}, read: async (p) => files[p], ...more });
const form = (call) => new Request('http://x', { method: 'POST', headers: { 'content-type': call.headers['content-type'] }, body: call.body }).formData();
const sent = (method, path) => seen.filter((c) => c.method === method && c.url.pathname === path);

function png(w, h) {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

/**
 * One asynchronous job: taken at `submit`, running for `ready` asks, then succeeded with `done` (or `failed`); its
 * files at /files/….
 */
function job(submit, status, done, ready = 2) {
  let asks = 0;
  return (call) => {
    if (call.method === 'POST' && call.url.pathname === submit) return [202, { id: 'job_1', status: 'queued' }];
    if (call.method === 'GET' && call.url.pathname === status) {
      asks += 1;
      return [200, asks < ready ? { id: 'job_1', status: 'running', stage: 'rendering', progress: 40 } : { id: 'job_1', ...done }];
    }
    if (call.url.pathname === '/files/out.png') return [200, png(1536, 864)];
    if (call.url.pathname === '/files/out.mp4') return [200, Buffer.from('mp4')];
    if (call.url.pathname === '/files/out.mp3') return [200, Buffer.alloc(16000, 1)];
    return [404, { detail: { error: { message: 'Not found.', code: 'not_found' } } }];
  };
}

test('a picture: an image job with the key as a bearer token, asked after, its signed file fetched without the key', async () => {
  seen.length = 0;
  reply = job('/v1/images/jobs/generations', '/v1/images/jobs/job_1', { status: 'succeeded', result: { data: [{ url: `${base}/files/out.png` }] } });
  const result = await openalchemy.run('image', { out: 'hero', prompt: 'a brass key', ratio: '4:3', quality: 'high', transparent: true, seed: 7 }, ctx());
  const [submit] = sent('POST', '/v1/images/jobs/generations');
  assert.equal(submit.headers.authorization, `Bearer ${KEY}`);
  /* 1344 × 1008 in Kanaoka 2.5's multiples of 32 */
  assert.deepEqual(JSON.parse(submit.body), { model: 'kanaoka-2.5', prompt: 'a brass key', size: '1344x992', seed: 7 });
  assert.equal(sent('GET', '/v1/images/jobs/job_1').length, 2);
  const file = seen.find((c) => c.url.pathname === '/files/out.png');
  assert.equal(file.headers.authorization, undefined);
  assert.equal(result.files[0].path, 'assets/image/hero.png');
  assert.deepEqual([result.index[0].w, result.index[0].h], [1536, 864]);
  assert.equal(result.index[0].from.provider, 'openalchemy');
  assert.equal(result.receipt.notes.length, 2);
});

test('a picture from reference pictures: an edit job, each picture a file of the form; Kanaoka 2.1 at most 1536 a side', async () => {
  seen.length = 0;
  reply = job('/v1/images/jobs/edits', '/v1/images/jobs/job_1', { status: 'succeeded', result: { data: [{ b64_json: png(1536, 656).toString('base64') }] } }, 1);
  const files = { 'assets/image/a.png': new Uint8Array(png(8, 8)), 'assets/image/b.jpg': new Uint8Array([1, 2, 3]) };
  const result = await openalchemy.run('image', { out: 'pair', prompt: '<Picture 1> wearing <Picture 2>', ratio: '21:9', size: '4k', ref: ['assets/image/a.png', 'assets/image/b.jpg'] },
    ctx(files, { model: 'kanaoka-2.1' }));
  const body = await form(sent('POST', '/v1/images/jobs/edits')[0]);
  assert.equal(body.get('model'), 'kanaoka-2.1');
  assert.equal(body.get('size'), '1536x656');
  assert.deepEqual(body.getAll('image').map((f) => [f.name, f.type]), [['a.png', 'image/png'], ['b.jpg', 'image/jpeg']]);
  assert.equal(result.index[0].from.mode, 'edit');
  assert.deepEqual(result.index[0].from.refs, ['assets/image/a.png', 'assets/image/b.jpg']);
  assert.match(result.receipt.notes[0], /makes 1k pictures/);
});

test('a clip from the prompt: Kantoku 3 within 4–15 s, the nearest shape, 768P; its sound as the service says', async () => {
  seen.length = 0;
  reply = job('/v1/videos', '/v1/videos/job_1', { status: 'succeeded', credits: '600.0000', output: { url: `${base}/files/out.mp4`, duration: 15, width: 864, height: 1152, has_audio: true } });
  const said = [];
  const result = await openalchemy.run('video', { out: 'shot', prompt: 'a lighthouse at dusk, waves', duration: 20, 'aspect-ratio': '2:3' }, ctx({}, { say: (l) => said.push(l) }));
  assert.deepEqual(JSON.parse(sent('POST', '/v1/videos')[0].body), { model: 'kantoku-3-i2v', prompt: 'a lighthouse at dusk, waves', duration: 15, aspect_ratio: '3:4', resolution: '768P' });
  assert.equal(result.files[0].path, 'assets/video/shot.mp4');
  assert.deepEqual(Buffer.from(result.files[0].bytes), Buffer.from('mp4'));
  assert.equal(result.index[0].dur, 15);
  assert.equal(result.index[0].hasAudio, true);
  assert.equal(result.receipt.credits, '600.0000');
  assert.equal(result.receipt.notes.length, 2);
  assert.deepEqual(said, ['OpenAlchemy: rendering 40 %']);
});

test('a clip from a first and last frame takes the frame\'s shape; reference pictures go to Kantoku 3 Ref with a voice', async () => {
  seen.length = 0;
  reply = job('/v1/videos', '/v1/videos/job_1', { status: 'succeeded', output: { url: `${base}/files/out.mp4`, duration: 5, has_audio: true } });
  const files = { 'assets/image/a.png': new Uint8Array(png(16, 9)), 'assets/image/b.png': new Uint8Array(png(16, 9)), 'assets/audio/v.wav': wav(new Uint8Array(3200), 16000) };
  const framed = await openalchemy.run('video', { out: 'a', prompt: 'turns', 'first-frame': 'assets/image/a.png', 'last-frame': 'assets/image/b.png', 'aspect-ratio': '9:16' }, ctx(files));
  const body = JSON.parse(sent('POST', '/v1/videos')[0].body);
  assert.match(body.first_frame_url, /^data:image\/png;base64,/);
  assert.match(body.last_frame_url, /^data:image\/png;base64,/);
  assert.equal(body.aspect_ratio, undefined);
  assert.match(framed.receipt.notes[0], /first frame's shape/);

  seen.length = 0;
  reply = job('/v1/videos', '/v1/videos/job_1', { status: 'succeeded', output: { url: `${base}/files/out.mp4`, duration: 6, has_audio: true } });
  await openalchemy.run('video', { out: 'b', prompt: '<Picture 1> waves', duration: 6, 'input-reference': ['assets/image/a.png'], voice: 'assets/audio/v.wav' },
    ctx(files, { model: 'kantoku-3-ref' }));
  const ref = JSON.parse(sent('POST', '/v1/videos')[0].body);
  assert.equal(ref.model, 'kantoku-3-ref');
  assert.equal(ref.reference_image_urls.length, 1);
  assert.match(ref.audio_url, /^data:audio\/wav;base64,/);
  assert.equal(ref.duration, 6);
});

test('a person speaking a recording: the picture and the recording, no length asked; what is missing is said before anything is sent', async () => {
  seen.length = 0;
  const files = { 'assets/image/face.png': new Uint8Array(png(9, 16)), 'assets/audio/line.wav': wav(new Uint8Array(64000), 16000) };
  await assert.rejects(openalchemy.run('video', { out: 'x', prompt: 'talks', 'first-frame': 'assets/image/face.png' }, ctx(files, { model: 'kantoku-s2v' })), /give it with --audio/);
  await assert.rejects(openalchemy.run('video', { out: 'x', audio: 'assets/audio/line.wav' }, ctx(files, { model: 'kantoku-s2v' })), /--first-frame/);
  await assert.rejects(openalchemy.run('video', { out: 'x', prompt: 'p', audio: 'assets/audio/line.wav' }, ctx(files)), /makes its own sound/);
  assert.equal(seen.length, 0);
  reply = job('/v1/videos', '/v1/videos/job_1', { status: 'succeeded', output: { url: `${base}/files/out.mp4`, duration: 2, has_audio: true } });
  const result = await openalchemy.run('video', { out: 'talk', 'first-frame': 'assets/image/face.png', audio: 'assets/audio/line.wav', duration: 9, resolution: '1080p' }, ctx(files, { model: 'kantoku-s2v' }));
  const body = JSON.parse(sent('POST', '/v1/videos')[0].body);
  assert.deepEqual(Object.keys(body).sort(), ['audio_url', 'first_frame_url', 'model', 'prompt', 'resolution']);
  assert.equal(body.resolution, '480P');
  assert.equal(result.index[0].dur, 2);
  assert.deepEqual(result.receipt.notes, ['Kantoku S2V makes 480p, 576p, 720p: 480p']);
});

test('Kantoku 3 Max Ref: reference pictures, clips and recordings, each as many as it takes; 21:9 is its 2.4:1', async () => {
  seen.length = 0;
  reply = job('/v1/videos', '/v1/videos/job_1', { status: 'succeeded', output: { url: `${base}/files/out.mp4`, duration: 8, has_audio: false } });
  const files = { 'assets/image/a.png': new Uint8Array(png(16, 9)), 'assets/video/m.mp4': new Uint8Array([0, 0, 0, 24]), 'assets/audio/v.wav': wav(new Uint8Array(3200), 16000) };
  const clips = Array(5).fill('assets/video/m.mp4');
  const result = await openalchemy.run('video', { out: 'max', prompt: '<Picture 1> moves like <Video 1>', duration: 8, 'aspect-ratio': '21:9', resolution: '768p',
    'input-reference': ['assets/image/a.png'], video: clips, voice: ['assets/audio/v.wav', 'assets/audio/v.wav'] }, ctx(files, { model: 'kantoku-3-max-ref' }));
  const body = JSON.parse(sent('POST', '/v1/videos')[0].body);
  assert.equal(body.reference_video_urls.length, 4);
  assert.equal(body.reference_audio_urls.length, 2);
  assert.equal(body.audio_url, undefined);
  assert.equal(body.aspect_ratio, '2.4:1');
  assert.equal(body.resolution, '768P');
  assert.equal(result.index[0].hasAudio, false);
  assert.deepEqual(result.receipt.notes, ['Kantoku 3 Max Ref takes 4 reference clips: the rest were left out']);
});

test('a job taken before a restart is waited for, never submitted and paid again', async () => {
  seen.length = 0;
  let downloads = 0;
  const inner = job('/v1/videos', '/v1/videos/job_1', { status: 'succeeded', output: { url: `${base}/files/out.mp4`, duration: 5 } }, 1);
  reply = (call) => (call.url.pathname === '/files/out.mp4' && ++downloads === 1 ? [500, { error: 'storage hiccup' }] : inner(call));
  let kept;
  const run = { checkpoint: async (j) => { kept = j; } };
  await assert.rejects(openalchemy.run('video', { out: 'shot', prompt: 'rain' }, ctx({}, run)), /could not|500/);
  assert.deepEqual(kept, { id: 'job_1' });
  const result = await openalchemy.run('video', { out: 'shot', prompt: 'rain' }, ctx({}, { ...run, resume: kept }));
  assert.equal(result.index[0].dur, 5);
  assert.equal(sent('POST', '/v1/videos').length, 1);
});

test('what it refuses is said in its own words: no worker (nothing charged), a failed job, no balance', async () => {
  reply = () => [503, { error: { message: 'No GPU worker is online for this model right now.', code: 'no_video_worker' } }];
  await assert.rejects(openalchemy.run('video', { out: 'x', prompt: 'p' }, ctx()),
    (e) => /OpenAlchemy answered 503: No GPU worker is online for this model right now \(no_video_worker\)\. Nothing was charged/.test(e.message) && e.rejected === true);
  reply = job('/v1/videos', '/v1/videos/job_1', { status: 'failed', error: { code: 'engine_error', message: 'The shot could not be rendered.' } }, 1);
  await assert.rejects(openalchemy.run('video', { out: 'x', prompt: 'p' }, ctx()), (e) => /could not make it: The shot could not be rendered/.test(e.message) && e.rejected === true);
  reply = () => [402, { detail: { error: { message: 'Estimated cost exceeds spendable balance.', code: 'insufficient_balance' } } }];
  await assert.rejects(openalchemy.run('music', { out: 'x', prompt: 'p' }, ctx()), (e) => e.code === 'balance');
  reply = () => [403, { detail: { error: { message: "This API key isn't authorised for the requested model.", code: 'model_not_allowed' } } }];
  await assert.rejects(openalchemy.run('image', { out: 'x', prompt: 'p' }, ctx()), /answered 403: This API key isn't authorised for the requested model \(model_not_allowed\)/);
});

test('a song: Kagura Song, instrumental without lyrics, its length its own', async () => {
  seen.length = 0;
  reply = job('/v1/music/songs', '/v1/music/songs/job_1', { status: 'succeeded', output: { url: `${base}/files/out.mp3`, mime: 'audio/mpeg', duration: 96, lyrics: [], beats: { bpm: 120 } } });
  const result = await openalchemy.run('music', { out: 'bed', prompt: 'warm lofi piano', sec: 30 }, ctx());
  assert.deepEqual(JSON.parse(sent('POST', '/v1/music/songs')[0].body), { model: 'kagura-song', prompt: 'warm lofi piano', lyrics: '' });
  assert.equal(result.files[0].path, 'assets/audio/music/bed.mp3');
  assert.equal(result.index[0].dur, 96);
  assert.equal(result.receipt.instrumental, true);
  assert.equal(result.receipt.bpm, 120);
  assert.match(result.receipt.notes[0], /Kagura decides/);
});

test('voice-over: Kagura Voice as WAV, its length the service\'s count; voices built in first, by language and name', async () => {
  seen.length = 0;
  reply = (call) => call.url.pathname === '/v1/audio/speech'
    ? [200, wav(new Uint8Array(48000), 24000), { 'content-type': 'audio/wav', 'x-openalchemy-audio-seconds': '1.04' }]
    : [200, { data: [{ id: 'my_alice', name: 'my_alice', kind: 'cloned', language: 'en' }, { id: 'en_alice', name: 'en_alice', kind: 'builtin', language: 'en' }, { id: 'ja_mio', name: 'ja_mio', kind: 'builtin', language: 'ja' }] }];
  const line = await openalchemy.run('tts', { out: 'line', text: 'Hello there.', voice: 'en_alice', speed: 3 }, ctx());
  assert.deepEqual(JSON.parse(sent('POST', '/v1/audio/speech')[0].body), { model: 'kagura-voice', input: 'Hello there.', voice: 'en_alice', response_format: 'wav', speed: 2 });
  assert.equal(line.files[0].path, 'assets/audio/vo/line.wav');
  assert.equal(line.index[0].dur, 1.04);
  const voices = await openalchemy.run('voice', { language: 'en-US', prompt: 'alice', gender: 'f' }, ctx());
  assert.deepEqual(voices.receipt.voices.map((v) => v.voiceId), ['en_alice', 'my_alice']);
  assert.equal(voices.receipt.notes.length, 1);
});

test('transcription: SenseVoice as verbose_json, the speech as MP3; its text, no word timings', async () => {
  seen.length = 0;
  reply = () => [200, { text: 'Hello from OpenAlchemy.', language: 'en', duration: 3.76, segments: [{ start: 0, end: 3.76, text: 'Hello from OpenAlchemy.' }] }];
  const mp3 = new Uint8Array(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(100)]));
  const result = await openalchemy.run('asr', { src: 'assets/audio/vo/line.wav' }, ctx({ 'assets/audio/vo/line.wav': mp3 }));
  const body = await form(sent('POST', '/v1/audio/transcriptions')[0]);
  assert.equal(body.get('model'), 'sensevoice');
  assert.equal(body.get('response_format'), 'verbose_json');
  assert.equal(body.get('file').name, 'line.mp3');
  assert.deepEqual(result.index, [{ src: 'assets/audio/vo/line.wav', dur: 3.76, text: 'Hello from OpenAlchemy.', words: [], transcribed: true }]);
});

test('the key: with none, OpenAlchemy Studio on this machine is asked without one, the cloud not at all; a pasted key is held to its shape', async () => {
  reply = () => [200, { data: [] }];
  seen.length = 0;
  await openalchemy.run('voice', {}, { ...ctx(), key: '' });
  assert.equal(seen.at(-1).headers.authorization, undefined);
  const was = process.env.OPENFILM_OPENALCHEMY_URL;
  try {
    delete process.env.OPENFILM_OPENALCHEMY_URL;
    await assert.rejects(openalchemy.run('voice', {}, { ...ctx(), key: '' }), /has no key here/);
  } finally {
    process.env.OPENFILM_OPENALCHEMY_URL = was;
  }
  assert.doesNotThrow(() => openalchemy.checkKey('oa-sk-live-abcdefghijkl0123'));
  assert.throws(() => openalchemy.checkKey('sk-somebody-else'), /starts with oa-sk-/);
});

test('plugin.json says what the code does', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('./scripts/manifest.mjs', import.meta.url))], { stdio: 'pipe' });
});
