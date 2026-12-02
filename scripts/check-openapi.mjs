/**
 * Structural check for the OpenAPI contract.
 *
 * The sandbox has no YAML parser we can rely on, so this is deliberately
 * not a YAML validator. What it does verify is the failure modes that
 * actually hurt: a contract with a missing top-level section, a schema
 * reference that points nowhere, or an outright truncated file. It fails
 * the build loudly rather than passing on a broken artifact.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const contract = join(root, 'apps/api/openapi/chyme.yaml');

const text = readFileSync(contract, 'utf8');
if (text.length < 2000) {
  fail(`apps/api/openapi/chyme.yaml is suspiciously short (${text.length} bytes) — is it truncated?`);
}

for (const section of ['openapi:', 'info:', 'paths:', 'components:', 'security:']) {
  if (!new RegExp(`^${section}`, 'm').test(text)) {
    fail(`apps/api/openapi/chyme.yaml is missing the top-level section "${section}".`);
  }
}

const defined = new Set(
  [...text.matchAll(/^    ([A-Za-z0-9_]+):\s*$/gm)].map((match) => match[1]),
);
const referenced = new Set(
  [...text.matchAll(/\$ref:\s*["']#\/components\/schemas\/([A-Za-z0-9_]+)["']/g)].map((match) => match[1]),
);
const responsesDefined = new Set(
  [...text.matchAll(/^    ([A-Za-z0-9_]+):\s*$/gm)].map((match) => match[1]),
);
const responsesReferenced = new Set(
  [...text.matchAll(/\$ref:\s*["']#\/components\/responses\/([A-Za-z0-9_]+)["']/g)].map((match) => match[1]),
);
if (referenced.size === 0) {
  fail('apps/api/openapi/chyme.yaml references no local schemas — the check would be vacuous.');
}
const missing = [...referenced].filter((name) => !defined.has(name));
if (missing.length > 0) {
  fail(`apps/api/openapi/chyme.yaml references undefined schemas: ${missing.join(', ')}`);
}
const missingResponses = [...responsesReferenced].filter((name) => !responsesDefined.has(name));
if (missingResponses.length > 0) {
  fail(`apps/api/openapi/chyme.yaml references undefined responses: ${missingResponses.join(', ')}`);
}

const paths = (text.match(/^  \/[A-Za-z0-9_\/{}-]*:\s*$/gm) ?? []).length;
console.log(`chyme.yaml: ok — ${paths} paths, ${defined.size} component definitions, ${referenced.size} schema refs and ${responsesReferenced.size} response refs resolved.`);

function fail(message) {
  console.error(`openapi check failed: ${message}`);
  process.exit(1);
}
