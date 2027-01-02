#!/usr/bin/env node
/**
 * Asserts that the scripts the frontend image serves carry no hard-coded localhost API address:
 * without a build-time VITE_API_BASE_URL the bundle must call the origin that served the page.
 *
 * Usage: node scripts/check-served-api-origin.mjs http://127.0.0.1:8080
 */
const baseUrl = (process.argv[2] || "").replace(/\/+$/, "");
if (!baseUrl) {
  console.error("usage: check-served-api-origin.mjs <base-url>");
  process.exit(2);
}

const forbidden = "localhost:7126";
const pageUrl = `${baseUrl}/`;

/** Fetches the page and returns every script it loads plus the inline script bodies. */
async function loadPageScripts() {
  let html;
  try {
    const response = await fetch(pageUrl);
    if (!response.ok) throw new Error(`status ${response.status}`);
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/html")) {
      throw new Error(`content-type ${contentType || "missing"}`);
    }
    html = await response.text();
  } catch (error) {
    throw new Error(`page did not load (${pageUrl}): ${error.message}`);
  }

  const scripts = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(match[1]);
    if (src) scripts.push({ name: new URL(src[1], pageUrl).href, body: null });
    else if (match[2].trim()) scripts.push({ name: `${pageUrl} inline script`, body: match[2] });
  }
  for (const match of html.matchAll(/<link\b[^>]*\brel\s*=\s*["']modulepreload["'][^>]*>/gi)) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(match[0]);
    if (href) scripts.push({ name: new URL(href[1], pageUrl).href, body: null });
  }

  if (scripts.length === 0) throw new Error(`no script found on ${pageUrl}`);
  return scripts;
}

let scripts;
try {
  scripts = await loadPageScripts();
} catch (error) {
  console.error(`FAIL ${error.message}`);
  process.exit(1);
}

let failures = 0;
for (const script of scripts) {
  let body = script.body;
  if (body === null) {
    try {
      const response = await fetch(script.name);
      if (!response.ok) throw new Error(`status ${response.status}`);
      body = await response.text();
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${script.name} did not load: ${error.message}`);
      continue;
    }
  }
  if (body.includes(forbidden)) {
    failures += 1;
    console.error(`FAIL ${script.name} contains ${forbidden}`);
  } else {
    console.log(`ok   ${script.name}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} of ${scripts.length} served scripts failed the API origin check.`);
  process.exit(1);
}
console.log(`\nAll ${scripts.length} served scripts carry no ${forbidden}.`);
