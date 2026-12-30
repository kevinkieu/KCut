// Built-in screen recorder (x11grab + h264_vaapi/libx264 fallback).
// Pure argument builder is exported for unit tests; the Recorder class needs Electron main.

import {
  spawn,
  spawnSync,
  type ChildProcess,
} from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type RecorderFps = 30 | 60;
export type RecorderBitrate = 8 | 12 | 20;

export interface RecorderOptions {
  display: string;
  width: number;
  height: number;
  fps: RecorderFps;
  bitrateMbps: RecorderBitrate;
  video: boolean;
  desktopAudio: boolean;
  micAudio: boolean;
  desktopSource?: string;
  micSource?: string;
  encoder: 'h264_vaapi' | 'libx264';
}

export interface RecorderProgress {
  recording: boolean;
  elapsed: number;
  sizeBytes: number;
  droppedFrames: number | null;
  encoder: 'h264_vaapi' | 'libx264';
  outputPath: string;
  warnings: string[];
}

export interface RecorderFinal {
  ok: boolean;
  stale?: boolean;
  outputPath: string;
  mkvPath: string;
  remuxed: boolean;
  duration: number;
  sizeBytes: number;
  encoder: 'h264_vaapi' | 'libx264';
  warnings: string[];
  error?: string;
  stderrTail?: string;
}

export interface AudioSources {
  desktop: string | null;
  mic: string | null;
}

export function evenDim(v: number): number {
  const n = Math.max(2, Math.floor(v));
  return n % 2 === 0 ? n : n - 1;
}

/** Builds the FFmpeg argument list for a recording session. */
export function buildRecorderArgs(opts: RecorderOptions, outputPath: string): string[] {
  const w = evenDim(opts.width);
  const h = evenDim(opts.height);
  const args: string[] = ['-hide_banner', '-y'];
  const audioInputs: string[] = [];
  if (opts.desktopAudio && opts.desktopSource) {
    audioInputs.push(opts.desktopSource);
  }
  if (opts.micAudio && opts.micSource && opts.micSource !== opts.desktopSource) {
    audioInputs.push(opts.micSource);
  }
  if (opts.video) {
    args.push('-f', 'x11grab', '-draw_mouse', '1', '-framerate', String(opts.fps), '-video_size', `${w}x${h}`, '-i', opts.display);
  }
  for (const src of audioInputs) {
    args.push('-f', 'pulse', '-i', src);
  }
  const prefixIdx = opts.video ? 1 : 0;
  const maps: string[] = [];
  if (opts.video) maps.push('-map', '0:v:0');
  for (let i = 0; i < audioInputs.length; i++) maps.push('-map', `${prefixIdx + i}:a:0`);
  if (!opts.video) {
    // Audio-only fallback (e.g. x11grab unavailable): still need video stream? Keep it simple, audio only.
    args.push(...maps);
  } else {
    args.push(...maps);
  }

  if (opts.video) {
    if (opts.encoder === 'h264_vaapi') {
      args.push('-vaapi_device', '/dev/dri/renderD128');
      args.push('-c:v', 'h264_vaapi', '-vf', 'format=nv12,hwupload', '-qp', '23');
      args.push('-b:v', `${opts.bitrateMbps}M`, '-maxrate', `${opts.bitrateMbps}M`, '-bufsize', `${opts.bitrateMbps * 2}M`);
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p');
      args.push('-b:v', `${opts.bitrateMbps}M`, '-maxrate', `${opts.bitrateMbps}M`, '-bufsize', `${opts.bitrateMbps * 2}M`);
      args.push('-g', String(opts.fps * 2));
    }
  }
  if (audioInputs.length > 0) {
    args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2');
  }
  args.push('-f', 'matroska', outputPath);
  return args;
}

export function parseDroppedFrames(stderr: string): number | null {
  const all = [...stderr.matchAll(/frame=\s*(\d+).*?drop=\s*(\d+)/g)];
  for (let i = all.length - 1; i >= 0; i--) {
    const v = Number(all[i][2]);
    if (Number.isFinite(v)) return v;
  }
  return null;
}

export function parseElapsed(stderr: string): number | null {
  const all = [...stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number.isFinite(sec) ? sec : null;
}

export function looksLikeVaapiFailure(stderr: string): boolean {
  return /vaapi|vaInitialize|vaGetDisplay|No supported formats|Failed to initialise|Device creation failed|failed to open.*renderD/i.test(stderr);
}

export function defaultAudioSources(run: (cmd: string, args: string[]) => string): AudioSources {
  let sink = '';
  let source = '';
  try {
    sink = run('pactl', ['get-default-sink']).trim();
  } catch {}
  try {
    source = run('pactl', ['get-default-source']).trim();
  } catch {}
  let desktop: string | null = sink ? `${sink}.monitor` : null;
  let mic: string | null = source && !source.endsWith('.monitor') ? source : null;
  try {
    const list = run('pactl', ['list', 'short', 'sources']);
    const names = list
      .split('\n')
      .map((l) => l.split('\t')[1]?.trim())
      .filter(Boolean) as string[];
    if (desktop && !names.includes(desktop)) {
      desktop = names.find((n) => n.endsWith('.monitor')) ?? null;
    }
    if (mic && !names.includes(mic)) mic = null;
    if (!mic) mic = names.find((n) => !n.endsWith('.monitor') && n !== desktop) ?? null;
  } catch {}
  return { desktop, mic };
}

export interface RecorderDeps {
  ffmpeg: string;
  ffprobe: string;
  env: NodeJS.ProcessEnv;
  videosDir: string;
  display: string;
}

function runCapture(cmd: string, args: string[]): string {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 2000 });
    return r.status === 0 ? r.stdout : '';
  } catch {
    return '';
  }
}

export class Recorder {
  private proc: ChildProcess | null = null;
  private opts: RecorderOptions | null = null;
  private outputPath = '';
  private startedAt = 0;
  private stderr = '';
  private warnings: string[] = [];
  private stopping = false;
  private stopPromise: Promise<RecorderFinal> | null = null;
  private resolveStop: ((r: RecorderFinal) => void) | null = null;
  private descending: RecorderFinal | null = null;
  private emitTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private exitHandlers = new Map<ChildProcess, (code: number | null) => void>();

  constructor(private deps: RecorderDeps, private onProgress: (p: RecorderProgress) => void) {}

  get active(): boolean {
    return Boolean(this.proc) || this.stopping;
  }

  status(): RecorderProgress | null {
    if (!this.opts) return null;
    return {
      recording: Boolean(this.proc) && !this.stopping,
      elapsed: this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0,
      sizeBytes: this.outputPath && existsSync(this.outputPath) ? statSync(this.outputPath).size : 0,
      droppedFrames: parseDroppedFrames(this.stderr),
      encoder: this.opts.encoder,
      outputPath: this.outputPath,
      warnings: this.warnings.slice(),
    };
  }

  private emit() {
    const s = this.status();
    if (s) this.onProgress(s);
  }

  /** Runs FFmpeg; resolves with initial stderr if it fails during init (detect vaapi problems), or null if it keeps running. */
  private launch(opts: RecorderOptions, outputPath: string): Promise<{ proc: ChildProcess; initError: string | null }> {
    return new Promise((resolve, reject) => {
      let proc: ChildProcess;
      try {
        proc = spawn(this.deps.ffmpeg, buildRecorderArgs(opts, outputPath), {
          stdio: ['pipe', 'ignore', 'pipe'],
          env: this.deps.env,
        });
      } catch (err) {
        reject(err);
        return;
      }
      let settled = false;
      let buf = '';
      const finishInitOk = () => {
        if (settled) return;
        settled = true;
        resolve({ proc, initError: null });
      };
      // If not exited within 1.2s it's recording; vaapi init failures happen in the first frames.
      const initTimer = setTimeout(finishInitOk, 1200);
      proc.stderr?.on('data', (d) => {
        const s = d.toString();
        buf += s;
        this.stderr = (this.stderr + s).slice(-16000);
        if (!settled && buf.length > 0 && /\b(Output #0|Press \[q\]|frame=\s*\d+)/.test(buf)) {
          clearTimeout(initTimer);
          finishInitOk();
        }
      });
      proc.on('error', (err) => {
        clearTimeout(initTimer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      this.exitHandlers.set(proc, (code) => {
        clearTimeout(initTimer);
        if (!settled) {
          settled = true;
          resolve({ proc, initError: buf + `\nexit=${code}` });
          return;
        }
        if (this.proc === proc && this.resolveStop) {
          const r = this.resolveStop;
          this.resolveStop = null;
          r(this.buildFinal(code, true));
        }
      });
      proc.on('close', (code) => this.exitHandlers.get(proc)?.(code));
    });
  }

  async start(rawOpts: Partial<RecorderOptions> & { desktopAudio?: boolean; micAudio?: boolean }): Promise<RecorderFinal> {
    if (this.active) {
      return { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder: 'h264_vaapi', warnings: [], error: 'Đang có bản ghi khác chạy.' };
    }
    const desc = defaultAudioSources(runCapture);
    const warnings: string[] = [];
    const desktopOn = rawOpts.desktopAudio !== false;
    const micOn = rawOpts.micAudio !== false;
    let desktopSource = desc.desktop ?? undefined;
    let micSource = desc.mic ?? undefined;
    if (desktopOn && !desktopSource) warnings.push('Không tìm thấy nguồn tiếng game (monitor) — ghi không có tiếng game.');
    if (micOn && !micSource) warnings.push('Không tìm thấy micro — ghi không có micro.');
    const opts: RecorderOptions = {
      display: rawOpts.display || this.deps.display,
      width: evenDim(Number(rawOpts.width) || 1920),
      height: evenDim(Number(rawOpts.height) || 1080),
      fps: rawOpts.fps === 30 ? 30 : 60,
      bitrateMbps: rawOpts.bitrateMbps === 8 || rawOpts.bitrateMbps === 20 ? rawOpts.bitrateMbps : 12,
      video: true,
      desktopAudio: desktopOn && Boolean(desktopSource),
      micAudio: micOn && Boolean(micSource),
      desktopSource,
      micSource,
      encoder: 'h264_vaapi',
    };
    const now = new Date();
    const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    try {
      mkdirSync(this.deps.videosDir, { recursive: true });
    } catch {}
    const outputPath = path.join(this.deps.videosDir, `quay-${ts}.mkv`);
    this.opts = opts;
    this.outputPath = outputPath;
    this.stderr = '';
    this.warnings = warnings;
    this.stopping = false;
    this.descending = null;
    this.stopPromise = null;

    let launched: { proc: ChildProcess; initError: string | null };
    try {
      launched = await this.launch(opts, outputPath);
    } catch (err) {
      return this.failStart(`Không chạy được FFmpeg: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (launched.initError) {
      const errText = launched.initError;
      if (looksLikeVaapiFailure(errText)) {
        warnings.push('Không khởi tạo được VAAPI — chuyển sang libx264 (CPU).');
        opts.encoder = 'libx264';
        this.stderr = '';
        try {
          launched = await this.launch(opts, outputPath);
        } catch (err) {
          return this.failStart(`Không chạy được FFmpeg: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (launched.initError) {
          return this.failStart('Ghi màn hình thất bại (cả VAAPI lẫn libx264).', launched.initError);
        }
      } else {
        return this.failStart('Ghi màn hình thất bại.', errText);
      }
    }
    this.proc = launched.proc;
    this.startedAt = Date.now();
    this.started = true;
    this.emitTimer = setInterval(() => this.emit(), 500);
    this.emit();
    return {
      ok: true,
      outputPath,
      mkvPath: outputPath,
      remuxed: false,
      duration: 0,
      sizeBytes: 0,
      encoder: opts.encoder,
      warnings,
    };
  }

  private failStart(error: string, stderrTail?: string): RecorderFinal {
    const tail = (stderrTail ?? this.stderr).split('\n').slice(-25).join('\n');
    try { this.proc?.kill('SIGKILL'); } catch {}
    if (this.outputPath) {
      try { rmSync(this.outputPath, { force: true }); } catch {}
    }
    this.proc = null;
    this.opts = null;
    return { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder: 'h264_vaapi', warnings: this.warnings.slice(), error, stderrTail: tail };
  }

  async stop(): Promise<RecorderFinal> {
    if (this.stopPromise) return this.stopPromise;
    if (!this.proc) return this.descending ?? { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder: 'h264_vaapi', warnings: [], error: 'Không có bản ghi đang chạy.' };
    this.stopping = true;
    const proc = this.proc;
    this.stopPromise = new Promise<RecorderFinal>((resolve) => {
      this.resolveStop = resolve;
    });
    try {
      proc.stdin?.write('q');
    } catch {}
    const term = setTimeout(() => { try { proc.kill('SIGTERM'); } catch {} }, 4000);
    const kill = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 7000);
    if (typeof term.unref === 'function') term.unref();
    if (typeof kill.unref === 'function') kill.unref();
    proc.once('close', () => { clearTimeout(term); clearTimeout(kill); });
    const final = await this.stopPromise;
    this.proc = null;
    if (this.emitTimer) { clearInterval(this.emitTimer); this.emitTimer = null; }
    this.stopPromise = null;
    this.opts = null;
    this.stopping = false;
    this.descending = final;
    this.emit();
    return final;
  }

  private buildFinal(code: number | null, expected = true): RecorderFinal {
    const mkvPath = this.outputPath;
    const encoder = this.opts?.encoder ?? 'h264_vaapi';
    const warnings = this.warnings.slice();
    const sizeBytes = mkvPath && existsSync(mkvPath) ? statSync(mkvPath).size : 0;
    const tail = this.stderr.split('\n').slice(-25).join('\n');
    if (!expected) {
      // A relaunch (VAAPI -> libx264 fallback) replaced the process; this close is stale.
      return { ok: false, stale: true, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder, warnings };
    }
    if (!sizeBytes) {
      const msg = code === 0 || code === 255
        ? 'Ghi màn hình thất bại: FFmpeg dừng sớm, không có dữ liệu ghi.'
        : `Ghi màn hình thất bại (mã ${code ?? '?'}).`;
      return { ok: false, outputPath: '', mkvPath: '', remuxed: false, duration: 0, sizeBytes: 0, encoder, warnings, error: msg, stderrTail: tail };
    }
    const hasAudio = Boolean(this.opts?.desktopAudio || this.opts?.micAudio);
    const mp4Path = mkvPath.replace(/\.mkv$/i, '.mp4');
    const ffArgs = ['-hide_banner', '-nostdin', '-y', '-i', mkvPath, '-map', '0:v:0'];
    if (hasAudio) ffArgs.push('-map', '0:a?', '-c:a', 'copy');
    ffArgs.push('-c:v', 'copy', '-movflags', '+faststart', mp4Path);
    let remuxed = false;
    try {
      const r = spawnSync(this.deps.ffmpeg, ffArgs, { encoding: 'utf8', env: this.deps.env, timeout: 60000 });
      if (r.status === 0 && existsSync(mp4Path) && statSync(mp4Path).size > 0) {
        remuxed = true;
      } else {
        try { rmSync(mp4Path, { force: true }); } catch {}
        warnings.push('Không chuyển được sang MP4 — giữ lại tệp MKV.');
      }
    } catch {
      warnings.push('Không chuyển được sang MP4 — giữ lại tệp MKV.');
    }
    const finalPath = remuxed ? mp4Path : mkvPath;
    let duration = 0;
    try {
      const r = spawnSync(this.deps.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', finalPath], { encoding: 'utf8', timeout: 5000 });
      duration = Number(r.stdout.trim()) || parseElapsed(this.stderr) || 0;
    } catch {
      duration = parseElapsed(this.stderr) ?? 0;
    }
    const finalSize = existsSync(finalPath) ? statSync(finalPath).size : sizeBytes;
    return { ok: true, outputPath: finalPath, mkvPath, remuxed, duration, sizeBytes: finalSize, encoder, warnings };
  }

  async cancelAndWait(): Promise<void> {
    if (!this.proc && !this.stopPromise) return;
    try {
      await this.stop();
    } catch {}
  }

  killNow(): void {
    if (this.emitTimer) { clearInterval(this.emitTimer); this.emitTimer = null; }
    try { this.proc?.kill('SIGKILL'); } catch {}
  }
}

export function recordingsDir(): string {
  return path.join(os.homedir(), 'Videos', 'KCut');
}
