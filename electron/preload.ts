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
  // autosave
  autosaveWrite: (content: string) => Promise<{ path: string; savedAt: number }>;
  autosaveRead: () => Promise<{ content: string; savedAt: number } | null>;
  autosaveClear: () => Promise<void>;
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
  autosaveWrite: (content) => ipcRenderer.invoke('autosave:write', content),
  autosaveRead: () => ipcRenderer.invoke('autosave:read'),
  autosaveClear: () => ipcRenderer.invoke('autosave:clear'),
};

contextBridge.exposeInMainWorld('kcut', api);

declare global {
  interface Window { kcut: KCutAPI; }
}
