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
  openVideo: () => Promise<string | null>;
  readFile: (path: string) => Promise<ArrayBuffer>;
  getFfmpegPath: () => Promise<string>;
  getSamplesDir: () => Promise<string>;
  getSamplePath: (name: string) => Promise<string>;
  runExport: (req: any) => Promise<{ ok: boolean; outputPath: string; stderrTail: string; code?: number }>;
  onExportProgress: (cb: (p: any) => void) => () => void;
  openMediaDialog: () => Promise<string[]>;
  probeMedia: (path: string) => Promise<ProbeMediaResult>;
  readThumbnail: (path: string) => Promise<string>;
  getPathForFile: (file: File) => string;
  saveProject: (req: {
    content: string;
    path?: string | null;
    saveAs?: boolean;
    suggestedName?: string;
  }) => Promise<{ path: string } | null>;
  openProject: () => Promise<{ path: string; content: string } | null>;
  autosaveWrite: (content: string) => Promise<{ path: string; savedAt: number }>;
  autosaveRead: () => Promise<{ content: string; savedAt: number } | null>;
  autosaveClear: () => Promise<void>;
}

declare global {
  interface Window {
    kcut: KCutAPI;
  }
}
