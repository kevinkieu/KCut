// End-to-end timeline export test: builds a project from sample media, runs
// the real export graph builder + FFmpeg, probes the MP4 and checks frames.
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const FFMPEG = process.env.KCUT_FFMPEG || `${process.env.HOME}/.local/bin/ffmpeg`;
const FFPROBE = process.env.KCUT_FFPROBE || FFMPEG.replace(/ffmpeg$/, 'ffprobe');

// Reuse the prototype's libva LD_PRELOAD workaround on this Mint install.
const FLATPAK_LIBVA =
  '/var/lib/flatpak/runtime/org.freedesktop.Platform/x86_64/26.08/55c0997eecae4eeeb6701b6f95c830388eee17280bb4d9e48f5e50368200188b/files/lib/x86_64-linux-gnu/libva.so.2';
if (existsSync(FLATPAK_LIBVA)) {
  process.env.LD_PRELOAD = FLATPAK_LIBVA + (process.env.LD_PRELOAD ? ' ' + process.env.LD_PRELOAD : '');
}
const childEnv = { ...process.env };

function fail(message) {
  console.error(`FAIL: ${message}`);
  console.error('EXPORT E2E: FAIL');
  process.exit(1);
}

function pass(message) {
  console.log(`PASS: ${message}`);
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: childEnv, ...opts });
}

// 1. Compile the main-process TypeScript (exports graph builder + project model).
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const compile = run(process.execPath, [tscBin, '-p', 'tsconfig.main.json'], { cwd: root, stdio: 'inherit' });
if (compile.status !== 0) fail('tsc -p tsconfig.main.json failed');

const graphModulePath = path.join(root, 'dist', 'main', 'electron', 'exportGraph.js');
if (!existsSync(graphModulePath)) fail(`missing compiled graph builder: ${graphModulePath}`);
const graphMod = await import(pathToFileURL(graphModulePath).href);
const builder = graphMod.buildFfmpegArgs ? graphMod : graphMod.default;
const { buildFfmpegArgs, validateTimelineExport } = builder;
if (typeof buildFfmpegArgs !== 'function') fail('buildFfmpegArgs export not found');

// 2. Ensure sample media exists (deterministic samples/).
const gen = run(process.execPath, [path.join(root, 'scripts', 'generate-samples.mjs')], {
  cwd: root,
  stdio: 'inherit',
});
if (gen.status !== 0) fail('sample generation failed');

const samples = path.join(root, 'samples');
const mainA = path.join(samples, 'main-a.mp4');
const mainB = path.join(samples, 'main-b.mp4');
const overlay = path.join(samples, 'overlay.mp4');
const audioPath = path.join(samples, 'sample-audio.wav');
if (!existsSync(audioPath)) {
  const ex = run(FFMPEG, [
    '-y', '-v', 'error', '-i', mainA, '-vn', '-t', '6', '-ac', '2', '-ar', '48000',
    '-c:a', 'pcm_s16le', audioPath,
  ]);
  if (ex.status !== 0) fail(`could not extract sample audio: ${ex.stderr}`);
}
for (const f of [mainA, mainB, overlay, audioPath]) {
  if (!existsSync(f)) fail(`missing sample file: ${f}`);
}

// 3. Build project JSON: V1 main-a trimmed + gap + main-b, V2 overlay, A1 audio.
const now = new Date().toISOString();
const project = {
  schemaVersion: 1,
  id: 'proj-export-e2e',
  name: 'Export E2E',
  createdAt: now,
  updatedAt: now,
  canvas: { width: 1920, height: 1080, fps: 30 },
  media: [
    { id: 'm-main-a', path: mainA, name: 'main-a.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, hasAudio: true },
    { id: 'm-main-b', path: mainB, name: 'main-b.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, hasAudio: true },
    { id: 'm-overlay', path: overlay, name: 'overlay.mp4', kind: 'video', duration: 10, width: 1280, height: 720, hasAudio: true },
    { id: 'm-audio', path: audioPath, name: 'sample-audio.wav', kind: 'audio', duration: 6, width: 0, height: 0, hasAudio: true },
  ],
  tracks: [
    { id: 'V2', kind: 'video', name: 'V2', locked: false, muted: false },
    { id: 'V1', kind: 'video', name: 'V1', locked: false, muted: false },
    { id: 'A1', kind: 'audio', name: 'A1', locked: false, muted: false },
  ],
  clips: [
    { id: 'c1', mediaId: 'm-main-a', trackId: 'V1', start: 0, duration: 2, sourceIn: 1, sourceOut: 3, volume: 1, opacity: 1, scale: 1, x: 0, y: 0 },
    { id: 'c2', mediaId: 'm-main-b', trackId: 'V1', start: 3.5, duration: 2, sourceIn: 0.5, sourceOut: 2.5, volume: 1, opacity: 1, scale: 1, x: 0, y: 0 },
    { id: 'c3', mediaId: 'm-overlay', trackId: 'V2', start: 0.5, duration: 1.2, sourceIn: 0.5, sourceOut: 1.7, volume: 1, opacity: 0.7, scale: 0.32, x: 600, y: -300 },
    { id: 'c4', mediaId: 'm-audio', trackId: 'A1', start: 0.5, duration: 4, sourceIn: 0.2, sourceOut: 4.2, volume: 0.6, opacity: 1, scale: 1, x: 0, y: 0 },
  ],
};
const TIMELINE_DURATION = 5.5;
const WIDTH = 1920;
const HEIGHT = 1080;

const validationErrors = validateTimelineExport(project, (p) => existsSync(p));
if (validationErrors.length) fail(`validation failed: ${validationErrors.join(' | ')}`);
pass('project validation');

// 4. Build args via the shared graph builder and run FFmpeg headlessly.
const outPath = path.join(samples, 'test-export.mp4');
const args = buildFfmpegArgs(project, { preset: '1080p', encoder: 'libx264' }, outPath);
const exportStart = Date.now();
const exp = run(FFMPEG, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const exportMs = Date.now() - exportStart;
if (exp.status !== 0) {
  console.error((exp.stderr || '').slice(-3000));
  fail(`FFmpeg export failed with status ${exp.status}`);
}
if (!existsSync(outPath) || statSync(outPath).size === 0) fail('output file missing or empty');
pass(`FFmpeg export completed (${exportMs} ms, ${(statSync(outPath).size / 1024).toFixed(0)} KB)`);

// 5. ffprobe checks.
const probe = run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', outPath]);
if (probe.status !== 0) fail(`ffprobe failed: ${probe.stderr}`);
const info = JSON.parse(probe.stdout);
const vstream = info.streams.find((s) => s.codec_type === 'video');
const astream = info.streams.find((s) => s.codec_type === 'audio');
if (!vstream) fail('no video stream in output');
if (!astream) fail('no audio stream in output (AAC expected)');
if (vstream.codec_name !== 'h264') fail(`video codec mismatch: ${vstream.codec_name}`);
if (vstream.width !== WIDTH || vstream.height !== HEIGHT) {
  fail(`resolution mismatch: ${vstream.width}x${vstream.height}`);
}
if (astream.codec_name !== 'aac') fail(`audio codec mismatch: ${astream.codec_name}`);
const duration = Number(info.format?.duration);
if (!Number.isFinite(duration) || Math.abs(duration - TIMELINE_DURATION) > 0.35) {
  fail(`duration mismatch: got ${duration}, expected ~${TIMELINE_DURATION}`);
}
pass(`ffprobe: h264 ${vstream.width}x${vstream.height}, aac audio present, duration ${duration.toFixed(3)}s`);

// 6. Extract raw RGB frames and verify gap is near-black, overlay frame is not.
function extractFrame(timeSec) {
  const res = spawnSync(
    FFMPEG,
    [
      '-v', 'error', '-ss', String(timeSec), '-i', outPath,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ],
    { maxBuffer: 64 * 1024 * 1024, env: childEnv },
  );
  if (res.status !== 0) fail(`frame extract at ${timeSec}s failed: ${res.stderr?.toString()}`);
  const buf = res.stdout;
  if (!buf || buf.length < WIDTH * HEIGHT * 3) fail(`frame at ${timeSec}s incomplete (${buf?.length ?? 0} bytes)`);
  let sum = 0;
  for (let i = 0; i < WIDTH * HEIGHT * 3; i++) sum += buf[i];
  const mean = sum / (WIDTH * HEIGHT * 3);
  return { mean };
}

// Overlay window is 0.5s..1.7s (over main-a); gap is 2.0s..3.5s.
const overlayFrame = extractFrame(1.0);
const gapFrame = extractFrame(2.7);
console.log(`frame mean brightness: overlay@1.0s=${overlayFrame.mean.toFixed(2)} gap@2.7s=${gapFrame.mean.toFixed(2)}`);
if (!(gapFrame.mean < 10)) fail(`gap frame is not near-black (mean ${gapFrame.mean.toFixed(2)})`);
pass('gap frame is near-black');
if (!(overlayFrame.mean > 15)) fail(`overlay frame is too dark / empty (mean ${overlayFrame.mean.toFixed(2)})`);
pass('overlay frame is not black');

console.log(`output: ${outPath}`);
console.log('EXPORT E2E: PASS');
