// Pure FFmpeg filter-graph builder for timeline export.
// No Electron or filesystem side effects: everything here can be unit tested
// and reused by headless export scripts.

import { isTextClip } from '../src/lib/project';
import type { CanvasSettings, Clip, MediaAsset, Project, Track } from '../src/lib/project';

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

    if (bgOpacity > 0.01) {
      const padding = Math.max(1, Math.round((clip.outlineWidth ?? 0) + (clip.fontSize ?? 48) * 0.2) * fx);
      const bgColor = assColorBgr(clip.backgroundColor, [0, 0, 0]);
      const bgAlpha = assAlpha(opacity * bgOpacity);
      events.push(
        `Dialogue: 0,${timeRange},Box,,0,0,0,,{\\an${align}\\pos(${ax},${ay})\\bord${padding}\\shad0\\3c&H${bgColor}&\\3a&H${bgAlpha}&\\1a&HFF&}${escaped}`,
      );
    }
    events.push(
      `Dialogue: 1,${timeRange},Default,,0,0,0,,{\\an${align}\\pos(${ax},${ay})\\fn${fontFamily}\\fs${fontSize}\\b${clip.bold ? 1 : 0}\\c&H${textColor}&\\1a&H${textAlpha}&\\3c&H${outlineColor}&\\3a&H${textAlpha}&\\bord${num(outlineWidth)}\\shad0}${escaped}`,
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

function buildClipInputArgs(clip: Clip, media: MediaAsset, fps: number): string[] {
  const start = Math.max(0, clip.sourceIn);
  const duration = Math.max(0.001, clip.duration);
  if (media.kind === 'image') {
    return ['-loop', '1', '-framerate', String(fps), '-t', num(duration), '-i', media.path];
  }
  return ['-ss', num(start), '-t', num(duration), '-i', media.path];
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
  const canvasAspect = project.canvas.width / project.canvas.height;
  filterLines.push(`color=c=black:s=${width}x${height}:r=${num(fps)}:d=${num(duration)},format=yuv420p[base]`);

  let currentVideo = 'base';
  let videoLabelIndex = 0;
  for (const clip of videoClips) {
    const input = inputMap.get(clip.id)!;
    const { media } = input;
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
    const outW = roundEven(fitW * clip.scale * factor);
    const outH = roundEven(fitH * clip.scale * factor);
    const cx = width / 2 + clip.x * factor;
    const cy = height / 2 + clip.y * factor;
    const overlayX = Math.round(cx - outW / 2);
    const overlayY = Math.round(cy - outH / 2);
    const opacity = clamp(clip.opacity, 0, 1);
    const localLabel = `vc${videoLabelIndex}`;
    videoLabelIndex += 1;
    const clipDur = Math.max(0.001, clip.duration);

    filterLines.push(
      `[${input.index}:v]setpts=PTS-STARTPTS,trim=duration=${num(clipDur)},` +
        `setpts=PTS-STARTPTS,scale=${outW}:${outH}:flags=bicubic,setsar=1,fps=${num(fps)},` +
        `format=rgba,colorchannelmixer=aa=${num(opacity)},` +
        `setpts=PTS+${num(clip.start)}/TB[${localLabel}]`,
    );

    const nextLabel = `vov${videoLabelIndex}`;
    const enable = `between(t,${num(clip.start)},${num(clip.start + clipDur)})`;
    filterLines.push(
      `[${currentVideo}][${localLabel}]overlay=x=${overlayX}:y=${overlayY}:eof_action=pass:enable='${enable}'[${nextLabel}]`,
    );
    currentVideo = nextLabel;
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
  // Video clips with audio (V1/V2), then A1 audio clips.
  const audioSources: ClipInput[] = [];
  for (const clip of videoClips) {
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

  let audioIndex = 0;
  for (const input of audioSources) {
    const { clip, index } = input;
    const clipDur = Math.max(0.001, clip.duration);
    const volume = clamp(clip.volume, 0, 1);
    const delayMs = Math.max(0, Math.round(clip.start * 1000));
    const label = `a${audioIndex}`;
    audioIndex += 1;
    audioLabels.push(`[${label}]`);
    filterLines.push(
      `[${index}:a]asetpts=PTS-STARTPTS,atrim=duration=${num(clipDur)},volume=${num(volume)},` +
        `aresample=48000,aformat=channel_layouts=stereo,adelay=${delayMs}:all=1[${label}]`,
    );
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
