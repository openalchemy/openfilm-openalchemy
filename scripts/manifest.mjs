#!/usr/bin/env node
// @ts-check
/**
 * `node scripts/manifest.mjs [--write]`: plugin.json's `service` as the code says it (openalchemy.mjs), the way
 * OpenFilm's own services' manifests are written (its scripts/service-plugins.mjs): what it makes and with which
 * models, how its key is used, its pages; `site` is the manifest's own. Without --write it says whether they differ
 * and exits 1 when they do.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import provider from '../openalchemy.mjs';

const FILE = new URL('../plugin.json', import.meta.url);
const SITE = 'openalchemy.io';

/** What a Provider's code says of it, as a manifest's `service` declares it. @param {any} p */
export function declaredOf(p) {
  const models = Object.fromEntries(Object.entries(p.models ?? {}).map(([verb, list]) => [verb,
    (/** @type {any[]} */ (list ?? [])).map((m) => ({ id: m.id, name: m.name, ...(m.spec ? { spec: structuredClone(m.spec) } : {}) }))]));
  const { hosts = [], ...rest } = p.key ?? {};
  return {
    name: p.name,
    verbs: [...p.verbs],
    models,
    key: { env: p.env, hosts: [...hosts], ...rest },
    links: { keys: p.keysUrl, billing: p.billingUrl, ...(p.pricingUrl ? { pricing: p.pricingUrl } : {}) },
    ...(p.speechFormat ? { speechFormat: p.speechFormat } : {}),
    site: SITE,
  };
}

const manifest = JSON.parse(readFileSync(FILE, 'utf8'));
const want = declaredOf(provider);
const part = manifest.extensions['dev.openfilm'];
if (isDeepStrictEqual(part.service, want)) { console.log('plugin.json says what openalchemy.mjs does.'); process.exit(0); }
if (!process.argv.includes('--write')) { console.error('plugin.json differs from openalchemy.mjs: run node scripts/manifest.mjs --write'); process.exit(1); }
part.service = want;
writeFileSync(FILE, `${JSON.stringify(manifest, null, 2)}\n`);
console.log('plugin.json written.');
