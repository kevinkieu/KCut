import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface ProbeMediaResult {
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

export interface WaveformPeaks {
  duration: number;
  bucketDuration: number;
  min: number[];
  max: number[];
}

export interface TimelineExportProgress {
  id: string;
  percent: number;
  timeSeconds: number;
  elapsedMs: number;
  duration: number;
}

export interface TimelineExportResult {
  ok: boolean;
  outputPath?: string;
  error?: string;
  stderrTail?: string;
  cancelled?: boolean;
  code?: number | null;
  durationSeconds?: number;
}


export interface RecorderOptions {
  fps: 30 | 60;
  bitrateMbps: 8 | 12 | 20;
  desktopAudio: boolean;
  micAudio: boolean;
  desktopSource?: string | null;
  micSource?: string | null;
}

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RecorderCaptureSettings {
  mode: 'full' | 'region' | 'window';
  region: CaptureRect | null;
  windowId: string | null;
  windowTitle: string | null;
  windowRect: CaptureRect | null;
}

export interface RecorderSettings {
  fps: 30 | 60;
  bitrateMbps: 8 | 12 | 20;
  desktopAudio: boolean;
  micAudio: boolean;
  desktopSource: string | null;
  micSource: string | null;
  capture: RecorderCaptureSettings;
  webcamEnabled: boolean;
  webcamDevice: string | null;
  webcamWidth: number;
  webcamHeight: number;
  webcamFps: number;
  pipCorner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  pipScale: number;
  pipRadius: number;
  pipBorderWidth: number;
  pipBorderColor: string;
}

export interface WebcamInfo {
  path: string;
  name: string;
  captureCapable: boolean;
}

export interface WebcamPipConfig {
  corner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
  scale: number;
  radius: number;
  borderWidth: number;
  borderColor: string;
}

export interface AudioSourceInfo {
  name: string;
  description: string;
}

export interface WindowInfo {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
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

export interface RecorderResult {
  ok: boolean;
  outputPath: string;
  mkvPath: string;
  remuxed: boolean;
  duration: number;
  sizeBytes: number;
  encoder: 'h264_vaapi' | 'libx264';
  warnings: string[];
  error?: string;
  stderrTail?: string;
  webcamPath?: string | null;
  webcamOffsetMs?: number | null;
  webcamPip?: WebcamPipConfig | null;
}

export interface WhisperEngineStatus {
  ok: boolean;
  testHook: boolean;
  binary: string | null;
  model: string | null;
  modelName: string | null;
  modelDir: string;
  systemModelDir: string;
  modelDownloadName: string;
  modelUrl: string;
  needsBinary: boolean;
  needsModel: boolean;
  message: string;
}

export interface WhisperModelProgress {
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  modelName: string;
  status: 'downloading' | 'done' | 'cancelled' | 'error';
  message?: string;
}

export interface WhisperModelDownloadResult {
  ok: boolean;
  path?: string;
  cancelled?: boolean;
  error?: string;
  fallback?: boolean;
}

export interface WhisperTranscribeProgress {
  id: string;
  phase: 'extract' | 'transcribe';
  percent: number;
}

export interface WhisperTranscribeResult {
  ok: boolean;
  srt?: string;
  engine?: string;
  model?: string;
  durationSeconds?: number;
  error?: string;
  stderrTail?: string;
  cancelled?: boolean;
  code?: number | null;
  needsBinary?: boolean;
  needsModel?: boolean;
}

export interface SrtExportResult {
  path?: string;
  error?: string;
}

export interface KCutAPI {
  // legacy prototype helpers
  openVideo: () => Promise<string | null>;
  readFile: (path: string) => Promise<ArrayBuffer>;
  getFfmpegPath: () => Promise<string>;
  getSamplesDir: () => Promise<string>;
  getSamplePath: (name: string) => Promise<string>;
  runExport: (req: any) => Promise<{ ok: boolean; outputPath: string; stderrTail: string; code?: number }>;
  onExportProgress: (cb: (p: any) => void) => () => void;
  // media bin
  openMediaDialog: () => Promise<string[]>;
  probeMedia: (path: string) => Promise<ProbeMediaResult>;
  readThumbnail: (path: string) => Promise<string>;
  getPathForFile: (file: File) => string;
  // project files
  saveProject: (req: {
    content: string;
    path?: string | null;
    saveAs?: boolean;
    suggestedName?: string;
  }) => Promise<{ path: string } | null>;
  openProject: () => Promise<{ path: string; content: string } | null>;
  openSrtDialog: () => Promise<{ path: string; name: string; content: string } | { error: string } | null>;
  // automatic Vietnamese subtitles (whisper.cpp local)
  whisperStatus: () => Promise<WhisperEngineStatus>;
  downloadWhisperModel: () => Promise<WhisperModelDownloadResult>;
  cancelWhisperDownload: () => Promise<{ cancelled: boolean }>;
  onWhisperModelProgress: (cb: (p: WhisperModelProgress) => void) => () => void;
  transcribeMedia: (req: {
    id: string;
    mediaPath: string;
    sourceIn: number;
    duration: number;
    audioStream?: number;
  }) => Promise<WhisperTranscribeResult>;
  cancelTranscribe: (id: string) => Promise<{ cancelled: boolean }>;
  onTranscribeProgress: (cb: (p: WhisperTranscribeProgress) => void) => () => void;
  exportSrt: (req: { content: string; suggestedName?: string }) => Promise<SrtExportResult | null>;
  // autosave
  autosaveWrite: (content: string) => Promise<{ path: string; savedAt: number }>;
  autosaveRead: () => Promise<{ content: string; savedAt: number } | null>;
  autosaveClear: () => Promise<void>;
  // waveform
  getWaveform: (path: string) => Promise<WaveformPeaks | null>;
  // media existence / relink
  checkPaths: (paths: string[]) => Promise<boolean[]>;
  pickRelinkFile: (req: { name?: string; kind?: string }) => Promise<ProbeMediaResult | null>;
  resolveRelinks: (req: {
    projectPath: string;
    items: { id: string; name: string; path: string }[];
  }) => Promise<{ id: string; info: ProbeMediaResult }[]>;
  // timeline export
  validateExport: (project: unknown) => Promise<{ ok: boolean; errors: string[] }>;
  pickExportOutput: (req: { projectName: string }) => Promise<string | null>;
  startTimelineExport: (req: {
    id: string;
    project: unknown;
    preset: '1080p' | '720p';
    encoder: 'libx264' | 'h264_vaapi';
    outputPath: string;
  }) => Promise<TimelineExportResult>;
  cancelTimelineExport: (id: string) => Promise<{ cancelled: boolean }>;
  onTimelineExportProgress: (cb: (p: TimelineExportProgress) => void) => () => void;
  revealExport: (path: string) => Promise<boolean>;
  // screen recorder
  getAudioStreamCount: (path: string) => Promise<number>;
  recordStart: (options: RecorderOptions) => Promise<RecorderResult>;
  recordStop: () => Promise<RecorderResult>;
  recordStatus: () => Promise<{ recording: boolean; status: RecorderProgress | null }>;
  recordGetSettings: () => Promise<RecorderSettings>;
  recordSetSettings: (patch: Partial<RecorderSettings>) => Promise<RecorderSettings>;
  recordListSources: () => Promise<{ desktop: AudioSourceInfo[]; mic: AudioSourceInfo[] }>;
  recordListWindows: () => Promise<{ windows: WindowInfo[]; source: string }>;
  recordListWebcams: () => Promise<WebcamInfo[]>;
  recordPickRegion: () => Promise<CaptureRect | null>;
  onRecordProgress: (cb: (p: RecorderProgress) => void) => () => void;
  onRecordState: (cb: (s: { recording: boolean; status: RecorderProgress | null }) => void) => () => void;
}

const api: KCutAPI = {
  openVideo: () => ipcRenderer.invoke('dialog:openVideo'),
  readFile: (p) => ipcRenderer.invoke('fs:readFile', p),
  getFfmpegPath: () => ipcRenderer.invoke('app:getFfmpegPath'),
  getSamplesDir: () => ipcRenderer.invoke('app:getSamplesDir'),
  getSamplePath: (n) => ipcRenderer.invoke('app:getSamplePath', n),
  runExport: (req) => ipcRenderer.invoke('export:run', req),
  onExportProgress: (cb) => {
    const h = (_e: any, p: any) => cb(p);
    ipcRenderer.on('export:progress', h);
    return () => ipcRenderer.removeListener('export:progress', h);
  },
  openMediaDialog: () => ipcRenderer.invoke('media:openDialog'),
  probeMedia: (p) => ipcRenderer.invoke('media:probe', p),
  readThumbnail: (p) => ipcRenderer.invoke('media:readThumbnail', p),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  saveProject: (req) => ipcRenderer.invoke('project:save', req),
  openProject: () => ipcRenderer.invoke('project:open'),
  openSrtDialog: () => ipcRenderer.invoke('subtitles:openDialog'),
  whisperStatus: () => ipcRenderer.invoke('subtitles:whisperStatus'),
  downloadWhisperModel: () => ipcRenderer.invoke('subtitles:modelDownload'),
  cancelWhisperDownload: () => ipcRenderer.invoke('subtitles:modelDownloadCancel'),
  onWhisperModelProgress: (cb) => {
    const h = (_e: any, p: any) => cb(p);
    ipcRenderer.on('subtitles:modelProgress', h);
    return () => ipcRenderer.removeListener('subtitles:modelProgress', h);
  },
  transcribeMedia: (req) => ipcRenderer.invoke('subtitles:transcribe', req),
  cancelTranscribe: (id) => ipcRenderer.invoke('subtitles:transcribeCancel', id),
  onTranscribeProgress: (cb) => {
    const h = (_e: any, p: any) => cb(p);
    ipcRenderer.on('subtitles:transcribeProgress', h);
    return () => ipcRenderer.removeListener('subtitles:transcribeProgress', h);
  },
  exportSrt: (req) => ipcRenderer.invoke('subtitles:exportSrt', req),
  autosaveWrite: (content) => ipcRenderer.invoke('autosave:write', content),
  autosaveRead: () => ipcRenderer.invoke('autosave:read'),
  autosaveClear: () => ipcRenderer.invoke('autosave:clear'),
  getWaveform: (p) => ipcRenderer.invoke('waveform:get', p),
  checkPaths: (paths) => ipcRenderer.invoke('media:checkPaths', paths),
  pickRelinkFile: (req) => ipcRenderer.invoke('media:pickRelink', req),
  resolveRelinks: (req) => ipcRenderer.invoke('project:resolveRelinks', req),
  validateExport: (project) => ipcRenderer.invoke('export:validate', project),
  pickExportOutput: (req) => ipcRenderer.invoke('export:pickOutput', req),
  startTimelineExport: (req) => ipcRenderer.invoke('export:start', req),
  cancelTimelineExport: (id) => ipcRenderer.invoke('export:cancel', id),
  onTimelineExportProgress: (cb) => {
    const h = (_e: any, p: any) => cb(p);
    ipcRenderer.on('timeline-export:progress', h);
    return () => ipcRenderer.removeListener('timeline-export:progress', h);
  },
  revealExport: (p) => ipcRenderer.invoke('export:reveal', p),
  getAudioStreamCount: (p) => ipcRenderer.invoke('media:audioStreams', p),
  recordStart: (o) => ipcRenderer.invoke('record:start', o),
  recordStop: () => ipcRenderer.invoke('record:stop'),
  recordStatus: () => ipcRenderer.invoke('record:status'),
  recordGetSettings: () => ipcRenderer.invoke('record:settings:get'),
  recordSetSettings: (patch) => ipcRenderer.invoke('record:settings:set', patch),
  recordListSources: () => ipcRenderer.invoke('record:sources'),
  recordListWindows: () => ipcRenderer.invoke('record:windows'),
  recordListWebcams: () => ipcRenderer.invoke('record:webcams'),
  recordPickRegion: () => ipcRenderer.invoke('record:pickRegion'),
  onRecordProgress: (cb) => {
    const h = (_e: any, p: any) => cb(p);
    ipcRenderer.on('record:progress', h);
    return () => ipcRenderer.removeListener('record:progress', h);
  },
  onRecordState: (cb) => {
    const h = (_e: any, s: any) => cb(s);
    ipcRenderer.on('record:state', h);
    return () => ipcRenderer.removeListener('record:state', h);
  },
};

contextBridge.exposeInMainWorld('kcut', api);

declare global {
  interface Window { kcut: KCutAPI; }
}
