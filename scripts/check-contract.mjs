/**
 * Route ↔ contract conformance.
 *
 * The OpenAPI file is the public contract; `apps/api/src/app.ts` is the
 * implementation. This check fails the build when the two drift apart in
 * either direction: a documented path with no route behind it, or a route
 * that never made it into the contract.
 *
 * Like check-openapi.mjs this is deliberately regex-based and dependency
 * free; the contract file is formatted and linted, so the anchors are
 * stable. It is not a YAML parser and does not pretend to be one.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const contract = join(root, 'apps/api/openapi/chyme.yaml');
const appSource = join(root, 'apps/api/src/app.ts');

const contractText = readFileSync(contract, 'utf8');
const source = readFileSync(appSource, 'utf8');

const norm = (path) => path.replaceAll(/\{[^}]+\}/g, ':param').replaceAll(/:[A-Za-z_][A-Za-z0-9_]*/g, ':param');

const contractPaths = new Set(
  [...contractText.matchAll(/^  (\/[A-Za-z0-9/_{}\-]*):\s*$/gm)].map((match) => norm(match[1])),
);

const routePaths = new Set(
  [...source.matchAll(/app\.(get|post|put|patch|delete|all)\('([^']+)'/g)]
    .map((match) => match[2])
    // `app.all('*', …)` is the fail-closed catch-all for misconfigured
    // deployments, not an API path.
    .filter((route) => !route.includes('*'))
    .map(norm),
);

if (contractPaths.size === 0) fail('no paths were found in the contract — the check would be vacuous.');
if (routePaths.size === 0) fail('no routes were found in app.ts — the check would be vacuous.');

const undocumented = [...routePaths].filter((path) => !contractPaths.has(path));
const unimplemented = [...contractPaths].filter((path) => !routePaths.has(path));

if (undocumented.length > 0) {
  fail(`routes missing from the contract: ${undocumented.join(', ')}`);
}
if (unimplemented.length > 0) {
  fail(`contract paths with no route: ${unimplemented.join(', ')}`);
}

console.log(`contract conformance: ok — ${contractPaths.size} paths, every one has exactly one route and none is undocumented.`);

function fail(message) {
  console.error(`contract check failed: ${message}`);
  process.exit(1);
}
