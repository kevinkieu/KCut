// Pure helpers for the local whisper.cpp Vietnamese subtitle engine:
// binary/model resolution, whisper + ffmpeg argument builders, progress parsing.
import { accessSync, existsSync, constants, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WHISPER_MODEL_NAME = 'ggml-small-q5_1.bin';
export const WHISPER_FALLBACK_MODEL_NAME = 'ggml-small.bin';
export const WHISPER_MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin';
export const WHISPER_FALLBACK_MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin';
export const WHISPER_LANGUAGE = 'vi';
export const WHISPER_PATH_COMMANDS = ['whisper-cli', 'whisper-cpp', 'main'] as const;
export const WHISPER_PREFERRED_MODELS = [WHISPER_MODEL_NAME, WHISPER_FALLBACK_MODEL_NAME] as const;

export interface WhisperBinaryResolution {
  path: string | null;
  source: 'env' | 'local' | 'path' | null;
  checked: string[];
}

export interface WhisperModelResolution {
  path: string | null;
  source: 'env' | 'system' | 'userData' | null;
  searchedDirs: string[];
}

export interface WhisperResolutionDeps {
  env?: Record<string, string | undefined>;
  homeDir?: string;
  userDataDir?: string;
  pathEnv?: string;
  exists?: (filePath: string) => boolean;
  isExecutable?: (filePath: string) => boolean;
  listDir?: (dir: string) => string[];
}

function defaultIsExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultListDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function systemModelsDir(homeDir: string): string {
  return path.join(homeDir, '.local', 'share', 'kcut', 'models');
}

export function userModelsDir(userDataDir: string): string {
  return path.join(userDataDir, 'models');
}

/**
 * Binary resolution order:
 * 1. env KCUT_WHISPER (explicit override)
 * 2. ~/.local/bin/whisper-cli
 * 3. PATH: whisper-cli, whisper-cpp, main
 */
export function resolveWhisperBinary(deps: WhisperResolutionDeps = {}): WhisperBinaryResolution {
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  const exists = deps.exists ?? existsSync;
  const isExecutable = deps.isExecutable ?? defaultIsExecutable;
  const checked: string[] = [];

  const envBin = String(env.KCUT_WHISPER ?? '').trim();
  if (envBin) {
    checked.push(envBin);
    if (exists(envBin) && isExecutable(envBin)) {
      return { path: envBin, source: 'env', checked };
    }
  }

  const localBin = path.join(homeDir, '.local', 'bin', 'whisper-cli');
  checked.push(localBin);
  if (exists(localBin) && isExecutable(localBin)) {
    return { path: localBin, source: 'local', checked };
  }

  const pathEnv = deps.pathEnv ?? env.PATH ?? '';
  const dirs = pathEnv.split(path.delimiter).filter((d) => d.length > 0);
  for (const command of WHISPER_PATH_COMMANDS) {
    for (const dir of dirs) {
      const candidate = path.join(dir, command);
      checked.push(candidate);
      if (exists(candidate) && isExecutable(candidate)) {
        return { path: candidate, source: 'path', checked };
      }
    }
  }
  return { path: null, source: null, checked };
}

/** Lists `ggml-*.bin` files in one directory, preferred Vietnamese models first. */
export function listModelsInDir(
  dir: string,
  listDir: (dir: string) => string[] = defaultListDir,
): string[] {
  const names = listDir(dir).filter((name) => /^ggml-.*\.bin$/i.test(name));
  const preferred: string[] = [];
  for (const name of WHISPER_PREFERRED_MODELS) {
    if (names.includes(name)) preferred.push(name);
  }
  const rest = names.filter((name) => !preferred.includes(name)).sort();
  return [...preferred, ...rest];
}

/**
 * Model resolution order:
 * 1. env KCUT_WHISPER_MODEL
 * 2. ~/.local/share/kcut/models/ggml-*.bin
 * 3. <userData>/models/ggml-*.bin (where the in-app download stores models)
 */
export function resolveWhisperModel(deps: WhisperResolutionDeps = {}): WhisperModelResolution {
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  const userDataDir = deps.userDataDir ?? '';
  const exists = deps.exists ?? existsSync;
  const listDir = deps.listDir ?? defaultListDir;
  const searchedDirs: string[] = [];

  const envModel = String(env.KCUT_WHISPER_MODEL ?? '').trim();
  if (envModel) {
    searchedDirs.push(envModel);
    if (exists(envModel)) return { path: envModel, source: 'env', searchedDirs };
  }

  const systemDir = systemModelsDir(homeDir);
  searchedDirs.push(systemDir);
  const systemModels = listModelsInDir(systemDir, listDir);
  if (systemModels.length > 0) {
    return { path: path.join(systemDir, systemModels[0]), source: 'system', searchedDirs };
  }

  if (userDataDir) {
    const userDir = userModelsDir(userDataDir);
    searchedDirs.push(userDir);
    const userModels = listModelsInDir(userDir, listDir);
    if (userModels.length > 0) {
      return { path: path.join(userDir, userModels[0]), source: 'userData', searchedDirs };
    }
  }

  return { path: null, source: null, searchedDirs };
}

/** whisper-cli args: Vietnamese language, SRT output written to `<outputBase>.srt`. */
export function buildWhisperArgs(opts: {
  modelPath: string;
  wavPath: string;
  outputBase: string;
  language?: string;
}): string[] {
  return [
    '-m',
    opts.modelPath,
    '-f',
    opts.wavPath,
    '-l',
    opts.language ?? WHISPER_LANGUAGE,
    '-osrt',
    '-of',
    opts.outputBase,
  ];
}

/** FFmpeg args to extract a 16 kHz mono PCM WAV for whisper.cpp. */
export function buildWhisperExtractArgs(opts: {
  inputPath: string;
  outputPath: string;
  sourceIn: number;
  duration: number;
  audioStream?: number;
}): string[] {
  const sourceIn = Number.isFinite(opts.sourceIn) ? Math.max(0, opts.sourceIn) : 0;
  const duration = Number.isFinite(opts.duration) ? Math.max(0.01, opts.duration) : 0.01;
  const streamIndex = Number.isFinite(opts.audioStream)
    ? Math.max(0, Math.floor(opts.audioStream as number))
    : 0;
  return [
    '-y',
    '-v',
    'error',
    '-ss',
    formatSecondsArg(sourceIn),
    '-t',
    formatSecondsArg(duration),
    '-i',
    opts.inputPath,
    '-map',
    `0:a:${streamIndex}`,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    opts.outputPath,
  ];
}

function formatSecondsArg(value: number): string {
  return String(Number(value.toFixed(3)));
}

/**
 * Parses whisper.cpp progress from a stderr line.
 * Supports `progress = 25%` style lines and `[HH:MM:SS.mmm --> ...]` segment
 * timestamps (percent relative to total duration when known).
 */
export function parseWhisperProgress(line: string, durationSeconds = 0): number | null {
  if (!line) return null;
  const pct = /progress\s*=\s*(\d+(?:\.\d+)?)\s*%/i.exec(line);
  if (pct) {
    const v = Number(pct[1]);
    if (Number.isFinite(v)) return Math.max(0, Math.min(100, v));
  }
  if (durationSeconds > 0) {
    const ts = /\[(\d+):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?\s*-->/.exec(line);
    if (ts) {
      const seconds =
        Number(ts[1]) * 3600 +
        Number(ts[2]) * 60 +
        Number(ts[3]) +
        Number((ts[4] ?? '0').padEnd(3, '0')) / 1000;
      if (Number.isFinite(seconds)) {
        return Math.max(0, Math.min(100, (seconds / durationSeconds) * 100));
      }
    }
  }
  return null;
}

/** Last `count` non-empty lines of a captured stderr buffer. */
export function tailLines(text: string, count = 20): string {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .slice(-count)
    .join('\n');
}
