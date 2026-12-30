import { describe, expect, it } from 'vitest';
import {
  PIP_MARGIN,
  pipPlacement,
  webcamClipOverrides,
  webcamTimelineStart,
  addClip,
  addMedia,
  clipAtTime,
  defaultClip,
  defaultTextClip,
  clipsAtTime,
  clipsOnTrack,
  createProject,
  deleteClip,
  deserializeProject,
  duplicateClip,
  findFreeStart,
  getClip,
  hasOverlap,
  moveClip,
  projectDuration,
  relinkMedia,
  removeMedia,
  serializeProject,
  setClipSourceRange,
  setClipSpeed,
  splitClip,
  trimClipEnd,
  trimClipStart,
  updateClip,
  updateTrack,
  adjacentNextClip,
  clipFadeIn,
  clipFadeOut,
  clipSpeed,
  incomingTransitionDuration,
  transitionDuration,
  type Clip,
  type MediaAsset,
  type Project,
  clipEffects,
  hasClipEffects,
  normalizeHexColor,
} from './project';

const VIDEO: MediaAsset = {
  id: 'm-video',
  path: '/samples/video.mp4',
  name: 'video.mp4',
  kind: 'video',
  duration: 10,
  width: 1920,
  height: 1080,
  hasAudio: true,
};

const AUDIO: MediaAsset = {
  id: 'm-audio',
  path: '/samples/audio.wav',
  name: 'audio.wav',
  kind: 'audio',
  duration: 20,
  width: 0,
  height: 0,
  hasAudio: true,
};

const IMAGE: MediaAsset = {
  id: 'm-image',
  path: '/samples/pic.png',
  name: 'pic.png',
  kind: 'image',
  duration: 5,
  width: 800,
  height: 600,
  hasAudio: false,
};

function makeClip(overrides: Partial<Clip> = {}): Clip {
  return {
    id: 'c1',
    mediaId: 'm-video',
    trackId: 'V1',
    start: 0,
    duration: 4,
    sourceIn: 0,
    sourceOut: 4,
    volume: 1,
    opacity: 1,
    scale: 1,
    x: 0,
    y: 0,
    ...overrides,
  };
}

function baseProject(): Project {
  let p = createProject('Test', new Date('2026-01-01T00:00:00Z'), 'proj-1');
  p = addMedia(p, VIDEO);
  p = addMedia(p, AUDIO);
  p = addMedia(p, IMAGE);
  return p;
}

function withClip(p: Project, clip: Clip): Project {
  const r = addClip(p, clip);
  expect(r.ok).toBe(true);
  return r.project;
}

describe('createProject', () => {
  it('creates schema v2 with 1920x1080@30 and T1/V2/V1/A1 tracks', () => {
    const p = createProject('Demo', new Date('2026-01-01T00:00:00Z'), 'p1');
    expect(p.schemaVersion).toBe(2);
    expect(p.id).toBe('p1');
    expect(p.name).toBe('Demo');
    expect(p.canvas).toEqual({ width: 1920, height: 1080, fps: 30 });
    expect(p.media).toEqual([]);
    expect(p.clips).toEqual([]);
    expect(p.tracks.map((t) => [t.id, t.kind, t.name])).toEqual([
      ['T1', 'text', 'T1'],
      ['V2', 'video', 'V2'],
      ['V1', 'video', 'V1'],
      ['A1', 'audio', 'A1'],
    ]);
    expect(p.tracks.every((t) => !t.locked && !t.muted)).toBe(true);
  });
});

describe('text clips', () => {
  function withText(p: Project, overrides: Partial<Clip> = {}): { project: Project; clipId: string } {
    const draft = defaultTextClip('T1', 1, p.canvas, { text: 'Xin chào', ...overrides });
    const r = addClip(p, draft);
    expect(r.ok, r.error).toBe(true);
    return { project: r.project, clipId: r.clipId! };
  }

  it('creates a text clip with subtitle defaults and no media requirement', () => {
    const p = createProject('Text', new Date('2026-01-01T00:00:00Z'), 'p-text');
    const draft = defaultTextClip('T1', 0, p.canvas, { text: 'Xin chào\nViệt Nam' });
    expect(draft.kind).toBe('text');
    expect(draft.mediaId).toBeUndefined();
    expect(draft.fontFamily).toBe('DejaVu Sans');
    expect(draft.fontSize).toBe(48);
    expect(draft.color).toBe('#ffffff');
    expect(draft.outlineColor).toBe('#000000');
    expect(draft.align).toBe('center');
    expect(draft.y).toBe(420);
    expect(draft.x).toBe(0);
    expect(draft.duration).toBe(3);
    const r = addClip(p, draft);
    expect(r.ok, r.error).toBe(true);
    expect(r.project.clips).toHaveLength(1);
    expect(r.project.clips[0].text).toBe('Xin chào\nViệt Nam');
  });

  it('supports add/move/trim/split/duplicate/delete and rejects overlap', () => {
    const p0 = createProject('Text', new Date('2026-01-01T00:00:00Z'), 'p-text2');
    const a = withText(p0, { id: 't1', start: 1, duration: 3 });
    let p = a.project;

    // Reject overlap on the same text track and reject video/audio tracks.
    const overlap = addClip(p, defaultTextClip('T1', 2, p.canvas, { id: 't-overlap', text: 'Trùng' }));
    expect(overlap.ok).toBe(false);
    const wrongTrack = addClip(p, defaultTextClip('V1', 5, p.canvas, { id: 't-wrong', text: 'Sai' }));
    expect(wrongTrack.ok).toBe(false);

    // Move forward, trim start/end.
    let r = moveClip(p, 't1', 'T1', 2);
    expect(r.ok).toBe(true);
    p = r.project;
    r = trimClipStart(p, 't1', 3);
    expect(r.ok).toBe(true);
    p = r.project;
    expect(getClip(p, 't1')!.start).toBe(3);
    expect(getClip(p, 't1')!.duration).toBeCloseTo(2);
    r = trimClipEnd(p, 't1', 6);
    expect(r.ok).toBe(true);
    p = r.project;
    expect(getClip(p, 't1')!.duration).toBeCloseTo(3);

    // Split copies text fields to both halves.
    r = splitClip(p, 't1', 4.5);
    expect(r.ok).toBe(true);
    p = r.project;
    expect(p.clips).toHaveLength(2);
    expect(p.clips.every((c) => c.text === 'Xin chào' && c.kind === 'text')).toBe(true);
    const right = p.clips.find((c) => c.id !== 't1')!;
    expect(right.start).toBe(4.5);

    // Move the right half to a free gap, then duplicate and delete.
    r = moveClip(p, right.id, 'T1', 10);
    expect(r.ok).toBe(true);
    p = r.project;
    r = duplicateClip(p, 't1');
    expect(r.ok).toBe(true);
    p = r.project;
    expect(p.clips).toHaveLength(3);
    expect(getClip(p, r.clipId!)!.kind).toBe('text');
    r = deleteClip(p, 't1');
    expect(r.ok).toBe(true);
    expect(r.project.clips.some((c) => c.id === 't1')).toBe(false);
  });

  it('updateClip clamps text style fields', () => {
    const p0 = createProject('Text', new Date('2026-01-01T00:00:00Z'), 'p-text3');
    const { project, clipId } = withText(p0, { id: 't1' });
    const r = updateClip(project, clipId, {
      text: 'Dòng 1\nDòng 2',
      fontFamily: 'Liberation Sans',
      fontSize: 9999,
      color: '#ff0000',
      outlineColor: '#00ff00',
      outlineWidth: 99,
      backgroundColor: '#0000ff',
      backgroundOpacity: 2,
      bold: true,
      align: 'right',
      x: 120,
      y: -40,
      opacity: 0.5,
    });
    expect(r.ok).toBe(true);
    const c = getClip(r.project, clipId)!;
    expect(c.text).toBe('Dòng 1\nDòng 2');
    expect(c.fontFamily).toBe('Liberation Sans');
    expect(c.fontSize).toBe(400);
    expect(c.color).toBe('#ff0000');
    expect(c.outlineColor).toBe('#00ff00');
    expect(c.outlineWidth).toBe(50);
    expect(c.backgroundColor).toBe('#0000ff');
    expect(c.backgroundOpacity).toBe(1);
    expect(c.bold).toBe(true);
    expect(c.align).toBe('right');
    expect(c.x).toBe(120);
    expect(c.y).toBe(-40);
    expect(c.opacity).toBe(0.5);
  });
});

describe('media bin operations', () => {
  it('adds media and removes media together with its clips', () => {
    let p = baseProject();
    expect(p.media.map((m) => m.id)).toEqual(['m-video', 'm-audio', 'm-image']);
    p = withClip(p, makeClip());
    p = withClip(p, makeClip({ id: 'c2', mediaId: 'm-audio', trackId: 'A1' }));
    expect(p.clips).toHaveLength(2);
    p = removeMedia(p, 'm-video');
    expect(p.media.map((m) => m.id)).toEqual(['m-audio', 'm-image']);
    expect(p.clips.map((c) => c.id)).toEqual(['c2']);
  });
});

describe('addClip', () => {
  it('adds a clip and rejects same-track overlap and incompatible tracks', () => {
    const p = baseProject();
    const r1 = addClip(p, makeClip());
    expect(r1.ok).toBe(true);
    expect(r1.project.clips).toHaveLength(1);

    const overlap = addClip(r1.project, makeClip({ id: 'c2', start: 3.5, duration: 2 }));
    expect(overlap.ok).toBe(false);
    expect(overlap.project.clips).toHaveLength(1);

    // Adjacent (touching) clips are allowed.
    const adjacent = addClip(r1.project, makeClip({ id: 'c3', start: 4, duration: 2 }));
    expect(adjacent.ok).toBe(true);
    expect(adjacent.project.clips).toHaveLength(2);

    // Audio media on V1 is rejected; audio clip on A1 is accepted.
    const wrongTrack = addClip(r1.project, makeClip({ id: 'c4', mediaId: 'm-audio', trackId: 'V1' }));
    expect(wrongTrack.ok).toBe(false);
    const audioClip = addClip(
      r1.project,
      makeClip({ id: 'c5', mediaId: 'm-audio', trackId: 'A1', duration: 5, sourceOut: 5 }),
    );
    expect(audioClip.ok).toBe(true);
  });

  it('clamps start to >= 0 on add', () => {
    const p = baseProject();
    const r = addClip(p, makeClip({ start: -5 }));
    expect(r.ok).toBe(true);
    expect(r.project.clips[0].start).toBe(0);
  });
});

describe('moveClip', () => {
  it('clamps start >= 0', () => {
    const p = withClip(baseProject(), makeClip());
    const r = moveClip(p, 'c1', 'V1', -3);
    expect(r.ok).toBe(true);
    expect(getClip(r.project, 'c1')!.start).toBe(0);
  });

  it('rejects overlap deterministically without changing the project', () => {
    let p = withClip(baseProject(), makeClip({ id: 'c1', start: 0, duration: 4 }));
    p = withClip(p, makeClip({ id: 'c2', start: 5, duration: 2 }));
    const r = moveClip(p, 'c1', 'V1', 3);
    expect(r.ok).toBe(false);
    expect(r.project).toBe(p);
    // Moving to a free spot succeeds.
    const ok = moveClip(p, 'c1', 'V1', 8);
    expect(ok.ok).toBe(true);
    expect(getClip(ok.project, 'c1')!.start).toBe(8);
  });

  it('moves between compatible video tracks and rejects audio track', () => {
    const p = withClip(baseProject(), makeClip());
    const toOverlay = moveClip(p, 'c1', 'V2', 2);
    expect(toOverlay.ok).toBe(true);
    expect(getClip(toOverlay.project, 'c1')!.trackId).toBe('V2');
    const toAudio = moveClip(toOverlay.project, 'c1', 'A1', 2);
    expect(toAudio.ok).toBe(false);
    expect(toAudio.project).toBe(toOverlay.project);
  });

  it('rejects moving clips on a locked track', () => {
    const p = withClip(baseProject(), makeClip());
    const locked = updateTrack(p, 'V1', { locked: true }).project;
    expect(moveClip(locked, 'c1', 'V1', 2).ok).toBe(false);
    expect(deleteClip(locked, 'c1').ok).toBe(false);
  });
});

describe('trimClipStart / trimClipEnd', () => {
  it('trim start respects sourceIn lower bound and minimum duration', () => {
    let p = withClip(baseProject(), makeClip({ start: 2, duration: 6, sourceIn: 1, sourceOut: 7 }));
    // Can extend left at most 1s (sourceIn -> 0).
    let r = trimClipStart(p, 'c1', 0);
    expect(r.ok).toBe(true);
    let c = getClip(r.project, 'c1')!;
    expect(c.start).toBe(1);
    expect(c.sourceIn).toBe(0);
    expect(c.duration).toBe(7);
    expect(c.sourceOut).toBe(7);

    // Trim rightwards to minimum duration.
    r = trimClipStart(r.project, 'c1', 100);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.start).toBeCloseTo(8 - 0.1);
    expect(c.duration).toBeCloseTo(0.1);
    expect(c.sourceOut).toBeCloseTo(7);
  });

  it('trim start respects previous clip on the same track', () => {
    let p = withClip(baseProject(), makeClip({ id: 'c1', start: 0, duration: 2 }));
    p = withClip(p, makeClip({ id: 'c2', start: 2, duration: 4, sourceIn: 0, sourceOut: 4 }));
    const r = trimClipStart(p, 'c2', 0);
    expect(r.ok).toBe(true);
    expect(getClip(r.project, 'c2')!.start).toBe(2);
    expect(getClip(r.project, 'c2')!.duration).toBe(4);
  });

  it('trim end respects source bounds and next clip', () => {
    let p = withClip(baseProject(), makeClip({ sourceIn: 6, duration: 2, sourceOut: 8 }));
    // Media is 10s, sourceIn 6 => max duration 4s.
    let r = trimClipEnd(p, 'c1', 20);
    expect(r.ok).toBe(true);
    let c = getClip(r.project, 'c1')!;
    expect(c.duration).toBeCloseTo(4);
    expect(c.sourceOut).toBeCloseTo(10);

    p = withClip(r.project, makeClip({ id: 'c2', start: 6, duration: 2 }));
    r = trimClipEnd(p, 'c1', 9);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.duration).toBeCloseTo(6 - 0 - 2);
    expect(c.sourceOut).toBeCloseTo(c.sourceIn + c.duration);

    // Minimum duration enforced.
    r = trimClipEnd(r.project, 'c1', 0.01);
    expect(r.ok).toBe(true);
    expect(getClip(r.project, 'c1')!.duration).toBeCloseTo(0.1);
  });

  it('setClipSourceRange respects bounds, min duration and next clip', () => {
    const p = withClip(baseProject(), makeClip({ id: 'c1', start: 0, duration: 4 }));
    let r = setClipSourceRange(p, 'c1', 2, 9);
    expect(r.ok).toBe(true);
    let c = getClip(r.project, 'c1')!;
    expect(c.sourceIn).toBe(2);
    expect(c.sourceOut).toBe(9);
    expect(c.duration).toBe(7);

    r = setClipSourceRange(r.project, 'c1', -5, 50);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.sourceIn).toBe(0);
    expect(c.sourceOut).toBe(10);
    expect(c.duration).toBe(10);

    r = setClipSourceRange(p, 'c1', 5, 5.02);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.duration).toBeCloseTo(0.1);
  });
});

describe('splitClip', () => {
  it('splits a clip inside at the playhead with continuous source range', () => {
    const p = withClip(baseProject(), makeClip({ start: 2, duration: 6, sourceIn: 1, sourceOut: 7 }));
    const r = splitClip(p, 'c1', 5);
    expect(r.ok).toBe(true);
    expect(r.project.clips).toHaveLength(2);
    const clips = clipsOnTrack(r.project, 'V1');
    expect(clips[0].id).toBe('c1');
    expect(clips[0].start).toBe(2);
    expect(clips[0].duration).toBe(3);
    expect(clips[0].sourceIn).toBe(1);
    expect(clips[0].sourceOut).toBe(4);
    expect(clips[1].start).toBe(5);
    expect(clips[1].duration).toBe(3);
    expect(clips[1].sourceIn).toBe(4);
    expect(clips[1].sourceOut).toBe(7);
    expect(r.clipId).toBe(clips[1].id);
  });

  it('rejects split outside the clip or too close to edges', () => {
    const p = withClip(baseProject(), makeClip({ start: 2, duration: 4 }));
    expect(splitClip(p, 'c1', 1).ok).toBe(false);
    expect(splitClip(p, 'c1', 2).ok).toBe(false);
    expect(splitClip(p, 'c1', 6).ok).toBe(false);
    expect(splitClip(p, 'c1', 7).ok).toBe(false);
    expect(splitClip(p, 'c1', 2.05).ok).toBe(false);
    expect(splitClip(p, 'missing', 3).ok).toBe(false);
  });
});

describe('deleteClip / duplicateClip', () => {
  it('deletes selected clip', () => {
    const p = withClip(baseProject(), makeClip());
    const r = deleteClip(p, 'c1');
    expect(r.ok).toBe(true);
    expect(r.project.clips).toHaveLength(0);
    expect(deleteClip(r.project, 'c1').ok).toBe(false);
  });

  it('duplicates into the first free gap after the clip', () => {
    let p = withClip(baseProject(), makeClip({ id: 'c1', start: 0, duration: 3 }));
    p = withClip(p, makeClip({ id: 'c2', start: 3, duration: 2 }));
    const r = duplicateClip(p, 'c1');
    expect(r.ok).toBe(true);
    expect(r.project.clips).toHaveLength(3);
    const copy = getClip(r.project, r.clipId!)!;
    expect(copy.id).not.toBe('c1');
    expect(copy.start).toBe(5);
    expect(copy.duration).toBe(3);
    expect(copy.mediaId).toBe('m-video');
    expect(r.project.clips.filter((c) => c.id !== 'c2')).toHaveLength(2);
  });
});

describe('helpers', () => {
  it('clipAtTime, clipsAtTime, projectDuration, findFreeStart, hasOverlap', () => {
    let p = withClip(baseProject(), makeClip({ id: 'c1', start: 1, duration: 3 }));
    p = withClip(p, makeClip({ id: 'c2', mediaId: 'm-audio', trackId: 'A1', start: 0, duration: 6, sourceOut: 6 }));
    expect(clipAtTime(p, 'V1', 0.9)).toBeNull();
    expect(clipAtTime(p, 'V1', 1)?.id).toBe('c1');
    expect(clipAtTime(p, 'V1', 3.99)?.id).toBe('c1');
    expect(clipAtTime(p, 'V1', 4)).toBeNull();
    expect(clipsAtTime(p, 2).map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(projectDuration(p)).toBe(6);
    expect(hasOverlap(p, 'V1', 1, 2)).toBe(true);
    expect(hasOverlap(p, 'V1', 1, 2, 'c1')).toBe(false);
    expect(findFreeStart(p, 'V1', 1, 3)).toBe(4);
    expect(findFreeStart(p, 'V1', 0, 1)).toBe(0);
  });

  it('updateClip clamps presentation properties', () => {
    const p = withClip(baseProject(), makeClip());
    const r = updateClip(p, 'c1', { volume: 2, opacity: -1, scale: 0, x: 10, y: -20 });
    expect(r.ok).toBe(true);
    const c = getClip(r.project, 'c1')!;
    expect(c.volume).toBe(1);
    expect(c.opacity).toBe(0);
    expect(c.scale).toBe(0.01);
    expect(c.x).toBe(10);
    expect(c.y).toBe(-20);
    expect(updateClip(p, 'missing', { volume: 0.5 }).ok).toBe(false);
  });
});

describe('relinkMedia', () => {
  it('updates path/metadata and clamps clips to the new duration', () => {
    let p = withClip(baseProject(), makeClip({ start: 0, duration: 8, sourceIn: 1, sourceOut: 9 }));
    const r = relinkMedia(p, 'm-video', {
      path: '/moved/video.mp4',
      name: 'video.mp4',
      duration: 4,
      width: 1280,
      height: 720,
      hasAudio: false,
      thumbnailPath: '/tmp/thumb.jpg',
    });
    expect(r.ok).toBe(true);
    const m = r.project.media.find((x) => x.id === 'm-video')!;
    expect(m.path).toBe('/moved/video.mp4');
    expect(m.duration).toBe(4);
    expect(m.width).toBe(1280);
    expect(m.hasAudio).toBe(false);
    expect(m.thumbnailPath).toBe('/tmp/thumb.jpg');
    const c = getClip(r.project, 'c1')!;
    expect(c.sourceIn).toBe(1);
    expect(c.duration).toBeCloseTo(3);
    expect(c.sourceOut).toBeCloseTo(4);
  });

  it('rejects incompatible media kind for a track and missing media', () => {
    const p = withClip(baseProject(), makeClip());
    const bad = relinkMedia(p, 'm-video', {
      path: '/tmp/audio.wav',
      kind: 'audio',
      duration: 10,
      width: 0,
      height: 0,
      hasAudio: true,
    });
    expect(bad.ok).toBe(false);
    expect(bad.project).toBe(p);
    expect(relinkMedia(p, 'missing', {
      path: '/tmp/x.mp4',
      duration: 5,
      width: 100,
      height: 100,
      hasAudio: false,
    }).ok).toBe(false);
  });
});

describe('serialize / deserialize', () => {
  it('round-trips a project with media, tracks and clips', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1' }));
    p = updateTrack(p, 'V2', { muted: true }).project;
    p = updateClip(p, 'c1', { opacity: 0.75, scale: 0.5, x: 12, y: -4 }).project;
    const json = serializeProject(p);
    const back = deserializeProject(json);
    expect(back).toEqual(p);
    expect(back.schemaVersion).toBe(2);
  });

  it('round-trips a project with text clips', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1' }));
    const draft = defaultTextClip('T1', 1, p.canvas, {
      id: 't1',
      text: 'Xin chào\nViệt Nam',
      bold: true,
      color: '#ffe066',
      outlineWidth: 4,
      backgroundOpacity: 0.5,
      align: 'left',
      x: 50,
      y: 300,
      opacity: 0.8,
    });
    const added = addClip(p, draft);
    expect(added.ok, added.error).toBe(true);
    p = added.project;
    const json = serializeProject(p);
    const back = deserializeProject(json);
    expect(back).toEqual(p);
    expect(back.schemaVersion).toBe(2);
    const text = back.clips.find((c) => c.id === 't1')!;
    expect(text.kind).toBe('text');
    expect(text.mediaId).toBeUndefined();
    expect(text.text).toBe('Xin chào\nViệt Nam');
  });

  it('migrates a v1 project to v2 by adding an empty T1 text track', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', start: 1, duration: 3 }));
    const v2 = JSON.parse(serializeProject(p));
    const v1 = {
      ...v2,
      schemaVersion: 1,
      tracks: v2.tracks.filter((t: { kind: string }) => t.kind !== 'text'),
      clips: v2.clips.map((c: Record<string, unknown>) => {
        const { kind, ...rest } = c;
        void kind;
        return rest;
      }),
    };
    const migrated = deserializeProject(JSON.stringify(v1));
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.tracks.map((t) => [t.id, t.kind])).toEqual([
      ['T1', 'text'],
      ['V2', 'video'],
      ['V1', 'video'],
      ['A1', 'audio'],
    ]);
    expect(migrated.clips).toHaveLength(1);
    expect(migrated.clips[0].id).toBe('c1');
    expect(migrated.clips[0].mediaId).toBe('m-video');
    expect(migrated.clips[0].kind).toBe('media');
    // A migrated project can be serialized and loaded again unchanged.
    expect(deserializeProject(serializeProject(migrated))).toEqual(migrated);
  });

  it('rejects invalid schema version, bad JSON and dangling references', () => {
    const p = baseProject();
    const obj = JSON.parse(serializeProject(p));
    expect(() => deserializeProject(JSON.stringify({ ...obj, schemaVersion: 3 }))).toThrow(/schema/i);
    expect(() => deserializeProject('{bad json')).toThrow(/JSON/);
    expect(() =>
      deserializeProject(
        JSON.stringify({ ...obj, clips: [{ ...makeClip(), mediaId: 'does-not-exist' }] }),
      ),
    ).toThrow(/media/i);
    expect(() =>
      deserializeProject(JSON.stringify({ ...obj, media: [{ ...VIDEO, kind: 'bogus' }] })),
    ).toThrow(/kind/i);
  });
});

describe('slice 2B: speed, fades and transitions', () => {
  it('fills defaults for new clips and old project files', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1' }));
    const c = getClip(p, 'c1')!;
    expect(c.speed).toBe(1);
    expect(c.fadeIn).toBe(0);
    expect(c.fadeOut).toBe(0);
    expect(c.transitionToNext).toBe(0);
    // Old project JSON without the new optional fields loads with defaults.
    const raw = JSON.parse(serializeProject(p));
    for (const clip of raw.clips) {
      delete clip.speed;
      delete clip.fadeIn;
      delete clip.fadeOut;
      delete clip.transitionToNext;
    }
    const loaded = deserializeProject(JSON.stringify(raw));
    const lc = loaded.clips[0];
    expect(lc.speed).toBe(1);
    expect(lc.fadeIn).toBe(0);
    expect(lc.fadeOut).toBe(0);
    expect(lc.transitionToNext).toBe(0);
    expect(clipSpeed(lc)).toBe(1);
    // Out-of-range stored values are clamped on load.
    raw.clips[0].speed = 99;
    raw.clips[0].fadeIn = 50;
    raw.clips[0].fadeOut = -3;
    raw.clips[0].transitionToNext = 99;
    const clamped = deserializeProject(JSON.stringify(raw));
    expect(clamped.clips[0].speed).toBe(4);
    expect(clamped.clips[0].fadeIn).toBe(2);
    expect(clamped.clips[0].fadeOut).toBe(0);
    expect(clamped.clips[0].transitionToNext).toBe(2);
  });

  it('speed change keeps source span and recomputes timeline duration', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', start: 1, duration: 4, sourceIn: 2, sourceOut: 6 }));
    let r = setClipSpeed(p, 'c1', 2);
    expect(r.ok).toBe(true);
    let c = getClip(r.project, 'c1')!;
    expect(c.start).toBe(1);
    expect(c.speed).toBe(2);
    expect(c.duration).toBeCloseTo(2);
    expect(c.sourceIn).toBe(2);
    expect(c.sourceOut).toBeCloseTo(6);
    // Slower: source span 4 at 0.5x => 8s timeline (no next clip).
    r = setClipSpeed(r.project, 'c1', 0.5);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.speed).toBe(0.5);
    expect(c.duration).toBeCloseTo(8);
    expect(c.sourceOut).toBeCloseTo(6);
    // Speed is clamped to 0.25..4.
    r = setClipSpeed(r.project, 'c1', 10);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.speed).toBe(4);
    expect(c.duration).toBeCloseTo(1);
    r = setClipSpeed(r.project, 'c1', 0.01);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.speed).toBe(0.25);
    expect(c.duration).toBeCloseTo(16);
  });

  it('speed change clamps to free space before the next clip and rejects too-short results', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', start: 0, duration: 4, sourceIn: 0, sourceOut: 4 }));
    p = withClip(p, makeClip({ id: 'c2', start: 6, duration: 2, sourceIn: 0, sourceOut: 2 }));
    const r = setClipSpeed(p, 'c1', 0.5);
    expect(r.ok).toBe(true);
    const c = getClip(r.project, 'c1')!;
    expect(c.speed).toBe(0.5);
    expect(c.duration).toBeCloseTo(6);
    expect(c.sourceOut).toBeCloseTo(3);
    expect(hasOverlap(r.project, 'V1', 0, 6, 'c1')).toBe(false);
    // A 0.2s clip at 4x would be 0.05s < MIN_CLIP_DURATION => rejected.
    let p2 = baseProject();
    p2 = withClip(p2, makeClip({ id: 'c1', start: 0, duration: 0.2, sourceIn: 0, sourceOut: 0.2 }));
    const bad = setClipSpeed(p2, 'c1', 4);
    expect(bad.ok).toBe(false);
    expect(bad.project).toBe(p2);
  });

  it('trimming keeps speed and adjusts sourceIn/sourceOut accordingly', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', start: 0, duration: 2, sourceIn: 0, sourceOut: 4, speed: 2 }));
    let r = trimClipEnd(p, 'c1', 3);
    expect(r.ok).toBe(true);
    let c = getClip(r.project, 'c1')!;
    expect(c.duration).toBeCloseTo(3);
    expect(c.speed).toBe(2);
    expect(c.sourceIn).toBe(0);
    expect(c.sourceOut).toBeCloseTo(6);
    r = trimClipStart(r.project, 'c1', 0.5);
    expect(r.ok).toBe(true);
    c = getClip(r.project, 'c1')!;
    expect(c.start).toBeCloseTo(0.5);
    expect(c.duration).toBeCloseTo(2.5);
    expect(c.speed).toBe(2);
    expect(c.sourceIn).toBeCloseTo(1);
    expect(c.sourceOut).toBeCloseTo(6);
    // Source limit is in source time: sourceIn=8, speed 2 => max 1s timeline.
    let p2 = baseProject();
    p2 = withClip(p2, makeClip({ id: 'c1', start: 0, duration: 1, sourceIn: 8, sourceOut: 10, speed: 2 }));
    const r2 = trimClipEnd(p2, 'c1', 5);
    expect(r2.ok).toBe(true);
    const c2 = getClip(r2.project, 'c1')!;
    expect(c2.duration).toBeCloseTo(1);
    expect(c2.sourceOut).toBeCloseTo(10);
  });

  it('split keeps speed, fadeIn on left, fadeOut on right and transition with the boundary owner', () => {
    let p = baseProject();
    p = withClip(
      p,
      makeClip({
        id: 'c1',
        start: 0,
        duration: 4,
        sourceIn: 0,
        sourceOut: 8,
        speed: 2,
        fadeIn: 0.5,
        fadeOut: 1,
        transitionToNext: 1,
      }),
    );
    const r = splitClip(p, 'c1', 1.5);
    expect(r.ok).toBe(true);
    const clips = clipsOnTrack(r.project, 'V1');
    expect(clips).toHaveLength(2);
    const [left, right] = clips;
    expect(left.duration).toBeCloseTo(1.5);
    expect(left.sourceIn).toBe(0);
    expect(left.sourceOut).toBeCloseTo(3);
    expect(left.speed).toBe(2);
    expect(left.fadeIn).toBeCloseTo(0.5);
    expect(left.fadeOut).toBe(0);
    expect(left.transitionToNext).toBe(0);
    expect(right.start).toBeCloseTo(1.5);
    expect(right.duration).toBeCloseTo(2.5);
    expect(right.sourceIn).toBeCloseTo(3);
    expect(right.sourceOut).toBeCloseTo(8);
    expect(right.speed).toBe(2);
    expect(right.fadeIn).toBe(0);
    expect(right.fadeOut).toBeCloseTo(1);
    expect(right.transitionToNext).toBeCloseTo(1);
    // Round-trip preserves the new fields.
    expect(deserializeProject(serializeProject(r.project))).toEqual(r.project);
  });

  it('clamps fades to half the duration each (sum <= duration) and transition to duration/2', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', start: 0, duration: 2, sourceIn: 0, sourceOut: 2 }));
    let c = updateClip(p, 'c1', { fadeIn: 5, fadeOut: 5 }).project.clips[0];
    expect(c.fadeIn).toBeCloseTo(1);
    expect(c.fadeOut).toBeCloseTo(1);
    expect(c.fadeIn! + c.fadeOut!).toBeLessThanOrEqual(2);
    c = updateClip(p, 'c1', { fadeIn: -2, fadeOut: 0.3 }).project.clips[0];
    expect(c.fadeIn).toBe(0);
    expect(c.fadeOut).toBeCloseTo(0.3);
    c = updateClip(p, 'c1', { transitionToNext: 99 }).project.clips[0];
    expect(c.transitionToNext).toBeCloseTo(1);
    // Trim shorter clamps existing fades/transition too.
    const trimmed = trimClipEnd(p, 'c1', 1).project.clips[0];
    expect(trimmed.duration).toBeCloseTo(1);
    expect(trimmed.fadeIn).toBeLessThanOrEqual(0.5 + 1e-9);
    expect(clipFadeIn(trimmed)).toBeLessThanOrEqual(0.5 + 1e-9);
    expect(clipFadeOut(trimmed)).toBeLessThanOrEqual(0.5 + 1e-9);
  });

  it('detects adjacent video clips and clamps transition to min(A,B)/2; ignores non-adjacent', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'a', start: 0, duration: 4, sourceIn: 0, sourceOut: 4 }));
    p = withClip(p, makeClip({ id: 'b', start: 4, duration: 1, sourceIn: 0, sourceOut: 1 }));
    let r = updateClip(p, 'a', { transitionToNext: 3 });
    expect(r.ok).toBe(true);
    p = r.project;
    const a = getClip(p, 'a')!;
    const b = getClip(p, 'b')!;
    expect(adjacentNextClip(p, a)?.id).toBe('b');
    expect(adjacentNextClip(p, b)).toBeNull();
    // Stored value is clamped to A.duration/2; effective clamps to min(A,B)/2 = 0.5.
    expect(a.transitionToNext).toBeCloseTo(2);
    expect(transitionDuration(p, a)).toBeCloseTo(0.5);
    expect(incomingTransitionDuration(p, b)).toBeCloseTo(0.5);
    // Non-adjacent: gap makes the transition inactive.
    const movedRes = moveClip(p, 'b', 'V1', 5);
    expect(movedRes.ok).toBe(true);
    const moved = movedRes.project;
    const aGap = getClip(moved, 'a')!;
    const bMoved = getClip(moved, 'b')!;
    expect(adjacentNextClip(moved, aGap)).toBeNull();
    expect(transitionDuration(moved, aGap)).toBe(0);
    expect(incomingTransitionDuration(moved, bMoved)).toBe(0);
    // Text clip: transition ignored.
    let tp = baseProject();
    const t = addClip(tp, defaultTextClip('T1', 0, tp.canvas, { text: 'Hi', duration: 2 }));
    expect(t.ok).toBe(true);
    tp = t.project;
    const tu = updateClip(tp, tp.clips[0].id, { transitionToNext: 1 }).project;
    expect(tu.clips[0].transitionToNext).toBe(0);
    expect(transitionDuration(tu, tu.clips[0])).toBe(0);
  });
});

describe('clip effects (crop, rotation, colour, rounded corners/border)', () => {
  it('defaults to no effect on new clips and exposes effective effects', () => {
    const c = makeClip();
    expect(clipEffects({})).toEqual({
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
      borderColor: '#ffffff',
    });
    expect(hasClipEffects(c)).toBe(false);
    const created = defaultClip(VIDEO, 'V1', 0);
    expect(created.cropLeft).toBe(0);
    expect(created.contrast).toBe(1);
    expect(created.saturation).toBe(1);
    expect(created.borderColor).toBe('#ffffff');
  });

  it('clamps every effect field in updateClip', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', duration: 4, sourceIn: 0, sourceOut: 4 }));
    const r = updateClip(p, 'c1', {
      cropLeft: 0.9,
      cropRight: -1,
      cropTop: 0.2,
      cropBottom: 0.45,
      rotation: 300,
      brightness: -5,
      contrast: 9,
      saturation: -2,
      cornerRadius: 999,
      borderWidth: 100,
      borderColor: '#ABC',
    });
    expect(r.ok).toBe(true);
    const c = getClip(r.project, 'c1')!;
    expect(c.cropLeft).toBeCloseTo(0.45);
    expect(c.cropRight).toBe(0);
    expect(c.cropTop).toBeCloseTo(0.2);
    expect(c.cropBottom).toBeCloseTo(0.45);
    expect(c.rotation).toBe(180);
    expect(c.brightness).toBe(-0.5);
    expect(c.contrast).toBe(1.5);
    expect(c.saturation).toBe(0);
    expect(c.cornerRadius).toBe(200);
    expect(c.borderWidth).toBe(20);
    expect(c.borderColor).toBe('#aabbcc');
    expect(hasClipEffects(c)).toBe(true);
    const r2 = updateClip(p, 'c1', { rotation: -270, brightness: 0.8, borderColor: 'not-a-color' });
    const c2 = getClip(r2.project, 'c1')!;
    expect(c2.rotation).toBe(-180);
    expect(c2.brightness).toBe(0.5);
    expect(c2.borderColor).toBe('#ffffff');
    expect(normalizeHexColor('#FF00AA')).toBe('#ff00aa');
  });

  it('round-trips effect fields through serialize/deserialize and defaults old clips', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', duration: 4, sourceIn: 0, sourceOut: 4 }));
    const res = updateClip(p, 'c1', {
      cropLeft: 0.1,
      cropRight: 0.05,
      cropTop: 0.02,
      cropBottom: 0.03,
      rotation: 12.5,
      brightness: 0.15,
      contrast: 1.1,
      saturation: 0.2,
      cornerRadius: 40,
      borderWidth: 4,
      borderColor: '#00ff88',
    });
    const c = getClip(res.project, 'c1')!;
    const loaded = deserializeProject(serializeProject(res.project));
    const lc = getClip(loaded, 'c1')!;
    expect(lc).toEqual(c);
    expect(lc).toMatchObject({
      cropLeft: 0.1,
      cropRight: 0.05,
      rotation: 12.5,
      brightness: 0.15,
      contrast: 1.1,
      saturation: 0.2,
      cornerRadius: 40,
      borderWidth: 4,
      borderColor: '#00ff88',
    });

    // A legacy project without effect fields still loads with neutral defaults.
    const legacy = JSON.parse(serializeProject(p));
    delete legacy.clips[0].cropLeft;
    delete legacy.clips[0].saturation;
    delete legacy.clips[0].cornerRadius;
    delete legacy.clips[0].borderColor;
    const oldLoaded = deserializeProject(legacy);
    const oldClip = oldLoaded.clips[0];
    expect(oldClip.cropLeft).toBe(0);
    expect(oldClip.saturation).toBe(1);
    expect(oldClip.cornerRadius).toBe(0);
    expect(oldClip.borderColor).toBe('#ffffff');
    expect(hasClipEffects(oldClip)).toBe(false);
  });

  it('rejects non-numeric effect fields and non-string borderColor on load', () => {
    let p = baseProject();
    p = withClip(p, makeClip({ id: 'c1', duration: 4, sourceIn: 0, sourceOut: 4 }));
    const raw = JSON.parse(serializeProject(p));
    raw.clips[0].rotation = '45';
    expect(() => deserializeProject(raw)).toThrow(/rotation/);
    const raw2 = JSON.parse(serializeProject(p));
    raw2.clips[0].borderColor = 123;
    expect(() => deserializeProject(raw2)).toThrow(/borderColor/);
  });
});

describe('webcam PiP placement math', () => {
  const canvas = { width: 1920, height: 1080 };

  it('anchors a scaled 16:9 PiP in each corner with margin', () => {
    const br = pipPlacement(canvas, { corner: 'bottom-right', scale: 0.28, margin: PIP_MARGIN });
    // 1920*0.28=537.6 -> 538; 1080*0.28=302.4 -> 302
    expect(br).toEqual({ width: 538, height: 302, x: 659, y: 357 });
    const bl = pipPlacement(canvas, { corner: 'bottom-left', scale: 0.28, margin: PIP_MARGIN });
    expect(bl).toEqual({ width: 538, height: 302, x: -659, y: 357 });
    const tr = pipPlacement(canvas, { corner: 'top-right', scale: 0.28, margin: PIP_MARGIN });
    expect(tr).toEqual({ width: 538, height: 302, x: 659, y: -357 });
    const tl = pipPlacement(canvas, { corner: 'top-left', scale: 0.28, margin: PIP_MARGIN });
    expect(tl).toEqual({ width: 538, height: 302, x: -659, y: -357 });
  });

  it('respects custom margin and keeps even sizes / source aspect', () => {
    const p = pipPlacement(canvas, { corner: 'bottom-right', scale: 0.5, margin: 0 });
    expect(p.width).toBe(960);
    expect(p.height).toBe(540);
    expect(p.x).toBe(480);
    expect(p.y).toBe(270);
    const portrait = pipPlacement(canvas, {
      corner: 'top-left',
      scale: 0.5,
      margin: 20,
      sourceWidth: 720,
      sourceHeight: 1280,
    });
    expect(portrait.width % 2).toBe(0);
    expect(portrait.height % 2).toBe(0);
    expect(portrait.width).toBeLessThan(portrait.height);
  });

  it('applies the measured offset to the webcam clip start', () => {
    expect(webcamTimelineStart(10, 0)).toBe(10);
    expect(webcamTimelineStart(10, 250)).toBe(10.25);
    expect(webcamTimelineStart(10, -1500)).toBe(8.5);
    expect(webcamTimelineStart(0, -200)).toBe(0);
  });

  it('builds muted V2 PiP clip overrides with rounded corners and border', () => {
    const media = { width: 1280, height: 720, duration: 4 };
    const ov = webcamClipOverrides(media, {
      screenStart: 2,
      offsetMs: 120,
      canvas,
      pip: { corner: 'bottom-right', scale: 0.28, radius: 24, borderWidth: 3, borderColor: '#ffffff' },
    });
    expect(ov.start).toBe(2.12);
    expect(ov.duration).toBe(4);
    expect(ov.volume).toBe(0);
    expect(ov.scale).toBe(0.28);
    expect(ov.x).toBe(659);
    expect(ov.y).toBe(357);
    expect(ov.cornerRadius).toBe(24);
    expect(ov.borderWidth).toBe(3);
    expect(ov.borderColor).toBe('#ffffff');
  });
});
