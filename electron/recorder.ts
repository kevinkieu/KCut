// Built-in screen recorder (x11grab + h264_vaapi/libx264 fallback).
// Pure argument builder is exported for unit tests; the Recorder class needs Electron main.

import {
  spawn,
  spawnSync,
  type ChildProcess,
} from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PipCorner, WebcamPipConfig } from '../src/lib/project';

export type RecorderFps = 30 | 60;
export type RecorderBitrate = 8 | 12 | 20;

export interface WebcamStartOptions {
  enabled: boolean;
  device: string | null;
  width: number;
  height: number;
  fps: number;
  pip: WebcamPipConfig;
}

export interface RecorderOptions {
  display: string;
  width: number;
  height: number;
  /** Optional x11grab capture offset (X11 screen coordinates). */
  x?: number;
  y?: number;
  fps: RecorderFps;
  bitrateMbps: RecorderBitrate;
  video: boolean;
  desktopAudio: boolean;
  micAudio: boolean;
  desktopSource?: string;
  micSource?: string;
  encoder: 'h264_vaapi' | 'libx264';
  /** Optional synchronized webcam PiP recording. */
  webcam?: WebcamStartOptions;
}

export interface RecorderProgress {
  recording: boolean;
  elapsed: number;
  sizeBytes: number;
  droppedFrames: number | null;
  encoder: 'h264_vaapi' | 'libx264';
  outputPath: string;
  warnings: string[];
}

export interface RecorderFinal {
  ok: boolean;
  stale?: boolean;
  outputPath: string;
  mkvPath: string;
  remuxed: boolean;
  duration: number;
  sizeBytes: number;
  encoder: 'h264_vaapi' | 'libx264';
  warnings: string[];
  error?: string;
  stderrTail?: string;
  /** Webcam PiP output (remuxed MP4, or MKV fallback) when webcam recording started. */
  webcamPath?: string | null;
  /** Measured start-time offset between screen and webcam FFmpeg processes (ms). */
  webcamOffsetMs?: number | null;
  /** PiP settings used for this recording (for timeline import). */
  webcamPip?: WebcamPipConfig | null;
}

export interface AudioSources {
  desktop: string | null;
  mic: string | null;
}

export function evenDim(v: number): number {
  const n = Math.max(2, Math.floor(v));
  return n % 2 === 0 ? n : n - 1;
}

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** x11grab input string; offsets are only appended when a region/window offset is set. */
export function displayInput(display: string, x?: number, y?: number): string {
  const dx = Math.max(0, Math.floor(Number(x) || 0));
  const dy = Math.max(0, Math.floor(Number(y) || 0));
  if (dx === 0 && dy === 0) return display;
  return `${display}.0+${dx},${dy}`;
}

export interface RecorderCaptureSettings {
  mode: 'full' | 'region' | 'window';
  region: CaptureRect | null;
  windowId: string | null;
  windowTitle: string | null;
  windowRect: CaptureRect | null;
}

export interface RecorderSettings {
  fps: RecorderFps;
  bitrateMbps: RecorderBitrate;
  desktopAudio: boolean;
  micAudio: boolean;
  desktopSource: string | null;
  micSource: string | null;
  capture: RecorderCaptureSettings;
  webcamEnabled: boolean;
  webcamDevice: string | null;
  webcamWidth: number;
  webcamHeight: number;
  webcamFps: number;
  pipCorner: PipCorner;
  pipScale: number;
  pipRadius: number;
  pipBorderWidth: number;
  pipBorderColor: string;
}

export const WEBCAM_DEFAULTS = {
  webcamEnabled: false,
  webcamDevice: null as string | null,
  webcamWidth: 1280,
  webcamHeight: 720,
  webcamFps: 30,
  pipCorner: 'bottom-right' as PipCorner,
  pipScale: 0.28,
  pipRadius: 24,
  pipBorderWidth: 3,
  pipBorderColor: '#ffffff',
};

export const DEFAULT_RECORDER_SETTINGS: RecorderSettings = {
  fps: 60,
  bitrateMbps: 12,
  desktopAudio: true,
  micAudio: true,
  desktopSource: null,
  micSource: null,
  capture: { mode: 'full', region: null, windowId: null, windowTitle: null, windowRect: null },
  ...WEBCAM_DEFAULTS,
};

function normalizeRect(raw: any): CaptureRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const toInt = (v: any, fallback: number) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? n : fallback;
  };
  const width = evenDim(toInt(raw.width, 0));
  const height = evenDim(toInt(raw.height, 0));
  if (width < 2 || height < 2) return null;
  return { x: Math.max(0, toInt(raw.x, 0)), y: Math.max(0, toInt(raw.y, 0)), width, height };
}

/** Validates/normalizes persisted or incoming settings. Unknown/invalid values fall back to first-run defaults. */
export function normalizeRecorderSettings(raw: any): RecorderSettings {
  const r = raw && typeof raw === 'object' ? raw : {};
  const cap = r.capture && typeof r.capture === 'object' ? r.capture : {};
  const mode = cap.mode === 'region' || cap.mode === 'window' ? cap.mode : 'full';
  const region = normalizeRect(cap.region);
  const windowRect = normalizeRect(cap.windowRect);
  const strOrNull = (v: any) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const numIn = (v: any, min: number, max: number, fallback: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  const evenIn = (v: any, min: number, max: number, fallback: number) => {
    const n = Math.floor(numIn(v, min, max, fallback));
    return n % 2 === 0 ? n : n - 1;
  };
  const corner: PipCorner =
    r.pipCorner === 'bottom-left' || r.pipCorner === 'top-right' || r.pipCorner === 'top-left' || r.pipCorner === 'bottom-right'
      ? r.pipCorner
      : WEBCAM_DEFAULTS.pipCorner;
  const hex = typeof r.pipBorderColor === 'string' && /^#?[0-9a-fA-F]{6}$/.test(r.pipBorderColor.trim())
    ? `#${r.pipBorderColor.trim().replace(/^#/, '').toLowerCase()}`
    : WEBCAM_DEFAULTS.pipBorderColor;
  return {
    fps: r.fps === 30 ? 30 : 60,
    bitrateMbps: r.bitrateMbps === 8 || r.bitrateMbps === 20 ? r.bitrateMbps : 12,
    desktopAudio: r.desktopAudio !== false,
    micAudio: r.micAudio !== false,
    desktopSource: strOrNull(r.desktopSource),
    micSource: strOrNull(r.micSource),
    capture: {
      mode: mode === 'region' && !region ? 'full' : mode === 'window' && !windowRect && !strOrNull(cap.windowId) ? 'full' : mode,
      region,
      windowId: strOrNull(cap.windowId),
      windowTitle: strOrNull(cap.windowTitle),
      windowRect,
    },
    webcamEnabled: r.webcamEnabled === true,
    webcamDevice: strOrNull(r.webcamDevice),
    webcamWidth: evenIn(r.webcamWidth, 320, 3840, WEBCAM_DEFAULTS.webcamWidth),
    webcamHeight: evenIn(r.webcamHeight, 240, 2160, WEBCAM_DEFAULTS.webcamHeight),
    webcamFps: Math.round(numIn(r.webcamFps, 10, 60, WEBCAM_DEFAULTS.webcamFps)),
    pipCorner: corner,
    pipScale: Math.round(numIn(r.pipScale, 0.1, 0.6, WEBCAM_DEFAULTS.pipScale) * 1000) / 1000,
    pipRadius: Math.round(numIn(r.pipRadius, 0, 200, WEBCAM_DEFAULTS.pipRadius)),
    pipBorderWidth: Math.round(numIn(r.pipBorderWidth, 0, 20, WEBCAM_DEFAULTS.pipBorderWidth)),
    pipBorderColor: hex,
  };
}

export function recorderSettingsPath(userDataDir: string): string {
  return path.join(userDataDir, 'recorder-settings.json');
}

export function readRecorderSettings(file: string): RecorderSettings {
  try {
    if (existsSync(file)) {
      return normalizeRecorderSettings(JSON.parse(readFileSync(file, 'utf8')));
    }
  } catch {}
  return normalizeRecorderSettings(null);
}

export function writeRecorderSettings(file: string, settings: RecorderSettings): RecorderSettings {
  const normalized = normalizeRecorderSettings(settings);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(normalized, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch {}
  return normalized;
}

export function mergeRecorderSettings(base: RecorderSettings, patch: any): RecorderSettings {
  const p = patch && typeof patch === 'object' ? patch : {};
  const merged: any = { ...base, ...p };
  if (p.capture && typeof p.capture === 'object') {
    merged.capture = { ...base.capture, ...p.capture };
  }
  return normalizeRecorderSettings(merged);
}

export interface WindowInfo {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Parses `wmctrl -lGp` lines: id desktop pid x y w h host title... */
export function parseWmctrlList(out: string): WindowInfo[] {
  const res: WindowInfo[] = [];
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(0x[0-9a-fA-F]+)\s+-?\d+\s+(?:\d+\s+)?(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+\S+\s*(.*)$/);
    if (!m) continue;
    res.push({
      id: m[1],
      x: Number(m[2]),
      y: Number(m[3]),
      width: Number(m[4]),
      height: Number(m[5]),
      title: m[6].trim(),
    });
  }
  return res;
}

/** Parses `xdotool getwindowgeometry --shell` output. */
export function parseXdotoolGeometry(out: string): CaptureRect | null {
  const get = (key: string) => {
    const m = out.match(new RegExp(`^${key}=(-?\\d+)`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const x = get('X');
  const y = get('Y');
  const width = get('WIDTH');
  const height = get('HEIGHT');
  if (x === null || y === null || width === null || height === null) return null;
  return { x, y, width, height };
}

/** Parses the root tree from `xwininfo -root -tree` into absolute window rects (top-level children only). */
export function parseXwininfoTree(out: string): WindowInfo[] {
  const res: WindowInfo[] = [];
  const lines = out.split('\n');
  for (const line of lines) {
    const m = line.match(/^\s+(0x[0-9a-fA-F]+)\s+"([^"]*)":\s+\([^)]*\)\s+(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+\+(-?\d+)\+(-?\d+)/);
    if (!m) continue;
    const [w, h, x, y] = [Number(m[3]), Number(m[4]), Number(m[7]), Number(m[8])];
    if (w < 20 || h < 20) continue;
    res.push({ id: m[1], title: m[2].trim(), x, y, width: w, height: h });
  }
  return res;
}

const EXCLUDED_WINDOW_TITLES = new Set([
  '', 'desktop', 'cinnamon', 'cinnamon-panel', 'panel', 'muffin', 'mintpanel', 'x11 desktop',
  'kcutscreenrecorder', 'kcut region picker',
]);

/** Drops KCut's own windows, desktop/panel windows and zero-size/off-screen windows. */
export function filterCandidateWindows(
  windows: WindowInfo[],
  opts: { screenWidth?: number; screenHeight?: number; titlePattern?: RegExp } = {},
): WindowInfo[] {
  const own = opts.titlePattern ?? /\bkcut\b/i;
  const sw = opts.screenWidth ?? 0;
  const sh = opts.screenHeight ?? 0;
  const seen = new Set<string>();
  const out: WindowInfo[] = [];
  for (const w of windows) {
    const title = (w.title || '').trim();
    const key = `${w.x},${w.y},${w.width},${w.height}`;
    if (w.width < 20 || w.height < 20) continue;
    if (EXCLUDED_WINDOW_TITLES.has(title.toLowerCase())) continue;
    if (own.test(title)) continue;
    if (sw > 0 && sh > 0 && w.x <= 0 && w.y <= 0 && w.width >= sw && w.height >= sh && !title) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...w, title });
  }
  return out;
}

export interface AudioSourceInfo {
  name: string;
  description: string;
}

/** Parses `pactl list sources` blocks into name + description. */
export function parsePactlSources(out: string): AudioSourceInfo[] {
  const res: AudioSourceInfo[] = [];
  for (const block of out.split(/^Source #\d+/m).slice(1)) {
    const name = block.match(/^\s*Name:\s*(.+)$/m)?.[1]?.trim();
    const description = block.match(/^\s*Description:\s*(.+)$/m)?.[1]?.trim() ?? '';
    if (name) res.push({ name, description });
  }
  return res;
}

export function splitAudioSources(sources: AudioSourceInfo[]): { desktop: AudioSourceInfo[]; mic: AudioSourceInfo[] } {
  const desktop = sources.filter((s) => s.name.endsWith('.monitor'));
  const mic = sources.filter((s) => !s.name.endsWith('.monitor'));
  return { desktop, mic };
}

export function listPactlSources(run: (cmd: string, args: string[]) => string): AudioSourceInfo[] {
  try {
    return parsePactlSources(run('pactl', ['list', 'sources']));
  } catch {
    return [];
  }
}

export interface WebcamInfo {
  path: string;
  name: string;
  captureCapable: boolean;
}

/** Parses `v4l2-ctl --list-devices` output into device paths with names. */
export function parseV4l2ListDevices(out: string): WebcamInfo[] {
  const res: WebcamInfo[] = [];
  let name = '';
  for (const rawLine of out.split('\n')) {
    if (!rawLine.trim()) continue;
    const line = rawLine.replace(/\r$/, '');
    if (/^\s/.test(line)) {
      const m = line.trim().match(/^(\/dev\/video\d+)$/);
      if (m && name) res.push({ path: m[1], name, captureCapable: true });
    } else {
      // "Device name (platform:driver):" — strip trailing colon and driver suffix.
      name = line.replace(/:\s*$/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    }
  }
  return res;
}

/** Builds webcam entries from sysfs data (/sys/class/video4linux/videoN/{name,index}). */
export function parseSysfsWebcams(entries: { node: string; name: string; index?: string }[]): WebcamInfo[] {
  const res: WebcamInfo[] = [];
  for (const e of entries) {
    const node = e.node.startsWith('/dev/') ? e.node : `/dev/${e.node}`;
    const idx = e.index !== undefined && e.index !== '' ? Number(e.index) : NaN;
    // index 0 is the capture node; higher indexes are metadata/other nodes (best effort).
    const captureCapable = !Number.isFinite(idx) || idx === 0;
    res.push({ path: node, name: e.name.trim() || path.basename(node), captureCapable });
  }
  return res;
}

/** Lists /dev/video* webcams with names: v4l2-ctl if present, else /sys/class/video4linux. */
export function listWebcamsSystem(run: (cmd: string, args: string[]) => string): WebcamInfo[] {
  let listed: WebcamInfo[] = [];
  try {
    listed = parseV4l2ListDevices(run('v4l2-ctl', ['--list-devices']));
  } catch {}
  if (!listed.length) {
    try {
      const dir = '/sys/class/video4linux';
      if (existsSync(dir)) {
        const entries: { node: string; name: string; index?: string }[] = [];
        for (const node of readdirSync(dir).sort()) {
          if (!/^video\d+$/.test(node)) continue;
          const base = path.join(dir, node);
          const read = (f: string) => {
            try {
              return readFileSync(path.join(base, f), 'utf8').trim();
            } catch {
              return '';
            }
          };
          entries.push({ node, name: read('name'), index: read('index') });
        }
        listed = parseSysfsWebcams(entries);
      }
    } catch {}
  }
  // Best effort: keep capture-capable nodes; drop duplicates by path.
  const seen = new Set<string>();
  const out: WebcamInfo[] = [];
  for (const w of listed) {
    if (!w.captureCapable || seen.has(w.path)) continue;
    seen.add(w.path);
    out.push(w);
  }
  return out;
}

export interface WebcamCaptureOptions {
  device: string;
  width: number;
  height: number;
  fps: number;
  outputPath: string;
  /** Test hook (KCUT_TEST_WEBCAM_SOURCE): lavfi spec (e.g. "lavfi:testsrc2=...") or a file path to loop. */
  testSource?: string | null;
}

/** Builds the FFmpeg argument list for the parallel webcam capture (MKV, no audio). */
export function buildWebcamArgs(opts: WebcamCaptureOptions): string[] {
  const w = evenDim(opts.width);
  const h = evenDim(opts.height);
  const fps = Math.max(1, Math.round(Number(opts.fps) || 30));
  const args: string[] = ['-hide_banner', '-y'];
  const src = (opts.testSource || '').trim();
  if (src) {
    if (src.startsWith('lavfi:')) {
      args.push('-re', '-f', 'lavfi', '-i', src.slice('lavfi:'.length));
    } else if (src === 'testsrc' || src === 'testsrc2' || src.includes('=')) {
      args.push('-re', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${fps}`);
    } else {
      args.push('-stream_loop', '-1', '-re', '-i', src);
    }
  } else {
    args.push('-f', 'v4l2', '-framerate', String(fps), '-video_size', `${w}x${h}`, '-i', opts.device);
  }
  args.push('-map', '0:v:0', '-an');
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p');
  args.push('-b:v', '4M', '-maxrate', '4M', '-bufsize', '8M', '-g', String(fps * 2));
  args.push('-f', 'matroska', opts.outputPath);
  return args;
}

export interface SourceSelectionInput {
  desktopAudio: boolean;
  micAudio: boolean;
  desktopSource?: string | null;
  micSource?: string | null;
}

/** Resolves chosen PulseAudio device names; missing saved devices fall back to system defaults with warnings. */
export function resolveRecorderSources(
  input: SourceSelectionInput,
  available: AudioSourceInfo[],
  defaults: AudioSources,
): { desktopSource?: string; micSource?: string; desktopAudio: boolean; micAudio: boolean; warnings: string[] } {
  const warnings: string[] = [];
  const known = new Map(available.map((s) => [s.name, s] as const));
  const names = available.map((s) => s.name);
  const canVerify = names.length > 0;
  let desktopSource = defaults.desktop ?? undefined;
  let micSource = defaults.mic ?? undefined;
  if (input.desktopAudio) {
    const chosen = input.desktopSource?.trim();
    if (chosen) {
      if (!canVerify || known.has(chosen)) {
        desktopSource = chosen;
      } else {
        warnings.push(`Thiết bị tiếng game "${chosen}" không còn — dùng thiết bị mặc định.`);
      }
    }
    if (!desktopSource) warnings.push('Không tìm thấy nguồn tiếng game (monitor) — ghi không có tiếng game.');
  }
  if (input.micAudio) {
    const chosen = input.micSource?.trim();
    if (chosen) {
      if (!canVerify || known.has(chosen)) {
        micSource = chosen;
      } else {
        warnings.push(`Thiết bị micro "${chosen}" không còn — dùng thiết bị mặc định.`);
      }
    }
    if (!micSource) warnings.push('Không tìm thấy micro — ghi không có micro.');
  }
  if (desktopSource && micSource && micSource === desktopSource) {
    micSource = undefined;
  }
  return {
    desktopSource,
    micSource,
    desktopAudio: input.desktopAudio && Boolean(desktopSource),
    micAudio: input.micAudio && Boolean(micSource),
    warnings,
  };
}

/** Clamps a capture rect inside the display and forces even dimensions. */
export function clampCaptureRect(rect: CaptureRect, displayWidth: number, displayHeight: number): CaptureRect {
  const x = Math.min(Math.max(0, Math.floor(rect.x)), Math.max(0, displayWidth - 2));
  const y = Math.min(Math.max(0, Math.floor(rect.y)), Math.max(0, displayHeight - 2));
  const width = evenDim(Math.min(rect.width, displayWidth - x));
  const height = evenDim(Math.min(rect.height, displayHeight - y));
  return { x, y, width, height };
}

export interface ResolvedCapture {
  x: number;
  y: number;
  width: number;
  height: number;
  warnings: string[];
}

/** Lists visible windows: xdotool if present, else wmctrl, else xwininfo/xprop parsing, else []. */
export function listWindowsSystem(
  run: (cmd: string, args: string[]) => string,
  hasCommand: (cmd: string) => boolean,
  screen: { width: number; height: number },
): { windows: WindowInfo[]; source: 'xdotool' | 'wmctrl' | 'xwininfo' | 'none' } {
  let raw: WindowInfo[] = [];
  let source: 'xdotool' | 'wmctrl' | 'xwininfo' | 'none' = 'none';
  try {
    if (hasCommand('xdotool')) {
      const ids = run('xdotool', ['search', '--onlyvisible', '--name', '']).split('\n').map((l) => l.trim()).filter(Boolean);
      for (const id of ids) {
        const geo = parseXdotoolGeometry(run('xdotool', ['getwindowgeometry', '--shell', id]));
        const title = run('xdotool', ['getwindowname', id]).trim();
        if (geo) raw.push({ id, title, ...geo });
      }
      if (raw.length) source = 'xdotool';
    }
  } catch {}
  if (!raw.length) {
    try {
      const wm = run('wmctrl', ['-lGp']);
      const parsed = parseWmctrlList(wm);
      if (parsed.length) {
        raw = parsed;
        source = 'wmctrl';
      }
    } catch {}
  }
  if (!raw.length) {
    try {
      const tree = run('xwininfo', ['-root', '-tree']);
      const parsed = parseXwininfoTree(tree);
      if (parsed.length) {
        raw = parsed;
        source = 'xwininfo';
      }
    } catch {}
  }
  return { windows: filterCandidateWindows(raw, { screenWidth: screen.width, screenHeight: screen.height }), source };
}

export function regionPickerHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"/><style>
html,body{margin:0;height:100%;width:100%;background:rgba(0,0,0,0.28);cursor:crosshair;overflow:hidden;font-family:system-ui,sans-serif;user-select:none}
#hint{position:fixed;top:14px;left:50%;transform:translateX(-50%);background:#111827;color:#f9fafb;padding:6px 12px;border-radius:6px;font-size:13px;opacity:.92;pointer-events:none}
#sel{position:fixed;border:2px solid #3b82f6;background:rgba(59,130,246,0.18);display:none;pointer-events:none;box-sizing:border-box}
#size{position:fixed;background:#111827;color:#f9fafb;font-size:12px;padding:3px 7px;border-radius:4px;display:none;pointer-events:none;font-variant-numeric:tabular-nums}
</style></head><body>
<div id="hint">Kéo chuột để chọn vùng quay · Esc để huỷ</div>
<div id="sel"></div><div id="size"></div>
<script>
const {ipcRenderer}=require('electron');
let sx=0,sy=0,drag=false;
const sel=document.getElementById('sel'), size=document.getElementById('size');
function finish(rect){ ipcRenderer.send('record:region-picked', rect); }
window.addEventListener('mousedown',function(e){ if(e.button!==0) return; drag=true; sx=e.clientX; sy=e.clientY; });
window.addEventListener('mousemove',function(e){
  if(!drag) return;
  const x=Math.min(sx,e.clientX), y=Math.min(sy,e.clientY), w=Math.abs(e.clientX-sx), h=Math.abs(e.clientY-sy);
  sel.style.display='block'; sel.style.left=x+'px'; sel.style.top=y+'px'; sel.style.width=w+'px'; sel.style.height=h+'px';
  size.style.display='block'; size.textContent=w+' × '+h;
  size.style.left=Math.min(e.clientX+14, window.innerWidth-90)+'px'; size.style.top=Math.min(e.clientY+14, window.innerHeight-30)+'px';
});
window.addEventListener('mouseup',function(e){
  if(!drag) return; drag=false;
  const x=Math.round(Math.min(sx,e.clientX)), y=Math.round(Math.min(sy,e.clientY));
  const w=Math.round(Math.abs(e.clientX-sx)), h=Math.round(Math.abs(e.clientY-sy));
  if(w>=10 && h>=10) finish({x:x,y:y,width:w,height:h}); else finish(null);
});
window.addEventListener('keydown',function(e){ if(e.key==='Escape') finish(null); });
</script></body></html>`;
}

/** Pure resolution of persisted capture settings against the current display and visible windows. */
export function resolveCaptureArea(
  settings: RecorderSettings,
  display: { width: number; height: number },
  windows: WindowInfo[],
): ResolvedCapture {
  const warnings: string[] = [];
  const cap = settings.capture;
  if (cap.mode === 'region' && cap.region) {
    const r = clampCaptureRect(cap.region, display.width, display.height);
    return { ...r, warnings };
  }
  if (cap.mode === 'window') {
    const live = cap.windowId ? windows.find((w) => w.id === cap.windowId) : undefined;
    const rect = live
      ? { x: live.x, y: live.y, width: live.width, height: live.height }
      : cap.windowRect;
    if (rect) {
      if (!live && cap.windowTitle) {
        warnings.push(`Không tìm thấy cửa sổ "${cap.windowTitle}" — quay theo vị trí đã lưu.`);
      }
      const r = clampCaptureRect(rect, display.width, display.height);
      return { ...r, warnings };
    }
    warnings.push('Chưa chọn cửa sổ — quay toàn màn hình.');
  } else if (cap.mode === 'region' && !cap.region) {
    warnings.push('Chưa chọn vùng — quay toàn màn hình.');
  }
  return { x: 0, y: 0, width: evenDim(display.width), height: evenDim(display.height), warnings };
}

/** Builds the FFmpeg argument list for a recording session. */
export function buildRecorderArgs(opts: RecorderOptions, outputPath: string): string[] {
  const w = evenDim(opts.width);
  const h = evenDim(opts.height);
  const args: string[] = ['-hide_banner', '-y'];
  const audioInputs: string[] = [];
  if (opts.desktopAudio && opts.desktopSource) {
    audioInputs.push(opts.desktopSource);
  }
  if (opts.micAudio && opts.micSource && opts.micSource !== opts.desktopSource) {
    audioInputs.push(opts.micSource);
  }
  if (opts.video) {
    args.push('-f', 'x11grab', '-draw_mouse', '1', '-framerate', String(opts.fps), '-video_size', `${w}x${h}`, '-i', displayInput(opts.display, opts.x, opts.y));
  }
  for (const src of audioInputs) {
    args.push('-f', 'pulse', '-i', src);
  }
  const prefixIdx = opts.video ? 1 : 0;
  const maps: string[] = [];
  if (opts.video) maps.push('-map', '0:v:0');
  for (let i = 0; i < audioInputs.length; i++) maps.push('-map', `${prefixIdx + i}:a:0`);
  if (!opts.video) {
    // Audio-only fallback (e.g. x11grab unavailable): still need video stream? Keep it simple, audio only.
    args.push(...maps);
  } else {
    args.push(...maps);
  }

  if (opts.video) {
    if (opts.encoder === 'h264_vaapi') {
      args.push('-vaapi_device', '/dev/dri/renderD128');
      args.push('-c:v', 'h264_vaapi', '-vf', 'format=nv12,hwupload', '-qp', '23');
      args.push('-b:v', `${opts.bitrateMbps}M`, '-maxrate', `${opts.bitrateMbps}M`, '-bufsize', `${opts.bitrateMbps * 2}M`);
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p');
      args.push('-b:v', `${opts.bitrateMbps}M`, '-maxrate', `${opts.bitrateMbps}M`, '-bufsize', `${opts.bitrateMbps * 2}M`);
      args.push('-g', String(opts.fps * 2));
    }
  }
  if (audioInputs.length > 0) {
    args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2');
  }
  args.push('-f', 'matroska', outputPath);
  return args;
}

export function parseDroppedFrames(stderr: string): number | null {
  const all = [...stderr.matchAll(/frame=\s*(\d+).*?drop=\s*(\d+)/g)];
  for (let i = all.length - 1; i >= 0; i--) {
    const v = Number(all[i][2]);
    if (Number.isFinite(v)) return v;
  }
  return null;
}

export function parseElapsed(stderr: string): number | null {
  const all = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number.isFinite(sec) ? sec : null;
}

export function looksLikeVaapiFailure(stderr: string): boolean {
  return /vaapi|vaInitialize|vaGetDisplay|No supported formats|Failed to initialise|Device creation failed|failed to open.*renderD/i.test(stderr);
}

export function defaultAudioSources(run: (cmd: string, args: string[]) => string): AudioSources {
  let sink = '';
  let source = '';
  try {
    sink = run('pactl', ['get-default-sink']).trim();
  } catch {}
  try {
    source = run('pactl', ['get-default-source']).trim();
  } catch {}
  let desktop: string | null = sink ? `${sink}.monitor` : null;
  let mic: string | null = source && !source.endsWith('.monitor') ? source : null;
  try {
    const list = run('pactl', ['list', 'short', 'sources']);
    const names = list
      .split('\n')
      .map((l) => l.split('\t')[1]?.trim())
      .filter(Boolean) as string[];
    if (desktop && !names.includes(desktop)) {
      desktop = names.find((n) => n.endsWith('.monitor')) ?? null;
    }
    if (mic && !names.includes(mic)) mic = null;
    if (!mic) mic = names.find((n) => !n.endsWith('.monitor') && n !== desktop) ?? null;
  } catch {}
  return { desktop, mic };
}

export interface RecorderDeps {
  ffmpeg: string;
  ffprobe: string;
  env: NodeJS.ProcessEnv;
  videosDir: string;
  display: string;
}

function runCapture(cmd: string, args: string[]): string {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 2000 });
    return r.status === 0 ? r.stdout : '';
  } catch {
    return '';
  }
}

export class Recorder {
  private proc: ChildProcess | null = null;
  private opts: RecorderOptions | null = null;
  private outputPath = '';
  private startedAt = 0;
  private stderr = '';
  private warnings: string[] = [];
  private stopping = false;
  private stopPromise: Promise<RecorderFinal> | null = null;
  private resolveStop: ((r: RecorderFinal) => void) | null = null;
  private descending: RecorderFinal | null = null;
  private emitTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private exitHandlers = new Map<ChildProcess, (code: number | null) => void>();
  private webcamProc: ChildProcess | null = null;
  private webcamMkvPath = '';
  private webcamStderr = '';
  private webcamOffsetMs: number | null = null;
  private webcamPip: WebcamPipConfig | null = null;
  private webcamStarted = false;
  private webcamClosed: Promise<void> | null = null;

  constructor(private deps: RecorderDeps, private onProgress: (p: RecorderProgress) => void) {}

  get active(): boolean {
    return Boolean(this.proc) || Boolean(this.webcamProc) || this.stopping;
  }

  status(): RecorderProgress | null {
    if (!this.opts) return null;
    return {
      recording: Boolean(this.proc) && !this.stopping,
      elapsed: this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0,
      sizeBytes: this.outputPath && existsSync(this.outputPath) ? statSync(this.outputPath).size : 0,
      droppedFrames: parseDroppedFrames(this.stderr),
      encoder: this.opts.encoder,
      outputPath: this.outputPath,
      warnings: this.warnings.slice(),
    };
  }

  private emit() {
    const s = this.status();
    if (s) this.onProgress(s);
  }

  /** Runs FFmpeg; resolves with initial stderr if it fails during init (detect vaapi problems), or null if it keeps running. */
  private launch(opts: RecorderOptions, outputPath: string): Promise<{ proc: ChildProcess; initError: string | null; spawnAt: number }> {
    return new Promise((resolve, reject) => {
      let proc: ChildProcess;
      const spawnAt = performance.now();
      try {
        proc = spawn(this.deps.ffmpeg, buildRecorderArgs(opts, outputPath), {
          stdio: ['pipe', 'ignore', 'pipe'],
          env: this.deps.env,
        });
      } catch (err) {
        reject(err);
        return;
      }
      let settled = false;
      let buf = '';
      const finishInitOk = () => {
        if (settled) return;
        settled = true;
        resolve({ proc, initError: null, spawnAt });
      };
      // If not exited within 1.2s it's recording; vaapi init failures happen in the first frames.
      const initTimer = setTimeout(finishInitOk, 1200);
      proc.stderr?.on('data', (d) => {
        const s = d.toString();
        buf += s;
        this.stderr = (this.stderr + s).slice(-16000);
        if (!settled && buf.length > 0 && /\b(Output #0|Press \[q\]|frame=\s*\d+)/.test(buf)) {
          clearTimeout(initTimer);
          finishInitOk();
        }
      });
      proc.on('error', (err) => {
        clearTimeout(initTimer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      this.exitHandlers.set(proc, (code) => {
        clearTimeout(initTimer);
        if (!settled) {
          settled = true;
          resolve({ proc, initError: buf + `\nexit=${code}`, spawnAt });
          return;
        }
        if (this.proc === proc && this.resolveStop) {
          const r = this.resolveStop;
          this.resolveStop = null;
          r(this.buildFinal(code, true));
        } else if (this.proc === proc && this.webcamProc) {
          // Screen process died unexpectedly: do not leave the webcam FFmpeg orphaned.
          try { this.webcamProc.stdin?.write('q'); } catch {}
          try { this.webcamProc.kill('SIGTERM'); } catch {}
        }
      });
      proc.on('close', (code) => this.exitHandlers.get(proc)?.(code));
    });
  }

  /** Launches the parallel webcam FFmpeg process; resolves with init error if it dies early. */
  private launchWebcam(args: string[], outputPath: string): Promise<{ proc: ChildProcess; initError: string | null; spawnAt: number }> {
    return new Promise((resolve, reject) => {
      let proc: ChildProcess;
      const spawnAt = performance.now();
      try {
        proc = spawn(this.deps.ffmpeg, args, {
          stdio: ['pipe', 'ignore', 'pipe'],
          env: this.deps.env,
        });
      } catch (err) {
        reject(err);
        return;
      }
      let settled = false;
      let buf = '';
      const finishInitOk = () => {
        if (settled) return;
        settled = true;
        resolve({ proc, initError: null, spawnAt });
      };
      const initTimer = setTimeout(finishInitOk, 1200);
      proc.stderr?.on('data', (d) => {
        const s = d.toString();
        buf += s;
        this.webcamStderr = (this.webcamStderr + s).slice(-8000);
        if (!settled && buf.length > 0 && /\b(Output #0|Press \[q\]|frame=\s*\d+)/.test(buf)) {
          clearTimeout(initTimer);
          finishInitOk();
        }
      });
      proc.on('error', (err) => {
        clearTimeout(initTimer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      proc.on('close', (code) => {
        clearTimeout(initTimer);
        if (!settled) {
          settled = true;
          resolve({ proc, initError: buf + `\nexit=${code}`, spawnAt });
        }
      });
    });
  }

  async start(rawOpts: Partial<RecorderOptions> & { desktopAudio?: boolean; micAudio?: boolean }): Promise<RecorderFinal> {
    if (this.active) {
      return { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder: 'h264_vaapi', warnings: [], error: 'Đang có bản ghi khác chạy.' };
    }
    const desc = defaultAudioSources(runCapture);
    const available = listPactlSources(runCapture);
    const desktopOn = rawOpts.desktopAudio !== false;
    const micOn = rawOpts.micAudio !== false;
    const resolved = resolveRecorderSources(
      {
        desktopAudio: desktopOn,
        micAudio: micOn,
        desktopSource: (rawOpts as any).desktopSource ?? null,
        micSource: (rawOpts as any).micSource ?? null,
      },
      available,
      desc,
    );
    const warnings: string[] = resolved.warnings.slice();
    const desktopSource = resolved.desktopSource;
    const micSource = resolved.micSource;
    const opts: RecorderOptions = {
      display: rawOpts.display || this.deps.display,
      x: Math.max(0, Math.floor(Number(rawOpts.x) || 0)),
      y: Math.max(0, Math.floor(Number(rawOpts.y) || 0)),
      width: evenDim(Number(rawOpts.width) || 1920),
      height: evenDim(Number(rawOpts.height) || 1080),
      fps: rawOpts.fps === 30 ? 30 : 60,
      bitrateMbps: rawOpts.bitrateMbps === 8 || rawOpts.bitrateMbps === 20 ? rawOpts.bitrateMbps : 12,
      video: true,
      desktopAudio: resolved.desktopAudio,
      micAudio: resolved.micAudio,
      desktopSource,
      micSource,
      encoder: 'h264_vaapi',
    };
    const now = new Date();
    const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    try {
      mkdirSync(this.deps.videosDir, { recursive: true });
    } catch {}
    const outputPath = path.join(this.deps.videosDir, `quay-${ts}.mkv`);
    this.opts = opts;
    this.outputPath = outputPath;
    this.stderr = '';
    this.warnings = warnings;
    this.stopping = false;
    this.descending = null;
    this.stopPromise = null;
    this.webcamProc = null;
    this.webcamMkvPath = '';
    this.webcamStderr = '';
    this.webcamOffsetMs = null;
    this.webcamPip = null;
    this.webcamStarted = false;
    this.webcamClosed = null;

    let launched: { proc: ChildProcess; initError: string | null; spawnAt: number };
    try {
      launched = await this.launch(opts, outputPath);
    } catch (err) {
      return this.failStart(`Không chạy được FFmpeg: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (launched.initError) {
      const errText = launched.initError;
      if (looksLikeVaapiFailure(errText)) {
        warnings.push('Không khởi tạo được VAAPI — chuyển sang libx264 (CPU).');
        opts.encoder = 'libx264';
        this.stderr = '';
        try {
          launched = await this.launch(opts, outputPath);
        } catch (err) {
          return this.failStart(`Không chạy được FFmpeg: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (launched.initError) {
          return this.failStart('Ghi màn hình thất bại (cả VAAPI lẫn libx264).', launched.initError);
        }
      } else {
        return this.failStart('Ghi màn hình thất bại.', errText);
      }
    }
    this.proc = launched.proc;
    this.startedAt = Date.now();
    this.started = true;

    // Parallel webcam capture: same start/stop lifecycle, failures never abort screen recording.
    const camCfg = rawOpts.webcam;
    if (camCfg && camCfg.enabled) {
      this.webcamPip = camCfg.pip;
      const testSource = (this.deps.env.KCUT_TEST_WEBCAM_SOURCE || '').trim() || null;
      let device = (camCfg.device || '').trim();
      if (!testSource && !device) {
        const cams = listWebcamsSystem(runCapture);
        device = cams[0]?.path || '';
        if (!device) warnings.push('Không thấy webcam — chỉ ghi màn hình.');
      }
      if (testSource || device) {
        const camMkv = path.join(this.deps.videosDir, `webcam-${ts}.mkv`);
        const camArgs = buildWebcamArgs({
          device: device || '/dev/video0',
          width: camCfg.width,
          height: camCfg.height,
          fps: camCfg.fps,
          outputPath: camMkv,
          testSource,
        });
        let camLaunched: { proc: ChildProcess; initError: string | null; spawnAt: number } | null = null;
        try {
          camLaunched = await this.launchWebcam(camArgs, camMkv);
        } catch {
          camLaunched = null;
        }
        if (!camLaunched || camLaunched.initError) {
          if (camLaunched) {
            try { camLaunched.proc.kill('SIGKILL'); } catch {}
          }
          try { rmSync(camMkv, { force: true }); } catch {}
          warnings.push('Không ghi được webcam — chỉ ghi màn hình.');
        } else {
          const camProc = camLaunched.proc;
          this.webcamProc = camProc;
          this.webcamMkvPath = camMkv;
          this.webcamOffsetMs = Math.round(camLaunched.spawnAt - launched.spawnAt);
          this.webcamStarted = true;
          this.webcamClosed = new Promise<void>((resolveClose) => {
            camProc.once('close', (code) => {
              if (this.webcamProc === camProc) {
                if (!this.stopping && code !== 0) {
                  warnings.push('Webcam dừng sớm — phần còn lại chỉ ghi màn hình.');
                }
                this.webcamProc = null;
              }
              resolveClose();
            });
          });
        }
      }
    }

    this.emitTimer = setInterval(() => this.emit(), 500);
    this.emit();
    return {
      ok: true,
      outputPath,
      mkvPath: outputPath,
      remuxed: false,
      duration: 0,
      sizeBytes: 0,
      encoder: opts.encoder,
      warnings,
      webcamPath: null,
      webcamOffsetMs: this.webcamStarted ? this.webcamOffsetMs : null,
      webcamPip: this.webcamPip,
    };
  }

  private failStart(error: string, stderrTail?: string): RecorderFinal {
    const tail = (stderrTail ?? this.stderr).split('\n').slice(-25).join('\n');
    try { this.proc?.kill('SIGKILL'); } catch {}
    try { this.webcamProc?.kill('SIGKILL'); } catch {}
    this.webcamProc = null;
    if (this.outputPath) {
      try { rmSync(this.outputPath, { force: true }); } catch {}
    }
    if (this.webcamMkvPath) {
      try { rmSync(this.webcamMkvPath, { force: true }); } catch {}
    }
    this.proc = null;
    this.opts = null;
    return { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder: 'h264_vaapi', warnings: this.warnings.slice(), error, stderrTail: tail };
  }

  private terminateProcess(proc: ChildProcess) {
    try { proc.stdin?.write('q'); } catch {}
    const term = setTimeout(() => { try { proc.kill('SIGTERM'); } catch {} }, 4000);
    const kill = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 7000);
    if (typeof term.unref === 'function') term.unref();
    if (typeof kill.unref === 'function') kill.unref();
    proc.once('close', () => { clearTimeout(term); clearTimeout(kill); });
  }

  async stop(): Promise<RecorderFinal> {
    if (this.stopPromise) return this.stopPromise;
    if (!this.proc) return this.descending ?? { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder: 'h264_vaapi', warnings: [], error: 'Không có bản ghi đang chạy.' };
    this.stopping = true;
    const proc = this.proc;
    const camProc = this.webcamProc;
    this.stopPromise = new Promise<RecorderFinal>((resolve) => {
      this.resolveStop = resolve;
    });
    this.terminateProcess(proc);
    if (camProc) this.terminateProcess(camProc);
    const final = await this.stopPromise;
    if (this.webcamClosed) {
      try { await this.webcamClosed; } catch {}
    }
    this.proc = null;
    if (this.emitTimer) { clearInterval(this.emitTimer); this.emitTimer = null; }
    this.stopPromise = null;
    this.opts = null;
    this.stopping = false;
    const withCam = this.finalizeWebcam(final);
    this.descending = withCam;
    this.emit();
    return withCam;
  }

  /** Remuxes the webcam MKV to MP4 (same copy flags as the screen file) and attaches it to the result. */
  private finalizeWebcam(final: RecorderFinal): RecorderFinal {
    const base = {
      ...final,
      webcamOffsetMs: this.webcamStarted ? this.webcamOffsetMs : null,
      webcamPip: this.webcamPip,
    };
    if (!final.ok || !this.webcamStarted || !this.webcamMkvPath || !existsSync(this.webcamMkvPath)) {
      return { ...base, webcamPath: null };
    }
    const mkvPath = this.webcamMkvPath;
    const sizeBytes = statSync(mkvPath).size;
    if (!sizeBytes) return { ...base, webcamPath: null };
    const mp4Path = mkvPath.replace(/\.mkv$/i, '.mp4');
    const ffArgs = ['-hide_banner', '-nostdin', '-y', '-i', mkvPath, '-map', '0:v:0', '-c:v', 'copy', '-movflags', '+faststart', mp4Path];
    let webcamPath = mkvPath;
    const warnings = base.warnings.slice();
    try {
      const r = spawnSync(this.deps.ffmpeg, ffArgs, { encoding: 'utf8', env: this.deps.env, timeout: 60000 });
      if (r.status === 0 && existsSync(mp4Path) && statSync(mp4Path).size > 0) {
        webcamPath = mp4Path;
      } else {
        try { rmSync(mp4Path, { force: true }); } catch {}
        warnings.push('Không chuyển được webcam sang MP4 — giữ lại tệp MKV.');
      }
    } catch {
      warnings.push('Không chuyển được webcam sang MP4 — giữ lại tệp MKV.');
    }
    return { ...base, webcamPath, warnings };
  }

  private buildFinal(code: number | null, expected = true): RecorderFinal {
    const mkvPath = this.outputPath;
    const encoder = this.opts?.encoder ?? 'h264_vaapi';
    const warnings = this.warnings.slice();
    const sizeBytes = mkvPath && existsSync(mkvPath) ? statSync(mkvPath).size : 0;
    const tail = this.stderr.split('\n').slice(-25).join('\n');
    if (!expected) {
      // A relaunch (VAAPI -> libx264 fallback) replaced the process; this close is stale.
      return { ok: false, stale: true, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder, warnings };
    }
    if (!sizeBytes) {
      const msg = code === 0 || code === 255
        ? 'Ghi màn hình thất bại: FFmpeg dừng sớm, không có dữ liệu ghi.'
        : `Ghi màn hình thất bại (mã ${code ?? '?'}).`;
      return { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder, warnings, error: msg, stderrTail: tail };
    }
    const hasAudio = Boolean(this.opts?.desktopAudio || this.opts?.micAudio);
    const mp4Path = mkvPath.replace(/\.mkv$/i, '.mp4');
    const ffArgs = ['-hide_banner', '-nostdin', '-y', '-i', mkvPath, '-map', '0:v:0'];
    if (hasAudio) ffArgs.push('-map', '0:a?', '-c:a', 'copy');
    ffArgs.push('-c:v', 'copy', '-movflags', '+faststart', mp4Path);
    let remuxed = false;
    try {
      const r = spawnSync(this.deps.ffmpeg, ffArgs, { encoding: 'utf8', env: this.deps.env, timeout: 60000 });
      if (r.status === 0 && existsSync(mp4Path) && statSync(mp4Path).size > 0) {
        remuxed = true;
      } else {
        try { rmSync(mp4Path, { force: true }); } catch {}
        warnings.push('Không chuyển được sang MP4 — giữ lại tệp MKV.');
      }
    } catch {
      warnings.push('Không chuyển được sang MP4 — giữ lại tệp MKV.');
    }
    const finalPath = remuxed ? mp4Path : mkvPath;
    let duration = 0;
    try {
      const r = spawnSync(this.deps.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', finalPath], { encoding: 'utf8', timeout: 5000 });
      duration = Number(r.stdout.trim()) || parseElapsed(this.stderr) || 0;
    } catch {
      duration = parseElapsed(this.stderr) ?? 0;
    }
    const finalSize = existsSync(finalPath) ? statSync(finalPath).size : sizeBytes;
    return { ok: true, outputPath: finalPath, mkvPath, remuxed, duration, sizeBytes: finalSize, encoder, warnings };
  }

  async cancelAndWait(): Promise<void> {
    if (!this.proc && !this.stopPromise) return;
    try {
      await this.stop();
    } catch {}
  }

  killNow(): void {
    if (this.emitTimer) { clearInterval(this.emitTimer); this.emitTimer = null; }
    try { this.proc?.kill('SIGKILL'); } catch {}
    try { this.webcamProc?.kill('SIGKILL'); } catch {}
    this.webcamProc = null;
  }
}

export function recordingsDir(): string {
  return path.join(os.homedir(), 'Videos', 'KCut');
}
