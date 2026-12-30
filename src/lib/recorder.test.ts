import { describe, expect, it } from 'vitest';
import { buildRecorderArgs, evenDim, looksLikeVaapiFailure, parseDroppedFrames, parseElapsed, type RecorderOptions } from '../../electron/recorder';

const base: RecorderOptions = {
  display: ':0',
  width: 1920,
  height: 1080,
  fps: 60,
  bitrateMbps: 12,
  video: true,
  desktopAudio: true,
  micAudio: true,
  desktopSource: 'sink.monitor',
  micSource: 'mic',
  encoder: 'h264_vaapi',
};

describe('recorder buildRecorderArgs', () => {
  it('builds x11grab + vaapi + two pulse audio tracks', () => {
    const args = buildRecorderArgs(base, '/tmp/a.mkv');
    const s = args.join(' ');
    expect(s).toContain('-f x11grab -draw_mouse 1 -framerate 60 -video_size 1920x1080 -i :0');
    expect(s).toContain('-f pulse -i sink.monitor');
    expect(s).toContain('-f pulse -i mic');
    expect(s).toContain('-map 0:v:0 -map 1:a:0 -map 2:a:0');
    expect(s).toContain('-vaapi_device /dev/dri/renderD128');
    expect(s).toContain('-c:v h264_vaapi');
    expect(s).toContain('-b:v 12M');
    expect(s).toContain('-c:a aac');
    expect(s).toContain('-f matroska /tmp/a.mkv');
  });

  it('uses libx264 veryfast when requested and respects fps/bitrate', () => {
    const args = buildRecorderArgs({ ...base, fps: 30, bitrateMbps: 8, encoder: 'libx264' }, '/tmp/b.mkv');
    const s = args.join(' ');
    expect(s).toContain('-framerate 30');
    expect(s).toContain('-c:v libx264 -preset veryfast');
    expect(s).toContain('-b:v 8M');
    expect(s).not.toContain('vaapi');
  });

  it('omits disabled audio sources', () => {
    const none = buildRecorderArgs({ ...base, desktopAudio: false, micAudio: false }, '/tmp/c.mkv').join(' ');
    expect(none).not.toContain('-f pulse');
    expect(none).not.toContain('-c:a');
    const desktop = buildRecorderArgs({ ...base, micAudio: false }, '/tmp/d.mkv').join(' ');
    expect(desktop).toContain('-f pulse -i sink.monitor');
    expect(desktop).toContain('-map 0:v:0 -map 1:a:0');
    expect(desktop.split('-f pulse').length).toBe(2);
  });

  it('forces even dimensions for x11grab', () => {
    expect(evenDim(1919)).toBe(1918);
    expect(evenDim(1080)).toBe(1080);
    const s = buildRecorderArgs({ ...base, width: 1365, height: 767 }, '/tmp/e.mkv').join(' ');
    expect(s).toContain('-video_size 1364x766');
  });
});

describe('recorder parsing helpers', () => {
  it('parses dropped frames and elapsed time from stderr stats', () => {
    const err = 'frame= 120 fps=60 q=23 size=10kB time=00:00:02.00 bitrate=1 drop=3\nframe=180 time=00:00:03.50 drop=5\n';
    expect(parseDroppedFrames(err)).toBe(5);
    expect(parseElapsed(err)).toBe(3.5);
    expect(parseDroppedFrames('no stats')).toBeNull();
    expect(parseElapsed('no stats')).toBeNull();
  });

  it('detects vaapi init failures', () => {
    expect(looksLikeVaapiFailure('[AVHWDeviceContext] Failed to initialise VAAPI connection')).toBe(true);
    expect(looksLikeVaapiFailure('x11grab: cannot open display')).toBe(false);
  });
});
