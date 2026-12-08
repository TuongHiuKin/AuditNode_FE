#!/usr/bin/env node
/**
 * Asserts the security headers on every shape of response the frontend image serves.
 *
 * The reason this exists as a separate check rather than one curl is that nginx does not merge
 * `add_header` across levels: a location that declares one header of its own silently drops the
 * whole set inherited from `server`. Every SPA route falls back to index.html and every asset comes
 * from /assets/, so a single stray `add_header` in either block leaves the pages served with no
 * policy. Checking four representative URLs is what makes that regression visible — a check that
 * only looked at `/` would pass while /inventory was unprotected.
 *
 * Usage: node scripts/check-security-headers.mjs http://127.0.0.1:8080 [path-to-asset-js]
 */
const baseUrl = (process.argv[2] || '').replace(/\/+$/, '');
if (!baseUrl) {
  console.error('usage: check-security-headers.mjs <base-url> [asset-path]');
  process.exit(2);
}

/** Routes worth checking: root, a deep SPA route, the fallback file itself, and a static asset. */
async function discoverAssetPath() {
  if (process.argv[3]) return process.argv[3];
  const index = await fetch(`${baseUrl}/index.html`);
  const html = await index.text();
  const match = html.match(/\/assets\/[A-Za-z0-9._-]+\.js/);
  return match ? match[0] : null;
}

const required = [
  ['content-security-policy', value => /default-src 'self'/.test(value) && /frame-ancestors 'none'/.test(value)],
  ['x-frame-options', value => value.trim().toUpperCase() === 'DENY'],
  ['x-content-type-options', value => value.trim().toLowerCase() === 'nosniff'],
];

const targets = ['/', '/inventory', '/index.html'];
const asset = await discoverAssetPath();
if (!asset) {
  console.error('FAIL could not find a built script under /assets/ — is this the production image?');
  process.exit(1);
}
targets.push(asset);

let failures = 0;
for (const target of targets) {
  const response = await fetch(`${baseUrl}${target}`, { redirect: 'manual' });
  const headers = response.headers;
  const missing = [];

  if (response.status !== 200) missing.push(`status ${response.status}`);

  for (const [name, acceptable] of required) {
    const value = headers.get(name);
    if (!value) missing.push(`${name} absent`);
    else if (!acceptable(value)) missing.push(`${name} unsuitable: ${value}`);
  }

  if (missing.length === 0) {
    console.log(`ok   ${target}`);
  } else {
    failures += 1;
    console.error(`FAIL ${target}: ${missing.join('; ')}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} of ${targets.length} responses are missing a required security header.`);
  process.exit(1);
}
console.log(`\nAll ${targets.length} responses carry the required security headers.`);
