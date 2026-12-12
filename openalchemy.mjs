// @ts-check
/**
 * OpenAlchemy with the person's own key: pictures (Kanaoka), video clips with sound and lip sync (Kantoku), songs
 * (Kagura Song), voice-over (Kagura Voice) and transcription (SenseVoice). Its API is OpenAI's shape where OpenAI has
 * one (https://openalchemy.io/api), under /v1, key as a bearer token; pictures, clips and songs are asynchronous jobs:
 * submitted, asked after until they are done, then their file (a short-lived signed address of its own storage, which
 * takes no key) downloaded. Every job taken is told to `ctx.checkpoint`, so a restart waits for it instead of paying
 * twice. Pictures, clips and recordings a model is given go inline, as data: URIs.
 *
 * OPENFILM_OPENALCHEMY_URL points it at another address with the same paths: OpenAlchemy Studio (the desktop app)
 * serves one at http://127.0.0.1:20289, signed in as the app's account, so there a run with no key sends none.
 */
import { billedBy, call, clamp, dataUri, download, landing, list, madePicture, mediaSeconds, mimeOf, modelOf, needed, notes, number, pictureSize, pngOnly, RATIO_SIZE, round, service, serviceUrl, sleep, speechUpload, text, wavSeconds } from 'openfilm/service';

/** @typedef {import('openfilm/service').Provider} Provider @typedef {import('openfilm/service').RunContext} RunContext @typedef {import('openfilm/service').ModelSpec} ModelSpec */

const NAME = 'OpenAlchemy';
const ID = 'openalchemy';

/**
 * Each picture model: how large a side may be and the multiple each side is (GET /v1/models, capabilities), the sizes
 * offered, and how many reference pictures it takes.
 * @type {Record<string, { name: string, max: number, multiple: number, sizes: string[], refs: number }>}
 */
const IMAGE = {
  'kanaoka-2.5': { name: 'Kanaoka 2.5', max: 4096, multiple: 32, sizes: ['1k', '2k', '4k'], refs: 4 },
  'kanaoka-2.5-pe': { name: 'Kanaoka 2.5 PE (the prompt rewritten first)', max: 4096, multiple: 32, sizes: ['1k', '2k', '4k'], refs: 4 },
  'kanaoka-2.1': { name: 'Kanaoka 2.1', max: 1536, multiple: 16, sizes: ['1k'], refs: 4 },
  'kanaoka-2.1-style': { name: 'Kanaoka 2.1 Style (anime)', max: 1536, multiple: 16, sizes: ['1k'], refs: 4 },
};

const R5 = ['16:9', '9:16', '1:1', '4:3', '3:4'];
const MAX_RATIOS = [...R5, '21:9'];
/**
 * Each video model (POST /v1/videos), by what it is made from: `frames` (a first and/or last frame, or the prompt
 * alone where `t2v`), `refs` (reference pictures, and for Max reference clips and recordings), `speech` (a picture
 * speaking or singing a recording, `--audio`, as long as it), `lipsync` (a clip's lips made to follow a recording) or
 * `animate` (a picture's character doing what a clip does). `seconds` its lengths, `sizes` its resolutions (the first
 * its default), `sound` whether it makes its own sound.
 * @type {Record<string, { name: string, from: 'frames' | 'refs' | 'speech' | 'lipsync' | 'animate', seconds: [number, number], ratios?: string[], sizes?: string[], t2v?: boolean, firstRequired?: boolean, refs?: number, clips?: number, voices?: number, soundtrack?: boolean, sound: boolean }>}
 */
const VIDEO = {
  'kantoku-3-i2v': { name: 'Kantoku 3', from: 'frames', seconds: [4, 15], ratios: R5, sizes: ['768p'], t2v: true, sound: true },
  'kantoku-3-ref': { name: 'Kantoku 3 Ref', from: 'refs', seconds: [4, 15], ratios: R5, sizes: ['768p'], refs: 9, voices: 1, sound: true },
  'kantoku-3-max-i2v': { name: 'Kantoku 3 Max', from: 'frames', seconds: [1, 60], ratios: MAX_RATIOS, sizes: ['720p', '480p', '768p'], soundtrack: true, sound: false },
  'kantoku-3-max-ref': { name: 'Kantoku 3 Max Ref', from: 'refs', seconds: [1, 60], ratios: MAX_RATIOS, sizes: ['720p', '480p', '768p'], refs: 9, clips: 4, voices: 4, soundtrack: true, sound: false },
  'kantoku-i2v': { name: 'Kantoku I2V', from: 'frames', seconds: [2, 10], ratios: R5, sizes: ['480p', '576p', '720p'], firstRequired: true, sound: false },
  'kantoku-3-s2v': { name: 'Kantoku 3 S2V', from: 'speech', seconds: [4, 15], sizes: ['768p'], sound: true },
  'kantoku-s2v': { name: 'Kantoku S2V', from: 'speech', seconds: [2, 45], sizes: ['480p', '576p', '720p'], sound: true },
  'kantoku-avatar': { name: 'Kantoku Avatar', from: 'speech', seconds: [1, 60], sound: true },
  'kantoku-lipsync': { name: 'Kantoku Lipsync', from: 'lipsync', seconds: [1, 30], sound: true },
  'kantoku-animate': { name: 'Kantoku Animate', from: 'animate', seconds: [2, 30], sizes: ['480p', '576p', '720p'], sound: false },
};
/** what each video model is called in menus */
const VIDEO_NAMES = /** @type {Record<string, string>} */ ({
  'kantoku-3-i2v': 'Kantoku 3 (4–15 s with sound, from frames or the prompt)',
  'kantoku-3-ref': 'Kantoku 3 Ref (4–15 s with sound, from reference pictures)',
  'kantoku-3-max-i2v': 'Kantoku 3 Max (up to 60 s, from a first and last frame)',
  'kantoku-3-max-ref': 'Kantoku 3 Max Ref (up to 60 s, from reference pictures, clips and recordings)',
  'kantoku-i2v': 'Kantoku I2V (a first frame moving, silent)',
  'kantoku-3-s2v': 'Kantoku 3 S2V (a person in a picture speaking or singing a recording)',
  'kantoku-s2v': 'Kantoku S2V (a person in a picture speaking or singing a recording, up to 45 s)',
  'kantoku-avatar': 'Kantoku Avatar (a still picture saying a recording)',
  'kantoku-lipsync': 'Kantoku Lipsync (a clip\'s lips made to follow a recording)',
  'kantoku-animate': 'Kantoku Animate (a picture\'s character doing what a clip does)',
});

/** What a clip model makes, as the canvas offers it (contract.mjs ModelSpec). @param {typeof VIDEO[string]} v @returns {ModelSpec} */
function videoSpec(v) {
  const sizes = v.sizes ? { sizes: v.sizes, ...(v.sizes.length > 1 ? { defaultResolution: v.sizes[0] } : {}) } : {};
  if (v.from === 'frames') return { ratios: v.ratios, seconds: v.seconds, refs: 0, frames: v.firstRequired ? 'first-required' : true, ...sizes };
  if (v.from === 'refs') return { ratios: v.ratios, seconds: v.seconds, refs: v.refs, ...(v.clips ? { clip: v.clips } : {}), ...(v.voices ? { voice: v.voices > 1 ? v.voices : true } : {}), ...sizes };
  if (v.from === 'animate') return { seconds: v.seconds, refs: 1, needs: 'clip', ...sizes };
  return { seconds: v.seconds, refs: v.from === 'lipsync' ? 0 : 1, needs: 'audio', ...sizes };
}

/** the models it makes each kind of media with, the default first (GET /v1/models) */
const MODELS = {
  image: Object.entries(IMAGE).map(([id, m]) => ({ id, name: m.name, spec: /** @type {ModelSpec} */ ({ ratios: Object.keys(RATIO_SIZE), refs: m.refs, sizes: m.sizes }) })),
  video: Object.entries(VIDEO).map(([id, v]) => ({ id, name: VIDEO_NAMES[id], spec: videoSpec(v) })),
  music: [{ id: 'kagura-song', name: 'Kagura Song (a whole song, sung or instrumental)' }],
  tts: [{ id: 'kagura-voice', name: 'Kagura Voice' }],
  asr: [{ id: 'sensevoice', name: 'SenseVoice' }],
};

/** How long to wait between asking after a job (tests make it short). */
export const polling = { ms: { image: 2000, video: 5000, music: 5000 } };
/** The largest file sent inline (the API takes 50 MB; base64 makes it a third larger). */
const INLINE_MAX = 36 * 1024 * 1024;
/** The largest recording it transcribes. */
const ASR_MAX = 25 * 1024 * 1024;
/** What it answers itself, read here to say its own reason (the rest `call` says: a key, a balance, a gateway). */
const KEEP = [400, 403, 404, 409, 410, 413, 422, 429, 503];

/** Its address: the public one, or OPENFILM_OPENALCHEMY_URL (with or without its /v1). */
const origin = () => serviceUrl('OPENALCHEMY', 'https://api.openalchemy.io').replace(/\/v1$/, '');
/** An address on this machine (OpenAlchemy Studio's local server). @param {string} base */
const local = (base) => { try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname); } catch { return false; } };

/**
 * A request to OpenAlchemy's API: the key as a bearer token (none to OpenAlchemy Studio's own server when there is
 * none: it signs in itself), and what it refused said in its own words.
 * @param {RunContext} ctx @param {string} path @param {RequestInit} [init]
 */
async function ask(ctx, path, init = {}) {
  const base = origin();
  /** @type {Record<string, string>} */
  const headers = { ...(ctx.door.keyless && local(base) ? {} : { authorization: 'Bearer {key}' }), .../** @type {Record<string, string>} */ (init.headers ?? {}) };
  const res = await call(NAME, `${base}${path}`, { ...init, headers }, ctx, { keep: KEEP });
  if (res.ok) return res;
  const body = /** @type {any} */ (await res.json().catch(() => null));
  const error = body?.detail?.error ?? body?.error ?? body?.detail;
  const message = typeof error === 'string' ? error : text(error?.message) || `status ${res.status}`;
  const code = typeof error === 'object' ? text(error?.code) : '';
  const free = res.status === 503 ? ' Nothing was charged; try again in a while.' : '';
  const reason = ctx.door.hide(message).replace(/\.\s*$/, '');
  throw Object.assign(new Error(`${NAME} answered ${res.status}: ${reason}${code ? ` (${code})` : ''}.${free}`),
    { status: res.status, answered: true, ...(res.status === 503 ? { rejected: true } : {}) });
}

/** A JSON request's answer. @param {RunContext} ctx @param {string} path @param {RequestInit} [init] */
const json = async (ctx, path, init) => /** @type {any} */ (await (await ask(ctx, path, init)).json());
const posted = (/** @type {unknown} */ body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/**
 * One asynchronous job: submitted (or, a job taken before and given back after a restart, waited for again, never
 * submitted and paid twice), asked after every `every` ms until it is done, then its final answer. A cancelled run
 * cancels the job too, unless whoever ran it keeps jobs to wait for after a restart.
 * @param {RunContext} ctx @param {{ submit: () => Promise<any>, status: (id: string) => string, cancel: (id: string) => RequestInit & { path: string }, every: number }} job
 */
async function awaited(ctx, job) {
  const taken = ctx.resume?.id ? ctx.resume : await job.submit();
  const id = text(taken?.id);
  if (!id) throw new Error(`${NAME} did not take the request.`);
  await ctx.checkpoint?.({ id });
  const stop = () => {
    if (ctx.checkpoint) return;
    const { path, ...init } = job.cancel(id);
    ctx.door.fetch(`${origin()}${path}`, { ...init, headers: ctx.door.keyless && local(origin()) ? {} : { authorization: 'Bearer {key}' } }).then((r) => r.body?.cancel(), () => {});
  };
  ctx.signal.addEventListener('abort', stop, { once: true });
  try {
    let said = '';
    for (;;) {
      const now = await json(ctx, job.status(id));
      if (now?.status === 'succeeded') return now;
      if (['failed', 'cancelled', 'canceled', 'expired'].includes(now?.status)) {
        const why = text(now?.error?.message) || text(now?.error?.code) || now.status;
        throw Object.assign(new Error(`${NAME} could not make it: ${why}`), { rejected: true });
      }
      const stage = [text(now?.stage), Number.isFinite(now?.progress) && now.progress > 0 ? `${Math.round(now.progress)} %` : ''].filter(Boolean).join(' ');
      if (stage && stage !== said) { said = stage; ctx.say?.(`${NAME}: ${stage}`); }
      await sleep(job.every, ctx.signal);
    }
  } finally {
    ctx.signal.removeEventListener('abort', stop);
  }
}

/** A project file as the API takes one inline: a data: URI, or a sentence when it is too large. @param {string} path @param {RunContext} ctx */
async function inline(path, ctx) {
  const size = ctx.inputSize?.(path);
  if (size !== undefined && size > INLINE_MAX) throw new Error(`${path} is ${Math.ceil(size / 1048576)} MB: ${NAME} takes files of up to 36 MB here. Use a shorter or smaller one.`);
  const uri = await dataUri(path, ctx);
  if (uri.length > INLINE_MAX * 4 / 3 + 64) throw new Error(`${path} is too large to send to ${NAME} (36 MB at most here). Use a shorter or smaller one.`);
  return uri;
}

/** The ratio of `list` nearest `asked` (`21:9` is Max's `2.4:1`). @param {string} asked @param {string[]} offered */
function nearest(asked, offered) {
  const value = (/** @type {string} */ r) => { const [w, h] = r.split(':').map(Number); return w > 0 && h > 0 ? Math.log(w / h) : NaN; };
  const want = value(asked);
  if (!Number.isFinite(want)) return null;
  return offered.reduce((best, r) => (Math.abs(value(r) - want) < Math.abs(value(best) - want) ? r : best));
}

/** @type {Provider} */
const definition = {
  id: ID,
  name: NAME,
  env: 'OPENALCHEMY_API_KEY',
  key: { hosts: ['api.openalchemy.io'], urls: ['OPENFILM_OPENALCHEMY_URL'], valid: '^oa-sk-[A-Za-z0-9_-]{12,}$', invalid: 'An OpenAlchemy API key starts with oa-sk-: make one at grid.openalchemy.io/api-keys.' },
  keysUrl: 'https://grid.openalchemy.io/api-keys',
  billingUrl: 'https://grid.openalchemy.io/billing',
  pricingUrl: 'https://openalchemy.io/pricing',
  verbs: ['image', 'video', 'music', 'voice', 'tts', 'asr'],
  models: MODELS,
  speechFormat: 'mp3',
  async run(verb, args, ctx) {
    if (verb === 'image') return image(args, ctx);
    if (verb === 'video') return video(args, ctx);
    if (verb === 'music') return song(args, ctx);
    if (verb === 'voice') return voices(args, ctx);
    if (verb === 'tts') return speech(args, ctx);
    if (verb === 'asr') return transcript(args, ctx);
    throw new Error(`${NAME} does not do ${verb}.`);
  },
};

/**
 * A picture from the prompt, or (`--ref`, up to 4) from reference pictures, which the prompt names <Picture 1>…,
 * as an asynchronous job (/v1/images/jobs).
 * @param {Record<string, unknown>} args @param {RunContext} ctx
 */
async function image(args, ctx) {
  const prompt = needed(args, 'prompt');
  const model = modelOf(MODELS, 'image', ctx);
  const spec = IMAGE[model];
  pngOnly(args, spec.name);
  const ratio = text(args.ratio) || '3:2';
  if (!RATIO_SIZE[ratio]) throw new Error(`--ratio is one of ${Object.keys(RATIO_SIZE).join(', ')}.`);
  const said = [];
  const asked = text(args.size).toLowerCase() || '1k';
  const size = spec.sizes.includes(asked) ? asked : spec.sizes.at(-1) ?? '1k';
  if (size !== asked) said.push(`${spec.name} makes ${spec.sizes.join(', ')} pictures: ${size}`);
  const px = pictureSize(ratio, size) ?? RATIO_SIZE[ratio];
  const scale = Math.min(1, spec.max / Math.max(px.width, px.height));
  const side = (/** @type {number} */ v) => Math.max(spec.multiple, Math.floor((v * scale) / spec.multiple) * spec.multiple);
  const pixels = `${side(px.width)}x${side(px.height)}`;
  let refs = list(args.ref);
  if (refs.length > spec.refs) { said.push(`${spec.name} takes ${spec.refs} reference pictures: the rest were left out`); refs = refs.slice(0, spec.refs); }
  if (args.transparent) said.push(`--transparent: ${spec.name} makes opaque pictures`);
  if (text(args.quality) && text(args.quality) !== 'low') said.push(`--quality ${text(args.quality)}: ${spec.name} has one quality`);
  if (text(args.mask) || text(args.markup)) said.push('--mask, --markup: left out (give the picture as --ref and say the change in the prompt)');
  const seed = number(args.seed);
  const submit = async () => {
    if (!refs.length) return json(ctx, '/v1/images/jobs/generations', posted({ model, prompt, size: pixels, ...(seed !== null ? { seed } : {}) }));
    const form = new FormData();
    form.set('model', model);
    form.set('prompt', prompt);
    form.set('size', pixels);
    if (seed !== null) form.set('seed', String(seed));
    for (const ref of refs) form.append('image', new Blob([new Uint8Array(await ctx.read(ref))], { type: mimeOf(ref) }), ref.split('/').pop());
    return json(ctx, '/v1/images/jobs/edits', { method: 'POST', body: form });
  };
  const done = await awaited(ctx, { submit, status: (id) => `/v1/images/jobs/${encodeURIComponent(id)}`, cancel: (id) => ({ path: `/v1/images/jobs/${encodeURIComponent(id)}`, method: 'DELETE' }), every: polling.ms.image });
  const made = done?.result?.data?.[0];
  const path = landing('image', args.out, 'png');
  const from = { mode: refs.length ? 'edit' : 'generate', prompt, provider: ID, model, ...(refs.length ? { refs } : {}) };
  if (text(made?.b64_json)) {
    const picture = madePicture({ path, bytes: new Uint8Array(Buffer.from(made.b64_json, 'base64')), prompt, provider: ID, model, notes: said });
    return { ...picture, index: [{ ...picture.index[0], from }], cost: billedBy(NAME) };
  }
  if (!text(made?.url)) throw new Error(`${NAME} answered without a picture.`);
  if (ctx.handOff) {
    return { files: [{ path, url: made.url, type: 'image/png' }], index: [{ src: path, kind: 'image', from }], receipt: { provider: ID, model, src: path, size: pixels, ...notes(said) }, cost: billedBy(NAME) };
  }
  const { bytes } = await download(NAME, made.url, ctx);
  const picture = madePicture({ path, bytes, prompt, provider: ID, model, notes: said });
  return { ...picture, index: [{ ...picture.index[0], from }], cost: billedBy(NAME) };
}

/**
 * A clip, the chosen model's way (VIDEO): from frames or the prompt, from reference pictures (and, Max, clips and
 * recordings), a person in a picture speaking a recording, a clip's lips made to follow one, or a picture's character
 * doing what a clip does.
 * @param {Record<string, unknown>} args @param {RunContext} ctx
 */
async function video(args, ctx) {
  const model = modelOf(MODELS, 'video', ctx);
  const spec = VIDEO[model];
  const prompt = text(args.prompt);
  const said = [];
  const first = text(args['first-frame']);
  const last = text(args['last-frame']);
  let refs = list(args['input-reference']);
  /* --video and --voice may be given more than once (Max Ref takes up to 4 of each); the others take one */
  let clips = list(args.video);
  const clip = clips[0] ?? '';
  const audio = text(args.audio);
  let spoken = list(args.voice);
  const voice = spoken[0] ?? '';
  const path = landing('video', args.out, 'mp4');
  /** @type {Record<string, unknown>} */
  const body = { model };

  /* what each kind is made from, and what it is not */
  if (spec.from === 'frames') {
    if (!prompt) needed(args, 'prompt');
    if (spec.firstRequired && !first) throw new Error(`${spec.name} moves a first frame: give it with --first-frame.`);
    if (!spec.t2v && !first && !last) throw new Error(`${spec.name} makes a clip from a first and / or a last frame: give --first-frame (and --last-frame).`);
    if (first) body.first_frame_url = await inline(first, ctx);
    if (last) body.last_frame_url = await inline(last, ctx);
    if (refs.length) { said.push(`${spec.name} takes no reference pictures: they were left out (--model kantoku-3-ref takes them)`); refs = []; }
  } else if (spec.from === 'refs') {
    if (!prompt) needed(args, 'prompt');
    if (first) { refs = [first, ...refs]; said.push('--first-frame: given as the first reference picture'); }
    if (!refs.length && !clip) throw new Error(`${spec.name} makes a clip from reference pictures: give them with --input-reference (the prompt names them <Picture 1>, <Picture 2>…).`);
    if (refs.length > (spec.refs ?? 0)) { said.push(`${spec.name} takes ${spec.refs} reference pictures: the rest were left out`); refs = refs.slice(0, spec.refs); }
    if (refs.length) body.reference_image_urls = await Promise.all(refs.map((r) => inline(r, ctx)));
    if (clip && !spec.clips) throw new Error(`--video: ${spec.name} takes no reference clip. --model kantoku-3-max-ref takes up to 4.`);
    if (clips.length > (spec.clips ?? 0)) { said.push(`${spec.name} takes ${spec.clips} reference clips: the rest were left out`); clips = clips.slice(0, spec.clips); }
    if (clips.length) body.reference_video_urls = await Promise.all(clips.map((c) => inline(c, ctx)));
    if (spoken.length > (spec.voices ?? 0)) { said.push(`${spec.name} takes ${spec.voices} voice${spec.voices === 1 ? '' : 's'}: the rest were left out`); spoken = spoken.slice(0, spec.voices); }
    /* Kantoku 3 Ref takes one voice (<Audio 1>), Max Ref up to 4 reference recordings */
    if (spoken.length) {
      if ((spec.voices ?? 0) > 1) body.reference_audio_urls = await Promise.all(spoken.map((v) => inline(v, ctx)));
      else body.audio_url = await inline(voice, ctx);
    }
  } else if (spec.from === 'speech') {
    const picture = first || refs[0];
    if (!audio) throw new Error(`${spec.name} makes a person speak or sing a recording: give it with --audio.`);
    if (!picture) throw new Error(`${spec.name} makes the person in a picture speak: give the picture with --first-frame.`);
    body.first_frame_url = await inline(picture, ctx);
    body.audio_url = await inline(audio, ctx);
  } else if (spec.from === 'lipsync') {
    if (!clip || !audio) throw new Error(`${spec.name} makes a clip's lips follow a recording: give the clip with --video and the recording with --audio.`);
    body.video_url = await inline(clip, ctx);
    body.audio_url = await inline(audio, ctx);
  } else {
    const picture = first || refs[0];
    if (!clip || !picture) throw new Error(`${spec.name} makes the character of a picture do what a clip does: give the picture with --first-frame and the clip with --video.`);
    body.first_frame_url = await inline(picture, ctx);
    body.driving_video_url = await inline(clip, ctx);
  }
  if (audio && (spec.from === 'frames' || spec.from === 'refs')) {
    if (!spec.soundtrack) throw new Error(`--audio: ${spec.name} makes its own sound. A person speaking a recording is --model kantoku-3-s2v or kantoku-s2v; a clip drawn to a soundtrack, kantoku-3-max-i2v or kantoku-3-max-ref.`);
    body.audio_url = await inline(audio, ctx);
  }
  if (voice && spec.from !== 'refs') said.push(`--voice: ${spec.name} takes no voice: it was left out (--model kantoku-3-ref takes one)`);
  body.prompt = prompt || '.';

  /* its length: asked, within what it makes; a recording's own where it follows one */
  const follows = spec.from === 'speech' || spec.from === 'lipsync' || spec.from === 'animate';
  let seconds = null;
  if (follows) {
    const heard = ctx.root ? await mediaSeconds(ctx.root, spec.from === 'animate' ? clip : audio) : null;
    if (heard !== null && (heard < spec.seconds[0] - 0.05 || heard > spec.seconds[1] + 0.05)) {
      throw new Error(`${spec.name} takes ${spec.from === 'animate' ? 'clips' : 'recordings'} of ${spec.seconds[0]} to ${spec.seconds[1]} s, and this one is ${Math.round(heard * 10) / 10} s: trim it.`);
    }
    const asked = number(args.duration);
    if (asked !== null && heard !== null && Math.abs(asked - heard) > 0.5) said.push(`--duration: ${spec.name} is as long as the ${spec.from === 'animate' ? 'clip' : 'recording'}, ${Math.round(heard * 10) / 10} s`);
    seconds = heard !== null ? round(heard) : null;
  } else {
    const asked = number(args.duration) ?? 5;
    seconds = clamp(Math.round(asked), ...spec.seconds);
    if (seconds !== asked) said.push(`${spec.name} makes ${spec.seconds[0]} to ${spec.seconds[1]} second clips: ${seconds} s`);
    body.duration = seconds;
  }

  /* its shape: asked where it is not the frame's */
  const ratio = text(args['aspect-ratio']);
  if (spec.ratios && ratio && ratio !== 'adaptive') {
    const shape = spec.ratios.includes(ratio) ? ratio : nearest(ratio, spec.ratios);
    if (shape && shape !== ratio) said.push(`${spec.name} makes ${spec.ratios.join(', ')} clips: ${shape}`);
    if (shape && !(spec.from === 'frames' && first && !model.startsWith('kantoku-3-max'))) body.aspect_ratio = shape === '21:9' ? '2.4:1' : shape;
    else if (shape && first) said.push('--aspect-ratio: the clip takes its first frame\'s shape');
  }
  /* its resolution */
  if (spec.sizes) {
    const asked = text(args.resolution).toLowerCase();
    const resolution = spec.sizes.includes(asked) ? asked : spec.sizes[0];
    if (asked && asked !== resolution) said.push(`${spec.name} makes ${spec.sizes.join(', ')}: ${resolution}`);
    body.resolution = resolution.toUpperCase();
  }
  const seed = number(args.seed);
  if (seed !== null) body.seed = seed;

  const done = await awaited(ctx, { submit: () => json(ctx, '/v1/videos', posted(body)), status: (id) => `/v1/videos/${encodeURIComponent(id)}`, cancel: (id) => ({ path: `/v1/videos/${encodeURIComponent(id)}/cancel`, method: 'POST' }), every: polling.ms.video });
  const out = done?.output;
  if (!text(out?.url)) throw new Error(`${NAME} answered without a clip.`);
  const file = ctx.handOff ? { path, url: out.url, type: 'video/mp4' } : { path, bytes: (await download(NAME, out.url, ctx)).bytes };
  const dur = number(out.duration) ?? seconds ?? 5;
  const hasAudio = typeof out.has_audio === 'boolean' ? out.has_audio : spec.sound || Boolean(body.audio_url);
  const resolution = typeof body.resolution === 'string' ? { resolution: body.resolution.toLowerCase() } : {};
  const size = Number.isFinite(out.width) && Number.isFinite(out.height) ? { w: out.width, h: out.height } : {};
  return {
    files: [file],
    index: [{ src: path, kind: 'video', dur, hasAudio, ...size, from: {
      mode: 'generate', prompt, provider: ID, model, ...resolution, sec: dur,
      ...(first ? { firstFrame: first } : {}), ...(last ? { lastFrame: last } : {}), ...(refs.length ? { refs } : {}), ...(clips.length ? { clip: clips.length > 1 ? clips : clip } : {}), ...(audio ? { audio } : {}),
    } }],
    receipt: { provider: ID, model, src: path, dur, hasAudio, ...resolution, ...(done.credits ? { credits: done.credits } : {}), ...notes(said) },
    cost: billedBy(NAME),
  };
}

/**
 * A whole song with Kagura Song, sung (`--lyrics`, with [Verse], [Chorus]… on their own lines) or instrumental (none),
 * in the style the prompt says. Kagura decides its length.
 * @param {Record<string, unknown>} args @param {RunContext} ctx
 */
async function song(args, ctx) {
  const prompt = needed(args, 'prompt');
  const model = modelOf(MODELS, 'music', ctx);
  const path = landing('audio/music', args.out, 'mp3');
  const lyrics = typeof args.lyrics === 'string' ? args.lyrics.trim() : '';
  const said = [...(number(args.sec) !== null ? [`--sec: Kagura decides a song's length`] : [])];
  const seed = number(args.seed);
  const done = await awaited(ctx, {
    submit: () => json(ctx, '/v1/music/songs', posted({ model, prompt, lyrics, ...(seed !== null ? { seed } : {}) })),
    status: (id) => `/v1/music/songs/${encodeURIComponent(id)}`, cancel: (id) => ({ path: `/v1/music/songs/${encodeURIComponent(id)}/cancel`, method: 'POST' }), every: polling.ms.music,
  });
  const out = done?.output;
  if (!text(out?.url)) throw new Error(`${NAME} answered without a song.`);
  const type = text(out.mime) || 'audio/mpeg';
  const file = ctx.handOff ? { path, url: out.url, type } : { path, bytes: (await download(NAME, out.url, ctx)).bytes };
  const dur = number(out.duration);
  return {
    files: [file],
    index: [{ src: path, kind: 'audio', ...(dur !== null ? { dur } : {}), from: { mode: 'generate', prompt, ...(lyrics ? { lyrics } : {}), provider: ID, model } }],
    receipt: { provider: ID, model, src: path, dur, instrumental: !lyrics, ...(Array.isArray(out.lyrics) ? { lyricLines: out.lyrics.length } : {}), ...(out.beats?.bpm ? { bpm: out.beats.bpm } : {}), ...notes(said) },
    cost: billedBy(NAME),
  };
}

/**
 * Its voices for voice-over: the built-in ones first, then the account's own (cloned) ones, by language and by words
 * of their names.
 * @param {Record<string, unknown>} args @param {RunContext} ctx
 */
async function voices(args, ctx) {
  const body = await json(ctx, '/v1/audio/voices');
  const language = text(args.language).toLowerCase().split(/[-_]/)[0];
  const words = text(args.prompt).toLowerCase().split(/\s+/).filter(Boolean);
  const limit = clamp(Math.round(number(args.limit) ?? 10), 1, 100);
  const all = (Array.isArray(body?.data) ? body.data : []).filter((/** @type {any} */ v) => text(v?.id));
  const kept = all
    .filter((/** @type {any} */ v) => !language || text(v.language).toLowerCase().split(/[-_]/).includes(language))
    .filter((/** @type {any} */ v) => !words.length || words.some((w) => `${v.id} ${v.name ?? ''}`.toLowerCase().includes(w)))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => Number(b.kind === 'builtin') - Number(a.kind === 'builtin'))
    .slice(0, limit)
    .map((/** @type {any} */ v) => ({ voiceId: v.id, name: text(v.name) || v.id, language: text(v.language) || null, gender: null, description: v.kind === 'cloned' ? 'your own voice' : 'built in' }));
  const said = [...(text(args.gender) ? ['--gender: OpenAlchemy does not say its voices\' genders'] : []), ...(words.length && !kept.length ? ['no voice\'s name has those words'] : [])];
  return { files: [], index: [], receipt: { provider: ID, voices: kept, ...notes(said) } };
}

/**
 * A line of voice-over with Kagura Voice, as WAV; its length is the service's own count, else the file's.
 * @param {Record<string, unknown>} args @param {RunContext} ctx
 */
async function speech(args, ctx) {
  const voice = needed(args, 'voice');
  const line = needed(args, 'text');
  const path = landing('audio/vo', args.out, 'wav');
  const model = modelOf(MODELS, 'tts', ctx);
  const speed = number(args.speed);
  const res = await ask(ctx, '/v1/audio/speech', posted({ model, input: line, voice, response_format: 'wav', ...(speed !== null ? { speed: clamp(speed, 0.5, 2) } : {}) }));
  const bytes = new Uint8Array(await res.arrayBuffer());
  const dur = number(res.headers.get('x-openalchemy-audio-seconds')) ?? wavSeconds(bytes);
  return {
    files: [{ path, bytes }],
    index: [{ src: path, kind: 'audio', ...(dur !== null ? { dur } : {}), text: line, voice, from: { mode: 'synth', text: line, voice, provider: ID, model } }],
    receipt: { provider: ID, model, src: path, dur, voice, notes: [`${NAME} gives no word timings: subtitles spread the text over the line`] },
    cost: billedBy(NAME),
  };
}

/**
 * A recording written down with SenseVoice (verbose_json). It times no words, so the transcript is its text, spread
 * over the speech.
 * @param {Record<string, unknown>} args @param {RunContext} ctx
 */
async function transcript(args, ctx) {
  const src = needed(args, 'src');
  const upload = await speechUpload(src, ctx);
  if (upload.size > ASR_MAX) throw new Error(`${NAME} transcribes files up to 25 MB and this speech is ${Math.ceil(upload.size / 1048576)} MB: cut it into parts.`);
  const model = modelOf(MODELS, 'asr', ctx);
  const form = new FormData();
  form.set('model', model);
  form.set('file', upload.blob, upload.name);
  form.set('response_format', 'verbose_json');
  const language = text(args.language).toLowerCase().split(/[-_]/)[0];
  if (language) form.set('language', language);
  const body = await json(ctx, '/v1/audio/transcriptions', { method: 'POST', body: form });
  const words = (Array.isArray(body?.words) ? body.words : [])
    .filter((/** @type {any} */ w) => Number.isFinite(w?.start) && text(w.word))
    .map((/** @type {any} */ w) => ({ token: text(w.word), start: w.start, end: Number.isFinite(w.end) ? w.end : w.start }));
  const said = text(body?.text);
  return {
    files: [],
    index: [{ src, ...(Number.isFinite(body?.duration) ? { dur: round(body.duration) } : {}), text: said, words, transcribed: true }],
    receipt: { provider: ID, model, src, text: said, words: words.length, ...(text(body?.language) ? { language: body.language } : {}) },
    cost: billedBy(NAME),
  };
}

export default service(definition);
