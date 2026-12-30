import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WEBCAM_DEFAULTS,
  buildRecorderArgs,
  buildWebcamArgs,
  parseSysfsWebcams,
  parseV4l2ListDevices,
  clampCaptureRect,
  displayInput,
  evenDim,
  filterCandidateWindows,
  looksLikeVaapiFailure,
  mergeRecorderSettings,
  normalizeRecorderSettings,
  parseDroppedFrames,
  parseElapsed,
  parsePactlSources,
  parseWmctrlList,
  parseXdotoolGeometry,
  parseXwininfoTree,
  readRecorderSettings,
  recorderSettingsPath,
  resolveCaptureArea,
  resolveRecorderSources,
  splitAudioSources,
  writeRecorderSettings,
  type RecorderOptions,
  type WindowInfo,
} from '../../electron/recorder';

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

describe('recorder webcam settings', () => {
  it('has webcam PiP defaults and keeps old settings files backward compatible', () => {
    const s = normalizeRecorderSettings(null);
    expect(s).toMatchObject({
      webcamEnabled: false,
      webcamDevice: null,
      webcamWidth: 1280,
      webcamHeight: 720,
      webcamFps: 30,
      pipCorner: 'bottom-right',
      pipScale: 0.28,
      pipRadius: 24,
      pipBorderWidth: 3,
      pipBorderColor: '#ffffff',
    });
    // A legacy file without webcam keys still loads with defaults.
    const legacy = normalizeRecorderSettings({ fps: 30, bitrateMbps: 8, desktopAudio: false, micAudio: true });
    expect(legacy.webcamEnabled).toBe(false);
    expect(legacy.pipCorner).toBe('bottom-right');
    expect(legacy.webcamWidth).toBe(WEBCAM_DEFAULTS.webcamWidth);
  });

  it('normalizes invalid webcam values back to safe defaults', () => {
    const s = normalizeRecorderSettings({
      webcamEnabled: 'yes',
      webcamDevice: '  ',
      webcamWidth: 1279,
      webcamHeight: 721,
      webcamFps: 999,
      pipCorner: 'middle',
      pipScale: 9,
      pipRadius: -5,
      pipBorderWidth: 99,
      pipBorderColor: 'red',
    });
    expect(s.webcamEnabled).toBe(false);
    expect(s.webcamDevice).toBeNull();
    expect(s.webcamWidth).toBe(1278);
    expect(s.webcamHeight).toBe(720);
    expect(s.webcamFps).toBe(60);
    expect(s.pipCorner).toBe('bottom-right');
    expect(s.pipScale).toBe(0.6);
    expect(s.pipRadius).toBe(0);
    expect(s.pipBorderWidth).toBe(20);
    expect(s.pipBorderColor).toBe('#ffffff');
  });

  it('round-trips webcam fields through recorder-settings.json', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'kcut-rec-cam-'));
    try {
      const file = recorderSettingsPath(dir);
      const base = normalizeRecorderSettings({});
      const saved = writeRecorderSettings(file, {
        ...base,
        webcamEnabled: true,
        webcamDevice: '/dev/video2',
        webcamWidth: 640,
        webcamHeight: 480,
        webcamFps: 15,
        pipCorner: 'top-left',
        pipScale: 0.35,
        pipRadius: 40,
        pipBorderWidth: 4,
        pipBorderColor: '#FFCC00',
      });
      expect(saved).toMatchObject({
        webcamEnabled: true,
        webcamDevice: '/dev/video2',
        webcamWidth: 640,
        webcamHeight: 480,
        webcamFps: 15,
        pipCorner: 'top-left',
        pipScale: 0.35,
        pipRadius: 40,
        pipBorderWidth: 4,
        pipBorderColor: '#ffcc00',
      });
      const back = readRecorderSettings(file);
      expect(back).toEqual(saved);
      const patched = mergeRecorderSettings(back, { pipCorner: 'bottom-left', webcamDevice: null });
      expect(patched.pipCorner).toBe('bottom-left');
      expect(patched.webcamDevice).toBeNull();
      expect(patched.webcamEnabled).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists webcams from v4l2-ctl output and sysfs entries (capture-capable only)', () => {
    const out = [
      'Integrated Camera (platform:usb-0000:00:14.0-1):',
      '\t/dev/video0',
      '\t/dev/video1',
      '',
      'USB2.0 PC CAMERA (usb-xhci_hcd-2):',
      '\t/dev/video2',
    ].join('\n');
    const parsed = parseV4l2ListDevices(out);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({ path: '/dev/video0', name: 'Integrated Camera', captureCapable: true });
    expect(parsed[2]).toMatchObject({ path: '/dev/video2', name: 'USB2.0 PC CAMERA' });

    const sys = parseSysfsWebcams([
      { node: 'video0', name: 'Integrated Camera', index: '0' },
      { node: 'video1', name: 'Integrated Camera', index: '1' },
      { node: 'video2', name: 'USB Camera' },
    ]);
    expect(sys.filter((w) => w.captureCapable).map((w) => w.path)).toEqual(['/dev/video0', '/dev/video2']);
    expect(sys[1].captureCapable).toBe(false);
  });
});

describe('recorder webcam args', () => {
  it('builds a v4l2 capture pipeline to MKV with even dimensions', () => {
    const args = buildWebcamArgs({
      device: '/dev/video0',
      width: 1281,
      height: 721,
      fps: 30,
      outputPath: '/tmp/cam.mkv',
    });
    const s = args.join(' ');
    expect(s).toContain('-f v4l2 -framerate 30 -video_size 1280x720 -i /dev/video0');
    expect(s).toContain('-map 0:v:0 -an');
    expect(s).toContain('-c:v libx264 -preset veryfast -pix_fmt yuv420p');
    expect(s).toContain('-f matroska /tmp/cam.mkv');
  });

  it('uses the synthetic test source hook instead of a device when set', () => {
    const lavfi = buildWebcamArgs({
      device: '/dev/video0',
      width: 1280,
      height: 720,
      fps: 30,
      outputPath: '/tmp/cam.mkv',
      testSource: 'lavfi:testsrc2=size=1280x720:rate=30',
    }).join(' ');
    expect(lavfi).toContain('-re -f lavfi -i testsrc2=size=1280x720:rate=30');
    expect(lavfi).not.toContain('v4l2');
    const keyword = buildWebcamArgs({
      device: '/dev/video0',
      width: 640,
      height: 480,
      fps: 15,
      outputPath: '/tmp/cam.mkv',
      testSource: 'testsrc',
    }).join(' ');
    expect(keyword).toContain('-re -f lavfi -i testsrc2=size=640x480:rate=15');
    const file = buildWebcamArgs({
      device: '/dev/video0',
      width: 1280,
      height: 720,
      fps: 30,
      outputPath: '/tmp/cam.mkv',
      testSource: '/tmp/sample.mp4',
    }).join(' ');
    expect(file).toContain('-stream_loop -1 -re -i /tmp/sample.mp4');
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

describe('recorder region and window geometry', () => {
  it('appends x11grab offset :0.0+x,y for region recordings, even dimensions', () => {
    expect(displayInput(':0', 0, 0)).toBe(':0');
    expect(displayInput(':0', 100, 50)).toBe(':0.0+100,50');
    const s = buildRecorderArgs({ ...base, x: 100, y: 50, width: 801, height: 601 }, '/tmp/r.mkv').join(' ');
    expect(s).toContain('-video_size 800x600 -i :0.0+100,50');
    expect(s).toContain('-framerate 60');
  });

  it('builds window geometry args from resolved window rect', () => {
    const s = buildRecorderArgs({ ...base, x: 144, y: 134, width: 1748, height: 948 }, '/tmp/w.mkv').join(' ');
    expect(s).toContain('-video_size 1748x948 -i :0.0+144,134');
  });

  it('clamps capture rect to display and forces even dimensions', () => {
    expect(clampCaptureRect({ x: -5, y: 10, width: 400, height: 301 }, 1920, 1080)).toEqual({ x: 0, y: 10, width: 400, height: 300 });
    expect(clampCaptureRect({ x: 1900, y: 1070, width: 200, height: 100 }, 1920, 1080)).toEqual({ x: 1900, y: 1070, width: 20, height: 10 });
  });

  it('parses wmctrl/xdotool/xwininfo listings and filters KCut/desktop/panel windows', () => {
    const wm = [
      '0x03000003  0 1234  0    0    1920 1040 kevin-desktop Desktop',
      '0x03600004  0 1337  0    0    1920 1040 kevin-desktop Zalo',
      '0x0360004d  0 1337  144  134  1749 949  kevin-desktop Muse',
      '0x05000001  0 4242  10   10   800  600  kevin-desktop KCut',
      '0x05000002  0 4242  300  200  300  120  kevin-desktop xclock',
    ].join('\n');
    const parsed = parseWmctrlList(wm);
    expect(parsed).toHaveLength(5);
    expect(parsed[2]).toMatchObject({ id: '0x0360004d', x: 144, y: 134, width: 1749, height: 949, title: 'Muse' });
    const filtered = filterCandidateWindows(parsed, { screenWidth: 1920, screenHeight: 1080 });
    expect(filtered.map((w) => w.title)).toEqual(['Zalo', 'Muse', 'xclock']);

    const geo = parseXdotoolGeometry('WINDOW=123\nX=44\nY=55\nWIDTH=640\nHEIGHT=480\nSCREEN=0\n');
    expect(geo).toEqual({ x: 44, y: 55, width: 640, height: 480 });

    const tree = [
      'xwininfo: Window id: 0x3d1 (the root window) (has no name)',
      '     0x400003 "Desktop": ("cinnamon" "Cinnamon")  1920x1040+0+0  +0+0',
      '     0x600004 "Muse": ("muse" "Muse")  1749x949+144+134  +144+134',
    ].join('\n');
    const treeParsed = parseXwininfoTree(tree);
    expect(treeParsed.find((w) => w.title === 'Muse')).toMatchObject({ x: 144, y: 134, width: 1749, height: 949 });
  });

  it('resolves capture area for full/region/window with fixed window geometry fallback', () => {
    const disp = { width: 1920, height: 1080 };
    const win: WindowInfo = { id: '0x1', title: 'Muse', x: 144, y: 134, width: 1749, height: 949 };
    const full = resolveCaptureArea(normalizeRecorderSettings({}), disp, [win]);
    expect(full).toMatchObject({ x: 0, y: 0, width: 1920, height: 1080 });
    const region = resolveCaptureArea(
      normalizeRecorderSettings({ capture: { mode: 'region', region: { x: 100, y: 50, width: 801, height: 601 } } }),
      disp,
      [win],
    );
    expect(region).toMatchObject({ x: 100, y: 50, width: 800, height: 600 });
    const winArea = resolveCaptureArea(
      normalizeRecorderSettings({ capture: { mode: 'window', windowId: '0x1', windowTitle: 'Muse', windowRect: { x: 1, y: 1, width: 10, height: 10 } } }),
      disp,
      [win],
    );
    expect(winArea).toMatchObject({ x: 144, y: 134, width: 1748, height: 946 });
    // Window closed mid-way: uses saved rect and warns in Vietnamese.
    const stale = resolveCaptureArea(
      normalizeRecorderSettings({ capture: { mode: 'window', windowId: '0x1', windowTitle: 'Muse', windowRect: { x: 10, y: 20, width: 640, height: 480 } } }),
      disp,
      [],
    );
    expect(stale).toMatchObject({ x: 10, y: 20, width: 640, height: 480 });
    expect(stale.warnings[0]).toContain('Không tìm thấy cửa sổ');
  });
});

describe('recorder audio devices', () => {
  const pactl = [
    'Source #64',
    '\tState: SUSPENDED',
    '\tName: alsa_output.pci.analog-stereo.monitor',
    '\tDescription: Monitor of Built-in Audio Analog Stereo',
    '\tMonitor of Sink: alsa_output.pci.analog-stereo',
    'Source #65',
    '\tState: SUSPENDED',
    '\tName: alsa_input.pci.analog-stereo',
    '\tDescription: Built-in Audio Analog Stereo',
    'Source #70',
    '\tState: SUSPENDED',
    '\tName: bluez_input.headset',
    '\tDescription: Headset Microphone',
  ].join('\n');

  it('parses pactl sources and splits monitor vs mic', () => {
    const parsed = parsePactlSources(pactl);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({ name: 'alsa_output.pci.analog-stereo.monitor', description: 'Monitor of Built-in Audio Analog Stereo' });
    const split = splitAudioSources(parsed);
    expect(split.desktop.map((s) => s.name)).toEqual(['alsa_output.pci.analog-stereo.monitor']);
    expect(split.mic.map((s) => s.name)).toEqual(['alsa_input.pci.analog-stereo', 'bluez_input.headset']);
  });

  it('uses chosen devices in args and falls back to default with Vietnamese warnings when missing', () => {
    const avail = parsePactlSources(pactl);
    const defaults = { desktop: 'alsa_output.pci.analog-stereo.monitor', mic: 'alsa_input.pci.analog-stereo' };
    const chosen = resolveRecorderSources(
      { desktopAudio: true, micAudio: true, desktopSource: 'alsa_output.pci.analog-stereo.monitor', micSource: 'bluez_input.headset' },
      avail,
      defaults,
    );
    expect(chosen).toMatchObject({ desktopSource: 'alsa_output.pci.analog-stereo.monitor', micSource: 'bluez_input.headset', desktopAudio: true, micAudio: true });
    expect(chosen.warnings).toEqual([]);
    const s = buildRecorderArgs({ ...base, desktopSource: chosen.desktopSource, micSource: chosen.micSource }, '/tmp/dev.mkv').join(' ');
    expect(s).toContain('-f pulse -i alsa_output.pci.analog-stereo.monitor');
    expect(s).toContain('-f pulse -i bluez_input.headset');

    const missing = resolveRecorderSources(
      { desktopAudio: true, micAudio: true, desktopSource: 'gone.monitor', micSource: 'gone-mic' },
      avail,
      defaults,
    );
    expect(missing).toMatchObject({ desktopSource: defaults.desktop, micSource: defaults.mic, desktopAudio: true, micAudio: true });
    expect(missing.warnings).toHaveLength(2);
    expect(missing.warnings[0]).toContain('không còn — dùng thiết bị mặc định');
    expect(missing.warnings[1]).toContain('không còn — dùng thiết bị mặc định');

    const off = resolveRecorderSources({ desktopAudio: false, micAudio: false }, avail, defaults);
    expect(off).toMatchObject({ desktopAudio: false, micAudio: false });
    expect(off.warnings).toEqual([]);
  });
});

describe('recorder shared settings persistence', () => {
  it('has first-run defaults 60fps, 12 Mb/s, both audio, full screen, system devices', () => {
    const s = normalizeRecorderSettings(null);
    expect(s).toMatchObject({
      fps: 60,
      bitrateMbps: 12,
      desktopAudio: true,
      micAudio: true,
      desktopSource: null,
      micSource: null,
    });
    expect(s.capture).toEqual({ mode: 'full', region: null, windowId: null, windowTitle: null, windowRect: null });
  });

  it('round-trips full settings through JSON file with persistence shape', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'kcut-rec-'));
    try {
      const file = recorderSettingsPath(dir);
      expect(file.endsWith('recorder-settings.json')).toBe(true);
      const saved = writeRecorderSettings(file, {
        ...normalizeRecorderSettings({}),
        fps: 30,
        bitrateMbps: 8,
        desktopAudio: false,
        micAudio: true,
        desktopSource: 'monitor-a',
        micSource: 'mic-b',
        capture: {
          mode: 'region',
          region: { x: 101, y: 55, width: 801, height: 601 },
          windowId: null,
          windowTitle: null,
          windowRect: null,
        },
      });
      expect(saved.capture.region).toEqual({ x: 101, y: 55, width: 800, height: 600 });
      const back = readRecorderSettings(file);
      expect(back).toEqual(saved);
      expect(back).toMatchObject({ fps: 30, bitrateMbps: 8, desktopAudio: false, micAudio: true, desktopSource: 'monitor-a', micSource: 'mic-b' });
      expect(back.capture.mode).toBe('region');

      const patched = mergeRecorderSettings(back, { bitrateMbps: 20, capture: { mode: 'window', windowId: '0x9', windowTitle: 'Muse', windowRect: { x: 20, y: 30, width: 640, height: 480 } } });
      expect(patched).toMatchObject({ fps: 30, bitrateMbps: 20, desktopAudio: false, desktopSource: 'monitor-a' });
      expect(patched.capture.mode).toBe('window');
      expect(patched.capture.windowId).toBe('0x9');
      expect(patched.capture.region).toEqual(saved.capture.region);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to defaults on corrupt file or invalid values', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'kcut-rec-'));
    try {
      const file = recorderSettingsPath(dir);
      const defaults = readRecorderSettings(file);
      expect(defaults.fps).toBe(60);
      writeRecorderSettings(file, { ...defaults });
      expect(readRecorderSettings(file)).toEqual(defaults);
      // region mode without rect degrades to full screen
      expect(normalizeRecorderSettings({ capture: { mode: 'region', region: null } }).capture.mode).toBe('full');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
