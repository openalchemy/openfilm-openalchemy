# OpenAlchemy for OpenFilm

Make pictures, video clips, songs, voice-over and transcripts in [OpenFilm](https://github.com/openfilm/openfilm) with
your own [OpenAlchemy](https://openalchemy.io) key. Once you add the key in **Settings › Services**, OpenAlchemy shows up
in the model menus, on the canvas and in `openfilm media get --via openalchemy`.

![A picture made with Kanaoka 2.5 through this plugin](media/lighthouse.jpg)

## What it makes

| Kind | Models | What it takes |
|---|---|---|
| `image` | Kanaoka 2.5 (default), Kanaoka 2.5 PE, Kanaoka 2.1, Kanaoka 2.1 Style | `--prompt`, `--ratio`, `--size` 1k / 2k / 4k (4K on 2.5), `--ref` up to 4 pictures (the prompt calls them `<Picture 1>`, `<Picture 2>`…) |
| `video` | Kantoku 3 (default), Kantoku 3 Ref, Kantoku 3 Max, Kantoku 3 Max Ref, Kantoku I2V, Kantoku 3 S2V, Kantoku S2V, Kantoku Avatar, Kantoku Lipsync, Kantoku Animate | `--prompt`, `--duration`, `--aspect-ratio`, `--resolution`, `--first-frame` / `--last-frame`, `--input-reference` (up to 9, Ref models), `--voice` (whose voice speaks: Ref models), `--audio` (S2V / Avatar / Lipsync: a person speaking or singing it; Max: the soundtrack), `--video` (Max Ref: up to 4 reference clips; Lipsync and Animate: the clip) |
| `music` | Kagura Song | `--prompt` (the style). From `openfilm media get` it is an instrumental (a caller may pass `lyrics`, with `[Verse]`, `[Chorus]`… on their own lines, for a sung song). Kagura decides how long the song is, so `--sec` is only a wish |
| `voice`, `tts` | Kagura Voice | built-in voices and your own cloned voices (`--voice`; `voice` lists them by `--language` and words of their names). It gives no word timings |
| `asr` | SenseVoice | any recording up to 25 MB. It gives the text without per-word timings |

Pictures, clips and songs are asynchronous jobs. The plugin hands each job id to OpenFilm when the job is accepted, so
if OpenFilm restarts it waits for that job and doesn't submit (and pay for) it twice. A clip or song that is
cancelled is cancelled at OpenAlchemy too. If no GPU worker is serving a model, OpenAlchemy answers `503` straight
away and charges nothing.

## Install

1. In OpenFilm, open **Library › Plugins › Import** and give it this folder or its GitHub address.
2. Turn it on and let it run (it is code of its own: its `server.mjs`).
3. In **Settings › Services › OpenAlchemy**, paste a key from [grid.openalchemy.io/api-keys](https://grid.openalchemy.io/api-keys)
   (it starts with `oa-sk-`), or set `OPENALCHEMY_API_KEY` in the environment.

Prices and your balance are at [openalchemy.io/pricing](https://openalchemy.io/pricing) and
[grid.openalchemy.io/billing](https://grid.openalchemy.io/billing).

### With OpenAlchemy Studio (desktop)

OpenAlchemy Studio runs a server on your computer with the same API, signed in as the app's account. To send OpenFilm's
requests through it, set `OPENFILM_OPENALCHEMY_URL=http://127.0.0.1:20289`. When no key is given, requests to it go
without one.

## How the key is used

The plugin's code never sees the key. It writes `{key}` where the key goes, and OpenFilm's door fills it in only for
`api.openalchemy.io` or the address set in `OPENFILM_OPENALCHEMY_URL`. Finished files are signed links to
OpenAlchemy's storage, and they are downloaded without the key.

## Develop

```sh
npm install
npm test                      # against a fake OpenAlchemy on 127.0.0.1, no key, no network
npm run typecheck
node scripts/manifest.mjs     # plugin.json's `service` says what openalchemy.mjs does (--write updates it)
node scripts/smoke.mjs <folder> [voice image tts asr music video]   # the real service; spends credits
```

## License

MIT
