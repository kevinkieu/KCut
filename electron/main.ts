import { app, BrowserWindow, ipcMain, dialog, shell, screen, globalShortcut, type IpcMainInvokeEvent } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  Recorder,
  recordingsDir,
  readRecorderSettings,
  writeRecorderSettings,
  mergeRecorderSettings,
  recorderSettingsPath,
  listPactlSources,
  splitAudioSources,
  listWindowsSystem,
  listWebcamsSystem,
  resolveCaptureArea,
  regionPickerHtml,
  type RecorderSettings,
  type CaptureRect,
  type WindowInfo,
  type RecorderFinal,
} from './recorder';
import { deserializeProject, projectDuration, type Project } from '../src/lib/project';
import {
  applyAssPath,
  buildExportGraph,
  validateTimelineExport,
  type ExportEncoder,
  type ExportPreset,
} from './exportGraph';
import {
  WHISPER_FALLBACK_MODEL_NAME,
  WHISPER_FALLBACK_MODEL_URL,
  WHISPER_MODEL_NAME,
  WHISPER_MODEL_URL,
  buildWhisperArgs,
  buildWhisperExtractArgs,
  parseWhisperProgress,
  resolveWhisperBinary,
  resolveWhisperModel,
  systemModelsDir,
  tailLines,
  userModelsDir,
} from './whisper';

const isDev = process.env.KCUT_DEV === '1';
const LOCAL_BIN_DIR = path.join(os.homedir(), '.local', 'bin');
const LOCAL_FFMPEG = path.join(LOCAL_BIN_DIR, 'ffmpeg');
const LOCAL_FFPROBE = path.join(LOCAL_BIN_DIR, 'ffprobe');
// Resolution order: explicit env override, owner's newer ~/.local/bin build, system PATH.
const FFMPEG = process.env.KCUT_FFMPEG || (existsSync(LOCAL_FFMPEG) ? LOCAL_FFMPEG : 'ffmpeg');
const FFPROBE = process.env.KCUT_FFPROBE || (existsSync(LOCAL_FFPROBE) ? LOCAL_FFPROBE : 'ffprobe');
const ICON_PATH = app.isPackaged
  ? path.join(process.resourcesPath, 'icons', '512x512.png')
  : path.join(__dirname, '..', '..', '..', 'build', 'icons', '512x512.png');
const DEFAULT_IMAGE_DURATION = 5;
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif']);
const MEDIA_EXTENSIONS = [
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus',
];

const FLATPAK_LIBVA =
  '/var/lib/flatpak/runtime/org.freedesktop.Platform/x86_64/26.08/55c0997eecae4eeeb6701b6f95c830388eee17280bb4d9e48f5e50368200188b/files/lib/x86_64-linux-gnu/libva.so.2';

// The newer ~/.local/bin static build needs a libva trampoline only for VAAPI;
// system ffmpeg from PATH does not.
function ffmpegEnv(bin: string = FFMPEG) {
  const env = { ...process.env };
  if (bin === LOCAL_FFMPEG && existsSync(FLATPAK_LIBVA)) {
    env.LD_PRELOAD = FLATPAK_LIBVA + (env.LD_PRELOAD ? ' ' + env.LD_PRELOAD : '');
  }
  return env;
}

function runProcess(bin: string, args: string[], env = process.env) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (e) => resolve({ code: -1, stdout, stderr: stderr + String(e) }));
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

interface ProbeResult {
  path: string;
  name: string;
  kind: 'video' | 'image' | 'audio';
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  thumbnailPath: string;
  thumbnailDataUrl: string;
}

function toPositiveNumber(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function probeMediaFile(filePath: string): Promise<ProbeResult> {
  if (!filePath || typeof filePath !== 'string') throw new Error('Đường dẫn media không hợp lệ');
  if (!existsSync(filePath)) throw new Error(`Không tìm thấy tệp: ${filePath}`);
  const probe = await runProcess(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath,
  ]);
  if (probe.code !== 0) {
    throw new Error(`ffprobe thất bại: ${probe.stderr.trim().slice(-300)}`);
  }
  let info: any;
  try {
    info = JSON.parse(probe.stdout);
  } catch {
    throw new Error('Không đọc được kết quả ffprobe');
  }
  const streams: any[] = Array.isArray(info.streams) ? info.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const isImage = IMAGE_EXTENSIONS.has(ext);
  let kind: ProbeResult['kind'];
  if (isImage) kind = 'image';
  else if (videoStream) kind = 'video';
  else if (audioStream) kind = 'audio';
  else throw new Error('Tệp không có stream video/audio được hỗ trợ');

  let duration = toPositiveNumber(info.format?.duration);
  if (duration === null && videoStream) duration = toPositiveNumber(videoStream.duration);
  if (duration === null && audioStream) duration = toPositiveNumber(audioStream.duration);
  if (kind === 'image') duration = DEFAULT_IMAGE_DURATION;
  if (duration === null) duration = 0;

  const width = kind === 'audio' ? 0 : Number(videoStream?.width) || 0;
  const height = kind === 'audio' ? 0 : Number(videoStream?.height) || 0;
  const hasAudio = Boolean(audioStream);

  // Thumbnail cache in userData/thumbnails.
  let thumbnailPath = '';
  let thumbnailDataUrl = '';
  try {
    const thumbDir = path.join(app.getPath('userData'), 'thumbnails');
    mkdirSync(thumbDir, { recursive: true });
    const st = statSync(filePath);
    const hash = createHash('sha1')
      .update(`${filePath}:${st.size}:${st.mtimeMs}`)
      .digest('hex')
      .slice(0, 24);
    const outPath = path.join(thumbDir, `${hash}.jpg`);
    if (!existsSync(outPath)) {
      let args: string[];
      if (kind === 'image') {
        args = ['-y', '-i', filePath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', outPath];
      } else if (kind === 'video') {
        const ss = duration > 1 ? Math.min(0.5, Math.max(0, duration - 0.1)) : 0;
        args = ['-y', '-ss', String(ss), '-i', filePath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', outPath];
      } else {
        args = ['-y', '-i', filePath, '-filter_complex', 'showwavespic=s=320x180:colors=0x4ea1ff', '-frames:v', '1', outPath];
      }
      const r = await runProcess(FFMPEG, args, ffmpegEnv());
      if (r.code !== 0 && existsSync(outPath)) {
        try { unlinkSync(outPath); } catch {}
      }
    }
    if (existsSync(outPath)) {
      thumbnailPath = outPath;
      thumbnailDataUrl = `data:image/jpeg;base64,${readFileSync(outPath).toString('base64')}`;
    }
  } catch {
    // Thumbnails are best-effort; metadata still works without one.
  }

  return {
    path: filePath,
    name: path.basename(filePath),
    kind,
    duration,
    width,
    height,
    hasAudio,
    thumbnailPath,
    thumbnailDataUrl,
  };
}

// ---------------------------------------------------------------------------
// Waveform peaks (FFmpeg decode -> mono 8 kHz f32le -> min/max buckets)
// ---------------------------------------------------------------------------

export interface WaveformPeaks {
  duration: number;
  bucketDuration: number;
  min: number[];
  max: number[];
}

const WAVEFORM_SAMPLE_RATE = 8000;
const WAVEFORM_BUCKET_SAMPLES = 400; // 0.05s per bucket
const WAVEFORM_MAX_BUCKETS = 4000;

function waveformsDir() {
  return path.join(app.getPath('userData'), 'waveforms');
}

function waveformsLookupPath(filePath: string) {
  const st = statSync(filePath);
  const hash = createHash('sha1')
    .update(`waveform:${filePath}:${st.size}:${st.mtimeMs}`)
    .digest('hex')
    .slice(0, 24);
  return path.join(waveformsDir(), `${hash}.json`);
}

async function computeWaveform(filePath: string): Promise<WaveformPeaks | null> {
  if (!filePath || typeof filePath !== 'string' || !existsSync(filePath)) return null;
  let cachePath: string;
  try {
    cachePath = waveformsLookupPath(filePath);
    if (existsSync(cachePath)) {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (
        cached &&
        typeof cached.duration === 'number' &&
        typeof cached.bucketDuration === 'number' &&
        cached.bucketDuration > 0 &&
        Array.isArray(cached.min) &&
        Array.isArray(cached.max) &&
        cached.min.length === cached.max.length
      ) {
        return {
          duration: cached.duration,
          bucketDuration: cached.bucketDuration,
          min: cached.min,
          max: cached.max,
        };
      }
    }
  } catch {
    // Corrupt cache: recompute below.
  }

  const result = await new Promise<{ min: number[]; max: number[]; samples: number } | null>(
    (resolve) => {
      let proc: ChildProcess;
      try {
        proc = spawn(
          FFMPEG,
          ['-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(WAVEFORM_SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
          { stdio: ['ignore', 'pipe', 'pipe'], env: ffmpegEnv() },
        );
      } catch {
        resolve(null);
        return;
      }
      const mins: number[] = [];
      const maxs: number[] = [];
      let carry: Buffer = Buffer.alloc(0);
      let totalSamples = 0;
      let bucketPos = 0;
      let bucketMin = Infinity;
      let bucketMax = -Infinity;
      let done = false;
      const finish = (value: { min: number[]; max: number[]; samples: number } | null) => {
        if (done) return;
        done = true;
        resolve(value);
      };
      proc.stdout?.on('data', (chunk: Buffer) => {
        const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        const usable = buf.length - (buf.length % 4);
        carry = usable < buf.length ? Buffer.from(buf.subarray(usable)) : Buffer.alloc(0);
        for (let off = 0; off < usable; off += 4) {
          const v = buf.readFloatLE(off);
          if (!Number.isFinite(v)) continue;
          const clamped = Math.max(-1, Math.min(1, v));
          if (clamped < bucketMin) bucketMin = clamped;
          if (clamped > bucketMax) bucketMax = clamped;
          bucketPos += 1;
          totalSamples += 1;
          if (bucketPos >= WAVEFORM_BUCKET_SAMPLES) {
            mins.push(bucketMin);
            maxs.push(bucketMax);
            bucketPos = 0;
            bucketMin = Infinity;
            bucketMax = -Infinity;
          }
        }
      });
      proc.stderr?.on('data', () => {});
      proc.on('error', () => finish(null));
      proc.on('close', (code) => {
        if (bucketPos > 0 && bucketMax >= bucketMin) {
          mins.push(bucketMin);
          maxs.push(bucketMax);
        }
        if ((code !== 0 && mins.length === 0) || totalSamples === 0) {
          finish(null);
          return;
        }
        finish({ min: mins, max: maxs, samples: totalSamples });
      });
    },
  );

  if (!result || result.min.length === 0) return null;

  let min = result.min;
  let max = result.max;
  let bucketDuration = WAVEFORM_BUCKET_SAMPLES / WAVEFORM_SAMPLE_RATE;
  if (min.length > WAVEFORM_MAX_BUCKETS) {
    const factor = Math.ceil(min.length / WAVEFORM_MAX_BUCKETS);
    const newMin: number[] = [];
    const newMax: number[] = [];
    for (let i = 0; i < min.length; i += factor) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let j = i; j < Math.min(min.length, i + factor); j++) {
        if (min[j] < lo) lo = min[j];
        if (max[j] > hi) hi = max[j];
      }
      newMin.push(Number(lo.toFixed(4)));
      newMax.push(Number(hi.toFixed(4)));
    }
    min = newMin;
    max = newMax;
    bucketDuration *= factor;
  } else {
    min = min.map((v) => Number(v.toFixed(4)));
    max = max.map((v) => Number(v.toFixed(4)));
  }

  const peaks: WaveformPeaks = {
    duration: result.samples / WAVEFORM_SAMPLE_RATE,
    bucketDuration,
    min,
    max,
  };
  try {
    mkdirSync(waveformsDir(), { recursive: true });
    writeFileSync(cachePath!, JSON.stringify(peaks), 'utf8');
  } catch {
    // Cache is best effort.
  }
  return peaks;
}

// ---------------------------------------------------------------------------
// Timeline export helpers
// ---------------------------------------------------------------------------

interface ActiveExport {
  proc: ChildProcess;
  cancelled: boolean;
  exited: boolean;
}

const activeExports = new Map<string, ActiveExport>();

// ---------------------------------------------------------------------------
// Automatic Vietnamese subtitles (whisper.cpp, local)
// ---------------------------------------------------------------------------

interface ActiveTranscribe {
  proc: ChildProcess | null;
  cancelled: boolean;
  phase: 'extract' | 'transcribe';
}

interface ActiveModelDownload {
  controller: AbortController;
  cancelled: boolean;
  tmpPath: string;
}

const activeTranscribes = new Map<string, ActiveTranscribe>();
let activeModelDownload: ActiveModelDownload | null = null;

function whisperStatusPayload() {
  const userDataDir = app.getPath('userData');
  const homeDir = os.homedir();
  const binary = resolveWhisperBinary();
  const model = resolveWhisperModel({ userDataDir, homeDir });
  const modelDir = userModelsDir(userDataDir);
  const systemDir = systemModelsDir(homeDir);
  const testHookPath = String(process.env.KCUT_TEST_WHISPER_SRT || '').trim();
  const testHook = Boolean(testHookPath && existsSync(testHookPath));
  const needsBinary = !binary.path;
  const needsModel = !model.path;
  let message = '';
  if (!testHook) {
    if (needsBinary && needsModel) {
      message =
        `Chưa có whisper.cpp và mô hình nhận dạng giọng nói. ` +
        `Cài đặt: đặt tệp whisper-cli tại ~/.local/bin/whisper-cli (hoặc đặt biến KCUT_WHISPER), ` +
        `sau đó bấm “Tải mô hình” để tải ${WHISPER_MODEL_NAME} vào ${modelDir} ` +
        `(hoặc chép sẵn tệp ggml-*.bin vào ${modelDir} / ${systemDir}).`;
    } else if (needsBinary) {
      message =
        `Chưa có whisper.cpp. Đặt tệp whisper-cli tại ~/.local/bin/whisper-cli ` +
        `(hoặc đặt biến KCUT_WHISPER trỏ tới tệp thực thi).`;
    } else if (needsModel) {
      message =
        `Chưa có mô hình nhận dạng giọng nói. Bấm “Tải mô hình” để tải ${WHISPER_MODEL_NAME} vào ${modelDir} ` +
        `(hoặc chép sẵn tệp ggml-*.bin vào ${modelDir} / ${systemDir}).`;
    }
  }
  return {
    ok: testHook || (!needsBinary && !needsModel),
    testHook,
    binary: binary.path,
    model: model.path,
    modelName: model.path ? path.basename(model.path) : null,
    modelDir,
    systemModelDir: systemDir,
    modelDownloadName: WHISPER_MODEL_NAME,
    modelUrl: WHISPER_MODEL_URL,
    needsBinary: testHook ? false : needsBinary,
    needsModel: testHook ? false : needsModel,
    message,
  };
}

/** Runs a child process while registering it on `entry` so cancel can kill it. */
function runTrackedProcess(
  entry: ActiveTranscribe,
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  onLine?: (line: string) => void,
): Promise<{ code: number | null; stderr: string; error?: string }> {
  return new Promise((resolve) => {
    let proc: ChildProcess;
    try {
      proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    } catch (err) {
      resolve({ code: -1, stderr: '', error: err instanceof Error ? err.message : String(err) });
      return;
    }
    entry.proc = proc;
    let stderr = '';
    let finished = false;
    const finish = (r: { code: number | null; stderr: string; error?: string }) => {
      if (finished) return;
      finished = true;
      entry.proc = null;
      resolve(r);
    };
    const handleChunk = (chunk: Buffer | string, collectStderr: boolean) => {
      const text = chunk.toString();
      if (collectStderr) stderr = (stderr + text).slice(-16000);
      if (!onLine) return;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) onLine(line);
      }
    };
    proc.stdout?.on('data', (d) => handleChunk(d, false));
    proc.stderr?.on('data', (d) => handleChunk(d, true));
    proc.on('error', (err) => finish({ code: -1, stderr, error: err.message }));
    proc.on('close', (code) => finish({ code, stderr }));
  });
}

async function downloadModelFile(
  event: IpcMainInvokeEvent,
  url: string,
  destPath: string,
  modelName: string,
): Promise<{ ok: boolean; path?: string; cancelled?: boolean; error?: string; httpStatus?: number }> {
  const controller = new AbortController();
  const tmpPath = `${destPath}.part-${process.pid}-${Date.now()}`;
  const entry: ActiveModelDownload = { controller, cancelled: false, tmpPath };
  activeModelDownload = entry;
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal });
    if (!res.ok) {
      return { ok: false, httpStatus: res.status, error: `Tải mô hình thất bại (HTTP ${res.status})` };
    }
    const totalBytes = Number(res.headers.get('content-length') || 0);
    const reader = res.body?.getReader();
    if (!reader) {
      return { ok: false, error: 'Máy chủ không trả về dữ liệu mô hình' };
    }
    mkdirSync(path.dirname(destPath), { recursive: true });
    const writer = createWriteStream(tmpPath);
    let writerError: Error | null = null;
    writer.on('error', (err) => { writerError = err; });
    let receivedBytes = 0;
    let lastSent = -1;
    const send = (status: 'downloading' | 'done' | 'cancelled' | 'error', message?: string) => {
      const percent = status === 'done' ? 100 : totalBytes > 0 ? Math.min(100, (receivedBytes / totalBytes) * 100) : 0;
      if (!event.sender.isDestroyed()) {
        event.sender.send('subtitles:modelProgress', {
          percent,
          receivedBytes,
          totalBytes,
          modelName,
          status,
          message,
        });
      }
    };
    send('downloading');
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        receivedBytes += value.byteLength;
        if (!writer.write(Buffer.from(value))) {
          await new Promise<void>((resolve, reject) => {
            writer.once('drain', () => resolve());
            writer.once('error', reject);
            controller.signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }
        if (writerError) throw writerError;
        if (entry.cancelled) {
          try { await reader.cancel(); } catch {}
          break;
        }
        const pct = totalBytes > 0 ? Math.floor((receivedBytes / totalBytes) * 100) : 0;
        if (pct !== lastSent) {
          lastSent = pct;
          send('downloading');
        }
      }
    } catch (err) {
      writer.destroy();
      removeFileQuietly(tmpPath);
      if (entry.cancelled || (err instanceof Error && err.name === 'AbortError')) {
        send('cancelled', 'Đã hủy tải mô hình.');
        return { ok: false, cancelled: true, error: 'Đã hủy tải mô hình.' };
      }
      const msg = err instanceof Error ? err.message : String(err);
      send('error', msg);
      return { ok: false, error: `Tải mô hình thất bại: ${msg}` };
    }
    if (entry.cancelled) {
      writer.destroy();
      removeFileQuietly(tmpPath);
      send('cancelled', 'Đã hủy tải mô hình.');
      return { ok: false, cancelled: true, error: 'Đã hủy tải mô hình.' };
    }
    await new Promise<void>((resolve, reject) => {
      writer.end(() => resolve());
      writer.once('error', reject);
    });
    if (writerError) throw writerError;
    renameSync(tmpPath, destPath);
    send('done');
    return { ok: true, path: destPath };
  } catch (err) {
    removeFileQuietly(tmpPath);
    if (entry.cancelled || (err instanceof Error && err.name === 'AbortError')) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('subtitles:modelProgress', {
          percent: 0,
          receivedBytes: 0,
          totalBytes: 0,
          modelName,
          status: 'cancelled',
          message: 'Đã hủy tải mô hình.',
        });
      }
      return { ok: false, cancelled: true, error: 'Đã hủy tải mô hình.' };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Tải mô hình thất bại: ${msg}` };
  } finally {
    if (activeModelDownload === entry) activeModelDownload = null;
  }
}

function parseProject(raw: unknown): Project {
  return deserializeProject(raw);
}

function validateExportRequest(rawProject: unknown): { project: Project | null; errors: string[] } {
  let project: Project;
  try {
    project = parseProject(rawProject);
  } catch (err) {
    return { project: null, errors: [`Dự án không hợp lệ: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const errors = validateTimelineExport(project, (p) => existsSync(p));
  return { project, errors };
}

function safeFileName(name: string): string {
  const cleaned = String(name || 'project')
    .replace(/[^\p{L}\p{N}\-_ ]+/gu, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'project';
}

function removeFileQuietly(filePath: string) {
  try {
    if (filePath && existsSync(filePath)) unlinkSync(filePath);
  } catch {}
}

function autosavePath() {
  return path.join(app.getPath('userData'), 'autosave.kcut.json');
}

function samplesDir() {
  return path.resolve(process.cwd(), 'samples');
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    icon: ICON_PATH,
    backgroundColor: '#0b0d10',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (isDev) {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '..', '..', 'renderer', 'index.html'));
  }
  return win;
}

app.whenReady().then(() => {
  createWindow();
  // Test hook: scripted real recording, e.g. KCUT_TEST_RECORD_SECONDS=6 KCUT_TEST_RECORD_OUT=/tmp/rec.json
  const testSecs = Number(process.env.KCUT_TEST_RECORD_SECONDS || 0);
  if (testSecs > 0) {
    const outFile = process.env.KCUT_TEST_RECORD_OUT || '';
    const viaShortcut = process.env.KCUT_TEST_RECORD_VIA_SHORTCUT === '1';
    setTimeout(() => {
      void (async () => {
        const started = viaShortcut ? await toggleShortcutRecording() : await startRecordingFromSettings();
        if (!viaShortcut) await notifyRecordState();
        setTimeout(() => {
          void (async () => {
            const final = viaShortcut ? await toggleShortcutRecording() : await recorder.stop();
            if (!viaShortcut) await notifyRecordState();
            const result = { started, final };
            if (outFile) {
              try { writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8'); } catch {}
            }
            console.log('KCUT_TEST_RECORD_RESULT ' + JSON.stringify(result));
          })();
        }, Math.round(testSecs * 1000));
      })();
    }, 1500);
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('dialog:openVideo', async () => {
  const res = await dialog.showOpenDialog({ filters: [{ name: 'Video', extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi'] }], properties: ['openFile'] });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('fs:readFile', async (_e, filePath: string) => {
  const buf = readFileSync(filePath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('media:openDialog', async () => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const res = await dialog.showOpenDialog(win, {
    title: 'Chọn media',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Tất cả media', extensions: MEDIA_EXTENSIONS },
      { name: 'Video', extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v'] },
      { name: 'Hình ảnh', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif'] },
      { name: 'Âm thanh', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return [];
  return res.filePaths;
});

ipcMain.handle('media:probe', async (_e, filePath: string) => {
  return await probeMediaFile(filePath);
});

ipcMain.handle('media:readThumbnail', async (_e, filePath: string) => {
  if (!filePath || typeof filePath !== 'string' || !existsSync(filePath)) return '';
  try {
    return `data:image/jpeg;base64,${readFileSync(filePath).toString('base64')}`;
  } catch {
    return '';
  }
});

ipcMain.handle('project:save', async (_e, req: any) => {
  const content = String(req?.content ?? '');
  let target = typeof req?.path === 'string' && req.path && !req?.saveAs ? req.path : '';
  if (!target) {
    const suggested = String(req?.suggestedName || 'project').replace(/[^\w\- ]+/g, '_').trim() || 'project';
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const res = await dialog.showSaveDialog(win, {
      title: 'Lưu dự án KCut',
      defaultPath: path.join(app.getPath('documents'), `${suggested}.kcut.json`),
      filters: [{ name: 'KCut Project', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  writeFileSync(target, content, 'utf8');
  return { path: target };
});

ipcMain.handle('subtitles:openDialog', async () => {
  // Test hook: skip the native dialog for scripted smoke checks.
  const testSrt = process.env.KCUT_TEST_SRT_PATH;
  if (testSrt && existsSync(testSrt)) {
    return { path: testSrt, name: path.basename(testSrt), content: readFileSync(testSrt, 'utf8') };
  }
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const res = await dialog.showOpenDialog(win, {
    title: 'Nhập phụ đề SRT',
    properties: ['openFile'],
    filters: [{ name: 'Phụ đề SRT', extensions: ['srt'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  try {
    return { path: filePath, name: path.basename(filePath), content: readFileSync(filePath, 'utf8') };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('subtitles:whisperStatus', async () => whisperStatusPayload());

ipcMain.handle('subtitles:modelDownload', async (event) => {
  if (activeModelDownload) {
    return { ok: false, error: 'Đang tải mô hình khác.' };
  }
  const userDataDir = app.getPath('userData');
  const dir = userModelsDir(userDataDir);
  const primary = await downloadModelFile(
    event,
    WHISPER_MODEL_URL,
    path.join(dir, WHISPER_MODEL_NAME),
    WHISPER_MODEL_NAME,
  );
  if (primary.ok || primary.cancelled) {
    return { ...primary, fallback: false };
  }
  if (primary.httpStatus === 404 || primary.httpStatus === 410) {
    const fallback = await downloadModelFile(
      event,
      WHISPER_FALLBACK_MODEL_URL,
      path.join(dir, WHISPER_FALLBACK_MODEL_NAME),
      WHISPER_FALLBACK_MODEL_NAME,
    );
    return { ...fallback, fallback: true };
  }
  return { ...primary, fallback: false };
});

ipcMain.handle('subtitles:modelDownloadCancel', async () => {
  if (!activeModelDownload) return { cancelled: false };
  activeModelDownload.cancelled = true;
  try {
    activeModelDownload.controller.abort();
  } catch {}
  return { cancelled: true };
});

ipcMain.handle('subtitles:transcribe', async (event, req: any) => {
  const id = typeof req?.id === 'string' && req.id ? req.id : `sub-${Date.now()}`;
  const mediaPath = typeof req?.mediaPath === 'string' ? req.mediaPath : '';
  const sourceIn = Number(req?.sourceIn);
  const duration = Number(req?.duration);
  const audioStream = Number(req?.audioStream) || 0;
  if (!mediaPath) {
    return { ok: false, error: 'Chưa chọn clip media có âm thanh để nhận dạng.' };
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    return { ok: false, error: 'Thời lượng clip không hợp lệ để nhận dạng phụ đề.' };
  }
  const safeIn = Number.isFinite(sourceIn) ? Math.max(0, sourceIn) : 0;

  // Test hook: bypass ffmpeg + whisper and feed a canned SRT through the same
  // renderer insertion path.
  const testSrt = String(process.env.KCUT_TEST_WHISPER_SRT || '').trim();
  if (testSrt && existsSync(testSrt)) {
    try {
      const content = readFileSync(testSrt, 'utf8');
      return { ok: true, srt: content, engine: 'test-hook', durationSeconds: duration };
    } catch (err) {
      return { ok: false, error: `Không đọc được tệp SRT thử nghiệm: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  if (!existsSync(mediaPath)) {
    return { ok: false, error: `Không tìm thấy tệp media: ${mediaPath}` };
  }

  const status = whisperStatusPayload();
  if (!status.ok || !status.binary || !status.model) {
    return {
      ok: false,
      error: status.message || 'Thiếu whisper.cpp hoặc mô hình nhận dạng.',
      needsBinary: status.needsBinary,
      needsModel: status.needsModel,
    };
  }
  if (activeTranscribes.size > 0) {
    return { ok: false, error: 'Đang có tiến trình nhận dạng phụ đề khác.' };
  }

  const safeId = id.replace(/[^\w-]/g, '_');
  const stamp = `${process.pid}-${Date.now()}`;
  const wavPath = path.join(os.tmpdir(), `kcut-whisper-${safeId}-${stamp}.wav`);
  const outputBase = path.join(os.tmpdir(), `kcut-whisper-${safeId}-${stamp}`);
  const srtPath = `${outputBase}.srt`;
  const entry: ActiveTranscribe = { proc: null, cancelled: false, phase: 'extract' };
  activeTranscribes.set(id, entry);

  const sendProgress = (phase: 'extract' | 'transcribe', percent: number) => {
    if (event.sender.isDestroyed()) return;
    event.sender.send('subtitles:transcribeProgress', {
      id,
      phase,
      percent: Math.max(0, Math.min(100, percent)),
    });
  };
  const cancelledResult = { ok: false, cancelled: true, error: 'Đã hủy nhận dạng phụ đề.' };

  try {
    // 1. Extract 16 kHz mono WAV of the clip's source range + audio stream.
    entry.phase = 'extract';
    sendProgress('extract', 0);
    const extractArgs = buildWhisperExtractArgs({
      inputPath: mediaPath,
      outputPath: wavPath,
      sourceIn: safeIn,
      duration,
      audioStream,
    });
    const extract = await runTrackedProcess(entry, FFMPEG, extractArgs, ffmpegEnv());
    if (entry.cancelled) return cancelledResult;
    if (extract.error) {
      return { ok: false, error: `Không chạy được FFmpeg: ${extract.error}`, stderrTail: tailLines(extract.stderr) };
    }
    if (extract.code !== 0 || !existsSync(wavPath)) {
      return {
        ok: false,
        code: extract.code,
        error: `Trích âm thanh thất bại (mã ${extract.code ?? '?'}).`,
        stderrTail: tailLines(extract.stderr),
      };
    }

    // 2. Run whisper.cpp: Vietnamese, SRT output.
    entry.phase = 'transcribe';
    sendProgress('transcribe', 0);
    const whisperArgs = buildWhisperArgs({
      modelPath: status.model,
      wavPath,
      outputBase,
    });
    let lastProgress = -1;
    const onLine = (line: string) => {
      const pct = parseWhisperProgress(line, duration);
      if (pct !== null && Math.floor(pct) !== lastProgress) {
        lastProgress = Math.floor(pct);
        sendProgress('transcribe', pct);
      }
    };
    const run = await runTrackedProcess(entry, status.binary, whisperArgs, process.env, onLine);
    if (entry.cancelled) return cancelledResult;
    if (run.error) {
      return { ok: false, error: `Không chạy được whisper.cpp: ${run.error}`, stderrTail: tailLines(run.stderr) };
    }
    if (run.code !== 0) {
      return {
        ok: false,
        code: run.code,
        error: `whisper.cpp thất bại (mã ${run.code ?? '?'}).`,
        stderrTail: tailLines(run.stderr),
      };
    }
    if (!existsSync(srtPath)) {
      return {
        ok: false,
        error: 'whisper.cpp không tạo ra tệp phụ đề (clip có thể không có tiếng nói).',
        stderrTail: tailLines(run.stderr),
      };
    }
    const srt = readFileSync(srtPath, 'utf8');
    if (!srt.trim()) {
      return {
        ok: false,
        error: 'whisper.cpp không nhận dạng được lời nói nào trong clip.',
        stderrTail: tailLines(run.stderr),
      };
    }
    sendProgress('transcribe', 100);
    return {
      ok: true,
      srt,
      engine: path.basename(status.binary),
      model: path.basename(status.model),
      durationSeconds: duration,
    };
  } finally {
    activeTranscribes.delete(id);
    removeFileQuietly(wavPath);
    removeFileQuietly(srtPath);
  }
});

ipcMain.handle('subtitles:transcribeCancel', async (_e, id: string) => {
  const entry = activeTranscribes.get(String(id ?? ''));
  if (!entry || !entry.proc) return { cancelled: false };
  entry.cancelled = true;
  const proc = entry.proc;
  try {
    proc.kill('SIGTERM');
  } catch {}
  const timer = setTimeout(() => {
    try {
      proc.kill('SIGKILL');
    } catch {}
  }, 1500);
  if (typeof timer.unref === 'function') timer.unref();
  return { cancelled: true };
});

ipcMain.handle('subtitles:exportSrt', async (_e, req: any) => {
  const content = String(req?.content ?? '');
  if (!content.trim()) return { error: 'Không có phụ đề để xuất.' };
  let target = '';
  const testOut = String(process.env.KCUT_TEST_SRT_EXPORT_PATH || '').trim();
  if (testOut) {
    target = testOut;
  } else {
    let dir = '';
    try {
      dir = app.getPath('documents');
    } catch {
      dir = path.join(process.env.HOME || '', 'Documents');
    }
    const suggested = safeFileName(String(req?.suggestedName || 'phu-de'));
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const res = await dialog.showSaveDialog(win, {
      title: 'Xuất phụ đề SRT',
      defaultPath: path.join(dir, `${suggested}.srt`),
      filters: [{ name: 'Phụ đề SRT', extensions: ['srt'] }],
    });
    if (res.canceled || !res.filePath) return null;
    target = res.filePath;
  }
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    return { path: target };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('project:open', async () => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const res = await dialog.showOpenDialog(win, {
    title: 'Mở dự án KCut',
    properties: ['openFile'],
    filters: [{ name: 'KCut Project', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  return { path: filePath, content: readFileSync(filePath, 'utf8') };
});

ipcMain.handle('autosave:write', async (_e, content: string) => {
  const target = autosavePath();
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, String(content ?? ''), 'utf8');
  renameSync(tmp, target);
  return { path: target, savedAt: Date.now() };
});

ipcMain.handle('autosave:read', async () => {
  const target = autosavePath();
  if (!existsSync(target)) return null;
  const content = readFileSync(target, 'utf8');
  return { content, savedAt: statSync(target).mtimeMs };
});

ipcMain.handle('autosave:clear', async () => {
  const target = autosavePath();
  if (existsSync(target)) {
    try { unlinkSync(target); } catch {}
  }
});

ipcMain.handle('app:getFfmpegPath', async () => FFMPEG);
ipcMain.handle('app:getSamplesDir', async () => samplesDir());
ipcMain.handle('app:getSamplePath', async (_e, name: string) => path.join(samplesDir(), name));

ipcMain.handle('export:run', async (event, req: any) => {
  const encoder = req.encoder as string;
  const outputPath = req.outputPath as string;
  const width = req.width ?? 1920;
  const height = req.height ?? 1080;
  const fps = req.fps ?? 30;
  const mainA = req.mainA as string;
  const mainB = req.mainB as string;
  const overlay = req.overlay as string;
  const text = String(req.text ?? 'KCut Prototype');
  const trimAStart = req.trimAStart ?? 0;
  const trimAEnd = req.trimAEnd ?? 10;
  const trimBStart = req.trimBStart ?? 0;
  const trimBEnd = req.trimBEnd ?? 10;
  const aDur = trimAEnd - trimAStart;
  const bDur = trimBEnd - trimBStart;
  const xfadeDur = 1;
  const total = Math.max(1, aDur + bDur - xfadeDur);
  const scale = 0.32;
  const pipW = Math.round(width * scale);
  const pipH = Math.round(height * scale);

  const args: string[] = ['-y'];
  args.push('-ss', String(trimAStart), '-t', String(aDur), '-i', mainA);
  args.push('-ss', String(trimBStart), '-t', String(bDur), '-i', mainB);
  args.push('-ss', '0', '-t', String(total + 1), '-i', overlay);

  const fcLines = [
    `[0:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[v0]`,
    `[1:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[v1]`,
    `[2:v]scale=${pipW}:${pipH},setsar=1,fps=${fps},format=yuva420p[pip]`,
    `[v0][v1]xfade=transition=fade:duration=${xfadeDur}:offset=${aDur - xfadeDur}[vxf]`,
    `[vxf][pip]overlay=W-w-20:20:enable='between(t,0,${total})'[vov]`,
    `[vov]drawtext=text='${text.replace(/'/g, "\\'")}':fontsize=48:fontcolor=white:x=(w-text_w)/2:y=h-80:box=1:boxcolor=black@0.5:boxborderw=10[vtext]`,
  ];
  if (encoder === 'h264_vaapi') {
    fcLines.push(`[vtext]format=nv12,hwupload[vout]`);
  } else {
    fcLines.push(`[vtext]null[vout]`);
  }
  fcLines.push(`[0:a]atrim=start=0,asetpts=PTS-STARTPTS,afade=t=out:st=${aDur - xfadeDur}:d=${xfadeDur}[a0]`);
  fcLines.push(`[1:a]atrim=start=0,asetpts=PTS-STARTPTS,adelay=${Math.round((aDur - xfadeDur) * 1000)}|${Math.round((aDur - xfadeDur) * 1000)},afade=t=in:st=0:d=${xfadeDur}[a1]`);
  fcLines.push(`[a0][a1]amix=inputs=2:duration=longest:dropout_transition=0,alimiter=limit=0.95[aout]`);
  const fc = fcLines.join(';');

  args.push('-filter_complex', fc);
  args.push('-map', '[vout]', '-map', '[aout]');

  if (encoder === 'h264_vaapi') {
    args.push('-vaapi_device', '/dev/dri/renderD128');
    args.push('-c:v', 'h264_vaapi');
  } else {
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '20');
  }
  args.push('-c:a', 'aac', '-b:a', '128k');
  args.push('-r', String(fps));
  args.push('-t', String(total));
  args.push(outputPath);

  const env = ffmpegEnv();
  return await new Promise((resolve) => {
    const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      const m = s.match(/time=(\d+:\d+:\d+\.\d+)/);
      if (m) event.sender.send('export:progress', { time: m[1], encoder });
    });
    proc.on('close', (code) => {
      const tail = stderr.split('\n').slice(-25).join('\n');
      if (code === 0) resolve({ ok: true, outputPath, stderrTail: tail });
      else resolve({ ok: false, outputPath, stderrTail: tail, code });
    });
    proc.on('error', (e) => resolve({ ok: false, outputPath, stderrTail: String(e) }));
  });
});

// ---------------------------------------------------------------------------
// Slice 1B IPC: waveform, media existence/relink, timeline export
// ---------------------------------------------------------------------------

ipcMain.handle('waveform:get', async (_e, filePath: string) => {
  try {
    return await computeWaveform(String(filePath ?? ''));
  } catch {
    return null;
  }
});

ipcMain.handle('media:checkPaths', async (_e, paths: unknown) => {
  if (!Array.isArray(paths)) return [];
  return paths.map((p) => typeof p === 'string' && p.length > 0 && existsSync(p));
});

ipcMain.handle('media:pickRelink', async (_e, req: any) => {
  const kind = req?.kind;
  const title = req?.name ? `Gắn lại tệp cho "${req.name}"` : 'Gắn lại tệp media';
  const filters =
    kind === 'video'
      ? [{ name: 'Video', extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v'] }]
      : kind === 'image'
        ? [{ name: 'Hình ảnh', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif'] }]
        : kind === 'audio'
          ? [{ name: 'Âm thanh', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'] }]
          : [{ name: 'Tất cả media', extensions: MEDIA_EXTENSIONS }];
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const res = await dialog.showOpenDialog(win, {
    title,
    properties: ['openFile'],
    filters,
  });
  if (res.canceled || !res.filePaths.length) return null;
  return await probeMediaFile(res.filePaths[0]);
});

ipcMain.handle('project:resolveRelinks', async (_e, req: any) => {
  const projectPath = typeof req?.projectPath === 'string' ? req.projectPath : '';
  const items = Array.isArray(req?.items) ? req.items : [];
  if (!projectPath || !items.length) return [];
  const folder = path.dirname(projectPath);
  const out: { id: string; info: ProbeResult }[] = [];
  for (const item of items) {
    const id = typeof item?.id === 'string' ? item.id : '';
    const fileName = typeof item?.name === 'string' && item.name ? item.name : path.basename(String(item?.path || ''));
    if (!id || !fileName) continue;
    const candidate = path.join(folder, fileName);
    if (!existsSync(candidate)) continue;
    try {
      const info = await probeMediaFile(candidate);
      out.push({ id, info });
    } catch {
      // Auto-relink is best effort per item.
    }
  }
  return out;
});

ipcMain.handle('export:validate', async (_e, rawProject: unknown) => {
  const { errors } = validateExportRequest(rawProject);
  return { ok: errors.length === 0, errors };
});

ipcMain.handle('export:pickOutput', async (_e, req: any) => {
  // Test hook: skip the native dialog for scripted smoke checks.
  const testOut = process.env.KCUT_TEST_EXPORT_PATH;
  if (testOut) return testOut;
  let dir = '';
  try {
    dir = app.getPath('videos');
  } catch {
    dir = path.join(process.env.HOME || '', 'Videos');
  }
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const res = await dialog.showSaveDialog(win, {
    title: 'Chọn nơi lưu video xuất',
    defaultPath: path.join(dir, `${safeFileName(req?.projectName || 'project')}.mp4`),
    filters: [{ name: 'Video MP4', extensions: ['mp4'] }],
  });
  if (res.canceled || !res.filePath) return null;
  return res.filePath;
});

ipcMain.handle('export:start', async (event, req: any) => {
  const id = typeof req?.id === 'string' && req.id ? req.id : `exp-${Date.now()}`;
  const outputPath = typeof req?.outputPath === 'string' ? req.outputPath : '';
  if (!outputPath) {
    return { ok: false, error: 'Chưa chọn đường dẫn xuất video.' };
  }
  const preset = req?.preset as ExportPreset;
  if (preset !== '1080p' && preset !== '720p') {
    return { ok: false, error: 'Preset xuất không hợp lệ.' };
  }
  const encoder = req?.encoder as ExportEncoder;
  if (encoder !== 'libx264' && encoder !== 'h264_vaapi') {
    return { ok: false, error: 'Bộ mã hóa không hợp lệ.' };
  }
  const { project, errors } = validateExportRequest(req?.project);
  if (!project || errors.length > 0) {
    return { ok: false, error: errors.join(' ') || 'Dự án không hợp lệ.' };
  }
  if (activeExports.has(id)) {
    return { ok: false, error: 'Đang có phiên xuất trùng id.' };
  }
  let args: string[];
  let assTempPath = '';
  try {
    const graph = buildExportGraph(project, { preset, encoder });
    if (graph.assContent) {
      const safeId = id.replace(/[^\w-]/g, '_');
      assTempPath = path.join(os.tmpdir(), `kcut-ass-${safeId}-${Date.now()}.ass`);
      writeFileSync(assTempPath, graph.assContent, 'utf8');
      args = [...applyAssPath(graph, assTempPath), outputPath];
    } else {
      args = [...graph.args, outputPath];
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  args.splice(1, 0, '-progress', 'pipe:1', '-nostats');
  try {
    mkdirSync(path.dirname(outputPath), { recursive: true });
  } catch {}
  const totalDuration = projectDuration(project);
  const startedAt = Date.now();
  const env = ffmpegEnv();

  return await new Promise((resolve) => {
    let proc: ChildProcess;
    try {
      proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    } catch (err) {
      resolve({ ok: false, error: `Không chạy được FFmpeg: ${err instanceof Error ? err.message : String(err)}`, outputPath });
      return;
    }
    const entry: ActiveExport = { proc, cancelled: false, exited: false };
    activeExports.set(id, entry);

    let stderr = '';
    let stdoutBuf = '';
    let currentTime = 0;
    let finished = false;

    const sendProgress = () => {
      const elapsedMs = Date.now() - startedAt;
      const percent = totalDuration > 0 ? Math.max(0, Math.min(100, (currentTime / totalDuration) * 100)) : 0;
      if (!event.sender.isDestroyed()) {
        event.sender.send('timeline-export:progress', {
          id,
          percent,
          timeSeconds: currentTime,
          elapsedMs,
          duration: totalDuration,
        });
      }
    };

    proc.stdout?.on('data', (d) => {
      stdoutBuf += d.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const v = Number(line.slice('out_time_us='.length));
          if (Number.isFinite(v) && v >= 0) currentTime = v / 1_000_000;
        } else if (line.startsWith('out_time_ms=')) {
          const v = Number(line.slice('out_time_ms='.length));
          if (Number.isFinite(v) && v >= 0) currentTime = v / 1_000_000;
        } else if (line.startsWith('progress=')) {
          if (line === 'progress=end') currentTime = totalDuration;
          sendProgress();
        }
      }
    });
    proc.stderr?.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-12000);
    });

    const finish = (result: any) => {
      if (finished) return;
      finished = true;
      entry.exited = true;
      activeExports.delete(id);
      if (assTempPath) removeFileQuietly(assTempPath);
      resolve(result);
    };

    proc.on('close', (code) => {
      if (entry.cancelled) {
        removeFileQuietly(outputPath);
        finish({
          ok: false,
          cancelled: true,
          outputPath,
          error: 'Đã hủy xuất video.',
        });
        return;
      }
      const tail = stderr.split('\n').slice(-25).join('\n');
      if (code === 0 && existsSync(outputPath)) {
        sendProgress();
        finish({ ok: true, outputPath, durationSeconds: totalDuration });
      } else {
        removeFileQuietly(outputPath);
        finish({
          ok: false,
          outputPath,
          code,
          error: `Xuất video thất bại (mã ${code ?? '?'}).`,
          stderrTail: tail,
        });
      }
    });
    proc.on('error', (err) => {
      removeFileQuietly(outputPath);
      finish({
        ok: false,
        outputPath,
        error: `Không chạy được FFmpeg: ${err.message}`,
        stderrTail: stderr.split('\n').slice(-25).join('\n'),
      });
    });
  });
});

ipcMain.handle('export:cancel', async (_e, id: string) => {
  const entry = activeExports.get(String(id ?? ''));
  if (!entry) return { cancelled: false };
  entry.cancelled = true;
  try {
    entry.proc.kill('SIGTERM');
  } catch {}
  const timer = setTimeout(() => {
    if (!entry.exited) {
      try {
        entry.proc.kill('SIGKILL');
      } catch {}
    }
  }, 1500);
  if (typeof timer.unref === 'function') timer.unref();
  return { cancelled: true };
});

ipcMain.handle('export:reveal', async (_e, filePath: string) => {
  const target = String(filePath ?? '');
  if (!target) return false;
  try {
    if (existsSync(target)) {
      shell.showItemInFolder(target);
      return true;
    }
    const res = await shell.openPath(path.dirname(target));
    return res === '';
  } catch {
    return false;
  }
});

// ---------------------------------------------------------------------------
// Audio stream helpers (multi-track recordings) + screen recorder IPC
// ---------------------------------------------------------------------------

const recorder = new Recorder(
  {
    ffmpeg: FFMPEG,
    ffprobe: FFPROBE,
    env: ffmpegEnv(),
    videosDir: recordingsDir(),
    display: process.env.DISPLAY || ':0',
  },
  (p) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('record:progress', p);
    }
  },
);

function primaryDisplayInfo() {
  const d = screen.getPrimaryDisplay();
  const size = d.size;
  return { width: size.width, height: size.height };
}

function runCaptureSync(cmd: string, args: string[]): string {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 2000 });
    return r.status === 0 ? r.stdout : '';
  } catch {
    return '';
  }
}

function hasCommand(cmd: string): boolean {
  try {
    return spawnSync('which', [cmd], { encoding: 'utf8', timeout: 1000 }).status === 0;
  } catch {
    return false;
  }
}

function loadRecorderSettingsFile(): RecorderSettings {
  return readRecorderSettings(recorderSettingsPath(app.getPath('userData')));
}

function saveRecorderSettingsFile(patch: any, replace = false): RecorderSettings {
  const file = recorderSettingsPath(app.getPath('userData'));
  const base = replace ? readRecorderSettings('') : readRecorderSettings(file);
  const next = mergeRecorderSettings(base, patch);
  return writeRecorderSettings(file, next);
}

function availableWindows(): { windows: WindowInfo[]; source: string } {
  const disp = primaryDisplayInfo();
  return listWindowsSystem(runCaptureSync, hasCommand, disp);
}

function openRegionPicker(): Promise<CaptureRect | null> {
  return new Promise((resolve) => {
    const d = screen.getPrimaryDisplay();
    const b = d.bounds;
    const win = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
    });
    let done = false;
    const finish = (rect: CaptureRect | null) => {
      if (done) return;
      done = true;
      ipcMain.removeListener('record:region-picked', onPicked);
      try {
        if (!win.isDestroyed()) win.close();
      } catch {}
      resolve(rect);
    };
    const onPicked = (ev: any, rect: any) => {
      if (ev.sender !== win.webContents) return;
      if (!rect || typeof rect !== 'object') return finish(null);
      const x = Math.max(0, Math.floor(Number(rect.x) || 0));
      const y = Math.max(0, Math.floor(Number(rect.y) || 0));
      const width = Math.floor(Number(rect.width) || 0);
      const height = Math.floor(Number(rect.height) || 0);
      if (width < 10 || height < 10) return finish(null);
      finish({ x: x + b.x, y: y + b.y, width, height });
    };
    ipcMain.on('record:region-picked', onPicked);
    win.on('closed', () => finish(null));
    win.setAlwaysOnTop(true, 'screen-saver');
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(regionPickerHtml()));
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
      win.show();
      win.focus();
    });
  });
}

async function startRecordingFromSettings(patch?: any): Promise<RecorderFinal> {
  const settings = patch ? saveRecorderSettingsFile(patch) : loadRecorderSettingsFile();
  const disp = primaryDisplayInfo();
  const winList = availableWindows().windows;
  const cap = resolveCaptureArea(settings, disp, winList);
  const res = await recorder.start({
    display: process.env.DISPLAY || ':0',
    x: cap.x,
    y: cap.y,
    width: cap.width,
    height: cap.height,
    fps: settings.fps,
    bitrateMbps: settings.bitrateMbps,
    desktopAudio: settings.desktopAudio,
    micAudio: settings.micAudio,
    desktopSource: settings.desktopSource ?? undefined,
    micSource: settings.micSource ?? undefined,
    webcam: {
      enabled: settings.webcamEnabled,
      device: settings.webcamDevice,
      width: settings.webcamWidth,
      height: settings.webcamHeight,
      fps: settings.webcamFps,
      pip: {
        corner: settings.pipCorner,
        scale: settings.pipScale,
        radius: settings.pipRadius,
        borderWidth: settings.pipBorderWidth,
        borderColor: settings.pipBorderColor,
      },
    },
  });
  if (cap.warnings.length) {
    res.warnings = [...cap.warnings, ...(res.warnings || [])];
  }
  return res;
}

async function toggleShortcutRecording(): Promise<RecorderFinal | null> {
  if (recorder.active) {
    const final = await recorder.stop();
    await notifyRecordState();
    return final;
  }
  const res = await startRecordingFromSettings();
  await notifyRecordState();
  return res;
}

ipcMain.handle('media:audioStreams', async (_e, filePath: string) => {
  if (!filePath || typeof filePath !== 'string' || !existsSync(filePath)) return 0;
  try {
    const r = await runProcess(FFPROBE, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', filePath]);
    if (r.code !== 0) return 0;
    return r.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  } catch {
    return 0;
  }
});

async function notifyRecordState() {
  const st = recorder.status();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('record:state', { recording: recorder.active, status: st });
  }
}

ipcMain.handle('record:start', async (_e, options: any) => {
  const res = await startRecordingFromSettings(options);
  await notifyRecordState();
  return res;
});

ipcMain.handle('record:stop', async () => {
  const res = await recorder.stop();
  await notifyRecordState();
  return res;
});

ipcMain.handle('record:status', async () => ({ recording: recorder.active, status: recorder.status() }));

ipcMain.handle('record:settings:get', async () => loadRecorderSettingsFile());

ipcMain.handle('record:settings:set', async (_e, patch: any) => saveRecorderSettingsFile(patch));

ipcMain.handle('record:sources', async () => {
  const sources = listPactlSources(runCaptureSync);
  return splitAudioSources(sources);
});

ipcMain.handle('record:windows', async () => availableWindows());

ipcMain.handle('record:webcams', async () => listWebcamsSystem(runCaptureSync));

ipcMain.handle('record:pickRegion', async () => openRegionPicker());

app.on('before-quit', () => {
  globalShortcut.unregisterAll();
  recorder.killNow();
});

app.whenReady().then(() => {
  try {
    globalShortcut.register('Control+Shift+R', () => {
      void toggleShortcutRecording().catch(() => {});
    });
  } catch {}
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('before-quit', () => {
  for (const entry of activeExports.values()) {
    try {
      entry.cancelled = true;
      entry.proc.kill('SIGKILL');
    } catch {}
  }
  activeExports.clear();
  for (const entry of activeTranscribes.values()) {
    try {
      entry.cancelled = true;
      entry.proc?.kill('SIGKILL');
    } catch {}
  }
  activeTranscribes.clear();
  if (activeModelDownload) {
    try {
      activeModelDownload.cancelled = true;
      activeModelDownload.controller.abort();
    } catch {}
  }
});
