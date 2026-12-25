import { describe, expect, it } from 'vitest';
import {
  addClip,
  addMedia,
  createProject,
  updateTrack,
  type Clip,
  type MediaAsset,
  type Project,
} from './project';
import {
  buildExportGraph,
  buildFfmpegArgs,
  resolveExportSize,
  validateTimelineExport,
  type BuildExportOptions,
} from '../../electron/exportGraph';

const MAIN_A: MediaAsset = {
  id: 'm-a',
  path: '/samples/main-a.mp4',
  name: 'main-a.mp4',
  kind: 'video',
  duration: 10,
  width: 1920,
  height: 1080,
  hasAudio: true,
};

const MAIN_B: MediaAsset = {
  id: 'm-b',
  path: '/samples/main-b.mp4',
  name: 'main-b.mp4',
  kind: 'video',
  duration: 10,
  width: 1920,
  height: 1080,
  hasAudio: true,
};

const OVERLAY: MediaAsset = {
  id: 'm-ov',
  path: '/samples/overlay.mp4',
  name: 'overlay.mp4',
  kind: 'video',
  duration: 10,
  width: 1280,
  height: 720,
  hasAudio: true,
};

const AUDIO: MediaAsset = {
  id: 'm-audio',
  path: '/samples/beat.wav',
  name: 'beat.wav',
  kind: 'audio',
  duration: 20,
  width: 0,
  height: 0,
  hasAudio: true,
};

const IMAGE: MediaAsset = {
  id: 'm-img',
  path: '/samples/pic.png',
  name: 'pic.png',
  kind: 'image',
  duration: 5,
  width: 800,
  height: 600,
  hasAudio: false,
};

function baseProject(): Project {
  let p = createProject('Export Test', new Date('2026-01-01T00:00:00Z'), 'proj-export');
  p = addMedia(p, MAIN_A);
  p = addMedia(p, MAIN_B);
  p = addMedia(p, OVERLAY);
  p = addMedia(p, AUDIO);
  p = addMedia(p, IMAGE);
  return p;
}

let clipSeq = 0;
function clip(overrides: Partial<Clip> & { mediaId: string; trackId: string }): Clip {
  clipSeq += 1;
  const duration = overrides.duration ?? 2;
  const sourceIn = overrides.sourceIn ?? 0;
  return {
    id: `c${clipSeq}`,
    start: 0,
    duration,
    sourceIn,
    volume: 1,
    opacity: 1,
    scale: 1,
    x: 0,
    y: 0,
    ...overrides,
    sourceOut: overrides.sourceOut ?? sourceIn + duration,
  };
}

function withClip(p: Project, c: Clip): Project {
  const r = addClip(p, c);
  expect(r.ok, r.error).toBe(true);
  return r.project;
}

const LIB: BuildExportOptions = { preset: '1080p', encoder: 'libx264' };

function graph(p: Project, opts: Partial<BuildExportOptions> = {}) {
  return buildExportGraph(p, { ...LIB, ...opts });
}

function filterLines(p: Project, opts: Partial<BuildExportOptions> = {}): string[] {
  return graph(p, opts).filterComplex.split(';');
}

describe('resolveExportSize', () => {
  it('maps 16:9 canvas to 1080p and 720p with even dimensions', () => {
    const canvas = { width: 1920, height: 1080, fps: 30 };
    expect(resolveExportSize(canvas, '1080p')).toEqual({ width: 1920, height: 1080, factor: 1 });
    expect(resolveExportSize(canvas, '720p')).toEqual({ width: 1280, height: 720, factor: 1280 / 1920 });
  });

  it('scales portrait canvases proportionally and keeps dimensions even', () => {
    const canvas = { width: 1080, height: 1920, fps: 24 };
    const size = resolveExportSize(canvas, '720p');
    expect(size.width).toBe(1280);
    expect(size.height % 2).toBe(0);
    expect(size.height).toBe(Math.round((1920 * 1280) / 1080 / 2) * 2);
  });
});

describe('buildExportGraph video', () => {
  it('renders V1 clips at timeline starts and leaves gaps as black', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, sourceIn: 1 }));
    p = withClip(p, clip({ mediaId: 'm-b', trackId: 'V1', start: 4, duration: 2, sourceIn: 2 }));
    const g = graph(p);
    expect(g.duration).toBe(6);
    expect(g.width).toBe(1920);
    expect(g.height).toBe(1080);
    const fc = g.filterComplex;
    expect(fc).toContain('color=c=black:s=1920x1080:r=30:d=6');
    // Inputs are trimmed to source range.
    expect(g.inputArgs).toEqual([
      '-ss', '1', '-t', '2', '-i', '/samples/main-a.mp4',
      '-ss', '2', '-t', '2', '-i', '/samples/main-b.mp4',
    ]);
    const lines = fc.split(';');
    // Both clips are composited at their own timeline windows (gap untouched).
    expect(lines.some((l) => l.includes("enable='between(t,0,2)'"))).toBe(true);
    expect(lines.some((l) => l.includes("enable='between(t,4,6)'"))).toBe(true);
    expect(lines.some((l) => l.startsWith('[0:v]') && l.includes('setpts=PTS+0/TB'))).toBe(true);
    expect(lines.some((l) => l.startsWith('[1:v]') && l.includes('setpts=PTS+4/TB'))).toBe(true);
    // Base color created, V1 then V2 order handled via reversed track list.
    expect(lines).toContain('[vpre]format=yuv420p[vout]');
  });

  it('composites V2 overlays honouring timing, opacity, scale and x/y with preset scaling', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 3 }));
    p = withClip(
      p,
      clip({
        mediaId: 'm-ov',
        trackId: 'V2',
        start: 1,
        duration: 2,
        sourceIn: 0.5,
        opacity: 0.5,
        scale: 0.5,
        x: 100,
        y: -50,
      }),
    );
    const g = graph(p, { preset: '720p' });
    expect(g.width).toBe(1280);
    expect(g.height).toBe(720);
    // Input 0 is V1, input 1 is V2 (bottom-to-top track order).
    expect(g.inputArgs.slice(0, 6)).toEqual(['-ss', '0', '-t', '3', '-i', '/samples/main-a.mp4']);
    expect(g.inputArgs.slice(6)).toEqual(['-ss', '0.5', '-t', '2', '-i', '/samples/overlay.mp4']);
    const fc = g.filterComplex;
    expect(fc).toContain('colorchannelmixer=aa=0.5');
    expect(fc).toContain('setpts=PTS+1/TB');
    expect(fc).toContain("enable='between(t,1,3)'");
    // fit 1920x1080 * scale 0.5 * factor 2/3 => 640x360; center (706.67, 326.67) => x=387 y=147
    expect(fc).toContain('scale=640:360');
    expect(fc).toContain('overlay=x=387:y=147');
  });

  it('loops still images for the clip duration', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-img', trackId: 'V1', start: 1, duration: 3, sourceIn: 0 }));
    const g = graph(p);
    expect(g.inputArgs).toEqual(['-loop', '1', '-framerate', '30', '-t', '3', '-i', '/samples/pic.png']);
    expect(g.filterComplex).toContain('[0:v]');
    expect(g.filterComplex).toContain('trim=duration=3');
    expect(g.filterComplex).toContain("enable='between(t,1,4)'");
  });

  it('uses VAAPI upload graph and encoder arguments when requested', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 1 }));
    const g = graph(p, { encoder: 'h264_vaapi' });
    expect(g.filterComplex).toContain('[vpre]format=nv12,hwupload[vout]');
    const args = buildFfmpegArgs(p, { preset: '1080p', encoder: 'h264_vaapi' }, '/tmp/out.mp4');
    expect(args).toContain('-vaapi_device');
    expect(args).toContain('h264_vaapi');
    expect(args[args.length - 1]).toBe('/tmp/out.mp4');
    const x264 = buildFfmpegArgs(p, LIB, '/tmp/out.mp4');
    expect(x264).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-preset', 'medium', '-crf', '20']));
  });
});

describe('buildExportGraph audio', () => {
  it('delays, trims and volumes video audio plus A1 audio, then mixes with limiter', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 1, duration: 2, volume: 0.5 }));
    p = withClip(p, clip({ mediaId: 'm-audio', trackId: 'A1', start: 2, duration: 3, sourceIn: 0.5, volume: 0.8 }));
    const fc = graph(p).filterComplex;
    expect(fc).toContain('[0:a]');
    expect(fc).toContain('volume=0.5');
    expect(fc).toContain('adelay=1000:all=1');
    expect(fc).toContain('[1:a]');
    expect(fc).toContain('volume=0.8');
    expect(fc).toContain('adelay=2000:all=1');
    expect(fc).toContain('amix=inputs=2:duration=longest:dropout_transition=0:normalize=0');
    expect(fc).toContain('alimiter=limit=0.95');
    expect(fc).toContain('atrim=duration=5');
    expect(fc).toContain('[aout]');
  });

  it('skips audio from muted tracks', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, volume: 0.5 }));
    p = withClip(p, clip({ mediaId: 'm-audio', trackId: 'A1', start: 0, duration: 2, volume: 0.7 }));
    p = updateTrack(p, 'V1', { muted: true }).project;
    const fc = graph(p).filterComplex;
    expect(fc).not.toContain('[0:a]');
    expect(fc).toContain('[1:a]');
    expect(fc).not.toContain('amix=');
    // Single remaining stream goes straight to limiter/apad/atrim.
    expect(fc).toContain('[a0]alimiter=limit=0.95,apad,atrim=duration=2');

    const mutedBoth = updateTrack(p, 'A1', { muted: true }).project;
    const fc2 = graph(mutedBoth).filterComplex;
    expect(fc2).not.toContain('[0:a]');
    expect(fc2).not.toContain('[1:a]');
    expect(fc2).toContain('anullsrc=r=48000:cl=stereo,atrim=duration=2');
  });

  it('adds a silent AAC track when the timeline has no audio at all', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-img', trackId: 'V1', start: 0, duration: 2 }));
    const g = graph(p);
    expect(g.filterComplex).toContain('anullsrc=r=48000:cl=stereo');
    const args = buildFfmpegArgs(p, LIB, '/tmp/out.mp4');
    expect(args).toEqual(expect.arrayContaining(['-c:a', 'aac']));
    expect(args).toEqual(expect.arrayContaining(['-map', '[aout]']));
  });
});

describe('validateTimelineExport', () => {
  const existsAll = () => true;

  it('rejects an empty timeline and zero duration with Vietnamese messages', () => {
    const empty = baseProject();
    expect(validateTimelineExport(empty, existsAll).join(' ')).toMatch(/Timeline trống/);
    const zero = { ...empty, clips: [clip({ mediaId: 'm-a', trackId: 'V1', duration: 0 })] };
    expect(validateTimelineExport(zero, existsAll).join(' ')).toMatch(/Thời lượng timeline bằng 0/);
  });

  it('reports missing media files by name', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2 }));
    const missing = validateTimelineExport(p, (fp) => fp !== '/samples/main-a.mp4');
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain('Thiếu tệp media');
    expect(missing[0]).toContain('main-a.mp4');
    expect(validateTimelineExport(p, existsAll)).toEqual([]);
  });

  it('accepts a valid project with clips and existing files', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2 }));
    expect(validateTimelineExport(p, existsAll)).toEqual([]);
  });
});
