import { contextBridge, ipcRenderer } from 'electron';

export interface KCutAPI {
  openVideo: () => Promise<string | null>;
  readFile: (path: string) => Promise<ArrayBuffer>;
  getFfmpegPath: () => Promise<string>;
  getSamplesDir: () => Promise<string>;
  getSamplePath: (name: string) => Promise<string>;
  runExport: (req: any) => Promise<{ ok: boolean; outputPath: string; stderrTail: string; code?: number }>;
  onExportProgress: (cb: (p: any) => void) => () => void;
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
};

contextBridge.exposeInMainWorld('kcut', api);

declare global {
  interface Window { kcut: KCutAPI; }
}
