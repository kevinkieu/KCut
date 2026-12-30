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
  return { mean, region, regionMean, buf };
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

// =====================================================================
// Slice 2B E2E: transitions (xfade/acrossfade), fades and clip speed.
// =====================================================================
function makeProject2B(withTransition) {
  const ts = new Date().toISOString();
  const media = [
    { id: 'm-main-a', path: mainA, name: 'main-a.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, hasAudio: true },
    { id: 'm-main-b', path: mainB, name: 'main-b.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, hasAudio: true },
  ];
  return {
    schemaVersion: 2,
    id: 'proj-2b',
    name: '2B E2E',
    createdAt: ts,
    updatedAt: ts,
    canvas: { width: 1920, height: 1080, fps: 30 },
    media,
    tracks: [
      { id: 'T1', kind: 'text', name: 'T1', locked: false, muted: false },
      { id: 'V2', kind: 'video', name: 'V2', locked: false, muted: false },
      { id: 'V1', kind: 'video', name: 'V1', locked: false, muted: false },
      { id: 'A1', kind: 'audio', name: 'A1', locked: false, muted: false },
    ],
    clips: [
      // A: smptebars 0..2s, fades, and a 1s crossfade into B.
      { id: 'a', kind: 'media', mediaId: 'm-main-b', trackId: 'V1', start: 0, duration: 2, sourceIn: 0, sourceOut: 2, volume: 1, opacity: 1, scale: 1, x: 0, y: 0, speed: 1, fadeIn: 0.4, fadeOut: 0.3, transitionToNext: withTransition ? 1 : 0 },
      // B: 2x speed, timeline 2..4s, source span 4s.
      { id: 'b', kind: 'media', mediaId: 'm-main-a', trackId: 'V1', start: 2, duration: 2, sourceIn: 0, sourceOut: 4, volume: 1, opacity: 1, scale: 1, x: 0, y: 0, speed: 2, fadeIn: 0, fadeOut: 0, transitionToNext: 0 },
      // C: 0.5x speed, timeline 4..6s, source span 1s (3..4).
      { id: 'c', kind: 'media', mediaId: 'm-main-a', trackId: 'V1', start: 4, duration: 2, sourceIn: 3, sourceOut: 4, volume: 1, opacity: 1, scale: 1, x: 0, y: 0, speed: 0.5, fadeIn: 0, fadeOut: 0, transitionToNext: 0 },
    ],
  };
}

const project2B = makeProject2B(true);
const control2B = makeProject2B(false);
const TIMELINE_2B = 6;
const errs2B = validateTimelineExport(project2B, (p) => existsSync(p));
if (errs2B.length) fail(`2B validation failed: ${errs2B.join(' | ')}`);
const graph2B = buildExportGraph(project2B, { preset: '1080p', encoder: 'libx264' });
const fc2B = graph2B.filterComplex;
if (!fc2B.includes('xfade=transition=fade:duration=1:offset=1')) fail('missing xfade offset/duration in 2B graph');
if (!fc2B.includes('acrossfade=d=1')) fail('missing acrossfade in 2B video audio graph');
if (!fc2B.includes('atempo=2') || !fc2B.includes('atempo=0.5')) fail('missing atempo chain in 2B audio graph');
if (!fc2B.includes('fade=t=in:st=0:d=0.4:color=black')) fail('missing fade-in filter in 2B video graph');
if (!fc2B.includes('fade=t=out:st=1.7:d=0.3:color=black')) fail('missing fade-out filter in 2B video graph');
pass('2B graph: xfade offset=1 duration=1, acrossfade, atempo=2/0.5, fades present');

const out2B = path.join(samples, 'test-export-2b.mp4');
const out2BControl = path.join(samples, 'test-export-2b-control.mp4');
const exp2B = run(FFMPEG, [...graph2B.args, out2B], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (exp2B.status !== 0) {
  console.error((exp2B.stderr || '').slice(-4000));
  fail(`2B FFmpeg export failed with status ${exp2B.status}`);
}
const graph2BCtrl = buildExportGraph(control2B, { preset: '1080p', encoder: 'libx264' });
const exp2BCtrl = run(FFMPEG, [...graph2BCtrl.args, out2BControl], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (exp2BCtrl.status !== 0) {
  console.error((exp2BCtrl.stderr || '').slice(-4000));
  fail(`2B control export failed with status ${exp2BCtrl.status}`);
}
pass('2B export + control export completed');

const probe2B = run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', out2B]);
if (probe2B.status !== 0) fail(`2B ffprobe failed: ${probe2B.stderr}`);
const info2B = JSON.parse(probe2B.stdout);
const dur2B = Number(info2B.format?.duration);
const vdur2B = Number(info2B.streams.find((s) => s.codec_type === 'video')?.duration);
console.log(`2B ffprobe: format duration=${dur2B.toFixed(3)}s video stream duration=${vdur2B.toFixed(3)}s (timeline=${TIMELINE_2B}s)`);
if (!Number.isFinite(dur2B) || Math.abs(dur2B - TIMELINE_2B) > 0.15) {
  fail(`2B duration mismatch: got ${dur2B}, expected ${TIMELINE_2B}`);
}
if (!Number.isFinite(vdur2B) || Math.abs(vdur2B - TIMELINE_2B) > 0.15) {
  fail(`2B video stream duration mismatch: got ${vdur2B}, expected ${TIMELINE_2B}`);
}
pass(`2B total duration matches timeline exactly (${dur2B.toFixed(3)}s vs ${TIMELINE_2B}s)`);

function meanAbsDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}

// Mid-transition frame @1.5s (window 1..2s): blend of pure A and pure B.
const pureAFrame = extractFrame(1.5, out2BControl); // A only, source @1.5s
const pureBFrame = extractFrame(2.5, out2BControl); // B only (2x), source @1.0s
const blendFrame = extractFrame(1.5, out2B);
const blendVsA = brightPixelDiff(blendFrame.buf, pureAFrame.buf, 30);
const blendVsB = brightPixelDiff(blendFrame.buf, pureBFrame.buf, 30);
const loMean = Math.min(pureAFrame.mean, pureBFrame.mean);
const hiMean = Math.max(pureAFrame.mean, pureBFrame.mean);
console.log(
  `2B mid-transition @1.5s: mean A=${pureAFrame.mean.toFixed(2)} B=${pureBFrame.mean.toFixed(2)} ` +
    `blend=${blendFrame.mean.toFixed(2)}; changedPixels vsA=${blendVsA} vsB=${blendVsB}`,
);
if (blendVsA < 2000 || blendVsB < 2000) fail('mid-transition frame is not a blend of both clips');
if (!(blendFrame.mean > loMean - 0.5 && blendFrame.mean < hiMean + 0.5)) {
  fail(`mid-transition brightness (${blendFrame.mean.toFixed(2)}) is not between pure frames (${loMean.toFixed(2)}..${hiMean.toFixed(2)})`);
}
pass(`mid-transition frame blends both clips (diff vsA=${blendVsA}, vsB=${blendVsB}; brightness between)`);

// Fades: A fade-in 0.4s => early frame is scaled brightness; control fade-out => late frame dark.
const aEarly = extractFrame(0.1, out2B);
const aFull = extractFrame(0.6, out2B);
console.log(`2B fade-in: mean@0.1s=${aEarly.mean.toFixed(2)} mean@0.6s=${aFull.mean.toFixed(2)}`);
if (!(aEarly.mean < aFull.mean * 0.6)) fail(`fade-in not visible (${aEarly.mean.toFixed(2)} vs ${aFull.mean.toFixed(2)})`);
pass(`fade-in darkens first frame (${aEarly.mean.toFixed(2)} vs ${aFull.mean.toFixed(2)})`);
const aLate = extractFrame(1.9, out2BControl);
console.log(`2B fade-out (control): mean@1.5s=${pureAFrame.mean.toFixed(2)} mean@1.9s=${aLate.mean.toFixed(2)}`);
if (!(aLate.mean < pureAFrame.mean * 0.6)) fail(`fade-out not visible (${aLate.mean.toFixed(2)} vs ${pureAFrame.mean.toFixed(2)})`);
pass(`fade-out darkens last frame (${aLate.mean.toFixed(2)} vs ${pureAFrame.mean.toFixed(2)})`);

// Speed: compare exported frame with direct source frames at expected vs wrong source time.
// B @2x: main export t=2.5s -> source (2.5 - (2 - 1)) * 2 = 3.0s.
const bFrame = extractFrame(2.5, out2B);
const srcBExpected = extractFrame(3.0, mainA);
const srcBWrong = extractFrame(1.5, mainA);
const bDiffExp = meanAbsDiff(bFrame.buf, srcBExpected.buf);
const bDiffWrong = meanAbsDiff(bFrame.buf, srcBWrong.buf);
console.log(`2B speed 2x @2.5s: meanAbsDiff vs source@3.0=${bDiffExp.toFixed(2)} vs source@1.5=${bDiffWrong.toFixed(2)}`);
if (!(bDiffExp < 12 && bDiffExp < bDiffWrong)) {
  fail(`2x speed frame does not match expected source time (${bDiffExp.toFixed(2)} vs ${bDiffWrong.toFixed(2)})`);
}
pass(`2x speed clip samples source 2x faster (diff ${bDiffExp.toFixed(2)} < ${bDiffWrong.toFixed(2)})`);
// C @0.5x: main export t=5.0s -> source 3 + (5 - 4) * 0.5 = 3.5s (1x would be 4.0s).
const cFrame = extractFrame(5.0, out2B);
const srcCExpected = extractFrame(3.5, mainA);
const srcCWrong = extractFrame(4.0, mainA);
const cDiffExp = meanAbsDiff(cFrame.buf, srcCExpected.buf);
const cDiffWrong = meanAbsDiff(cFrame.buf, srcCWrong.buf);
console.log(`2B speed 0.5x @5.0s: meanAbsDiff vs source@3.5=${cDiffExp.toFixed(2)} vs source@4.0=${cDiffWrong.toFixed(2)}`);
if (!(cDiffExp < 12 && cDiffExp < cDiffWrong)) {
  fail(`0.5x speed frame does not match expected source time (${cDiffExp.toFixed(2)} vs ${cDiffWrong.toFixed(2)})`);
}
pass(`0.5x speed clip samples source at half speed (diff ${cDiffExp.toFixed(2)} < ${cDiffWrong.toFixed(2)})`);


// =====================================================================
// Clip effects E2E: rounded-corner PiP with border, rotation and grayscale.
// =====================================================================
function makeEffectsProject(withPip) {
  const ts = new Date().toISOString();
  const media = [
    { id: 'm-main-b', path: mainB, name: 'main-b.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, hasAudio: true },
    { id: 'm-overlay', path: overlay, name: 'overlay.mp4', kind: 'video', duration: 10, width: 1280, height: 720, hasAudio: true },
  ];
  const clips = [
    { id: 'v1', kind: 'media', mediaId: 'm-main-b', trackId: 'V1', start: 0, duration: 2, sourceIn: 0, sourceOut: 2, volume: 1, opacity: 1, scale: 1, x: 0, y: 0 },
  ];
  if (withPip) {
    clips.push({
      id: 'pip', kind: 'media', mediaId: 'm-overlay', trackId: 'V2', start: 0, duration: 1.5,
      sourceIn: 0.5, sourceOut: 2, volume: 0, opacity: 1, scale: 0.35, x: 0, y: 0,
      rotation: 10, saturation: 0, cornerRadius: 40, borderWidth: 4, borderColor: '#ffffff',
    });
  }
  return {
    schemaVersion: 2, id: 'proj-fx', name: 'Effects E2E', createdAt: ts, updatedAt: ts,
    canvas: { width: 1920, height: 1080, fps: 30 }, media,
    tracks: [
      { id: 'T1', kind: 'text', name: 'T1', locked: false, muted: false },
      { id: 'V2', kind: 'video', name: 'V2', locked: false, muted: false },
      { id: 'V1', kind: 'video', name: 'V1', locked: false, muted: false },
      { id: 'A1', kind: 'audio', name: 'A1', locked: false, muted: false },
    ],
    clips,
  };
}
const fxProject = makeEffectsProject(true);
const fxControl = makeEffectsProject(false);
const fxGraph = buildExportGraph(fxProject, { preset: '1080p', encoder: 'libx264' });
const fxFc = fxGraph.filterComplex;
if (!fxFc.includes('alphamerge')) fail('effects graph missing alphamerge corner mask');
if (!fxFc.includes('rotate=a=')) fail('effects graph missing rotate filter');
if (!fxFc.includes('saturation=0')) fail('effects graph missing eq saturation=0');
if (!fxFc.includes('between(hypot(')) fail('effects graph missing border ring mask');
pass('effects graph: crop/eq/alphamerge/rotate/border mask present');
const outFx = path.join(samples, 'test-export-fx.mp4');
const outFxCtrl = path.join(samples, 'test-export-fx-control.mp4');
const expFx = run(FFMPEG, [...fxGraph.args, outFx], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (expFx.status !== 0) {
  console.error((expFx.stderr || '').slice(-4000));
  fail(`effects FFmpeg export failed with status ${expFx.status}`);
}
const fxCtrlGraph = buildExportGraph(fxControl, { preset: '1080p', encoder: 'libx264' });
const expFxCtrl = run(FFMPEG, [...fxCtrlGraph.args, outFxCtrl], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (expFxCtrl.status !== 0) {
  console.error((expFxCtrl.stderr || '').slice(-4000));
  fail(`effects control export failed with status ${expFxCtrl.status}`);
}
pass('effects export + V1-only control completed');

const fxFrame = extractFrame(0.5, outFx);
const ctrlFrame = extractFrame(0.5, outFxCtrl);
function px(buf, x, y) {
  const i = (Math.round(y) * WIDTH + Math.round(x)) * 3;
  return [buf[i], buf[i + 1], buf[i + 2]];
}
function avgPx(buf, x, y, rad = 1) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let yy = Math.round(y) - rad; yy <= Math.round(y) + rad; yy++) {
    for (let xx = Math.round(x) - rad; xx <= Math.round(x) + rad; xx++) {
      if (xx < 0 || yy < 0 || xx >= WIDTH || yy >= HEIGHT) continue;
      const c = px(buf, xx, yy);
      r += c[0]; g += c[1]; b += c[2]; n++;
    }
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}
// Geometry matching exportGraph for the PiP clip: fit 1920x1080, scale 0.35, rotation 10.
const fxRad = (10 * Math.PI) / 180;
const clipW = Math.round((1920 * 0.35) / 2) * 2; // 672
const clipH = Math.round((1080 * 0.35) / 2) * 2; // 378
const cx = 960, cy = 540;
function clipToScreen(lx, ly) {
  const dx = lx - clipW / 2;
  const dy = ly - clipH / 2;
  return [cx + dx * Math.cos(fxRad) - dy * Math.sin(fxRad), cy + dx * Math.sin(fxRad) + dy * Math.cos(fxRad)];
}
// Local point near the top-left corner: outside the rounded radius (40px) => V1 shows through.
const [cutX, cutY] = clipToScreen(8, 8);
const cutPx = avgPx(fxFrame.buf, cutX, cutY, 1);
const cutRef = avgPx(ctrlFrame.buf, cutX, cutY, 1);
const cutDiff = Math.max(...cutPx.map((v, i) => Math.abs(v - cutRef[i])));
// Bounding-box corner: outside the rotated clip => V1 background.
const bboxCx = Math.round(960 - 365 + 4), bboxCy = Math.round(540 - 246 + 4);
const bboxPx = avgPx(fxFrame.buf, bboxCx, bboxCy, 2);
const bboxRef = avgPx(ctrlFrame.buf, bboxCx, bboxCy, 2);
const bboxDiff = Math.max(...bboxPx.map((v, i) => Math.abs(v - bboxRef[i])));
// Border band pixel: just inside the left edge at mid-height (border 4px => x≈2).
const [bdX, bdY] = clipToScreen(2, clipH / 2);
const borderPx = avgPx(fxFrame.buf, bdX, bdY, 1);
// Count near-white border pixels across the frame.
let whiteCount = 0;
for (let y = 250; y < 830; y += 2) {
  for (let x = 560; x < 1360; x += 2) {
    const c = px(fxFrame.buf, x, y);
    if (c[0] > 200 && c[1] > 200 && c[2] > 200) whiteCount++;
  }
}
// Interior grayscale: sample a grid well inside the PiP.
let maxChroma = 0, sumChroma = 0, graySamples = 0;
for (let ly = 90; ly <= clipH - 90; ly += 30) {
  for (let lx = 90; lx <= clipW - 90; lx += 30) {
    const [sx, sy] = clipToScreen(lx, ly);
    const c = avgPx(fxFrame.buf, sx, sy, 1);
    const chroma = Math.max(Math.abs(c[0] - c[1]), Math.abs(c[1] - c[2]), Math.abs(c[0] - c[2]));
    maxChroma = Math.max(maxChroma, chroma);
    sumChroma += chroma;
    graySamples++;
  }
}
console.log(
  `FX pixels: rounded-cut @(${cutX.toFixed(1)},${cutY.toFixed(1)})=rgb(${cutPx.join(',')}) vs V1 rgb(${cutRef.join(',')}) diff=${cutDiff}; ` +
    `bbox-corner=rgb(${bboxPx.join(',')}) vs V1 rgb(${bboxRef.join(',')}) diff=${bboxDiff}; ` +
    `border=rgb(${borderPx.join(',')}); whiteSamples=${whiteCount}; ` +
    `interior chroma max=${maxChroma} mean=${(sumChroma / graySamples).toFixed(2)} over ${graySamples} samples`,
);
if (cutDiff > 30) fail(`rounded-corner cut does not show V1 background (diff=${cutDiff})`);
pass(`rounded corner cut shows V1 background (pixel diff=${cutDiff})`);
if (bboxDiff > 30) fail(`rotated bbox corner does not show V1 background (diff=${bboxDiff})`);
pass(`rotated corner shows V1 background (pixel diff=${bboxDiff})`);
if (!(borderPx[0] > 190 && borderPx[1] > 190 && borderPx[2] > 190)) {
  fail(`border pixel is not near white (rgb ${borderPx.join(',')})`);
}
if (whiteCount < 200) fail(`too few near-white border pixels (${whiteCount})`);
pass(`white border visible (rgb ${borderPx.join(',')}, white samples=${whiteCount})`);
if (maxChroma > 18) fail(`PiP interior is not grayscale (max chroma=${maxChroma})`);
pass(`PiP interior is grayscale (max chroma=${maxChroma}, mean=${(sumChroma / graySamples).toFixed(2)})`);

console.log('EXPORT E2E: PASS');
