import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const isDev = process.env.KCUT_DEV === '1';
const FFMPEG = process.env.KCUT_FFMPEG || path.join(process.env.HOME || '', '.local', 'bin', 'ffmpeg');
const FFPROBE = process.env.KCUT_FFPROBE || path.join(process.env.HOME || '', '.local', 'bin', 'ffprobe');
const DEFAULT_IMAGE_DURATION = 5;
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif']);
const MEDIA_EXTENSIONS = [
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus',
];

const FLATPAK_LIBVA =
  '/var/lib/flatpak/runtime/org.freedesktop.Platform/x86_64/26.08/55c0997eecae4eeeb6701b6f95c830388eee17280bb4d9e48f5e50368200188b/files/lib/x86_64-linux-gnu/libva.so.2';

function ffmpegEnv() {
  const env = { ...process.env };
  if (existsSync(FLATPAK_LIBVA)) {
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
      const r = await runProcess(FFMPEG, args, process.env);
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
