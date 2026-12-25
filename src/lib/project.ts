// KCut project model — schema v1 and pure timeline operations.
// All mutating functions are pure: they never modify the input project and
// return a new Project (plus an OpResult wrapper for operations that can fail).

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const MIN_CLIP_DURATION = 0.1;
export const DEFAULT_IMAGE_DURATION = 5;

const EPS = 1e-6;

export type MediaKind = 'video' | 'image' | 'audio';
export type TrackKind = 'video' | 'audio';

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
  mediaId: string;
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
}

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

export function projectDuration(project: Project): number {
  let end = 0;
  for (const clip of project.clips) {
    end = Math.max(end, clipEnd(clip));
  }
  return end;
}

export function trackAcceptsMedia(track: Track, media: Pick<MediaAsset, 'kind'>): boolean {
  if (track.kind === 'audio') return media.kind === 'audio';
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
  };
  const merged = { ...base, ...overrides };
  if (overrides.duration !== undefined || overrides.sourceIn !== undefined) {
    merged.sourceOut = merged.sourceIn + merged.duration;
  }
  return merged;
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
  const media = getMedia(project, clip.mediaId);
  if (!media) return fail(project, 'Không tìm thấy media');
  const track = getTrack(project, clip.trackId);
  if (!track) return fail(project, 'Không tìm thấy track');
  if (!trackAcceptsMedia(track, media)) return fail(project, 'Track không tương thích với media');
  if (track.locked) return fail(project, 'Track đang khóa');

  if (!isFiniteNumber(clip.start) || !isFiniteNumber(clip.duration)) {
    return fail(project, 'Thời gian clip không hợp lệ');
  }
  const start = Math.max(0, clip.start);
  if (clip.duration < MIN_CLIP_DURATION - EPS) return fail(project, 'Clip quá ngắn');
  if (clip.duration > media.duration + 1e-3) return fail(project, 'Clip vượt quá độ dài media');
  if (clip.sourceIn < -EPS) return fail(project, 'sourceIn không hợp lệ');
  const sourceOut = clip.sourceIn + clip.duration;
  if (sourceOut > media.duration + 1e-3) return fail(project, 'Vượt quá nguồn media');
  if (hasOverlap(project, clip.trackId, start, clip.duration)) {
    return fail(project, 'Clip chồng lên clip khác trên cùng track');
  }
  const normalized: Clip = {
    ...clip,
    start,
    sourceIn: Math.max(0, clip.sourceIn),
    sourceOut,
    volume: clamp(clip.volume, 0, 1),
    opacity: clamp(clip.opacity, 0, 1),
    scale: Number.isFinite(clip.scale) && clip.scale > 0 ? clip.scale : 1,
    x: Number.isFinite(clip.x) ? clip.x : 0,
    y: Number.isFinite(clip.y) ? clip.y : 0,
  };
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
  const media = getMedia(project, clip.mediaId);
  if (!media) return fail(project, 'Không tìm thấy media');
  if (!trackAcceptsMedia(targetTrack, media)) {
    return fail(project, 'Track đích không tương thích với media');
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
  const media = getMedia(project, clip.mediaId);
  if (!media) return fail(project, 'Không tìm thấy media');

  const end = clipEnd(clip);
  const { prevEnd } = neighborBounds(project, clip);
  // Extending left is limited by sourceIn reaching 0, timeline 0 and previous clip.
  const lower = Math.max(0, clip.start - clip.sourceIn, prevEnd);
  const upper = end - MIN_CLIP_DURATION;
  if (upper < lower - EPS) return fail(project, 'Không đủ chỗ để cắt đầu clip');
  const wanted = Number.isFinite(newStart) ? newStart : clip.start;
  const clamped = clamp(wanted, lower, upper);
  if (Math.abs(clamped - clip.start) < EPS) return ok(project, clipId);

  const delta = clamped - clip.start;
  const duration = end - clamped;
  const sourceIn = clip.sourceIn + delta;
  if (sourceIn < -1e-3) return fail(project, 'Vượt quá biên nguồn media');
  const updated: Clip = {
    ...clip,
    start: clamped,
    duration,
    sourceIn: Math.max(0, sourceIn),
    sourceOut: clip.sourceOut,
  };
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
  return ok(touch({ ...project, clips }), clipId);
}

export function trimClipEnd(project: Project, clipId: string, newEnd: number): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  const media = getMedia(project, clip.mediaId);
  if (!media) return fail(project, 'Không tìm thấy media');

  const { nextStart } = neighborBounds(project, clip);
  const lower = clip.start + MIN_CLIP_DURATION;
  const sourceLimit = clip.start + Math.max(0, media.duration - clip.sourceIn);
  const upper = Math.min(nextStart, sourceLimit);
  if (upper < lower - EPS) return fail(project, 'Không đủ chỗ để kéo dài clip');
  const wanted = Number.isFinite(newEnd) ? newEnd : clipEnd(clip);
  const clamped = clamp(wanted, lower, upper);
  if (Math.abs(clamped - clipEnd(clip)) < EPS) return ok(project, clipId);

  const duration = clamped - clip.start;
  const updated: Clip = {
    ...clip,
    duration,
    sourceOut: clip.sourceIn + duration,
  };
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
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');
  const media = getMedia(project, clip.mediaId);
  if (!media) return fail(project, 'Không tìm thấy media');
  const { nextStart } = neighborBounds(project, clip);

  let sIn = Number.isFinite(sourceIn) ? sourceIn : clip.sourceIn;
  let sOut = Number.isFinite(sourceOut) ? sourceOut : clip.sourceOut;
  sIn = clamp(sIn, 0, media.duration - MIN_CLIP_DURATION);
  sOut = clamp(sOut, sIn + MIN_CLIP_DURATION, media.duration);
  const maxDurationByNext = nextStart - clip.start;
  if (maxDurationByNext < MIN_CLIP_DURATION - EPS) {
    return fail(project, 'Không đủ chỗ cho clip');
  }
  if (sOut - sIn > maxDurationByNext) {
    sOut = sIn + maxDurationByNext;
    if (sOut > media.duration) {
      sOut = media.duration;
      sIn = Math.max(0, sOut - maxDurationByNext);
    }
  }
  const duration = sOut - sIn;
  if (duration < MIN_CLIP_DURATION - EPS) {
    return fail(project, 'Clip quá ngắn');
  }
  if (Math.abs(sIn - clip.sourceIn) < EPS && Math.abs(sOut - clip.sourceOut) < EPS) {
    return ok(project, clipId);
  }
  const updated: Clip = {
    ...clip,
    duration,
    sourceIn: sIn,
    sourceOut: sOut,
  };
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
  const sourceSplit = clip.sourceIn + leftDur;
  const left: Clip = { ...clip, duration: leftDur, sourceOut: sourceSplit };
  const right: Clip = {
    ...clip,
    id: newId('clip'),
    start: atTime,
    duration: rightDur,
    sourceIn: sourceSplit,
    sourceOut: clip.sourceOut,
  };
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
  const media = getMedia(project, clip.mediaId);
  if (!media) return fail(project, 'Không tìm thấy media');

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

/** Updates presentation properties (volume/opacity/scale/position). */
export function updateClip(
  project: Project,
  clipId: string,
  patch: Partial<Pick<Clip, 'volume' | 'opacity' | 'scale' | 'x' | 'y'>>,
): OpResult {
  const clip = getClip(project, clipId);
  if (!clip) return fail(project, 'Không tìm thấy clip');
  const track = getTrack(project, clip.trackId);
  if (track?.locked) return fail(project, 'Track đang khóa');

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
  const clips = project.clips.map((c) => (c.id === clipId ? updated : c));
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
    if (!trackAcceptsMedia(track, { kind })) {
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
    const sourceIn = Math.min(Math.max(0, clip.sourceIn), maxSourceIn);
    const duration = Math.max(MIN_CLIP_DURATION, Math.min(clip.duration, info.duration - sourceIn));
    return {
      ...clip,
      sourceIn,
      duration,
      sourceOut: sourceIn + duration,
    };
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
  if (t.kind !== 'video' && t.kind !== 'audio') {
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

function validateClip(raw: unknown, mediaIds: Set<string>, trackIds: Map<string, TrackKind>): Clip {
  if (!raw || typeof raw !== 'object') throw new Error('Clip không hợp lệ');
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id) throw new Error('Clip thiếu id');
  if (typeof c.mediaId !== 'string' || !mediaIds.has(c.mediaId)) {
    throw new Error('Clip tham chiếu media không tồn tại');
  }
  if (typeof c.trackId !== 'string' || !trackIds.has(c.trackId)) {
    throw new Error('Clip tham chiếu track không tồn tại');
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
  return {
    id: c.id,
    mediaId: c.mediaId,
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
  };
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
  if (p.schemaVersion !== PROJECT_SCHEMA_VERSION) {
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
  if (!Array.isArray(p.media)) throw new Error('Danh sách media không hợp lệ');
  if (!Array.isArray(p.tracks)) throw new Error('Danh sách track không hợp lệ');
  if (!Array.isArray(p.clips)) throw new Error('Danh sách clip không hợp lệ');

  const media = p.media.map(validateMedia);
  const tracks = p.tracks.map(validateTrack);
  const mediaIds = new Set<string>();
  for (const m of media) {
    if (mediaIds.has(m.id)) throw new Error(`Media id trùng: ${m.id}`);
    mediaIds.add(m.id);
  }
  const trackIds = new Map<string, TrackKind>();
  for (const t of tracks) {
    if (trackIds.has(t.id)) throw new Error(`Track id trùng: ${t.id}`);
    trackIds.set(t.id, t.kind);
  }
  const clips = p.clips.map((c) => validateClip(c, mediaIds, trackIds));
  const clipIds = new Set<string>();
  for (const c of clips) {
    if (clipIds.has(c.id)) throw new Error(`Clip id trùng: ${c.id}`);
    clipIds.add(c.id);
  }
  // Validate track compatibility for every clip.
  const mediaById = new Map(media.map((m) => [m.id, m]));
  for (const c of clips) {
    const track = tracks.find((t) => t.id === c.trackId)!;
    const asset = mediaById.get(c.mediaId)!;
    if (!trackAcceptsMedia(track, asset)) {
      throw new Error('Clip không tương thích với track');
    }
  }

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    canvas: {
      width: canvasRaw.width as number,
      height: canvasRaw.height as number,
      fps: canvasRaw.fps as number,
    },
    media,
    tracks,
    clips,
  };
}
