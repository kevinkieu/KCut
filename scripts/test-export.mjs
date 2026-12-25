// End-to-end timeline export test: builds a project from sample media, runs
// the real export graph builder + FFmpeg, probes the MP4 and checks frames.
import { spawnSync } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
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
const { buildExportGraph, applyAssPath, validateTimelineExport } = builder;
if (typeof buildExportGraph !== 'function' || typeof applyAssPath !== 'function') {
  fail('buildExportGraph / applyAssPath exports not found');
}

// SRT parser (compiled with the main-process tsconfig) for the imported cue.
const srtModulePath = path.join(root, 'dist', 'main', 'src', 'lib', 'srt.js');
if (!existsSync(srtModulePath)) fail(`missing compiled SRT parser: ${srtModulePath}`);
const srtMod = await import(pathToFileURL(srtModulePath).href);
const { parseSrt } = srtMod.default ?? srtMod;
if (typeof parseSrt !== 'function') fail('parseSrt export not found');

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

// 3. Build project JSON: V1 main-a trimmed + gap + main-b, V2 overlay, A1 audio,
//    T1 with a Vietnamese text clip and an SRT-imported subtitle cue.
const now = new Date().toISOString();
const srtText = [
  '1',
  '00:00:03,800 --> 00:00:05,000',
  'Phụ đề từ tệp SRT: Trăm phần trăm',
  '',
].join('\n');
const parsedSrt = parseSrt(srtText);
if (parsedSrt.cues.length !== 1) fail(`SRT parse expected 1 cue, got ${parsedSrt.cues.length}`);
const srtCue = parsedSrt.cues[0];
const textDefaults = {
  kind: 'text',
  volume: 1,
  scale: 1,
  x: 0,
  y: 420,
  fontFamily: 'DejaVu Sans',
  fontSize: 48,
  color: '#ffffff',
  outlineColor: '#000000',
  outlineWidth: 2,
  backgroundColor: '#000000',
  backgroundOpacity: 0,
  bold: false,
  align: 'center',
};
const project = {
  schemaVersion: 2,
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
    { id: 'T1', kind: 'text', name: 'T1', locked: false, muted: false },
    { id: 'V2', kind: 'video', name: 'V2', locked: false, muted: false },
    { id: 'V1', kind: 'video', name: 'V1', locked: false, muted: false },
    { id: 'A1', kind: 'audio', name: 'A1', locked: false, muted: false },
  ],
  clips: [
    { id: 'c1', kind: 'media', mediaId: 'm-main-a', trackId: 'V1', start: 0, duration: 2, sourceIn: 1, sourceOut: 3, volume: 1, opacity: 1, scale: 1, x: 0, y: 0 },
    { id: 'c2', kind: 'media', mediaId: 'm-main-b', trackId: 'V1', start: 3.5, duration: 2, sourceIn: 0.5, sourceOut: 2.5, volume: 1, opacity: 1, scale: 1, x: 0, y: 0 },
    { id: 'c3', kind: 'media', mediaId: 'm-overlay', trackId: 'V2', start: 0.5, duration: 1.2, sourceIn: 0.5, sourceOut: 1.7, volume: 1, opacity: 0.7, scale: 0.32, x: 600, y: -300 },
    { id: 'c4', kind: 'media', mediaId: 'm-audio', trackId: 'A1', start: 0.5, duration: 4, sourceIn: 0.2, sourceOut: 4.2, volume: 0.6, opacity: 1, scale: 1, x: 0, y: 0 },
    // Vietnamese text clip over the overlay window (0.4s..1.6s).
    { id: 't1', ...textDefaults, trackId: 'T1', start: 0.4, duration: 1.2, sourceIn: 0, sourceOut: 1.2, opacity: 1, text: 'Xin chào Việt Nam: 100% {chữ}' },
    // SRT-imported cue (3.8s..5.0s).
    { id: 't2', ...textDefaults, trackId: 'T1', start: srtCue.start, duration: srtCue.end - srtCue.start, sourceIn: 0, sourceOut: srtCue.end - srtCue.start, opacity: 1, text: srtCue.text },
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
const graph = buildExportGraph(project, { preset: '1080p', encoder: 'libx264' });
if (!graph.assContent) fail('expected ASS subtitle content for text clips');
const assPath = path.join(samples, 'test-export-text.ass');
writeFileSync(assPath, graph.assContent, 'utf8');
if (!graph.assContent.includes('srtCue') && !graph.assContent.includes(srtCue.text)) fail('SRT cue text missing from ASS file');
pass(`ASS subtitles generated (${assPath})`);
const args = [...applyAssPath(graph, assPath), outPath];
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
function extractFrame(timeSec, filePath = outPath) {
  const res = spawnSync(
    FFMPEG,
    [
      '-v', 'error', '-ss', String(timeSec), '-i', filePath,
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
  // Subtitle region: bottom-centre where default text clips sit (y=420 from centre => 960).
  const rx0 = 560, rx1 = 1360, ry0 = 860, ry1 = 1040;
  const region = Buffer.alloc((rx1 - rx0) * (ry1 - ry0) * 3);
  let off = 0;
  let rsum = 0;
  for (let y = ry0; y < ry1; y++) {
    const rowStart = (y * WIDTH + rx0) * 3;
    const row = buf.subarray(rowStart, rowStart + (rx1 - rx0) * 3);
    row.copy(region, off);
    off += row.length;
    for (let i = 0; i < row.length; i++) rsum += row[i];
  }
  const regionMean = rsum / region.length;
  return { mean, region, regionMean };
}

// Overlay window is 0.5s..1.7s (over main-a); gap is 2.0s..3.5s.
// Text window 1: 0.4s..1.6s; SRT cue window: 3.8s..5.0s.
const overlayFrame = extractFrame(1.0);
const gapFrame = extractFrame(2.7);
const srtFrame = extractFrame(4.4);
console.log(`frame mean brightness: overlay@1.0s=${overlayFrame.mean.toFixed(2)} gap@2.7s=${gapFrame.mean.toFixed(2)} srt@4.4s=${srtFrame.mean.toFixed(2)}`);
if (!(gapFrame.mean < 10)) fail(`gap frame is not near-black (mean ${gapFrame.mean.toFixed(2)})`);
pass('gap frame is near-black');
if (!(overlayFrame.mean > 15)) fail(`overlay frame is too dark / empty (mean ${overlayFrame.mean.toFixed(2)})`);
pass('overlay frame is not black');

function brightPixelDiff(a, b, threshold = 40) {
  let diff = 0;
  for (let i = 0; i < a.length; i += 3) {
    const da = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (da > threshold) diff += 1;
  }
  return diff;
}

// Text region must differ from the same region outside the text window.
const textDiff = brightPixelDiff(overlayFrame.region, gapFrame.region);
const srtDiff = brightPixelDiff(srtFrame.region, gapFrame.region);
console.log(
  `text region @1.0s mean=${overlayFrame.regionMean.toFixed(2)} diffPixels=${textDiff}; ` +
    `srt region @4.4s mean=${srtFrame.regionMean.toFixed(2)} diffPixels=${srtDiff}`,
);
if (textDiff < 300 || overlayFrame.regionMean <= gapFrame.regionMean + 3) {
  fail(`Vietnamese text clip not visible in text region (diff=${textDiff}, mean=${overlayFrame.regionMean.toFixed(2)})`);
}
pass(`Vietnamese text clip visible in text window (diff pixels=${textDiff})`);
if (srtDiff < 300 || srtFrame.regionMean <= gapFrame.regionMean + 3) {
  fail(`SRT-imported cue not visible in text region (diff=${srtDiff}, mean=${srtFrame.regionMean.toFixed(2)})`);
}
pass(`SRT-imported cue visible in its window (diff pixels=${srtDiff})`);

// Stronger check: export the same timeline without text clips and confirm the
// text region differs only where text is burned in (1.0s and 4.4s).
const noTextProject = {
  ...project,
  clips: project.clips.filter((c) => c.kind !== 'text'),
};
const noTextOut = path.join(samples, 'test-export-notext.mp4');
const noTextGraph = buildExportGraph(noTextProject, { preset: '1080p', encoder: 'libx264' });
const noTextExp = run(FFMPEG, [...noTextGraph.args, noTextOut], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (noTextExp.status !== 0) fail(`no-text export failed with status ${noTextExp.status}`);
const noTextAtText = extractFrame(1.0, noTextOut);
const noTextAtSrt = extractFrame(4.4, noTextOut);
const burnedDiff = brightPixelDiff(overlayFrame.region, noTextAtText.region);
const burnedSrtDiff = brightPixelDiff(srtFrame.region, noTextAtSrt.region);
console.log(`burned-in text pixel diff vs no-text export: @1.0s=${burnedDiff} @4.4s=${burnedSrtDiff}`);
if (burnedDiff < 300) fail(`Vietnamese text clip not burned in (diff vs no-text=${burnedDiff})`);
pass(`Vietnamese text clip burned into video (diff vs no-text=${burnedDiff})`);
if (burnedSrtDiff < 300) fail(`SRT-imported cue not burned in (diff vs no-text=${burnedSrtDiff})`);
pass(`SRT-imported cue burned into video (diff vs no-text=${burnedSrtDiff})`);

console.log(`output: ${outPath}`);
console.log('EXPORT E2E: PASS');
