import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const isDev = process.env.KCUT_DEV === '1';
const FFMPEG = process.env.KCUT_FFMPEG || path.join(process.env.HOME || '', '.local', 'bin', 'ffmpeg');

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

  const flatVa = '/var/lib/flatpak/runtime/org.freedesktop.Platform/x86_64/26.08/55c0997eecae4eeeb6701b6f95c830388eee17280bb4d9e48f5e50368200188b/files/lib/x86_64-linux-gnu/libva.so.2';
  const env = { ...process.env };
  const fs = await import('node:fs');
  if (fs.existsSync(flatVa)) env.LD_PRELOAD = flatVa + (env.LD_PRELOAD ? ' ' + env.LD_PRELOAD : '');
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
