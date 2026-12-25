import { describe, expect, it } from 'vitest';
import {
  addClip,
  addMedia,
  clipAtTime,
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
  splitClip,
  trimClipEnd,
  trimClipStart,
  updateClip,
  updateTrack,
  type Clip,
  type MediaAsset,
  type Project,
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
  it('creates schema v1 with 1920x1080@30 and V2/V1/A1 tracks', () => {
    const p = createProject('Demo', new Date('2026-01-01T00:00:00Z'), 'p1');
    expect(p.schemaVersion).toBe(1);
    expect(p.id).toBe('p1');
    expect(p.name).toBe('Demo');
    expect(p.canvas).toEqual({ width: 1920, height: 1080, fps: 30 });
    expect(p.media).toEqual([]);
    expect(p.clips).toEqual([]);
    expect(p.tracks.map((t) => [t.id, t.kind, t.name])).toEqual([
      ['V2', 'video', 'V2'],
      ['V1', 'video', 'V1'],
      ['A1', 'audio', 'A1'],
    ]);
    expect(p.tracks.every((t) => !t.locked && !t.muted)).toBe(true);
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
    expect(back.schemaVersion).toBe(1);
  });

  it('rejects invalid schema version, bad JSON and dangling references', () => {
    const p = baseProject();
    const obj = JSON.parse(serializeProject(p));
    expect(() => deserializeProject(JSON.stringify({ ...obj, schemaVersion: 2 }))).toThrow(/schema/i);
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
