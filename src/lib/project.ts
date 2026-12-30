// KCut project model — schema v2 and pure timeline operations.
// All mutating functions are pure: they never modify the input project and
// return a new Project (plus an OpResult wrapper for operations that can fail).
// Schema v2 adds the text track kind (T1) and text clips; v1 files migrate.

export const PROJECT_SCHEMA_VERSION = 2 as const;
export const MIN_CLIP_DURATION = 0.1;
export const DEFAULT_IMAGE_DURATION = 5;
export const DEFAULT_TEXT_DURATION = 3;
export const FONT_FAMILIES = ['DejaVu Sans', 'Liberation Sans', 'DejaVu Sans Mono', 'sans-serif'] as const;
export const DEFAULT_FONT_FAMILY = 'DejaVu Sans';
export const DEFAULT_FONT_SIZE = 48;
export const DEFAULT_TEXT_COLOR = '#ffffff';
export const DEFAULT_OUTLINE_COLOR = '#000000';
export const DEFAULT_BACKGROUND_COLOR = '#000000';
// Slice 2B: speed / fade / transition defaults and limits.
export const DEFAULT_SPEED = 1;
export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;
export const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const DEFAULT_FADE = 0;
export const DEFAULT_TRANSITION = 0;
// Clip effects (crop / rotation / colour / rounded PiP): defaults = no effect.
export const MAX_CROP_FRACTION = 0.45;
export const MIN_ROTATION = -180;
export const MAX_ROTATION = 180;
export const MIN_BRIGHTNESS = -0.5;
export const MAX_BRIGHTNESS = 0.5;
export const MIN_CONTRAST = 0.5;
export const MAX_CONTRAST = 1.5;
export const MIN_SATURATION = 0;
export const MAX_SATURATION = 2;
export const MAX_CORNER_RADIUS = 200;
export const MAX_BORDER_WIDTH = 20;
export const DEFAULT_BORDER_COLOR = '#ffffff';

export interface ClipEffects {
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
  rotation: number;
  brightness: number;
  contrast: number;
  saturation: number;
  cornerRadius: number;
  borderWidth: number;
  borderColor: string;
}

export const DEFAULT_CLIP_EFFECTS: ClipEffects = {
  cropLeft: 0,
  cropRight: 0,
  cropTop: 0,
  cropBottom: 0,
  rotation: 0,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  cornerRadius: 0,
  borderWidth: 0,
  borderColor: DEFAULT_BORDER_COLOR,
};

const EPS = 1e-6;

export type MediaKind = 'video' | 'image' | 'audio';
export type TrackKind = 'video' | 'audio' | 'text';
export type TextAlign = 'left' | 'center' | 'right';
export const TEXT_ALIGNS: TextAlign[] = ['left', 'center', 'right'];

export interface CanvasSettings {
  width: number;
  height: number;
  fps: number;
}

export interface MediaAsset {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbnailPath?: string;
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  locked: boolean;
  muted: boolean;
}

export interface Clip {
  id: string;
  /** 'text' for text clips; 'media' (or undefined in v1 files) for media clips. */
  kind?: 'media' | 'text';
  /** Required for media clips, absent for text clips. */
  mediaId?: string;
  trackId: string;
  start: number;
  duration: number;
  sourceIn: number;
  sourceOut: number;
  volume: number;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  // Text clip fields (only meaningful when kind === 'text').
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  outlineColor?: string;
  outlineWidth?: number;
  backgroundColor?: string;
  backgroundOpacity?: number;
  bold?: boolean;
  align?: TextAlign;
  // Slice 2B effects (optional; defaults keep old projects loadable):
  // clip.duration is the TIMELINE duration; source span = duration * speed.
  /** Fade-in length in timeline seconds (0..duration/2). */
  fadeIn?: number;
  /** Fade-out length in timeline seconds (0..duration/2). */
  fadeOut?: number;
  /** Playback speed (0.25..4, default 1). Source span stays fixed on speed change. */
  speed?: number;
  /** Crossfade length into the next adjacent clip on the same video track (seconds). */
  transitionToNext?: number;
  /** Audio stream index (0-based among audio streams; default 0 = first audio stream). */
  audioStream?: number;
  // Clip effects (optional; defaults = no effect):
  /** Crop fractions 0..0.45 per side (cut away from the source frame). */
  cropLeft?: number;
  cropRight?: number;
  cropTop?: number;
  cropBottom?: number;
  /** Rotation in degrees, -180..180 (free angle). */
  rotation?: number;
  /** Colour adjust: brightness -0.5..0.5 (0), contrast 0.5..1.5 (1), saturation 0..2 (1). */
  brightness?: number;
  contrast?: number;
  saturation?: number;
  /** Rounded corners radius in px at canvas scale, 0..200 (0 = square). */
  cornerRadius?: number;
  /** Border width in px at canvas scale, 0..20 (0 = none). */
  borderWidth?: number;
  /** Border colour hex (default #ffffff). */
  borderColor?: string;
}

export type ClipPatch = Partial<
  Pick<
    Clip,
    | 'volume'
    | 'opacity'
    | 'scale'
    | 'x'
    | 'y'
    | 'text'
    | 'fontFamily'
    | 'fontSize'
    | 'color'
    | 'outlineColor'
    | 'outlineWidth'
    | 'backgroundColor'
    | 'backgroundOpacity'
    | 'bold'
    | 'align'
    | 'fadeIn'
    | 'fadeOut'
    | 'speed'
    | 'transitionToNext'
    | 'audioStream'
    | keyof ClipEffects
  >
>;

export interface Project {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  canvas: CanvasSettings;
  media: MediaAsset[];
  tracks: Track[];
  clips: Clip[];
}

export interface OpResult {
  project: Project;
  ok: boolean;
  error?: string;
  /** Id of the new / affected clip when relevant. */
  clipId?: string;
}

let idCounter = 0;

export function newId(prefix: string): string {
  idCounter += 1;
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  const rand =
    cryptoObj && typeof cryptoObj.randomUUID === 'function'
      ? cryptoObj.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}${idCounter.toString(36)}`;
}

function touch(project: Project): Project {
  return { ...project, updatedAt: new Date().toISOString() };
}

function ok(project: Project, clipId?: string): OpResult {
  return clipId !== undefined ? { project, ok: true, clipId } : { project, ok: true };
}

function fail(project: Project, error: string): OpResult {
  return { project, ok: false, error };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Clamps a speed value to the supported range (default 1 for invalid input). */
export function clampSpeed(value: unknown): number {
  if (!isFiniteNumber(value)) return DEFAULT_SPEED;
  return clamp(value, MIN_SPEED, MAX_SPEED);
}

/** Clamps a fade length to 0..clipDuration/2 (sum of both fades <= duration). */
export function clampFade(value: unknown, duration: number): number {
  if (!isFiniteNumber(value) || !(duration > 0)) return 0;
  return clamp(value, 0, duration / 2);
}

export function clipSpeed(clip: Pick<Clip, 'speed'>): number {
  return clampSpeed(clip.speed);
}

/** Effective fade-in in seconds (default 0, clamped). */
export function clipFadeIn(clip: Pick<Clip, 'fadeIn' | 'duration'>): number {
  return clampFade(clip.fadeIn, clip.duration);
}

/** Effective fade-out in seconds (default 0, clamped). */
export function clipFadeOut(clip: Pick<Clip, 'fadeOut' | 'duration'>): number {
  return clampFade(clip.fadeOut, clip.duration);
}

/** Clamps a numeric effect value to [min,max], falling back to `fallback` for invalid input. */
function clampEffect(value: unknown, min: number, max: number, fallback: number): number {
  if (!isFiniteNumber(value)) return fallback;
  return clamp(value, min, max);
}

/** Normalises a border colour to lowercase `#rrggbb` (expands `#rgb`), default white. */
export function normalizeHexColor(value: unknown, fallback = DEFAULT_BORDER_COLOR): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  const long = /^#?([0-9a-fA-F]{6})$/.exec(v);
  if (long) return `#${long[1].toLowerCase()}`;
  const short = /^#?([0-9a-fA-F]{3})$/.exec(v);
  if (short) {
    const s = short[1].toLowerCase();
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`;
  }
  return fallback;
}

/** Clamps effect fields on a partial clip (returns a complete ClipEffects). */
export function clampClipEffects(clip: Partial<ClipEffects>): ClipEffects {
  return {
    cropLeft: clampEffect(clip.cropLeft, 0, MAX_CROP_FRACTION, DEFAULT_CLIP_EFFECTS.cropLeft),
    cropRight: clampEffect(clip.cropRight, 0, MAX_CROP_FRACTION, DEFAULT_CLIP_EFFECTS.cropRight),
    cropTop: clampEffect(clip.cropTop, 0, MAX_CROP_FRACTION, DEFAULT_CLIP_EFFECTS.cropTop),
    cropBottom: clampEffect(clip.cropBottom, 0, MAX_CROP_FRACTION, DEFAULT_CLIP_EFFECTS.cropBottom),
    rotation: clampEffect(clip.rotation, MIN_ROTATION, MAX_ROTATION, DEFAULT_CLIP_EFFECTS.rotation),
    brightness: clampEffect(clip.brightness, MIN_BRIGHTNESS, MAX_BRIGHTNESS, DEFAULT_CLIP_EFFECTS.brightness),
    contrast: clampEffect(clip.contrast, MIN_CONTRAST, MAX_CONTRAST, DEFAULT_CLIP_EFFECTS.contrast),
    saturation: clampEffect(clip.saturation, MIN_SATURATION, MAX_SATURATION, DEFAULT_CLIP_EFFECTS.saturation),
    cornerRadius: clampEffect(
      clip.cornerRadius,
      0,
      MAX_CORNER_RADIUS,
      DEFAULT_CLIP_EFFECTS.cornerRadius,
    ),
    borderWidth: clampEffect(clip.borderWidth, 0, MAX_BORDER_WIDTH, DEFAULT_CLIP_EFFECTS.borderWidth),
    borderColor: normalizeHexColor(clip.borderColor, DEFAULT_CLIP_EFFECTS.borderColor),
  };
}

/** Effective (clamped) effect values for a clip, with defaults for absent fields. */
export function clipEffects(clip: Partial<ClipEffects>): ClipEffects {
  return clampClipEffects(clip);
}

/** True when any visual effect differs from its default. */
export function hasClipEffects(clip: Partial<ClipEffects>): boolean {
  const e = clipEffects(clip);
  return (
    e.cropLeft > EPS ||
    e.cropRight > EPS ||
    e.cropTop > EPS ||
    e.cropBottom > EPS ||
    Math.abs(e.rotation) > EPS ||
    Math.abs(e.brightness) > EPS ||
    Math.abs(e.contrast - 1) > EPS ||
    Math.abs(e.saturation - 1) > EPS ||
    e.cornerRadius > EPS ||
    e.borderWidth > EPS
  );
}

/** Fills defaults and clamps fades/transition/speed/effects on a clip. */
export function normalizeClipEffects(clip: Clip): Clip {
  const isText = isTextClip(clip);
  const effects = isText ? DEFAULT_CLIP_EFFECTS : clampClipEffects(clip);
  return {
    ...clip,
    speed: isText ? DEFAULT_SPEED : clipSpeed(clip),
    fadeIn: clampFade(clip.fadeIn, clip.duration),
    fadeOut: clampFade(clip.fadeOut, clip.duration),
    transitionToNext: isText ? 0 : clampFade(clip.transitionToNext, clip.duration),
    ...effects,
  };
}

/** Source span in media seconds for a clip (duration is timeline seconds). */
export function clipSourceSpan(clip: Pick<Clip, 'duration' | 'speed'>): number {
  return clip.duration * clipSpeed(clip);
}

/**
 * Multiplicative fade envelope (0..1) at timeline time t.
 * Fade-in runs from clip.start; fade-out ends at clip.end. Times before the
 * clip start return 1 so incoming crossfade windows are not darkened twice.
 */
export function clipFadeFactor(
  clip: Pick<Clip, 'start' | 'duration' | 'fadeIn' | 'fadeOut'>,
  t: number,
): number {
  const fi = clipFadeIn(clip);
  const fo = clipFadeOut(clip);
  let factor = 1;
  if (t >= clip.start) {
    if (fi > 0 && t < clip.start + fi) factor *= clamp((t - clip.start) / fi, 0, 1);
    if (fo > 0 && t > clip.start + clip.duration - fo) {
      factor *= clamp((clip.start + clip.duration - t) / fo, 0, 1);
    }
  }
  return factor;
}

/**
 * Next clip on the same track when it starts exactly at clip.start + clip.duration.
 * Crossfade transitions apply only between two media clips on the same video track.
 */
export function adjacentNextClip(project: Project, clip: Clip): Clip | null {
  if (isTextClip(clip)) return null;
  const track = getTrack(project, clip.trackId);
  if (!track || track.kind !== 'video') return null;
  const sorted = clipsOnTrack(project, clip.trackId);
  const idx = sorted.findIndex((c) => c.id === clip.id);
  if (idx < 0 || idx >= sorted.length - 1) return null;
  const next = sorted[idx + 1];
  if (isTextClip(next)) return null;
  if (Math.abs(next.start - clipEnd(clip)) > 1e-4) return null;
  return next;
}

/**
 * Effective crossfade length for a clip: 0 unless transitionToNext > 0 and the
 * next clip is adjacent on the same video track. Clamped to min(A,B)/2.
 */
export function transitionDuration(project: Project, clip: Clip): number {
  const requested = clip.transitionToNext ?? 0;
  if (!(requested > 0) || isTextClip(clip)) return 0;
  const next = adjacentNextClip(project, clip);
  if (!next) return 0;
  return Math.min(requested, clip.duration / 2, next.duration / 2);
}

export function hasActiveTransition(project: Project, clip: Clip): boolean {
  return transitionDuration(project, clip) > 0;
}

/** Incoming crossfade length from the previous adjacent clip on the same track. */
export function incomingTransitionDuration(project: Project, clip: Clip): number {
  if (isTextClip(clip)) return 0;
  const prev = clipsOnTrack(project, clip.trackId).find(
    (c) => c.id !== clip.id && Math.abs(clipEnd(c) - clip.start) <= 1e-4,
  );
  if (!prev) return 0;
  return transitionDuration(project, prev);
}

// ---------------------------------------------------------------------------
// Lookups / helpers
// ---------------------------------------------------------------------------

export function getMedia(project: Project, mediaId: string): MediaAsset | undefined {
  return project.media.find((m) => m.id === mediaId);
}

export function getTrack(project: Project, trackId: string): Track | undefined {
  return project.tracks.find((t) => t.id === trackId);
}

export function getClip(project: Project, clipId: string): Clip | undefined {
  return project.clips.find((c) => c.id === clipId);
}

export function clipsOnTrack(project: Project, trackId: string): Clip[] {
  return project.clips
    .filter((c) => c.trackId === trackId)
    .slice()
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

export function clipEnd(clip: Pick<Clip, 'start' | 'duration'>): number {
  return clip.start + clip.duration;
}

/** Clip on a specific track covering `time` (start inclusive, end exclusive). */
export function clipAtTime(project: Project, trackId: string, time: number): Clip | null {
  const found = clipsOnTrack(project, trackId).find(
    (c) => time >= c.start - EPS && time < clipEnd(c) - EPS,
  );
  return found ?? null;
}

/** All clips crossing `time`, top-to-bottom by track order. */
export function clipsAtTime(project: Project, time: number): Clip[] {
  const out: Clip[] = [];
  for (const track of project.tracks) {
    const clip = clipAtTime(project, track.id, time);
    if (clip) out.push(clip);
  }
  return out;
}

export function clipsForMedia(project: Project, mediaId: string): Clip[] {
  return project.clips.filter((c) => c.mediaId === mediaId);
}

export function isTextClip(clip: Pick<Clip, 'kind'>): boolean {
  return clip.kind === 'text';
}

export function projectDuration(project: Project): number {
  let end = 0;
  for (const clip of project.clips) {
    end = Math.max(end, clipEnd(clip));
  }
  return end;
}

export function trackAcceptsMedia(
  track: Track,
  media: Pick<MediaAsset, 'kind' | 'hasAudio'>,
  clip?: Partial<Pick<Clip, 'audioStream'>>,
): boolean {
  if (track.kind === 'text') return false;
  if (track.kind === 'audio') {
    if (media.kind === 'audio') return true;
    // Audio-track clip pulled from a video asset: requires audio and an explicit stream >= 1.
    return media.kind === 'video' && Boolean(media.hasAudio) && (clip?.audioStream ?? 0) > 0;
  }
  return media.kind === 'video' || media.kind === 'image';
}

export function compatibleTracks(project: Project, mediaId: string): Track[] {
  const media = getMedia(project, mediaId);
  if (!media) return [];
  return project.tracks.filter((t) => trackAcceptsMedia(t, media));
}

export function hasOverlap(
  project: Project,
  trackId: string,
  start: number,
  duration: number,
  ignoreClipId?: string,
): boolean {
  const end = start + duration;
  return project.clips.some((c) => {
    if (c.trackId !== trackId) return false;
    if (ignoreClipId && c.id === ignoreClipId) return false;
    return start < clipEnd(c) - EPS && end > c.start + EPS;
  });
}

/** First free start >= desiredStart on a track that fits `duration`. */
export function findFreeStart(
  project: Project,
  trackId: string,
  desiredStart: number,
  duration: number,
): number {
  let start = Math.max(0, desiredStart);
  const sorted = clipsOnTrack(project, trackId);
  let guard = 0;
  while (guard < sorted.length + 2) {
    guard += 1;
    const conflict = sorted.find(
      (c) => start < clipEnd(c) - EPS && start + duration > c.start + EPS,
    );
    if (!conflict) return start;
    start = clipEnd(conflict);
  }
  return start;
}

// ---------------------------------------------------------------------------
// Webcam PiP placement (synchronized webcam overlay)
// ---------------------------------------------------------------------------

export type PipCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export const PIP_CORNERS: PipCorner[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
/** Distance from the canvas edge to the PiP box, in canvas pixels. */
export const PIP_MARGIN = 32;

export interface PipPlacement {
  /** Scaled PiP box size on the canvas (even pixels). */
  width: number;
  height: number;
  /** Center offset from the canvas center (matches Clip.x / Clip.y). */
  x: number;
  y: number;
}

function evenRound(v: number): number {
  return Math.max(2, Math.round(v / 2) * 2);
}

/**
 * Pure PiP placement math: fits the source aspect into a box of
 * (canvas * scale), then anchors it in the chosen corner with `margin`.
 * Returns the clip center offsets (x/y) used by Clip and the export graph.
 */
export function pipPlacement(
  canvas: { width: number; height: number },
  opts: {
    corner: PipCorner;
    scale: number;
    margin?: number;
    sourceWidth?: number;
    sourceHeight?: number;
  },
): PipPlacement {
  const margin = Math.max(0, opts.margin ?? PIP_MARGIN);
  const scale = clamp(opts.scale, 0.05, 1);
  const sw = opts.sourceWidth && opts.sourceWidth > 0 ? opts.sourceWidth : 16;
  const sh = opts.sourceHeight && opts.sourceHeight > 0 ? opts.sourceHeight : 9;
  const boxW = canvas.width * scale;
  const boxH = canvas.height * scale;
  const fit = Math.min(boxW / sw, boxH / sh);
  const width = evenRound(sw * fit);
  const height = evenRound(sh * fit);
  const left = opts.corner.endsWith('left') ? margin : canvas.width - margin - width;
  const top = opts.corner.startsWith('top') ? margin : canvas.height - margin - height;
  const x = Math.round(left + width / 2 - canvas.width / 2);
  const y = Math.round(top + height / 2 - canvas.height / 2);
  return { width, height, x, y };
}

/** Webcam clip start: screen clip start plus the measured webcam offset (ms). */
export function webcamTimelineStart(screenStart: number, offsetMs: number): number {
  const base = Number.isFinite(screenStart) ? Math.max(0, screenStart) : 0;
  const offset = Number.isFinite(offsetMs) ? offsetMs / 1000 : 0;
  return Math.max(0, Math.round((base + offset) * 1000) / 1000);
}

export interface WebcamPipConfig {
  corner: PipCorner;
  scale: number;
  radius: number;
  borderWidth: number;
  borderColor: string;
}

/**
 * Builds the Clip overrides for the webcam PiP clip placed on V2:
 * start = screen start + measured offset, scaled + corner-anchored, rounded
 * corners/border applied, and audio muted (volume 0; mic is already separate).
 */
export function webcamClipOverrides(
  media: Pick<MediaAsset, 'width' | 'height' | 'duration'>,
  opts: {
    screenStart: number;
    offsetMs: number;
    canvas: { width: number; height: number };
    pip: WebcamPipConfig;
    margin?: number;
  },
): Partial<Clip> {
  const start = webcamTimelineStart(opts.screenStart, opts.offsetMs);
  const placement = pipPlacement(opts.canvas, {
    corner: opts.pip.corner,
    scale: opts.pip.scale,
    margin: opts.margin,
    sourceWidth: media.width,
    sourceHeight: media.height,
  });
  const duration = Math.max(MIN_CLIP_DURATION, media.duration);
  return {
    start,
    duration,
    sourceIn: 0,
    sourceOut: duration,
    volume: 0,
    opacity: 1,
    scale: clamp(opts.pip.scale, 0.05, 1),
    x: placement.x,
    y: placement.y,
    cornerRadius: clamp(opts.pip.radius, 0, MAX_CORNER_RADIUS),
    borderWidth: clamp(opts.pip.borderWidth, 0, MAX_BORDER_WIDTH),
    borderColor: normalizeHexColor(opts.pip.borderColor),
    audioStream: 0,
  };
}

/** Bounds summary for trimming. */
function neighborBounds(
  project: Project,
  clip: Clip,
): { prevEnd: number; nextStart: number } {
  let prevEnd = 0;
  let nextStart = Infinity;
  for (const c of project.clips) {
    if (c.id === clip.id || c.trackId !== clip.trackId) continue;
    const end = clipEnd(c);
    if (end <= clip.start + EPS) prevEnd = Math.max(prevEnd, end);
    else if (c.start >= clipEnd(clip) - EPS) nextStart = Math.min(nextStart, c.start);
    else if (c.start >= clip.start - EPS) nextStart = Math.min(nextStart, c.start);
  }
  return { prevEnd, nextStart };
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

export function createProject(
  name = 'Dự án mới',
  now: Date = new Date(),
  id: string = newId('proj'),
): Project {
  const iso = now.toISOString();
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id,
    name,
    createdAt: iso,
    updatedAt: iso,
    canvas: { width: 1920, height: 1080, fps: 30 },
    media: [],
    tracks: [
      { id: 'T1', kind: 'text', name: 'T1', locked: false, muted: false },
      { id: 'V2', kind: 'video', name: 'V2', locked: false, muted: false },
      { id: 'V1', kind: 'video', name: 'V1', locked: false, muted: false },
      { id: 'A1', kind: 'audio', name: 'A1', locked: false, muted: false },
    ],
    clips: [],
  };
}

export function defaultClip(
  media: MediaAsset,
  trackId: string,
  start: number,
  overrides: Partial<Clip> = {},
): Clip {
  const duration = Math.max(MIN_CLIP_DURATION, Math.min(media.duration, 5));
  const base: Clip = {
    id: newId('clip'),
    kind: 'media',
    mediaId: media.id,
    trackId,
    start: Math.max(0, start),
    duration,
    sourceIn: 0,
    sourceOut: duration,
    volume: 1,
    opacity: 1,
    scale: 1,
    x: 0,
    y: 0,
    fadeIn: 0,
    fadeOut: 0,
    speed: 1,
    transitionToNext: 0,
    ...DEFAULT_CLIP_EFFECTS,
  };
  const merged = { ...base, ...overrides };
  merged.speed = clipSpeed(merged);
  if (overrides.duration !== undefined || overrides.sourceIn !== undefined || overrides.speed !== undefined) {
    merged.sourceOut = merged.sourceIn + merged.duration * merged.speed;
  }
  return normalizeClipEffects(merged);
}

/** Default Y position for subtitles: centred near the bottom of the canvas. */
export function defaultTextY(canvas: CanvasSettings): number {
  return Math.round(canvas.height / 2 - 120);
}

function clampTextClip(clip: Clip, canvas: CanvasSettings): Clip {
  const align: TextAlign =
    clip.align === 'left' || clip.align === 'center' || clip.align === 'right' ? clip.align : 'center';
  return normalizeClipEffects({
    ...clip,
    kind: 'text',
    mediaId: undefined,
    sourceIn: 0,
    sourceOut: clip.duration,
    text: typeof clip.text === 'string' ? clip.text : '',
    fontFamily:
      typeof clip.fontFamily === 'string' && clip.fontFamily.trim() ? clip.fontFamily : DEFAULT_FONT_FAMILY,
    fontSize: clamp(
      isFiniteNumber(clip.fontSize) && clip.fontSize > 0 ? clip.fontSize : DEFAULT_FONT_SIZE,
      8,
      400,
    ),
    color: typeof clip.color === 'string' && clip.color ? clip.color : DEFAULT_TEXT_COLOR,
    outlineColor:
      typeof clip.outlineColor === 'string' && clip.outlineColor ? clip.outlineColor : DEFAULT_OUTLINE_COLOR,
    outlineWidth: clamp(
      isFiniteNumber(clip.outlineWidth) ? clip.outlineWidth : 2,
      0,
      50,
    ),
    backgroundColor:
      typeof clip.backgroundColor === 'string' && clip.backgroundColor
        ? clip.backgroundColor
        : DEFAULT_BACKGROUND_COLOR,
    backgroundOpacity: clamp(
      isFiniteNumber(clip.backgroundOpacity) ? clip.backgroundOpacity : 0,
      0,
      1,
    ),
    bold: Boolean(clip.bold),
    align,
    opacity: clamp(clip.opacity, 0, 1),
    scale: 1,
    x: isFiniteNumber(clip.x) ? clip.x : 0,
    y: isFiniteNumber(clip.y) ? clip.y : defaultTextY(canvas),
  });
}

export function defaultTextClip(
  trackId: string,
  start: number,
  canvas: CanvasSettings = { width: 1920, height: 1080, fps: 30 },
  overrides: Partial<Clip> = {},
): Clip {
  const duration = Math.max(MIN_CLIP_DURATION, overrides.duration ?? DEFAULT_TEXT_DURATION);
  const base: Clip = {
    id: newId('text'),
    kind: 'text',
    trackId,
    start: Math.max(0, start),
    duration,
    sourceIn: 0,
    sourceOut: duration,
    volume: 1,
    opacity: 1,
    scale: 1,
    x: 0,
    y: defaultTextY(canvas),
    text: '',
    fontFamily: DEFAULT_FONT_FAMILY,
    fontSize: DEFAULT_FONT_SIZE,
    color: DEFAULT_TEXT_COLOR,
    outlineColor: DEFAULT_OUTLINE_COLOR,
    outlineWidth: 2,
    backgroundColor: DEFAULT_BACKGROUND_COLOR,
    backgroundOpacity: 0,
    bold: false,
    align: 'center',
    fadeIn: 0,
    fadeOut: 0,
    speed: 1,
    transitionToNext: 0,
  };
  const merged: Clip = { ...base, ...overrides, id: overrides.id ?? base.id, kind: 'text', trackId };
  return clampTextClip({ ...merged, duration }, canvas);
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export function addMedia(project: Project, asset: MediaAsset): Project {
  if (project.media.some((m) => m.id === asset.id)) return project;
  return touch({ ...project, media: [...project.media, asset] });
}

/** Removes media from the bin and every clip referencing it. */
export function removeMedia(project: Project, mediaId: string): Project {
  const exists = project.media.some((m) => m.id === mediaId);
  if (!exists) return project;
  return touch({
    ...project,
    media: project.media.filter((m) => m.id !== mediaId),
    clips: project.clips.filter((c) => c.mediaId !== mediaId),
  });
}

export function updateTrack(
  project: Project,
  trackId: string,
  patch: Partial<Pick<Track, 'name' | 'locked' | 'muted'>>,
): OpResult {
  const track = getTrack(project, trackId);
  if (!track) return fail(project, 'Không tìm thấy track');
  const next: Track = {
    ...track,
    ...patch,
    locked: patch.locked ?? track.locked,
    muted: patch.muted ?? track.muted,
  };
  const tracks = project.tracks.map((t) => (t.id === trackId ? next : t));
  return ok(touch({ ...project, tracks }));
}

export function addClip(project: Project, clip: Clip): OpResult {
  if (project.clips.some((c) => c.id === clip.id)) return fail(project, 'Clip id đã tồn tại');
  const isText = clip.kind === 'text';
  const track = getTrack(project, clip.trackId);
  if (!track) return fail(project, 'Không tìm thấy track');
  if (isText) {
    if (track.kind !== 'text') return fail(project, 'Track không nhận clip chữ');
  } else {
    const media = clip.mediaId ? getMedia(project, clip.mediaId) : undefined;
    if (!media) return fail(project, 'Không tìm thấy media');
    if (!trackAcceptsMedia(track, media, clip)) return fail(project, 'Track không tương thích với media');
  }
  if (track.locked) return fail(project, 'Track đang khóa');

  if (!isFiniteNumber(clip.start) || !isFiniteNumber(clip.duration)) {
    return fail(project, 'Thời gian clip không hợp lệ');
  }
  const start = Math.max(0, clip.start);
  if (clip.duration < MIN_CLIP_DURATION - EPS) return fail(project, 'Clip quá ngắn');
  if (hasOverlap(project, clip.trackId, start, clip.duration)) {
    return fail(project, 'Clip chồng lên clip khác trên cùng track');
  }
  let normalized: Clip;
  if (isText) {
    normalized = clampTextClip(
      {
        ...clip,
        kind: 'text',
        mediaId: undefined,
        start,
        volume: 1,
      },
      project.canvas,
    );
  } else {
    const media = getMedia(project, clip.mediaId as string)!;
    const speed = clipSpeed(clip);
    if (clip.sourceIn < -EPS) return fail(project, 'sourceIn không hợp lệ');
    const sourceOut = clip.sourceIn + clip.duration * speed;
    if (sourceOut > media.duration + 1e-3) return fail(project, 'Vượt quá nguồn media');
    normalized = normalizeClipEffects({
      ...clip,
      kind: 'media',
      speed,
      start,
      sourceIn: Math.max(0, clip.sourceIn),
      sourceOut,
      volume: clamp(clip.volume, 0, 1),
      opacity: clamp(clip.opacity, 0, 1),
      scale: Number.isFinite(clip.scale) && clip.scale > 0 ? clip.scale : 1,
      x: Number.isFinite(clip.x) ? clip.x : 0,
      y: Number.isFinite(clip.y) ? clip.y : 0,
    });
  }
  return ok(touch({ ...project, clips: [...project.clips, normalized] }), normalized.id);
}

export function moveClip(
  project: Project,
  clipId: string,
  trackId: string,
  start: number,
): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const srcTrack = getTrack(project, clip.trackId);
  if (srcTrack?.locked) return fail(project, 'Track đang khóa');
  const targetTrack = getTrack(project, trackId);
  if (!targetTrack) return fail(project, 'Không tìm thấy track đích');
  if (isTextClip(clip)) {
    if (targetTrack.kind !== 'text') return fail(project, 'Track đích không nhận clip chữ');
  } else {
    const media = clip.mediaId ? getMedia(project, clip.mediaId) : undefined;
    if (!media) return fail(project, 'Không tìm thấy media');
    if (!trackAcceptsMedia(targetTrack, media, clip)) {
      return fail(project, 'Track đích không tương thích với media');
    }
  }
  if (targetTrack.locked) return fail(project, 'Track đích đang khóa');

  const newStart = Math.max(0, Number.isFinite(start) ? start : 0);
  if (newStart === clip.start && trackId === clip.trackId) return ok(project, clipId);
  if (hasOverlap(project, trackId, newStart, clip.duration, clipId)) {
    return fail(project, 'Clip chồng lên clip khác trên cùng track');
  }
  const updated: Clip = { ...clip, trackId, start: newStart };
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
  return ok(touch({ ...project, clips }), clipId);
}

export function trimClipStart(project: Project, clipId: string, newStart: number): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  const text = isTextClip(clip);
  const media = text ? undefined : clip.mediaId ? getMedia(project, clip.mediaId) : undefined;
  if (!text && !media) return fail(project, 'Không tìm thấy media');

  const end = clipEnd(clip);
  const speed = clipSpeed(clip);
  const { prevEnd } = neighborBounds(project, clip);
  // Extending left is limited by sourceIn reaching 0, timeline 0 and previous clip.
  // Trimming keeps speed and adjusts sourceIn/sourceOut accordingly (delta * speed).
  const lower = text ? Math.max(0, prevEnd) : Math.max(0, clip.start - clip.sourceIn / speed, prevEnd);
  const upper = end - MIN_CLIP_DURATION;
  if (upper < lower - EPS) return fail(project, 'Không đủ chỗ để cắt đầu clip');
  const wanted = Number.isFinite(newStart) ? newStart : clip.start;
  const clamped = clamp(wanted, lower, upper);
  if (Math.abs(clamped - clip.start) < EPS) return ok(project, clipId);

  const delta = clamped - clip.start;
  const duration = end - clamped;
  const sourceIn = clip.sourceIn + delta * speed;
  if (!text && sourceIn < -1e-3) return fail(project, 'Vượt quá biên nguồn media');
  const updated: Clip = normalizeClipEffects({
    ...clip,
    start: clamped,
    duration,
    sourceIn: text ? 0 : Math.max(0, sourceIn),
    sourceOut: text ? duration : clip.sourceOut,
  });
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
  return ok(touch({ ...project, clips }), clipId);
}

export function trimClipEnd(project: Project, clipId: string, newEnd: number): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  const text = isTextClip(clip);
  const media = text ? undefined : clip.mediaId ? getMedia(project, clip.mediaId) : undefined;
  if (!text && !media) return fail(project, 'Không tìm thấy media');

  const { nextStart } = neighborBounds(project, clip);
  const speed = clipSpeed(clip);
  const lower = clip.start + MIN_CLIP_DURATION;
  const sourceLimit = text
    ? Infinity
    : clip.start + Math.max(0, (media as MediaAsset).duration - clip.sourceIn) / speed;
  const upper = Math.min(nextStart, sourceLimit);
  if (upper < lower - EPS) return fail(project, 'Không đủ chỗ để kéo dài clip');
  const wanted = Number.isFinite(newEnd) ? newEnd : clipEnd(clip);
  const clamped = clamp(wanted, lower, upper);
  if (Math.abs(clamped - clipEnd(clip)) < EPS) return ok(project, clipId);

  const duration = clamped - clip.start;
  const updated: Clip = normalizeClipEffects({
    ...clip,
    duration,
    sourceIn: text ? 0 : clip.sourceIn,
    sourceOut: text ? duration : clip.sourceIn + duration * speed,
  });
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
  return ok(touch({ ...project, clips }), clipId);
}

/**
 * Changes the source window of a clip (sourceIn / sourceOut) while keeping the
 * timeline start fixed. Respects source bounds, minimum duration, and the next
 * clip on the same track.
 */
export function setClipSourceRange(
  project: Project,
  clipId: string,
  sourceIn: number,
  sourceOut: number,
): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  if (isTextClip(clip)) return fail(project, 'Clip chữ không có nguồn media');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  const media = clip.mediaId ? getMedia(project, clip.mediaId) : undefined;
  if (!media) return fail(project, 'Không tìm thấy media');
  const { nextStart } = neighborBounds(project, clip);

  const speed = clipSpeed(clip);
  const minSpan = MIN_CLIP_DURATION * speed;
  let sIn = Number.isFinite(sourceIn) ? sourceIn : clip.sourceIn;
  let sOut = Number.isFinite(sourceOut) ? sourceOut : clip.sourceOut;
  sIn = clamp(sIn, 0, media.duration - minSpan);
  sOut = clamp(sOut, sIn + minSpan, media.duration);
  const maxDurationByNext = nextStart - clip.start;
  if (maxDurationByNext < MIN_CLIP_DURATION - EPS) {
    return fail(project, 'Không đủ chỗ cho clip');
  }
  const maxSpanByNext = maxDurationByNext * speed;
  if (sOut - sIn > maxSpanByNext) {
    sOut = sIn + maxSpanByNext;
    if (sOut > media.duration) {
      sOut = media.duration;
      sIn = Math.max(0, sOut - maxSpanByNext);
    }
  }
  const duration = (sOut - sIn) / speed;
  if (duration < MIN_CLIP_DURATION - EPS) {
    return fail(project, 'Clip quá ngắn');
  }
  if (Math.abs(sIn - clip.sourceIn) < EPS && Math.abs(sOut - clip.sourceOut) < EPS) {
    return ok(project, clipId);
  }
  const updated: Clip = normalizeClipEffects({
    ...clip,
    duration,
    sourceIn: sIn,
    sourceOut: sOut,
  });
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
  return ok(touch({ ...project, clips }), clipId);
}

export function splitClip(project: Project, clipId: string, atTime: number): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  if (!Number.isFinite(atTime)) return fail(project, 'Thời điểm tách không hợp lệ');
  const start = clip.start;
  const end = clipEnd(clip);
  if (atTime <= start + EPS || atTime >= end - EPS) {
    return fail(project, 'Vị trí tách nằm ngoài clip');
  }
  const leftDur = atTime - start;
  const rightDur = end - atTime;
  if (leftDur < MIN_CLIP_DURATION - EPS || rightDur < MIN_CLIP_DURATION - EPS) {
    return fail(project, 'Vị trí tách quá gần mép clip');
  }
  const text = isTextClip(clip);
  const speed = clipSpeed(clip);
  // Split keeps speed: left keeps fadeIn, right keeps fadeOut, and the
  // outgoing transition stays with the piece that owns the end boundary (right).
  const sourceSplit = clip.sourceIn + leftDur * speed;
  const leftBase: Clip = text
    ? { ...clip, duration: leftDur, sourceIn: 0, sourceOut: leftDur }
    : { ...clip, duration: leftDur, sourceIn: clip.sourceIn, sourceOut: sourceSplit };
  const rightBase: Clip = text
    ? {
        ...clip,
        id: newId('clip'),
        start: atTime,
        duration: rightDur,
        sourceIn: 0,
        sourceOut: rightDur,
      }
    : {
        ...clip,
        id: newId('clip'),
        start: atTime,
        duration: rightDur,
        sourceIn: sourceSplit,
        sourceOut: clip.sourceOut,
      };
  const left: Clip = normalizeClipEffects({
    ...leftBase,
    fadeIn: clip.fadeIn ?? 0,
    fadeOut: 0,
    transitionToNext: 0,
    speed,
  });
  const right: Clip = normalizeClipEffects({
    ...rightBase,
    fadeIn: 0,
    fadeOut: clip.fadeOut ?? 0,
    transitionToNext: clip.transitionToNext ?? 0,
    speed,
  });
  const clips = project.clips.flatMap((c) => (c.id === clipId ? [left, right] : [c]));
  return ok(touch({ ...project, clips }), right.id);
}

export function deleteClip(project: Project, clipId: string): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  const clips = project.clips.filter((c) => c.id !== clipId);
  return ok(touch({ ...project, clips }), clipId);
}

export function duplicateClip(project: Project, clipId: string): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  if (!isTextClip(clip)) {
    const media = clip.mediaId ? getMedia(project, clip.mediaId) : undefined;
    if (!media) return fail(project, 'Không tìm thấy media');
  }

  // Deterministically place the copy in the first free gap after the source clip.
  let start = clipEnd(clip);
  const sorted = clipsOnTrack(project, clip.trackId);
  let guard = 0;
  while (guard < sorted.length + 2) {
    guard += 1;
    const conflict = sorted.find(
      (c) => start < clipEnd(c) - EPS && start + clip.duration > c.start + EPS,
    );
    if (!conflict) break;
    start = clipEnd(conflict);
  }
  if (hasOverlap(project, clip.trackId, start, clip.duration)) {
    return fail(project, 'Không tìm được chỗ trống để nhân bản');
  }
  const copy: Clip = { ...clip, id: newId('clip'), start };
  return ok(touch({ ...project, clips: [...project.clips, copy] }), copy.id);
}

/**
 * Changes clip speed while keeping the source span fixed. Timeline duration is
 * recomputed as span / speed with the start unchanged; the duration is clamped
 * to the free space before the next clip on the same track (sourceOut shrinks
 * to match when clamped). Fails when the resulting clip is too short.
 */
export function setClipSpeed(project: Project, clipId: string, speed: number): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  if (isTextClip(clip)) return fail(project, 'Clip chữ không có tốc độ');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  if (!isFiniteNumber(speed)) return fail(project, 'Tốc độ không hợp lệ');
  const nextSpeed = clampSpeed(speed);
  const span = clip.sourceOut - clip.sourceIn;
  const { nextStart } = neighborBounds(project, clip);
  const maxDuration = Math.max(0, nextStart - clip.start);
  let duration = span / nextSpeed;
  let sourceOut = clip.sourceOut;
  if (duration > maxDuration + EPS) {
    duration = maxDuration;
    sourceOut = clip.sourceIn + duration * nextSpeed;
  }
  if (duration < MIN_CLIP_DURATION - EPS) {
    return fail(project, 'Không đủ chỗ cho clip ở tốc độ này');
  }
  if (
    Math.abs(nextSpeed - clipSpeed(clip)) < EPS &&
    Math.abs(duration - clip.duration) < EPS
  ) {
    return ok(project, clipId);
  }
  const updated: Clip = normalizeClipEffects({
    ...clip,
    speed: nextSpeed,
    duration,
    sourceOut,
  });
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
  return ok(touch({ ...project, clips }), clipId);
}

/** Updates presentation properties (volume/opacity/scale/position, speed, fades, transition and text style). */
export function updateClip(project: Project, clipId: string, patch: ClipPatch): OpResult {
  const initial = getClip(project, clipId);
  if (!initial) return fail(project, 'Không tìm thấy clip');
  const initialTrack = getTrack(project, initial.trackId);
  if (initialTrack?.locked) return fail(project, 'Track đang khóa');
  if (patch.speed !== undefined) {
    const speedRes = setClipSpeed(project, clipId, patch.speed);
    if (!speedRes.ok) return speedRes;
    const { speed: _speed, ...rest } = patch;
    if (Object.keys(rest).length === 0) return speedRes;
    return updateClip(speedRes.project, clipId, rest);
  }
  const clip = initial;

  const updated: Clip = {
    ...clip,
    volume: patch.volume !== undefined ? clamp(patch.volume, 0, 1) : clip.volume,
    opacity: patch.opacity !== undefined ? clamp(patch.opacity, 0, 1) : clip.opacity,
    scale:
      patch.scale !== undefined
        ? Number.isFinite(patch.scale)
          ? Math.max(0.01, patch.scale)
          : clip.scale
        : clip.scale,
    x: patch.x !== undefined && Number.isFinite(patch.x) ? patch.x : clip.x,
    y: patch.y !== undefined && Number.isFinite(patch.y) ? patch.y : clip.y,
  };
  if (typeof patch.text === 'string') updated.text = patch.text;
  if (typeof patch.fontFamily === 'string' && patch.fontFamily.trim()) {
    updated.fontFamily = patch.fontFamily;
  }
  if (patch.fontSize !== undefined && Number.isFinite(patch.fontSize)) {
    updated.fontSize = clamp(patch.fontSize, 8, 400);
  }
  if (typeof patch.color === 'string' && patch.color) updated.color = patch.color;
  if (typeof patch.outlineColor === 'string' && patch.outlineColor) {
    updated.outlineColor = patch.outlineColor;
  }
  if (patch.outlineWidth !== undefined && Number.isFinite(patch.outlineWidth)) {
    updated.outlineWidth = clamp(patch.outlineWidth, 0, 50);
  }
  if (typeof patch.backgroundColor === 'string' && patch.backgroundColor) {
    updated.backgroundColor = patch.backgroundColor;
  }
  if (patch.backgroundOpacity !== undefined && Number.isFinite(patch.backgroundOpacity)) {
    updated.backgroundOpacity = clamp(patch.backgroundOpacity, 0, 1);
  }
  if (typeof patch.bold === 'boolean') updated.bold = patch.bold;
  if (patch.align === 'left' || patch.align === 'center' || patch.align === 'right') {
    updated.align = patch.align;
  }
  if (patch.fadeIn !== undefined && Number.isFinite(patch.fadeIn)) {
    updated.fadeIn = clampFade(patch.fadeIn, clip.duration);
  }
  if (patch.fadeOut !== undefined && Number.isFinite(patch.fadeOut)) {
    updated.fadeOut = clampFade(patch.fadeOut, clip.duration);
  }
  if (patch.transitionToNext !== undefined && Number.isFinite(patch.transitionToNext)) {
    updated.transitionToNext = clampFade(patch.transitionToNext, clip.duration);
  }
  // Clip effects: clamp each provided field; invalid numbers are ignored, invalid colours reset to default.
  const effectKeys = Object.keys(DEFAULT_CLIP_EFFECTS) as (keyof ClipEffects)[];
  const nextEffects = clampClipEffects(clip);
  let effectsChanged = false;
  for (const key of effectKeys) {
    const raw = patch[key];
    if (raw === undefined) continue;
    if (key === 'borderColor') {
      if (typeof raw === 'string') {
        nextEffects.borderColor = normalizeHexColor(raw);
        effectsChanged = true;
      }
      continue;
    }
    if (!isFiniteNumber(raw)) continue;
    if (key === 'cropLeft' || key === 'cropRight' || key === 'cropTop' || key === 'cropBottom') {
      nextEffects[key] = clamp(raw, 0, MAX_CROP_FRACTION);
    } else if (key === 'rotation') {
      nextEffects.rotation = clamp(raw, MIN_ROTATION, MAX_ROTATION);
    } else if (key === 'brightness') {
      nextEffects.brightness = clamp(raw, MIN_BRIGHTNESS, MAX_BRIGHTNESS);
    } else if (key === 'contrast') {
      nextEffects.contrast = clamp(raw, MIN_CONTRAST, MAX_CONTRAST);
    } else if (key === 'saturation') {
      nextEffects.saturation = clamp(raw, MIN_SATURATION, MAX_SATURATION);
    } else if (key === 'cornerRadius') {
      nextEffects.cornerRadius = clamp(raw, 0, MAX_CORNER_RADIUS);
    } else if (key === 'borderWidth') {
      nextEffects.borderWidth = clamp(raw, 0, MAX_BORDER_WIDTH);
    }
    effectsChanged = true;
  }
  if (effectsChanged) Object.assign(updated, nextEffects);
  const normalized = normalizeClipEffects(updated);
  const clips = project.clips.map((c) => (c.id === clipId ? normalized : c));
  return ok(touch({ ...project, clips }), clipId);
}

export interface RelinkMediaInfo {
  path: string;
  name?: string;
  kind?: MediaKind;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbnailPath?: string;
}

/**
 * Re-links a media asset to a new file, updating path and probed metadata.
 * Clips referencing the asset are clamped to the new duration so the project
 * stays valid. Returns a failed result if the new media is incompatible with
 * any track that holds its clips.
 */
export function relinkMedia(project: Project, mediaId: string, info: RelinkMediaInfo): OpResult {
  const media = getMedia(project, mediaId);
  if (!media) return fail(project, 'Không tìm thấy media để gắn lại');
  if (!info || typeof info.path !== 'string' || !info.path) {
    return fail(project, 'Đường dẫn tệp mới không hợp lệ');
  }
  const kind: MediaKind = info.kind ?? media.kind;
  if (kind !== 'video' && kind !== 'image' && kind !== 'audio') {
    return fail(project, 'Loại media mới không hợp lệ');
  }
  if (!isFiniteNumber(info.duration) || info.duration < MIN_CLIP_DURATION) {
    return fail(project, 'Tệp media quá ngắn hoặc không có thời lượng');
  }
  const maxSourceIn = Math.max(0, info.duration - MIN_CLIP_DURATION);
  for (const clip of project.clips) {
    if (clip.mediaId !== mediaId) continue;
    const track = getTrack(project, clip.trackId);
    if (!track) return fail(project, 'Clip tham chiếu track không tồn tại');
    if (!trackAcceptsMedia(track, { kind, hasAudio: Boolean(info.hasAudio) }, clip)) {
      return fail(project, `Tệp mới không tương thích với track ${track.name}`);
    }
  }

  const updatedMedia: MediaAsset = {
    id: media.id,
    path: info.path,
    name: info.name || media.name,
    kind,
    duration: info.duration,
    width: kind === 'audio' ? 0 : Math.max(0, Number.isFinite(info.width) ? info.width : 0),
    height: kind === 'audio' ? 0 : Math.max(0, Number.isFinite(info.height) ? info.height : 0),
    hasAudio: Boolean(info.hasAudio),
    ...(info.thumbnailPath ? { thumbnailPath: info.thumbnailPath } : {}),
  };

  const clips = project.clips.map((clip) => {
    if (clip.mediaId !== mediaId) return clip;
    const speed = clipSpeed(clip);
    const sourceIn = Math.min(Math.max(0, clip.sourceIn), maxSourceIn);
    const maxTimeline = Math.max(MIN_CLIP_DURATION, (info.duration - sourceIn) / speed);
    const duration = Math.min(clip.duration, maxTimeline);
    return normalizeClipEffects({
      ...clip,
      sourceIn,
      duration,
      sourceOut: sourceIn + duration * speed,
    });
  });

  const next: Project = {
    ...project,
    media: project.media.map((m) => (m.id === mediaId ? updatedMedia : m)),
    clips,
  };
  return ok(touch(next), mediaId);
}

// ---------------------------------------------------------------------------
// Serialization / validation
// ---------------------------------------------------------------------------

export function serializeProject(project: Project): string {
  return JSON.stringify(project, null, 2);
}

function validateMedia(raw: unknown): MediaAsset {
  if (!raw || typeof raw !== 'object') throw new Error('Media không hợp lệ');
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== 'string' || !m.id) throw new Error('Media thiếu id');
  if (typeof m.path !== 'string') throw new Error('Media thiếu path');
  if (typeof m.name !== 'string') throw new Error('Media thiếu name');
  if (m.kind !== 'video' && m.kind !== 'image' && m.kind !== 'audio') {
    throw new Error(`Media kind không hợp lệ: ${String(m.kind)}`);
  }
  for (const key of ['duration', 'width', 'height'] as const) {
    if (!isFiniteNumber(m[key]) || (m[key] as number) < 0) {
      throw new Error(`Media ${key} không hợp lệ`);
    }
  }
  if (typeof m.hasAudio !== 'boolean') throw new Error('Media hasAudio không hợp lệ');
  if (m.thumbnailPath !== undefined && typeof m.thumbnailPath !== 'string') {
    throw new Error('Media thumbnailPath không hợp lệ');
  }
  return {
    id: m.id,
    path: m.path,
    name: m.name,
    kind: m.kind,
    duration: m.duration as number,
    width: m.width as number,
    height: m.height as number,
    hasAudio: m.hasAudio,
    ...(m.thumbnailPath !== undefined ? { thumbnailPath: m.thumbnailPath } : {}),
  };
}

function validateTrack(raw: unknown): Track {
  if (!raw || typeof raw !== 'object') throw new Error('Track không hợp lệ');
  const t = raw as Record<string, unknown>;
  if (typeof t.id !== 'string' || !t.id) throw new Error('Track thiếu id');
  if (t.kind !== 'video' && t.kind !== 'audio' && t.kind !== 'text') {
    throw new Error(`Track kind không hợp lệ: ${String(t.kind)}`);
  }
  if (typeof t.name !== 'string') throw new Error('Track thiếu name');
  if (typeof t.locked !== 'boolean' || typeof t.muted !== 'boolean') {
    throw new Error('Track locked/muted không hợp lệ');
  }
  return {
    id: t.id,
    kind: t.kind,
    name: t.name,
    locked: t.locked,
    muted: t.muted,
  };
}

function validateClip(
  raw: unknown,
  mediaIds: Set<string>,
  tracks: Map<string, Track>,
  canvas: CanvasSettings,
): Clip {
  if (!raw || typeof raw !== 'object') throw new Error('Clip không hợp lệ');
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id) throw new Error('Clip thiếu id');
  if (typeof c.trackId !== 'string' || !tracks.has(c.trackId)) {
    throw new Error('Clip tham chiếu track không tồn tại');
  }
  if (c.kind !== undefined && c.kind !== 'media' && c.kind !== 'text') {
    throw new Error(`Clip kind không hợp lệ: ${String(c.kind)}`);
  }
  const track = tracks.get(c.trackId)!;
  const isText = c.kind === 'text' || (track.kind === 'text' && c.kind !== 'media');
  if (isText) {
    if (track.kind !== 'text') throw new Error('Clip chữ phải nằm trên track chữ');
    if (c.mediaId !== undefined && typeof c.mediaId !== 'string') {
      throw new Error('Clip mediaId không hợp lệ');
    }
  } else {
    if (typeof c.mediaId !== 'string' || !mediaIds.has(c.mediaId)) {
      throw new Error('Clip tham chiếu media không tồn tại');
    }
    if (track.kind === 'text') throw new Error('Track chữ không nhận clip media');
  }
  for (const key of [
    'start',
    'duration',
    'sourceIn',
    'sourceOut',
    'volume',
    'opacity',
    'scale',
    'x',
    'y',
  ] as const) {
    if (!isFiniteNumber(c[key])) throw new Error(`Clip ${key} không hợp lệ`);
  }
  const start = c.start as number;
  const duration = c.duration as number;
  const sourceIn = c.sourceIn as number;
  const sourceOut = c.sourceOut as number;
  if (start < -EPS) throw new Error('Clip start âm');
  if (duration <= 0) throw new Error('Clip duration phải dương');
  if (sourceIn < -EPS) throw new Error('Clip sourceIn âm');
  if (sourceOut < sourceIn - EPS) throw new Error('Clip sourceOut nhỏ hơn sourceIn');
  const base: Clip = {
    id: c.id,
    kind: isText ? 'text' : 'media',
    ...(typeof c.mediaId === 'string' && !isText ? { mediaId: c.mediaId } : {}),
    trackId: c.trackId,
    start,
    duration,
    sourceIn,
    sourceOut,
    volume: c.volume as number,
    opacity: c.opacity as number,
    scale: c.scale as number,
    x: c.x as number,
    y: c.y as number,
    speed: c.speed === undefined ? DEFAULT_SPEED : clampSpeed(c.speed),
    fadeIn: c.fadeIn === undefined ? DEFAULT_FADE : (c.fadeIn as number),
    fadeOut: c.fadeOut === undefined ? DEFAULT_FADE : (c.fadeOut as number),
    transitionToNext:
      c.transitionToNext === undefined ? DEFAULT_TRANSITION : (c.transitionToNext as number),
    ...(!isText && isFiniteNumber(c.audioStream) && c.audioStream > 0
      ? { audioStream: Math.floor(c.audioStream as number) }
      : {}),
  };
  if (c.audioStream !== undefined && (!isFiniteNumber(c.audioStream) || c.audioStream < 0)) {
    throw new Error('Clip audioStream không hợp lệ');
  }
  if (c.fadeIn !== undefined && !isFiniteNumber(c.fadeIn)) throw new Error('Clip fadeIn không hợp lệ');
  if (c.fadeOut !== undefined && !isFiniteNumber(c.fadeOut)) throw new Error('Clip fadeOut không hợp lệ');
  if (c.transitionToNext !== undefined && !isFiniteNumber(c.transitionToNext)) {
    throw new Error('Clip transitionToNext không hợp lệ');
  }
  if (c.speed !== undefined && !isFiniteNumber(c.speed)) throw new Error('Clip speed không hợp lệ');
  for (const key of [
    'cropLeft',
    'cropRight',
    'cropTop',
    'cropBottom',
    'rotation',
    'brightness',
    'contrast',
    'saturation',
    'cornerRadius',
    'borderWidth',
  ] as const) {
    if (c[key] !== undefined && !isFiniteNumber(c[key])) throw new Error(`Clip ${key} không hợp lệ`);
  }
  if (c.borderColor !== undefined && typeof c.borderColor !== 'string') {
    throw new Error('Clip borderColor không hợp lệ');
  }
  const rawEffects: Partial<ClipEffects> = {
    ...(isFiniteNumber(c.cropLeft) ? { cropLeft: c.cropLeft } : {}),
    ...(isFiniteNumber(c.cropRight) ? { cropRight: c.cropRight } : {}),
    ...(isFiniteNumber(c.cropTop) ? { cropTop: c.cropTop } : {}),
    ...(isFiniteNumber(c.cropBottom) ? { cropBottom: c.cropBottom } : {}),
    ...(isFiniteNumber(c.rotation) ? { rotation: c.rotation } : {}),
    ...(isFiniteNumber(c.brightness) ? { brightness: c.brightness } : {}),
    ...(isFiniteNumber(c.contrast) ? { contrast: c.contrast } : {}),
    ...(isFiniteNumber(c.saturation) ? { saturation: c.saturation } : {}),
    ...(isFiniteNumber(c.cornerRadius) ? { cornerRadius: c.cornerRadius } : {}),
    ...(isFiniteNumber(c.borderWidth) ? { borderWidth: c.borderWidth } : {}),
    ...(typeof c.borderColor === 'string' ? { borderColor: c.borderColor } : {}),
  };
  if (!isText) return normalizeClipEffects({ ...base, ...clampClipEffects(rawEffects) });
  {
    return clampTextClip(
      {
        ...base,
        text: typeof c.text === 'string' ? c.text : '',
        fontFamily: typeof c.fontFamily === 'string' ? c.fontFamily : undefined,
        fontSize: isFiniteNumber(c.fontSize) ? c.fontSize : undefined,
        color: typeof c.color === 'string' ? c.color : undefined,
        outlineColor: typeof c.outlineColor === 'string' ? c.outlineColor : undefined,
        outlineWidth: isFiniteNumber(c.outlineWidth) ? c.outlineWidth : undefined,
        backgroundColor: typeof c.backgroundColor === 'string' ? c.backgroundColor : undefined,
        backgroundOpacity: isFiniteNumber(c.backgroundOpacity) ? c.backgroundOpacity : undefined,
        bold: typeof c.bold === 'boolean' ? c.bold : false,
        align: c.align === 'left' || c.align === 'center' || c.align === 'right' ? c.align : undefined,
      },
      canvas,
    );
  }
}

export function deserializeProject(input: string | unknown): Project {
  let raw: unknown;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new Error('Tệp dự án không phải JSON hợp lệ');
    }
  } else {
    raw = input;
  }
  if (!raw || typeof raw !== 'object') throw new Error('Dữ liệu dự án không hợp lệ');
  const p = raw as Record<string, unknown>;
  const version = p.schemaVersion === 1 ? 1 : p.schemaVersion === PROJECT_SCHEMA_VERSION ? 2 : null;
  if (version === null) {
    throw new Error(
      `Phiên bản schema dự án không được hỗ trợ: ${String(p.schemaVersion)} (cần ${PROJECT_SCHEMA_VERSION})`,
    );
  }
  if (typeof p.id !== 'string' || !p.id) throw new Error('Dự án thiếu id');
  if (typeof p.name !== 'string') throw new Error('Dự án thiếu name');
  if (typeof p.createdAt !== 'string' || typeof p.updatedAt !== 'string') {
    throw new Error('Dự án thiếu createdAt/updatedAt');
  }
  if (!p.canvas || typeof p.canvas !== 'object') throw new Error('Dự án thiếu canvas');
  const canvasRaw = p.canvas as Record<string, unknown>;
  for (const key of ['width', 'height', 'fps'] as const) {
    if (!isFiniteNumber(canvasRaw[key]) || (canvasRaw[key] as number) <= 0) {
      throw new Error(`Canvas ${key} không hợp lệ`);
    }
  }
  const canvas: CanvasSettings = {
    width: canvasRaw.width as number,
    height: canvasRaw.height as number,
    fps: canvasRaw.fps as number,
  };
  if (!Array.isArray(p.media)) throw new Error('Danh sách media không hợp lệ');
  if (!Array.isArray(p.tracks)) throw new Error('Danh sách track không hợp lệ');
  if (!Array.isArray(p.clips)) throw new Error('Danh sách clip không hợp lệ');

  const media = p.media.map(validateMedia);
  const mediaIds = new Set<string>();
  for (const m of media) {
    if (mediaIds.has(m.id)) throw new Error(`Media id trùng: ${m.id}`);
    mediaIds.add(m.id);
  }
  let tracks = p.tracks.map(validateTrack);
  if (version === 1 && !tracks.some((t) => t.kind === 'text')) {
    // Migration v1 -> v2: add the default text track T1 above V2.
    tracks = [{ id: 'T1', kind: 'text', name: 'T1', locked: false, muted: false }, ...tracks];
  }
  const trackIds = new Map<string, Track>();
  for (const t of tracks) {
    if (trackIds.has(t.id)) throw new Error(`Track id trùng: ${t.id}`);
    trackIds.set(t.id, t);
  }
  const clips = p.clips.map((c) => validateClip(c, mediaIds, trackIds, canvas));
  const clipIds = new Set<string>();
  for (const c of clips) {
    if (clipIds.has(c.id)) throw new Error(`Clip id trùng: ${c.id}`);
    clipIds.add(c.id);
  }
  // Validate track compatibility for every media clip.
  const mediaById = new Map(media.map((m) => [m.id, m]));
  for (const c of clips) {
    if (isTextClip(c)) continue;
    const track = trackIds.get(c.trackId)!;
    const asset = mediaById.get(c.mediaId as string)!;
    // Legacy files may hold a video clip on an audio track; keep them loading.
    const legacyAudioTrackClip =
      track.kind === 'audio' && asset.kind === 'video' && Boolean(asset.hasAudio) && c.audioStream === undefined;
    if (!trackAcceptsMedia(track, asset, c) && !legacyAudioTrackClip) {
      throw new Error('Clip không tương thích với track');
    }
  }

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    canvas,
    media,
    tracks,
    clips,
  };
}
