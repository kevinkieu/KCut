// Pure FFmpeg filter-graph builder for timeline export.
// No Electron or filesystem side effects: everything here can be unit tested
// and reused by headless export scripts.

import {
  clipEffects,
  clipFadeIn,
  clipFadeOut,
  clipSpeed,
  incomingTransitionDuration,
  isTextClip,
  transitionDuration,
} from '../src/lib/project';
import type { CanvasSettings, Clip, ClipEffects, MediaAsset, Project, Track } from '../src/lib/project';

/** Placeholder replaced with the real ASS file path before FFmpeg runs. */
export const ASS_FILENAME_PLACEHOLDER = '@KCUT_ASS_FILE@';

export type ExportPreset = '1080p' | '720p';
export type ExportEncoder = 'libx264' | 'h264_vaapi';

export const EXPORT_PRESETS: Record<ExportPreset, { label: string; width: number }> = {
  '1080p': { label: '1080p (1920×1080)', width: 1920 },
  '720p': { label: '720p (1280×720)', width: 1280 },
};

export const EXPORT_ENCODERS: Record<ExportEncoder, string> = {
  libx264: 'libx264 (CPU)',
  h264_vaapi: 'h264_vaapi (GPU VAAPI)',
};

export interface ExportSize {
  width: number;
  height: number;
  /** Scale factor from project canvas coordinates to output coordinates. */
  factor: number;
}

export interface BuildExportOptions {
  preset: ExportPreset;
  encoder: ExportEncoder;
}

export interface ExportGraph {
  width: number;
  height: number;
  fps: number;
  duration: number;
  /** FFmpeg input arguments (`-ss ... -i ...`) for every clip input, flattened. */
  inputArgs: string[];
  filterComplex: string;
  encoderArgs: string[];
  outputPath?: string;
  args: string[];
  /** ASS subtitle file content when the project has non-empty text clips. */
  assContent: string | null;
}

function num(value: number, digits = 6): string {
  const fixed = Number(value.toFixed(digits));
  return String(fixed);
}

function roundEven(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Scale project canvas proportionally to the preset width (even dimensions). */
export function resolveExportSize(canvas: CanvasSettings, preset: ExportPreset): ExportSize {
  const targetWidth = EXPORT_PRESETS[preset].width;
  const factor = targetWidth / canvas.width;
  return {
    width: roundEven(targetWidth),
    height: roundEven(canvas.height * factor),
    factor,
  };
}

function projectDurationLocal(project: Project): number {
  let end = 0;
  for (const clip of project.clips) {
    end = Math.max(end, clip.start + clip.duration);
  }
  return end;
}

/**
 * Vietnamese validation messages for the pre-export checks.
 * `fileExists` is injected so tests (and headless scripts) stay platform-agnostic.
 */
export function validateTimelineExport(
  project: Project,
  fileExists: (filePath: string) => boolean,
): string[] {
  if (!project || !Array.isArray(project.clips) || !Array.isArray(project.media) || !Array.isArray(project.tracks)) {
    return ['Dữ liệu dự án không hợp lệ'];
  }
  if (project.clips.length === 0) {
    return ['Timeline trống — hãy thêm clip vào timeline trước khi xuất.'];
  }
  const duration = projectDurationLocal(project);
  if (!Number.isFinite(duration) || duration <= 0) {
    return ['Thời lượng timeline bằng 0 — không thể xuất video.'];
  }
  const errors: string[] = [];
  const mediaById = new Map(project.media.map((m) => [m.id, m]));
  const missingNames = new Set<string>();
  const missingAssets = new Set<string>();
  for (const clip of project.clips) {
    if (isTextClip(clip)) continue;
    const media = clip.mediaId ? mediaById.get(clip.mediaId) : undefined;
    if (!media) {
      missingAssets.add(clip.mediaId ?? clip.id);
      continue;
    }
    let exists = false;
    try {
      exists = fileExists(media.path);
    } catch {
      exists = false;
    }
    if (!exists) missingNames.add(media.name || media.path);
  }
  if (missingAssets.size > 0) {
    errors.push(`Clip tham chiếu media không tồn tại: ${[...missingAssets].join(', ')}`);
  }
  if (missingNames.size > 0) {
    const names = [...missingNames].map((n) => `"${n}"`).join(', ');
    errors.push(`Thiếu tệp media: ${names} — hãy bấm "Gắn lại" trong Thư viện media trước khi xuất.`);
  }
  return errors;
}

function clipsSorted(project: Project, trackId: string): Clip[] {
  return project.clips
    .filter((c) => c.trackId === trackId)
    .slice()
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// ASS subtitle generation (libass) for text clips
// ---------------------------------------------------------------------------

function parseHexColor(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  const value = typeof hex === 'string' ? hex.trim() : '';
  const m = /^#?([0-9a-fA-F]{6})$/.exec(value);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  }
  const short = /^#?([0-9a-fA-F]{3})$/.exec(value);
  if (short) {
    const r = parseInt(short[1][0] + short[1][0], 16);
    const g = parseInt(short[1][1] + short[1][1], 16);
    const b = parseInt(short[1][2] + short[1][2], 16);
    return [r, g, b];
  }
  return fallback;
}

/** ASS colour body in `BBGGRR` byte order (without &H / &). */
export function assColorBgr(hex: string | undefined, fallback: [number, number, number]): string {
  const [r, g, b] = parseHexColor(hex, fallback);
  const byte = (v: number) => v.toString(16).toUpperCase().padStart(2, '0');
  return `${byte(b)}${byte(g)}${byte(r)}`;
}

/** ASS alpha byte: 0 = opaque, 255 = transparent. */
export function assAlpha(opacity: number): string {
  const value = Math.round((1 - clamp(opacity, 0, 1)) * 255);
  return value.toString(16).toUpperCase().padStart(2, '0');
}

/** Formats seconds as ASS time `H:MM:SS.cc`. */
export function assTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** Escapes plain text for an ASS Dialogue line (newlines, braces). */
export function escapeAssText(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\{/g, '\\{').replace(/\}/g, '\\}'))
    .join('\\N');
}

/** Escapes a path for use inside an FFmpeg filter option wrapped in single quotes. */
export function escapeFilterPath(filePath: string): string {
  return String(filePath)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

function textClipsSorted(project: Project): Clip[] {
  const out: Clip[] = [];
  for (const track of project.tracks) {
    if (track.kind !== 'text') continue;
    out.push(...clipsSorted(project, track.id));
  }
  return out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

/**
 * Builds a single ASS subtitle file containing all text clips, scaled from the
 * project canvas to the export size. Returns null when there is no visible text.
 */
export function buildAssSubtitles(project: Project, width: number, height: number): string | null {
  const clips = textClipsSorted(project).filter(
    (c) => typeof c.text === 'string' && c.text.trim().length > 0 && clamp(c.opacity, 0, 1) > 0.001,
  );
  if (clips.length === 0) return null;
  const canvasW = project.canvas.width || width;
  const canvasH = project.canvas.height || height;
  const fx = width / canvasW;
  const fy = height / canvasH;

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,DejaVu Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,5,0,0,0,1',
    'Style: Box,DejaVu Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,3,0,0,5,0,0,0,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];
  for (const clip of clips) {
    const start = Math.max(0, clip.start);
    const end = Math.max(start + 0.01, clip.start + clip.duration);
    const fontFamily = (clip.fontFamily || 'DejaVu Sans').replace(/[,{}\\]/g, ' ').trim() || 'DejaVu Sans';
    const fontSize = Math.max(4, Math.round((clip.fontSize ?? 48) * fx));
    const ax = Math.round((canvasW / 2 + (clip.x ?? 0)) * fx);
    const ay = Math.round((canvasH / 2 + (clip.y ?? 0)) * fy);
    const align = clip.align === 'left' ? 4 : clip.align === 'right' ? 6 : 5;
    const opacity = clamp(clip.opacity, 0, 1);
    const textAlpha = assAlpha(opacity);
    const outlineWidth = Math.max(0, (clip.outlineWidth ?? 0) * fx);
    const outlineColor = assColorBgr(clip.outlineColor, [0, 0, 0]);
    const textColor = assColorBgr(clip.color, [255, 255, 255]);
    const bgOpacity = clamp(clip.backgroundOpacity ?? 0, 0, 1);
    const escaped = escapeAssText(clip.text ?? '');
    const timeRange = `${assTime(start)},${assTime(end)}`;
    const fi = clipFadeIn(clip);
    const fo = clipFadeOut(clip);
    const fadTag = fi > 0 || fo > 0 ? `\\fad(${Math.round(fi * 1000)},${Math.round(fo * 1000)})` : '';

    if (bgOpacity > 0.01) {
      const padding = Math.max(1, Math.round((clip.outlineWidth ?? 0) + (clip.fontSize ?? 48) * 0.2) * fx);
      const bgColor = assColorBgr(clip.backgroundColor, [0, 0, 0]);
      const bgAlpha = assAlpha(opacity * bgOpacity);
      events.push(
        `Dialogue: 0,${timeRange},Box,,0,0,0,,{\\an${align}\\pos(${ax},${ay})\\bord${padding}\\shad0\\3c&H${bgColor}&\\3a&H${bgAlpha}&\\1a&HFF&${fadTag}}${escaped}`,
      );
    }
    events.push(
      `Dialogue: 1,${timeRange},Default,,0,0,0,,{\\an${align}\\pos(${ax},${ay})\\fn${fontFamily}\\fs${fontSize}\\b${clip.bold ? 1 : 0}\\c&H${textColor}&\\1a&H${textAlpha}&\\3c&H${outlineColor}&\\3a&H${textAlpha}&\\bord${num(outlineWidth)}\\shad0${fadTag}}${escaped}`,
    );
  }

  return [...header, ...events, ''].join('\n');
}

/** Replaces the ASS path placeholder in the graph args with the real (escaped) path. */
export function applyAssPath(graph: ExportGraph, assPath: string): string[] {
  const escaped = escapeFilterPath(assPath);
  return graph.args.map((arg) =>
    arg.includes(ASS_FILENAME_PLACEHOLDER) ? arg.split(ASS_FILENAME_PLACEHOLDER).join(escaped) : arg,
  );
}

interface ClipInput {
  clip: Clip;
  media: MediaAsset;
  track: Track;
  index: number;
  video: boolean;
}

/** FFmpeg audio stream spec for a clip: default first audio stream (`[N:a]`), or `[N:a:S]` when audioStream > 0. */
export function audioStreamSpec(index: number, clip: Pick<Clip, 'audioStream'>): string {
  const s = typeof clip.audioStream === 'number' && Number.isFinite(clip.audioStream) && clip.audioStream > 0 ? Math.floor(clip.audioStream) : 0;
  return s > 0 ? `[${index}:a:${s}]` : `[${index}:a]`;
}

function buildClipInputArgs(clip: Clip, media: MediaAsset, fps: number): string[] {
  const start = Math.max(0, clip.sourceIn);
  const duration = Math.max(0.001, clip.duration);
  if (media.kind === 'image') {
    return ['-loop', '1', '-framerate', String(fps), '-t', num(duration), '-i', media.path];
  }
  // Source span = timeline duration * speed (sourceIn/sourceOut hold source time).
  const span = Math.max(0.001, clip.duration * clipSpeed(clip));
  return ['-ss', num(start), '-t', num(span), '-i', media.path];
}

/** atempo chain that preserves pitch for any speed in 0.25..4. */
export function atempoChain(speed: number): string[] {
  let s = clamp(speed, 0.25, 4);
  const parts: string[] = [];
  while (s < 0.5 - 1e-9) {
    parts.push('atempo=0.5');
    s /= 0.5;
  }
  while (s > 2 + 1e-9) {
    parts.push('atempo=2');
    s /= 2;
  }
  if (Math.abs(s - 1) > 1e-6) parts.push(`atempo=${num(s, 5)}`);
  return parts;
}

function slideClips(project: Project, trackId: string): Clip[] {
  return clipsSorted(project, trackId).filter((c) => !isTextClip(c));
}

interface TransitionRun {
  clips: Clip[];
  start: number;
  end: number;
}

/** Groups of contiguous clips on one track linked by active transitions (>= 2 clips). */
function transitionRuns(project: Project, clips: Clip[]): TransitionRun[] {
  const runs: Clip[][] = [];
  let current: Clip[] = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (i > 0) {
      const prev = clips[i - 1];
      const linked =
        Math.abs(prev.start + prev.duration - c.start) <= 1e-4 &&
        transitionDuration(project, prev) > 0;
      if (linked) {
        if (!current.length) current = [prev];
        current.push(c);
        continue;
      }
    }
    if (current.length) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length) runs.push(current);
  return runs.map((cl) => ({
    clips: cl,
    start: cl[0].start,
    end: cl[cl.length - 1].start + cl[cl.length - 1].duration,
  }));
}

export function buildExportGraph(project: Project, opts: BuildExportOptions): ExportGraph {
  const duration = projectDurationLocal(project);
  if (!(duration > 0)) {
    throw new Error('Thời lượng timeline bằng 0 — không thể xuất video.');
  }
  const size = resolveExportSize(project.canvas, opts.preset);
  const { width, height, factor } = size;
  const fps = project.canvas.fps > 0 ? project.canvas.fps : 30;
  const mediaById = new Map(project.media.map((m) => [m.id, m]));
  const trackById = new Map(project.tracks.map((t) => [t.id, t]));

  // Video tracks bottom-to-top (project order is V2, V1, A1).
  const videoTracks = project.tracks.filter((t) => t.kind === 'video').slice().reverse();
  const audioTracks = project.tracks.filter((t) => t.kind === 'audio');
  const assContent = buildAssSubtitles(project, width, height);

  const videoClips: Clip[] = [];
  for (const track of videoTracks) {
    videoClips.push(...clipsSorted(project, track.id));
  }
  const audioClips: Clip[] = [];
  for (const track of audioTracks) {
    audioClips.push(...clipsSorted(project, track.id));
  }

  const inputArgs: string[] = [];
  const filterLines: string[] = [];
  const inputMap = new Map<string, ClipInput>();
  let inputIndex = 0;

  // Register video inputs.
  for (const clip of videoClips) {
    const media = clip.mediaId ? mediaById.get(clip.mediaId) : undefined;
    const track = trackById.get(clip.trackId);
    if (!media || !track) throw new Error('Clip tham chiếu media hoặc track không tồn tại');
    inputArgs.push(...buildClipInputArgs(clip, media, fps));
    inputMap.set(clip.id, { clip, media, track, index: inputIndex, video: true });
    inputIndex += 1;
  }
  // Register audio-track inputs.
  for (const clip of audioClips) {
    const media = clip.mediaId ? mediaById.get(clip.mediaId) : undefined;
    const track = trackById.get(clip.trackId);
    if (!media || !track) throw new Error('Clip tham chiếu media hoặc track không tồn tại');
    inputArgs.push(...buildClipInputArgs(clip, media, fps));
    inputMap.set(clip.id, { clip, media, track, index: inputIndex, video: false });
    inputIndex += 1;
  }

  // ----- video graph -----
  let fxCounter = 0;
  const nextFxLabel = (prefix: string) => `${prefix}${fxCounter++}`;
  const canvasAspect = project.canvas.width / project.canvas.height;
  const geometryFor = (clip: Clip, media: MediaAsset) => {
    // Fit the source frame to the canvas (letterboxed full-frame fit), then
    // apply crop fraction per side (cropping shrinks the visible box), scale
    // and position. Rotation is applied later on the scaled box.
    const effects = clipEffects(clip);
    const mediaAspect =
      media.width > 0 && media.height > 0 ? media.width / media.height : canvasAspect;
    let fitW: number;
    let fitH: number;
    if (mediaAspect > canvasAspect) {
      fitW = project.canvas.width;
      fitH = project.canvas.width / mediaAspect;
    } else {
      fitH = project.canvas.height;
      fitW = project.canvas.height * mediaAspect;
    }
    const cropX = 1 - effects.cropLeft - effects.cropRight;
    const cropY = 1 - effects.cropTop - effects.cropBottom;
    const outW = roundEven(fitW * cropX * clip.scale * factor);
    const outH = roundEven(fitH * cropY * clip.scale * factor);
    const cx = width / 2 + clip.x * factor;
    const cy = height / 2 + clip.y * factor;
    const rotationDeg = effects.rotation;
    const rad = (rotationDeg * Math.PI) / 180;
    // Bounding box of the rotated clip box; the inner box keeps its target
    // size and the container is padded transparently for the rotate filter.
    const rotated = Math.abs(rotationDeg) > 1e-6;
    const boxW = rotated
      ? roundEven(Math.abs(outW * Math.cos(rad)) + Math.abs(outH * Math.sin(rad)) + 2)
      : outW;
    const boxH = rotated
      ? roundEven(Math.abs(outW * Math.sin(rad)) + Math.abs(outH * Math.cos(rad)) + 2)
      : outH;
    return {
      outW,
      outH,
      boxW,
      boxH,
      padX: Math.round((boxW - outW) / 2),
      padY: Math.round((boxH - outH) / 2),
      rotated,
      overlayX: Math.round(cx - boxW / 2),
      overlayY: Math.round(cy - boxH / 2),
      effects,
    };
  };

  filterLines.push(`color=c=black:s=${width}x${height}:r=${num(fps)}:d=${num(duration)},format=yuv420p[base]`);

  /**
   * Rounded-corner + border filter stage for a clip box (outW×outH).
   * Generates a rounded-rect luma mask via geq and merges it with `alphamerge`
   * (corners become transparent); when borderWidth > 0 the border band is
   * generated as a coloured RGBA ring via geq and overlaid on top.
   */
  const cornerStage = (
    inputLabel: string,
    cw: number,
    ch: number,
    radius: number,
    bw: number,
    borderColor: string,
    streamDur: number,
  ): string => {
    const tag = nextFxLabel('fxc');
    const [cr, cg, cb] = parseHexColor(borderColor, [255, 255, 255]);
    const colorHex = `0x${[cr, cg, cb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    const cx = `(W-1)/2`;
    const cy = `(H-1)/2`;
    const dx = `max(abs(X-${cx})-(${num(cw / 2 - radius, 3)}),0)`;
    const dy = `max(abs(Y-${cy})-(${num(ch / 2 - radius, 3)}),0)`;
    const dist = `hypot(${dx},${dy})`;
    if (radius <= 0.01) {
      // Square corners, border only: coloured frame drawn inside the clip box.
      const out = `${tag}bd`;
      filterLines.push(
        `[${inputLabel}]drawbox=x=0:y=0:w=iw:h=ih:color=${borderColor}:t=${num(bw, 3)}[${out}]`,
      );
      return out;
    }
    const maskLabel = `${tag}mk`;
    const maskSrc = `${tag}ms`;
    filterLines.push(
      `color=c=black:s=${cw}x${ch}:r=${num(fps)}:d=${num(streamDur + 1)},format=gray,` +
        `geq=lum='255*lt(${dist},${num(radius, 3)})'[${maskSrc}]`,
    );
    filterLines.push(`[${maskSrc}]null[${maskLabel}]`);
    const alphaLabel = `${tag}al`;
    filterLines.push(`[${inputLabel}][${maskLabel}]alphamerge[${alphaLabel}]`);
    if (bw <= 0.01) return alphaLabel;
    const ringLabel = `${tag}rg`;
    filterLines.push(
      `color=c=${colorHex}:s=${cw}x${ch}:r=${num(fps)}:d=${num(streamDur + 1)},format=rgba,` +
        `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':` +
        `a='255*between(${dist},${num(radius - bw, 3)},${num(radius, 3)})'[${ringLabel}]`,
    );
    const outLabel = `${tag}cb`;
    filterLines.push(
      `[${alphaLabel}][${ringLabel}]overlay=0:0:shortest=1:format=auto[${outLabel}]`,
    );
    return outLabel;
  };

  /**
   * Builds the per-clip video filter chain (crop -> colour -> scale ->
   * corners/border -> rotate -> tpad -> fades) and returns its output label.
   * `inc` is the incoming crossfade length: the stream is extended by `inc` seconds
   * with a frozen last frame (tpad clone) and local effect times shift by `inc`.
   */
  const videoBaseChain = (
    input: ClipInput,
    clip: Clip,
    media: MediaAsset,
    inc: number,
    role: 'main' | 'overlay',
  ): { inline?: string; label?: string; geometry: ReturnType<typeof geometryFor> } => {
    const geometry = geometryFor(clip, media);
    const effects = geometry.effects;
    const isImage = media.kind === 'image';
    const speed = clipSpeed(clip);
    const streamDur = clip.duration + inc;
    const parts: string[] = [];
    const src = !isImage && Math.abs(speed - 1) > 1e-6
      ? `[${input.index}:v]setpts=(PTS-STARTPTS)/${num(speed)}`
      : `[${input.index}:v]setpts=PTS-STARTPTS`;
    parts.push(`trim=duration=${num(clip.duration)}`, 'setpts=PTS-STARTPTS');
    // 1) Crop: remove fractions from each side of the source frame.
    if (
      effects.cropLeft > 0 ||
      effects.cropRight > 0 ||
      effects.cropTop > 0 ||
      effects.cropBottom > 0
    ) {
      const cl = num(effects.cropLeft, 4);
      const cr = num(effects.cropRight, 4);
      const ct = num(effects.cropTop, 4);
      const cb = num(effects.cropBottom, 4);
      parts.push(
        `crop=w=floor(iw*(1-${cl}-${cr})/2)*2:h=floor(ih*(1-${ct}-${cb})/2)*2:x=trunc(iw*${cl}):y=trunc(ih*${ct})`,
      );
    }
    // 2) Colour adjust (eq): brightness, contrast, saturation.
    if (
      Math.abs(effects.brightness) > 1e-4 ||
      Math.abs(effects.contrast - 1) > 1e-4 ||
      Math.abs(effects.saturation - 1) > 1e-4
    ) {
      parts.push(
        `eq=brightness=${num(effects.brightness, 4)}:contrast=${num(effects.contrast, 4)}:saturation=${num(effects.saturation, 4)}`,
      );
    }
    // 3) Scale to the target clip box.
    parts.push(
      `scale=${geometry.outW}:${geometry.outH}:flags=bicubic`,
      'setsar=1',
      `fps=${num(fps)}`,
      'format=rgba',
    );

    // 4) Rounded corners + coloured border on the clip box.
    const radius = Math.min(clamp(effects.cornerRadius, 0, 200) * factor, geometry.outW / 2, geometry.outH / 2);
    const bw = Math.min(clamp(effects.borderWidth, 0, 20) * factor, geometry.outW / 2, geometry.outH / 2);
    const needsCorners = radius > 0.01 || bw > 0.01;
    // 5) Rotation (free angle): the clip box is padded into its bounding box
    //    with transparent pixels and rotated with c=none. Transparent fill lets
    //    V2 overlays show the lower track and V1 clips show the black canvas.
    const rotated = geometry.rotated;
    // Freeze tail for incoming crossfade + fades (same chain as before effects).
    const alpha = role === 'overlay';
    const fi = clipFadeIn(clip);
    const fo = clipFadeOut(clip);
    const tail: string[] = [];
    if (inc > 0) tail.push(`tpad=stop_mode=clone:stop_duration=${num(inc)}`);
    if (alpha && inc > 0) tail.push(`fade=t=in:st=0:d=${num(inc)}:alpha=1`);
    if (fi > 0) {
      tail.push(`fade=t=in:st=${num(inc)}:d=${num(fi)}${alpha ? ':alpha=1' : ':color=black'}`);
    }
    if (fo > 0) {
      tail.push(
        `fade=t=out:st=${num(inc + clip.duration - fo)}:d=${num(fo)}${alpha ? ':alpha=1' : ':color=black'}`,
      );
    }

    if (!needsCorners && !rotated) {
      // Common path: return the inline chain prefix (unchanged shape, callers
      // append opacity/positioning on the same filter line).
      if (tail.length) parts.push(...tail);
      return { inline: `${src},${parts.join(',')}`, geometry };
    }

    let cur = nextFxLabel('fxv');
    filterLines.push(`${src},${parts.join(',')}[${cur}]`);
    if (needsCorners) {
      cur = cornerStage(cur, geometry.outW, geometry.outH, radius, bw, effects.borderColor, streamDur);
    }
    if (rotated) {
      const angle = (effects.rotation * Math.PI) / 180;
      const rotLabel = nextFxLabel('fxr');
      filterLines.push(
        `[${cur}]pad=${geometry.boxW}:${geometry.boxH}:${geometry.padX}:${geometry.padY}:color=black@0,` +
          `format=rgba,rotate=a=${num(angle, 6)}:ow=iw:oh=ih:c=none[${rotLabel}]`,
      );
      cur = rotLabel;
    }
    if (tail.length) {
      const outLabel = nextFxLabel('fxo');
      filterLines.push(`[${cur}]${tail.join(',')}[${outLabel}]`);
      cur = outLabel;
    }
    return { label: cur, geometry };
  };


  let currentVideo = 'base';
  let videoLabelIndex = 0;

  const mainTrackId = videoTracks.length ? videoTracks[0].id : null;
  const trackClips = new Map<string, Clip[]>();
  for (const track of videoTracks) {
    trackClips.set(track.id, slideClips(project, track.id));
  }
  const mainRuns = mainTrackId ? transitionRuns(project, trackClips.get(mainTrackId) ?? []) : [];
  const mainRunIds = new Set<string>();
  for (const run of mainRuns) for (const c of run.clips) mainRunIds.add(c.id);

  // Main track (V1): transition runs become xfade chains on full-canvas layers.
  for (const run of mainRuns) {
    const layerLabels: string[] = [];
    for (const clip of run.clips) {
      const input = inputMap.get(clip.id)!;
      const inc = incomingTransitionDuration(project, clip);
      const streamDur = clip.duration + inc;
      const built = videoBaseChain(input, clip, input.media, inc, 'main');
      const clipLabel = nextFxLabel('fxc');
      if (built.inline !== undefined) {
        filterLines.push(`${built.inline}[${clipLabel}]`);
      } else {
        filterLines.push(`[${built.label}]null[${clipLabel}]`);
      }
      const bgLabel = nextFxLabel('fxbg');
      filterLines.push(
        `color=c=black@0:s=${width}x${height}:r=${num(fps)}:d=${num(streamDur)},format=rgba[${bgLabel}]`,
      );
      const geometry = built.geometry;
      const layLabel = nextFxLabel('fxly');
      filterLines.push(
        `[${bgLabel}][${clipLabel}]overlay=x=${geometry.overlayX}:y=${geometry.overlayY}:shortest=1:format=auto[${layLabel}]`,
      );
      layerLabels.push(layLabel);
    }
    let chain = layerLabels[0];
    for (let k = 1; k < run.clips.length; k++) {
      const clip = run.clips[k];
      const inc = incomingTransitionDuration(project, clip);
      const chainLabel = nextFxLabel('fxch');
      if (inc > 0) {
        const offset = clip.start - inc - run.start;
        filterLines.push(
          `[${chain}][${layerLabels[k]}]xfade=transition=fade:duration=${num(inc)}:offset=${num(offset)}[${chainLabel}]`,
        );
      } else {
        filterLines.push(
          `[${chain}][${layerLabels[k]}]concat=n=2:v=1:a=0[${chainLabel}]`,
        );
      }
      chain = chainLabel;
    }
    const shifted = nextFxLabel('fxp');
    filterLines.push(`[${chain}]setpts=PTS+${num(run.start)}/TB[${shifted}]`);
    const nextLabel = `vov${videoLabelIndex}`;
    videoLabelIndex += 1;
    const enable = `between(t,${num(run.start)},${num(run.end)})`;
    filterLines.push(
      `[${currentVideo}][${shifted}]overlay=x=0:y=0:eof_action=pass:enable='${enable}'[${nextLabel}]`,
    );
    currentVideo = nextLabel;
  }

  for (const track of videoTracks) {
    const role: 'main' | 'overlay' = track.id === mainTrackId ? 'main' : 'overlay';
    for (const clip of trackClips.get(track.id) ?? []) {
      if (mainRunIds.has(clip.id)) continue;
      const input = inputMap.get(clip.id)!;
      const inc = incomingTransitionDuration(project, clip);
      const built = videoBaseChain(input, clip, input.media, inc, role);
      const geometry = built.geometry;
      const opacity = clamp(clip.opacity, 0, 1);
      const localLabel = `vc${videoLabelIndex}`;
      videoLabelIndex += 1;
      const clipDur = Math.max(0.001, clip.duration);
      const streamStart = clip.start - inc;
      const chainPrefix = built.inline !== undefined ? `${built.inline},` : `[${built.label}]`;
      filterLines.push(
        `${chainPrefix}colorchannelmixer=aa=${num(opacity)},` +
          `setpts=PTS+${num(streamStart)}/TB[${localLabel}]`,
      );

      const nextLabel = `vov${videoLabelIndex}`;
      const enable = `between(t,${num(streamStart)},${num(clip.start + clipDur)})`;
      filterLines.push(
        `[${currentVideo}][${localLabel}]overlay=x=${geometry.overlayX}:y=${geometry.overlayY}:eof_action=pass:enable='${enable}'[${nextLabel}]`,
      );
      currentVideo = nextLabel;
    }
  }
  if (assContent) {
    filterLines.push(`[${currentVideo}]ass=filename='${ASS_FILENAME_PLACEHOLDER}'[vpre]`);
  } else {
    filterLines.push(`[${currentVideo}]null[vpre]`);
  }

  if (opts.encoder === 'h264_vaapi') {
    filterLines.push(`[vpre]format=nv12,hwupload[vout]`);
  } else {
    filterLines.push(`[vpre]format=yuv420p[vout]`);
  }

  // ----- audio graph -----
  const audioLabels: string[] = [];
  let audioIndex = 0;
  const pushAudioLabel = () => {
    const label = `a${audioIndex}`;
    audioIndex += 1;
    audioLabels.push(`[${label}]`);
    return label;
  };

  // Main-track (V1) transition runs: acrossfade chain matching the video xfade.
  if (mainTrackId) {
    const mainTrack = trackById.get(mainTrackId);
    if (mainTrack && !mainTrack.muted) {
      for (const run of mainRuns) {
        const streamLabels: string[] = [];
        for (const clip of run.clips) {
          const input = inputMap.get(clip.id)!;
          const inc = incomingTransitionDuration(project, clip);
          const dur = Math.max(0.001, clip.duration);
          const volume = clamp(clip.volume, 0, 1);
          const label = nextFxLabel('fxa');
          const canSound = input.media.kind === 'video' && input.media.hasAudio && volume > 0;
          if (canSound) {
            const parts: string[] = [`${audioStreamSpec(input.index, clip)}asetpts=PTS-STARTPTS`];
            parts.push(...atempoChain(clipSpeed(clip)));
            parts.push(`atrim=duration=${num(dur)}`);
            const fi = clipFadeIn(clip);
            const fo = clipFadeOut(clip);
            if (fi > 0) parts.push(`afade=t=in:st=${num(inc)}:d=${num(fi)}`);
            if (fo > 0) parts.push(`afade=t=out:st=${num(inc + dur - fo)}:d=${num(fo)}`);
            parts.push(`volume=${num(volume)}`, 'aresample=48000', 'aformat=channel_layouts=stereo');
            if (inc > 0) parts.push(`apad=pad_dur=${num(inc)}`);
            filterLines.push(`${parts.join(',')}[${label}]`);
          } else {
            filterLines.push(
              `anullsrc=r=48000:cl=stereo,atrim=duration=${num(dur + inc)},asetpts=PTS-STARTPTS[${label}]`,
            );
          }
          streamLabels.push(label);
        }
        let chain = streamLabels[0];
        for (let k = 1; k < run.clips.length; k++) {
          const clip = run.clips[k];
          const inc = incomingTransitionDuration(project, clip);
          const chainLabel = nextFxLabel('fxac');
          if (inc > 0) {
            filterLines.push(
              `[${chain}][${streamLabels[k]}]acrossfade=d=${num(inc)}:c1=tri:c2=tri[${chainLabel}]`,
            );
          } else {
            filterLines.push(`[${chain}][${streamLabels[k]}]concat=n=2:v=0:a=1[${chainLabel}]`);
          }
          chain = chainLabel;
        }
        const outLabel = pushAudioLabel();
        const delayMs = Math.max(0, Math.round(run.start * 1000));
        filterLines.push(`[${chain}]adelay=${delayMs}:all=1[${outLabel}]`);
      }
    }
  }

  // Video clips with audio (V1/V2), then A1 audio clips.
  const audioSources: ClipInput[] = [];
  for (const clip of videoClips) {
    if (mainRunIds.has(clip.id)) continue;
    const input = inputMap.get(clip.id)!;
    if (input.track.muted) continue;
    if (input.media.kind !== 'video' || !input.media.hasAudio) continue;
    if (clip.volume <= 0) continue;
    audioSources.push(input);
  }
  for (const clip of audioClips) {
    const input = inputMap.get(clip.id)!;
    if (input.track.muted) continue;
    if (input.media.kind === 'image' || !input.media.hasAudio) continue;
    if (clip.volume <= 0) continue;
    audioSources.push(input);
  }

  for (const input of audioSources) {
    const { clip, index } = input;
    const clipDur = Math.max(0.001, clip.duration);
    const volume = clamp(clip.volume, 0, 1);
    const track = input.track;
    const isOverlayTrack = track.kind === 'video' && track.id !== mainTrackId;
    const inc = isOverlayTrack ? incomingTransitionDuration(project, clip) : 0;
    const out = isOverlayTrack ? transitionDuration(project, clip) : 0;
    const parts: string[] = [`${audioStreamSpec(index, clip)}asetpts=PTS-STARTPTS`];
    parts.push(...atempoChain(clipSpeed(clip)));
    parts.push(`atrim=duration=${num(clipDur)}`);
    if (inc > 0) {
      parts.push(`apad=pad_dur=${num(inc)}`);
      parts.push(`afade=t=in:st=0:d=${num(inc)}`);
    }
    const fi = clipFadeIn(clip);
    const fo = clipFadeOut(clip);
    if (fi > 0) parts.push(`afade=t=in:st=${num(inc)}:d=${num(fi)}`);
    if (fo > 0) parts.push(`afade=t=out:st=${num(inc + clipDur - fo)}:d=${num(fo)}`);
    if (out > 0) parts.push(`afade=t=out:st=${num(inc + clipDur - out)}:d=${num(out)}`);
    parts.push(`volume=${num(volume)}`, 'aresample=48000', 'aformat=channel_layouts=stereo');
    const delayMs = Math.max(0, Math.round((clip.start - inc) * 1000));
    parts.push(`adelay=${delayMs}:all=1`);
    const label = pushAudioLabel();
    filterLines.push(`${parts.join(',')}[${label}]`);
  }

  if (audioLabels.length === 0) {
    filterLines.push(
      `anullsrc=r=48000:cl=stereo,atrim=duration=${num(duration)},asetpts=PTS-STARTPTS[aout]`,
    );
  } else if (audioLabels.length === 1) {
    filterLines.push(
      `${audioLabels[0]}alimiter=limit=0.95,apad,atrim=duration=${num(duration)},asetpts=PTS-STARTPTS[aout]`,
    );
  } else {
    filterLines.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,` +
        `alimiter=limit=0.95,apad,atrim=duration=${num(duration)},asetpts=PTS-STARTPTS[aout]`,
    );
  }

  const filterComplex = filterLines.join(';');

  const encoderArgs: string[] = [];
  if (opts.encoder === 'h264_vaapi') {
    encoderArgs.push('-vaapi_device', '/dev/dri/renderD128', '-c:v', 'h264_vaapi');
  } else {
    encoderArgs.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p');
  }
  encoderArgs.push('-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2');
  encoderArgs.push('-r', num(fps), '-t', num(duration), '-movflags', '+faststart');

  const args: string[] = [
    '-y',
    ...inputArgs,
    '-filter_complex',
    filterComplex,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    ...encoderArgs,
  ];

  return {
    width,
    height,
    fps,
    duration,
    inputArgs,
    filterComplex,
    encoderArgs,
    args,
    assContent,
  };
}

export function buildFfmpegArgs(
  project: Project,
  opts: BuildExportOptions,
  outputPath: string,
  assPath?: string,
): string[] {
  const graph = buildExportGraph(project, opts);
  if (graph.assContent) {
    if (!assPath) throw new Error('Dự án có clip chữ nhưng thiếu đường dẫn tệp phụ đề tạm');
    return [...applyAssPath(graph, assPath), outputPath];
  }
  return [...graph.args, outputPath];
}
