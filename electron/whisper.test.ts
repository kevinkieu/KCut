import { describe, expect, it } from 'vitest';
import {
  WHISPER_FALLBACK_MODEL_NAME,
  WHISPER_MODEL_NAME,
  buildWhisperArgs,
  buildWhisperExtractArgs,
  listModelsInDir,
  parseWhisperProgress,
  resolveWhisperBinary,
  resolveWhisperModel,
  systemModelsDir,
  tailLines,
  userModelsDir,
} from './whisper';

function existsSet(files: string[]) {
  const set = new Set(files);
  return (p: string) => set.has(p);
}

describe('resolveWhisperBinary', () => {
  it('prefers env KCUT_WHISPER, then ~/.local/bin, then PATH', () => {
    const env = '/opt/whisper/whisper-cli';
    const local = '/home/u/.local/bin/whisper-cli';
    const fromPath = '/usr/local/bin/whisper-cpp';
    const exists = existsSet([env, local, fromPath]);

    const r1 = resolveWhisperBinary({
      env: { KCUT_WHISPER: env, PATH: '/usr/local/bin' },
      homeDir: '/home/u',
      exists,
      isExecutable: () => true,
    });
    expect(r1.path).toBe(env);
    expect(r1.source).toBe('env');

    const r2 = resolveWhisperBinary({
      env: { PATH: '/usr/local/bin' },
      homeDir: '/home/u',
      exists,
      isExecutable: () => true,
    });
    expect(r2.path).toBe(local);
    expect(r2.source).toBe('local');

    const r3 = resolveWhisperBinary({
      env: { PATH: '/usr/local/bin' },
      homeDir: '/home/u',
      exists: existsSet([fromPath]),
      isExecutable: () => true,
    });
    expect(r3.path).toBe(fromPath);
    expect(r3.source).toBe('path');
  });

  it('returns null when nothing is found or not executable', () => {
    const r = resolveWhisperBinary({
      env: { PATH: '' },
      homeDir: '/home/u',
      exists: existsSet(['/home/u/.local/bin/whisper-cli']),
      isExecutable: () => false,
    });
    expect(r.path).toBeNull();
    expect(r.source).toBeNull();
    expect(r.checked).toContain('/home/u/.local/bin/whisper-cli');
  });
});

describe('resolveWhisperModel', () => {
  it('resolves env, then system dir, then userData dir', () => {
    const homeDir = '/home/u';
    const userDataDir = '/home/u/.config/kcut';
    const sys = systemModelsDir(homeDir);
    const usr = userModelsDir(userDataDir);

    const envModel = '/models/custom.bin';
    const envExists = existsSet([envModel]);
    expect(
      resolveWhisperModel({
        env: { KCUT_WHISPER_MODEL: envModel },
        homeDir,
        userDataDir,
        exists: envExists,
        listDir: () => [],
      }).source,
    ).toBe('env');

    const sysFile = `${sys}/${WHISPER_MODEL_NAME}`;
    const rSys = resolveWhisperModel({
      env: {},
      homeDir,
      userDataDir,
      exists: existsSet([sysFile]),
      listDir: (dir) => (dir === sys ? [WHISPER_MODEL_NAME] : []),
    });
    expect(rSys.path).toBe(sysFile);
    expect(rSys.source).toBe('system');

    const usrFile = `${usr}/${WHISPER_FALLBACK_MODEL_NAME}`;
    const rUsr = resolveWhisperModel({
      env: {},
      homeDir,
      userDataDir,
      exists: existsSet([usrFile]),
      listDir: (dir) => (dir === usr ? [WHISPER_FALLBACK_MODEL_NAME] : []),
    });
    expect(rUsr.path).toBe(usrFile);
    expect(rUsr.source).toBe('userData');

    const rNone = resolveWhisperModel({
      env: {},
      homeDir,
      userDataDir,
      exists: () => false,
      listDir: () => [],
    });
    expect(rNone.path).toBeNull();
  });

  it('lists preferred models first', () => {
    expect(listModelsInDir('x', () => ['ggml-tiny.bin', 'ggml-small.bin', 'readme.txt', WHISPER_MODEL_NAME])).toEqual([
      WHISPER_MODEL_NAME,
      WHISPER_FALLBACK_MODEL_NAME,
      'ggml-tiny.bin',
    ]);
  });
});

describe('buildWhisperArgs', () => {
  it('builds Vietnamese SRT args', () => {
    expect(buildWhisperArgs({ modelPath: '/m.bin', wavPath: '/a.wav', outputBase: '/out/x' })).toEqual([
      '-m',
      '/m.bin',
      '-f',
      '/a.wav',
      '-l',
      'vi',
      '-osrt',
      '-of',
      '/out/x',
    ]);
  });
});

describe('buildWhisperExtractArgs', () => {
  it('extracts 16 kHz mono WAV for the clip range and stream', () => {
    const args = buildWhisperExtractArgs({
      inputPath: '/in.mp4',
      outputPath: '/out.wav',
      sourceIn: 1.23456,
      duration: 5,
      audioStream: 1,
    });
    expect(args).toEqual([
      '-y',
      '-v',
      'error',
      '-ss',
      '1.235',
      '-t',
      '5',
      '-i',
      '/in.mp4',
      '-map',
      '0:a:1',
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      '/out.wav',
    ]);
  });

  it('sanitizes negative/NaN inputs', () => {
    const args = buildWhisperExtractArgs({
      inputPath: '/in.mp4',
      outputPath: '/out.wav',
      sourceIn: Number.NaN,
      duration: -2,
    });
    expect(args[args.indexOf('-ss') + 1]).toBe('0');
    expect(args[args.indexOf('-t') + 1]).toBe('0.01');
    expect(args[args.indexOf('-map') + 1]).toBe('0:a:0');
  });
});

describe('parseWhisperProgress', () => {
  it('parses percent lines and timestamp lines', () => {
    expect(parseWhisperProgress('whisper_print_progress_callback: progress = 42%')).toBe(42);
    expect(parseWhisperProgress('progress = 120%')).toBe(100);
    expect(parseWhisperProgress('[00:00:02.500 --> 00:00:04.000]  Xin chào', 10)).toBeCloseTo(25, 5);
    expect(parseWhisperProgress('no progress here', 10)).toBeNull();
    expect(parseWhisperProgress('')).toBeNull();
  });
});

describe('tailLines', () => {
  it('keeps the last non-empty lines', () => {
    expect(tailLines('a\nb\n\nc\nd\n', 2)).toBe('c\nd');
    expect(tailLines('')).toBe('');
  });
});
