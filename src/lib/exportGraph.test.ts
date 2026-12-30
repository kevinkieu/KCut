import { describe, expect, it } from 'vitest';
import {
  addClip,
  addMedia,
  createProject,
  defaultTextClip,
  updateTrack,
  type Clip,
  type MediaAsset,
  type Project,
} from './project';
import {
  ASS_FILENAME_PLACEHOLDER,
  applyAssPath,
  assAlpha,
  atempoChain,
  assColorBgr,
  assTime,
  buildAssSubtitles,
  buildExportGraph,
  buildFfmpegArgs,
  escapeAssText,
  escapeFilterPath,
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

describe('buildExportGraph text clips (ASS subtitles)', () => {
  function withText(p: Project, overrides: Partial<Clip> = {}): Project {
    const draft = defaultTextClip('T1', 1, p.canvas, {
      id: 't1',
      text: 'Xin chào Việt Nam',
      ...overrides,
    });
    const r = addClip(p, draft);
    expect(r.ok, r.error).toBe(true);
    return r.project;
  }

  it('emits no ASS content or subtitles filter when there are no text clips', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2 }));
    const g = graph(p);
    expect(g.assContent).toBeNull();
    expect(g.filterComplex).toContain('[vov1]null[vpre]');
    expect(g.filterComplex).not.toContain('ass=');
  });

  it('builds ASS style overrides, timing window and Vietnamese text', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withText(p, { start: 1, duration: 2, fontSize: 60, bold: true, align: 'center' });
    const g = graph(p);
    expect(g.assContent).toBeTruthy();
    expect(g.filterComplex).toContain(`ass=filename='${ASS_FILENAME_PLACEHOLDER}'`);
    const ass = g.assContent!;
    expect(ass).toContain('PlayResX: 1920');
    expect(ass).toContain('PlayResY: 1080');
    expect(ass).toContain('Dialogue: 1,0:00:01.00,0:00:03.00,Default');
    expect(ass).toContain('\\an5\\pos(960,960)\\fnDejaVu Sans\\fs60\\b1');
    expect(ass).toContain('Xin chào Việt Nam');
    expect(ass).not.toMatch(/Dialogue: 0,.*,Box,/);
  });

  it('scales font size and position with the 720p preset', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withText(p, { start: 0, duration: 2, fontSize: 48, x: 0, y: 420 });
    const g = graph(p, { preset: '720p' });
    expect(g.width).toBe(1280);
    expect(g.height).toBe(720);
    const ass = g.assContent!;
    expect(ass).toContain('PlayResX: 1280');
    expect(ass).toContain('PlayResY: 720');
    expect(ass).toContain('\\pos(640,640)');
    expect(ass).toContain('\\fs32');
  });

  it('maps colors, alpha, alignment and background box events', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withText(p, {
      start: 0,
      duration: 2,
      color: '#ff0000',
      outlineColor: '#00ff00',
      backgroundColor: '#0000ff',
      backgroundOpacity: 0.5,
      opacity: 0.8,
      align: 'left',
      outlineWidth: 3,
    });
    const ass = graph(p).assContent!;
    // Red primary => BGR 0000FF; outline green => 00FF00; background blue => FF0000.
    expect(ass).toContain('\\an4');
    expect(ass).toContain('\\c&H0000FF&');
    expect(ass).toContain('\\3c&H00FF00&');
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:02.00,Box');
    expect(ass).toContain('\\3c&HFF0000&');
    // opacity 0.8 => alpha 0x33 (51); box alpha = 0.8 * 0.5 = 0.4 => 0x99 (153).
    expect(ass).toContain('\\1a&H33&');
    expect(ass).toContain('\\3a&H99&');
    expect(ass).toContain('\\bord3');
    // Box padding = outline 3 + fontSize 48*0.2 = 12.6 => rounded 13.
    expect(ass).toContain('\\bord13');
  });

  it('escapes quotes, colons, percent, braces, newlines and diacritics safely', () => {
    expect(escapeAssText('Xin "chào": 100% {ok}\r\nDòng 2')).toBe('Xin "chào": 100% \\{ok\\}\\NDòng 2');
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withText(p, {
      start: 0,
      duration: 2,
      text: 'Xin "chào": 100% {ok}\nDòng 2',
    });
    const ass = graph(p).assContent!;
    expect(ass).toContain('Xin "chào": 100% \\{ok\\}\\NDòng 2');
    // The ASS line stays single-line: exactly one Dialogue event for one text clip.
    expect(ass.split('\n').filter((l) => l.startsWith('Dialogue:'))).toHaveLength(1);
  });

  it('helpers: assTime, assColorBgr, assAlpha, escapeFilterPath, applyAssPath', () => {
    expect(assTime(0)).toBe('0:00:00.00');
    expect(assTime(65.456)).toBe('0:01:05.46');
    expect(assColorBgr('#123456', [0, 0, 0])).toBe('563412');
    expect(assAlpha(1)).toBe('00');
    expect(assAlpha(0)).toBe('FF');
    expect(escapeFilterPath('/tmp/a:b\'c.ass')).toBe('/tmp/a\\:b\\\'c.ass');

    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withText(p, { start: 0, duration: 2 });
    const g = graph(p);
    const args = applyAssPath(g, '/tmp/kcut test.ass');
    expect(args.join(' ')).toContain("ass=filename='/tmp/kcut test.ass'");
    expect(args.join(' ')).not.toContain(ASS_FILENAME_PLACEHOLDER);
  });

  it('buildAssSubtitles ignores empty text and zero opacity clips', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withText(p, { start: 0, duration: 2, text: '   ' });
    expect(buildAssSubtitles(p, 1920, 1080)).toBeNull();
    let p2 = baseProject();
    p2 = withClip(p2, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p2 = withText(p2, { start: 0, duration: 2, opacity: 0 });
    expect(buildAssSubtitles(p2, 1920, 1080)).toBeNull();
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


describe('slice 2B: speed, fades and transitions in export graph', () => {
  it('atempoChain preserves pitch across the speed range', () => {
    expect(atempoChain(1)).toEqual([]);
    expect(atempoChain(2)).toEqual(['atempo=2']);
    expect(atempoChain(0.5)).toEqual(['atempo=0.5']);
    expect(atempoChain(1.25)).toEqual(['atempo=1.25']);
    expect(atempoChain(0.25)).toEqual(['atempo=0.5', 'atempo=0.5']);
    expect(atempoChain(4)).toEqual(['atempo=2', 'atempo=2']);
  });

  it('speed scales video setpts, audio atempo and input source span', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, sourceIn: 1, sourceOut: 5, speed: 2 }));
    const g = graph(p);
    expect(g.duration).toBe(2);
    expect(g.inputArgs).toEqual(['-ss', '1', '-t', '4', '-i', '/samples/main-a.mp4']);
    expect(g.filterComplex).toContain('[0:v]setpts=(PTS-STARTPTS)/2,trim=duration=2');
    expect(g.filterComplex).toContain('[0:a]asetpts=PTS-STARTPTS,atempo=2,atrim=duration=2');
    // 0.5x doubles timeline duration for the same 2s source span.
    let p2 = baseProject();
    p2 = withClip(p2, clip({ mediaId: 'm-audio', trackId: 'A1', start: 0, duration: 4, sourceIn: 1, sourceOut: 3, speed: 0.5 }));
    const g2 = graph(p2);
    expect(g2.duration).toBe(4);
    expect(g2.inputArgs).toEqual(['-ss', '1', '-t', '2', '-i', '/samples/beat.wav']);
    expect(g2.filterComplex).toContain('atempo=0.5');
  });

  it('emits black fades for V1, alpha fades for V2, afade for audio and ASS fad for text', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, fadeIn: 0.4, fadeOut: 0.3 }));
    let fc = graph(p).filterComplex;
    expect(fc).toContain('fade=t=in:st=0:d=0.4:color=black');
    expect(fc).toContain('fade=t=out:st=1.7:d=0.3:color=black');
    expect(fc).toContain('afade=t=in:st=0:d=0.4');
    expect(fc).toContain('afade=t=out:st=1.7:d=0.3');

    let p2 = baseProject();
    p2 = withClip(p2, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2 }));
    p2 = withClip(p2, clip({ mediaId: 'm-ov', trackId: 'V2', start: 0, duration: 2, opacity: 0.5, fadeIn: 0.5, fadeOut: 0.25 }));
    fc = graph(p2).filterComplex;
    expect(fc).toContain('fade=t=in:st=0:d=0.5:alpha=1');
    expect(fc).toContain('fade=t=out:st=1.75:d=0.25:alpha=1');
    expect(fc).not.toContain('d=0.5:color=black');

    let p3 = baseProject();
    p3 = withClip(p3, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2 }));
    const t = defaultTextClip('T1', 0, p3.canvas, { id: 't1', text: 'Chữ', duration: 2, fadeIn: 0.5, fadeOut: 0.25 });
    const add = addClip(p3, t);
    expect(add.ok, add.error).toBe(true);
    const ass = graph(add.project).assContent!;
    expect(ass).toContain('\\fad(500,250)');
  });

  it('emits xfade with offset/duration and freezes the incoming tail for adjacent V1 clips', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, transitionToNext: 1 }));
    p = withClip(p, clip({ mediaId: 'm-b', trackId: 'V1', start: 2, duration: 2 }));
    const g = graph(p);
    expect(g.duration).toBe(4);
    const fc = g.filterComplex;
    expect(fc).toContain('xfade=transition=fade:duration=1:offset=1');
    expect(fc).toContain('tpad=stop_mode=clone:stop_duration=1');
    expect(fc).toContain("enable='between(t,0,4)'");
    expect(fc).toContain('acrossfade=d=1');
  });

  it('chains multiple transitions while keeping the total duration exact', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, transitionToNext: 1 }));
    p = withClip(p, clip({ mediaId: 'm-b', trackId: 'V1', start: 2, duration: 2, transitionToNext: 0.5 }));
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 4, duration: 2, sourceIn: 2, sourceOut: 4 }));
    const g = graph(p);
    expect(g.duration).toBe(6);
    const fc = g.filterComplex;
    expect(fc).toContain('xfade=transition=fade:duration=1:offset=1');
    expect(fc).toContain('xfade=transition=fade:duration=0.5:offset=3.5');
    expect(fc).toContain('acrossfade=d=1');
    expect(fc).toContain('acrossfade=d=0.5');
    expect(fc).toContain("enable='between(t,0,6)'");
  });

  it('ignores a transition when the next clip is not adjacent', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2, transitionToNext: 1 }));
    p = withClip(p, clip({ mediaId: 'm-b', trackId: 'V1', start: 3, duration: 2 }));
    const g = graph(p);
    expect(g.duration).toBe(5);
    const fc = g.filterComplex;
    expect(fc).not.toContain('xfade=');
    expect(fc).not.toContain('tpad=');
    expect(fc).toContain("enable='between(t,0,2)'");
    expect(fc).toContain("enable='between(t,3,5)'");
  });

  it('composites V2 transitions with an alpha ramp and shifted overlay window', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 4 }));
    p = withClip(p, clip({ mediaId: 'm-ov', trackId: 'V2', start: 0, duration: 2, transitionToNext: 1 }));
    p = withClip(p, clip({ mediaId: 'm-ov', trackId: 'V2', start: 2, duration: 2, sourceIn: 2, sourceOut: 4 }));
    const fc = graph(p).filterComplex;
    expect(fc).not.toContain('xfade=');
    expect(fc).toContain('tpad=stop_mode=clone:stop_duration=1');
    expect(fc).toContain('fade=t=in:st=0:d=1:alpha=1');
    expect(fc).toContain('setpts=PTS+1/TB');
    expect(fc).toContain("enable='between(t,1,4)'");
    expect(fc).toContain('afade=t=in:st=0:d=1');
    expect(fc).toContain('adelay=1000:all=1');
  });
});

describe('clip effects in export graph', () => {
  it('emits crop/eq/rotate/corner mask filters only when effects are set', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 3 }));
    p = withClip(
      p,
      clip({
        mediaId: 'm-ov',
        trackId: 'V2',
        start: 0.5,
        duration: 1.5,
        sourceIn: 0.5,
        sourceOut: 2,
        scale: 0.4,
        x: 400,
        y: -200,
        cropLeft: 0.1,
        cropRight: 0.1,
        cropTop: 0.05,
        cropBottom: 0.05,
        rotation: 10,
        brightness: 0.1,
        contrast: 1.2,
        saturation: 0,
        cornerRadius: 40,
        borderWidth: 4,
        borderColor: '#ffffff',
      }),
    );
    const fc = graph(p).filterComplex;
    expect(fc).toContain('crop=w=floor(iw*(1-0.1-0.1)/2)*2:h=floor(ih*(1-0.05-0.05)/2)*2:x=trunc(iw*0.1):y=trunc(ih*0.05)');
    expect(fc).toContain('eq=brightness=0.1:contrast=1.2:saturation=0');
    expect(fc).toContain('alphamerge');
    expect(fc).toContain('geq=lum=');
    expect(fc).toContain('rotate=a=');
    expect(fc).toContain('pad=');
    expect(fc).toContain("a='255*between(hypot(");
    // Scale box shrinks by crop: 1280x720 fit -> overlay media aspect 16:9 on 16:9 canvas
    // fitW=1920 fitH=1080 => cropX 0.8 cropY 0.9 scale 0.4 => 614x398 (even).
    expect(fc).toMatch(/scale=6\d\d:3\d\d:flags=bicubic/);
  });

  it('omits effect filters when defaults are used', () => {
    let p = baseProject();
    p = withClip(p, clip({ mediaId: 'm-a', trackId: 'V1', start: 0, duration: 2 }));
    p = withClip(p, clip({ mediaId: 'm-ov', trackId: 'V2', start: 0, duration: 2 }));
    const fc = graph(p).filterComplex;
    expect(fc).not.toContain('crop=');
    expect(fc).not.toContain('eq=');
    expect(fc).not.toContain('alphamerge');
    expect(fc).not.toContain('rotate=');
    expect(fc).not.toContain('geq=');
    expect(fc).not.toContain('drawbox=');
  });

  it('uses drawbox for a square border without corner radius', () => {
    let p = baseProject();
    p = withClip(
      p,
      clip({
        mediaId: 'm-a',
        trackId: 'V1',
        start: 0,
        duration: 2,
        borderWidth: 4,
        borderColor: '#ff0000',
      }),
    );
    const fc = graph(p).filterComplex;
    expect(fc).toContain('drawbox=x=0:y=0:w=iw:h=ih:color=#ff0000');
    expect(fc).not.toContain('alphamerge');
  });

  it('applies effects to still images too', () => {
    let p = baseProject();
    p = withClip(
      p,
      clip({
        mediaId: 'm-img',
        trackId: 'V1',
        start: 0,
        duration: 2,
        saturation: 0,
        cornerRadius: 50,
      }),
    );
    const fc = graph(p).filterComplex;
    expect(fc).toContain('eq=brightness=0:contrast=1:saturation=0');
    expect(fc).toContain('alphamerge');
  });
});
