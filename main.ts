// Token Radar v3 (radar-3.0) entry (Node 22+, standard library only).
//
// Reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>), computes shrunk
// empirical category valuation multiples with p25/p75 uncertainty bands and p90 caps from live-token
// comparables, runs leave-one-out backtest validation, scores all watchlist plus eligible early
// pre-token protocols via lib/model.ts, writes /output/board.json and /output/data.js, copies
// dashboard/ and screenshots/ deterministically, and emits /output/dossier.json via
// vendor/makefun-board.ts.
//
// Run locally:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** Competition gate caps: text_max_bytes shapes dossier bytes; screenshot/dashboard/dossier caps refuse excess. */
const TEXT_MAX_BYTES = 65_536;
const DOSSIER_GATE_MAX_BYTES = 1_572_864;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Deterministically copy one directory's regular files into `to`, skipping dot-files. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const copied: string[] = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3 || shots.length > 4) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: gate expects 3 to 4 screenshots\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// Dossier is written last so it captures the final dashboard/ and screenshots/ deterministically.
const dossierBytes = buildDossier(out, {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: SCREENSHOT_CAPS,
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
});
if (dossierBytes.length > DOSSIER_GATE_MAX_BYTES) {
  process.stderr.write(`token radar: dossier.json is ${dossierBytes.length} bytes, over the ${DOSSIER_GATE_MAX_BYTES} byte gate cap\n`);
  process.exit(1);
}
writeFileSync(join(out, 'dossier.json'), dossierBytes);

const bt = radar.backtest;
process.stdout.write(
  `token radar (${radar.model_version}): ${snapshot.protocols.length} scanned, ${snapshot.watchlist.length} watchlist, ${board.length} ranked (${radar.early_size} early, ${radar.early_excluded_count} early excluded, ${radar.live_size} live comps, global med ${radar.global_median_multiple}x, p90 cap ${radar.global_p90_multiple}x)\n` +
    `token radar backtest (LOO n=${bt.n}): median APE ${bt.median_ape_pct}%, within 2x ${bt.within_2x_pct}%, within 3x ${bt.within_3x_pct}%, p25-p75 coverage ${bt.range_coverage_pct}%\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashFiles.length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')} (${dossierBytes.length} bytes)\n`,
);
