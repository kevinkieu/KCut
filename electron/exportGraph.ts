// Pure FFmpeg filter-graph builder for timeline export.
// No Electron or filesystem side effects: everything here can be unit tested
// and reused by headless export scripts.

import type { CanvasSettings, Clip, MediaAsset, Project, Track } from '../src/lib/project';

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
    const media = mediaById.get(clip.mediaId);
    if (!media) {
      missingAssets.add(clip.mediaId);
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
    const media = mediaById.get(clip.mediaId);
    const track = trackById.get(clip.trackId);
    if (!media || !track) throw new Error('Clip tham chiếu media hoặc track không tồn tại');
    inputArgs.push(...buildClipInputArgs(clip, media, fps));
    inputMap.set(clip.id, { clip, media, track, index: inputIndex, video: true });
    inputIndex += 1;
  }
  // Register audio-track inputs.
  for (const clip of audioClips) {
    const media = mediaById.get(clip.mediaId);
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
  filterLines.push(`[${currentVideo}]null[vpre]`);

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
  };
}

export function buildFfmpegArgs(
  project: Project,
  opts: BuildExportOptions,
  outputPath: string,
): string[] {
  const graph = buildExportGraph(project, opts);
  return [...graph.args, outputPath];
}
