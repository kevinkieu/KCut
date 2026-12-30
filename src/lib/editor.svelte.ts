// Editor state: Svelte 5 runes wrapper around the pure project model + history.
import * as P from './project';
import type { Clip, ClipPatch, MediaAsset, OpResult, Project, Track } from './project';
import type {
  ProbeMediaResult,
  SrtExportResult,
  WaveformPeaks,
  WhisperEngineStatus,
  WhisperModelDownloadResult,
  WhisperModelProgress,
  WhisperTranscribeResult,
} from '../global';
import { offsetSrtCues, parseSrt, textClipsToSrt, type SrtCue } from './srt';

const EPS = 1e-6;
const HISTORY_LIMIT = 100;

export class Editor {
  project = $state<Project>(P.createProject());
  selectedClipId = $state<string | null>(null);
  playhead = $state(0);
  playing = $state(false);
  zoom = $state(60); // pixels per second
  dirty = $state(false);
  savedPath = $state<string | null>(null);
  past = $state<string[]>([]);
  future = $state<string[]>([]);
  notice = $state('');
  autosaveStatus = $state('');
  thumbs = $state<Record<string, string>>({});
  revision = $state(0);
  missingIds = $state<Record<string, boolean>>({});
  waveforms = $state<Record<string, WaveformPeaks | null>>({});
  // Automatic Vietnamese subtitles (whisper.cpp local).
  whisperStatus = $state<WhisperEngineStatus | null>(null);
  whisperPhase = $state<'idle' | 'downloading' | 'transcribing' | 'done' | 'error'>('idle');
  whisperPercent = $state(0);
  whisperMessage = $state('');
  whisperStderrTail = $state('');
  whisperTarget = $state('');
  whisperModelProgress = $state<WhisperModelProgress | null>(null);
  transcribeId = $state<string | null>(null);

  private waveformPending = new Map<string, Promise<WaveformPeaks | null>>();
  private whisperListenersBound = false;

  private gestureSnapshot: string | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  get selectedClip(): Clip | null {
    if (!this.selectedClipId) return null;
    return P.getClip(this.project, this.selectedClipId) ?? null;
  }

  get duration(): number {
    return P.projectDuration(this.project);
  }

  toast(message: string): void {
    this.notice = message;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      if (this.notice === message) this.notice = '';
    }, 3200);
  }

  private snapshot(): string {
    return P.serializeProject(this.project);
  }

  private pushHistory(before: string): void {
    const next = this.past.slice();
    next.push(before);
    if (next.length > HISTORY_LIMIT) next.splice(0, next.length - HISTORY_LIMIT);
    this.past = next;
    this.future = [];
  }

  private replaceProject(next: Project, history = true): void {
    if (history && this.gestureSnapshot === null) {
      this.pushHistory(this.snapshot());
    }
    this.project = next;
    this.revision += 1;
    this.dirty = true;
    if (this.selectedClipId && !P.getClip(next, this.selectedClipId)) {
      this.selectedClipId = null;
    }
    const dur = P.projectDuration(next);
    if (this.playhead > dur) this.playhead = dur;
    if (this.playhead < 0) this.playhead = 0;
  }

  private applyProject(next: Project, history = true): boolean {
    if (next === this.project) return false;
    this.replaceProject(next, history);
    return true;
  }

  private applyResult(result: OpResult, opts: { silent?: boolean; history?: boolean } = {}): boolean {
    if (!result.ok) {
      if (!opts.silent && result.error) this.toast(result.error);
      return false;
    }
    if (result.project === this.project) return true;
    this.replaceProject(result.project, opts.history !== false);
    return true;
  }

  // ----- history -----

  undo(): void {
    if (this.gestureSnapshot !== null) return;
    if (!this.past.length) {
      this.toast('Không còn thao tác để hoàn tác');
      return;
    }
    const past = this.past.slice();
    const previous = past.pop()!;
    const future = [this.snapshot(), ...this.future].slice(0, HISTORY_LIMIT);
    this.past = past;
    this.future = future;
    try {
      const restored = P.deserializeProject(previous);
      this.playing = false;
      this.project = restored;
      this.revision += 1;
      this.dirty = true;
      if (this.selectedClipId && !P.getClip(restored, this.selectedClipId)) {
        this.selectedClipId = null;
      }
      this.playhead = Math.min(this.playhead, P.projectDuration(restored));
      this.toast('Đã hoàn tác');
      void this.refreshMissingMedia();
    } catch (err) {
      this.toast(`Không thể hoàn tác: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  redo(): void {
    if (this.gestureSnapshot !== null) return;
    if (!this.future.length) {
      this.toast('Không còn thao tác để làm lại');
      return;
    }
    const future = this.future.slice();
    const next = future.shift()!;
    const past = this.past.slice();
    past.push(this.snapshot());
    if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT);
    this.past = past;
    this.future = future;
    try {
      const restored = P.deserializeProject(next);
      this.playing = false;
      this.project = restored;
      this.revision += 1;
      this.dirty = true;
      if (this.selectedClipId && !P.getClip(restored, this.selectedClipId)) {
        this.selectedClipId = null;
      }
      this.playhead = Math.min(this.playhead, P.projectDuration(restored));
      this.toast('Đã làm lại');
      void this.refreshMissingMedia();
    } catch (err) {
      this.toast(`Không thể làm lại: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  beginGesture(): void {
    if (this.gestureSnapshot === null) this.gestureSnapshot = this.snapshot();
  }

  endGesture(): void {
    const before = this.gestureSnapshot;
    this.gestureSnapshot = null;
    if (before === null) return;
    const now = this.snapshot();
    if (now !== before) {
      this.pushHistory(before);
      this.dirty = true;
    }
  }

  // ----- project files / autosave -----

  loadProject(project: Project, path: string | null, dirty: boolean): void {
    this.playing = false;
    this.project = project;
    this.revision += 1;
    this.selectedClipId = null;
    this.playhead = 0;
    this.savedPath = path;
    this.dirty = dirty;
    this.past = [];
    this.future = [];
    this.missingIds = {};
    this.waveforms = {};
    this.waveformPending.clear();
    void this.refreshThumbnails();
  }

  // ----- media presence / relink / waveforms -----

  isMediaMissing(mediaId: string): boolean {
    return Boolean(this.missingIds[mediaId]);
  }

  async refreshMissingMedia(): Promise<Record<string, boolean>> {
    const captured = this.project.media.map((m) => ({ id: m.id, path: m.path }));
    if (!captured.length) {
      if (Object.keys(this.missingIds).length) this.missingIds = {};
      return {};
    }
    let present: boolean[] = [];
    try {
      present = await window.kcut.checkPaths(captured.map((m) => m.path));
    } catch {
      return this.missingIds;
    }
    const next: Record<string, boolean> = {};
    for (let i = 0; i < captured.length; i++) {
      const cur = P.getMedia(this.project, captured[i].id);
      if (cur && cur.path === captured[i].path && present[i] === false) {
        next[captured[i].id] = true;
      }
    }
    this.missingIds = next;
    return next;
  }

  private async autoRelinkFromFolder(projectPath: string): Promise<number> {
    const missing = this.project.media.filter((m) => this.missingIds[m.id]);
    if (!missing.length) return 0;
    let found: { id: string; info: ProbeMediaResult }[] = [];
    try {
      found = await window.kcut.resolveRelinks({
        projectPath,
        items: missing.map((m) => ({ id: m.id, name: m.name, path: m.path })),
      });
    } catch {
      return 0;
    }
    let applied = 0;
    for (const item of found) {
      const res = P.relinkMedia(this.project, item.id, {
        path: item.info.path,
        name: item.info.name,
        kind: item.info.kind,
        duration: item.info.duration,
        width: item.info.width,
        height: item.info.height,
        hasAudio: item.info.hasAudio,
        thumbnailPath: item.info.thumbnailPath || undefined,
      });
      if (!res.ok) continue;
      this.project = res.project;
      this.revision += 1;
      this.dirty = true;
      applied += 1;
      if (item.info.thumbnailDataUrl) {
        this.thumbs = { ...this.thumbs, [item.id]: item.info.thumbnailDataUrl };
      }
    }
    if (applied > 0) {
      this.toast(`Đã tự động gắn lại ${applied} tệp media theo tên trong thư mục dự án`);
      await this.refreshMissingMedia();
    }
    return applied;
  }

  async relinkMedia(mediaId: string): Promise<boolean> {
    const media = P.getMedia(this.project, mediaId);
    if (!media) {
      this.toast('Không tìm thấy media để gắn lại');
      return false;
    }
    let info: ProbeMediaResult | null = null;
    try {
      info = await window.kcut.pickRelinkFile({ name: media.name, kind: media.kind });
    } catch (err) {
      this.toast(`Không đọc được tệp: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    if (!info) return false;
    const res = P.relinkMedia(this.project, mediaId, {
      path: info.path,
      name: info.name,
      kind: info.kind,
      duration: info.duration,
      width: info.width,
      height: info.height,
      hasAudio: info.hasAudio,
      thumbnailPath: info.thumbnailPath || undefined,
    });
    if (!res.ok) {
      this.toast(res.error ?? 'Không thể gắn lại media');
      return false;
    }
    this.applyResult(res);
    const nextMissing = { ...this.missingIds };
    delete nextMissing[mediaId];
    this.missingIds = nextMissing;
    if (info.thumbnailDataUrl) {
      this.thumbs = { ...this.thumbs, [mediaId]: info.thumbnailDataUrl };
    } else {
      const thumbs = { ...this.thumbs };
      delete thumbs[mediaId];
      this.thumbs = thumbs;
    }
    const waves = { ...this.waveforms };
    delete waves[mediaId];
    this.waveforms = waves;
    this.waveformPending.delete(mediaId);
    this.toast(`Đã gắn lại: ${info.name}`);
    return true;
  }

  async loadWaveform(media: MediaAsset): Promise<WaveformPeaks | null> {
    if (!media || media.kind === 'image' || !media.hasAudio) return null;
    if (media.id in this.waveforms) return this.waveforms[media.id];
    if (this.missingIds[media.id]) return null;
    let pending = this.waveformPending.get(media.id);
    if (!pending) {
      const mediaPath = media.path;
      pending = window.kcut
        .getWaveform(mediaPath)
        .then((peaks) => {
          const normalized = peaks && Array.isArray(peaks.min) && peaks.min.length > 0 ? peaks : null;
          const cur = P.getMedia(this.project, media.id);
          if (cur && cur.path === mediaPath) {
            this.waveforms = { ...this.waveforms, [media.id]: normalized };
          }
          return normalized;
        })
        .catch(() => {
          this.waveforms = { ...this.waveforms, [media.id]: null };
          return null;
        })
        .finally(() => {
          this.waveformPending.delete(media.id);
        });
      this.waveformPending.set(media.id, pending);
    }
    return await pending;
  }

  async refreshThumbnails(): Promise<void> {
    for (const media of this.project.media) {
      if (this.thumbs[media.id]) continue;
      if (!media.thumbnailPath) continue;
      try {
        const url = await window.kcut.readThumbnail(media.thumbnailPath);
        if (url) this.thumbs = { ...this.thumbs, [media.id]: url };
      } catch {}
    }
  }

  async save(saveAs = false): Promise<boolean> {
    const content = P.serializeProject(this.project);
    const res = await window.kcut.saveProject({
      content,
      path: this.savedPath,
      saveAs,
      suggestedName: this.project.name || 'project',
    });
    if (!res) return false;
    this.savedPath = res.path;
    this.dirty = false;
    this.autosaveStatus = 'Đã lưu thủ công';
    try { await window.kcut.autosaveClear(); } catch {}
    this.toast(`Đã lưu: ${res.path}`);
    return true;
  }

  async open(): Promise<boolean> {
    const res = await window.kcut.openProject();
    if (!res) return false;
    try {
      const parsed = P.deserializeProject(res.content);
      this.loadProject(parsed, res.path, false);
      try { await window.kcut.autosaveClear(); } catch {}
      await this.refreshMissingMedia();
      const missingCount = Object.keys(this.missingIds).length;
      const relinked = await this.autoRelinkFromFolder(res.path);
      if (relinked > 0) {
        // Toast already set by autoRelinkFromFolder.
      } else if (missingCount > 0) {
        this.toast(`Đã mở dự án nhưng thiếu ${missingCount} tệp media — hãy bấm "Gắn lại" trong Thư viện media`);
      } else {
        this.toast(`Đã mở: ${res.path}`);
      }
      return true;
    } catch (err) {
      this.toast(`Tệp dự án không hợp lệ: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  restoreAutosaveContent(content: string): boolean {
    try {
      const parsed = P.deserializeProject(content);
      this.loadProject(parsed, null, true);
      void this.refreshMissingMedia();
      this.toast('Đã khôi phục bản tự động lưu');
      return true;
    } catch (err) {
      this.toast(`Bản tự động lưu không hợp lệ: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  async writeAutosave(): Promise<void> {
    try {
      const res = await window.kcut.autosaveWrite(P.serializeProject(this.project));
      this.autosaveStatus = `Tự động lưu ${new Date(res.savedAt).toLocaleTimeString('vi-VN')}`;
    } catch (err) {
      this.autosaveStatus = `Lỗi tự động lưu: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  renameProject(name: string): void {
    const trimmed = name.trim();
    if (!trimmed || trimmed === this.project.name) return;
    const next: Project = {
      ...this.project,
      name: trimmed,
      updatedAt: new Date().toISOString(),
    };
    this.applyProject(next);
  }

  // ----- media bin -----

  async importMediaPaths(paths: string[]): Promise<number> {
    let added = 0;
    for (const filePath of paths) {
      if (!filePath) continue;
      if (this.project.media.some((m) => m.path === filePath)) {
        this.toast(`${filePath.split('/').pop() || filePath} đã có trong bin`);
        continue;
      }
      try {
        const info = await window.kcut.probeMedia(filePath);
        const asset: MediaAsset = {
          id: P.newId('media'),
          path: info.path,
          name: info.name,
          kind: info.kind,
          duration: info.duration,
          width: info.width,
          height: info.height,
          hasAudio: info.hasAudio,
          ...(info.thumbnailPath ? { thumbnailPath: info.thumbnailPath } : {}),
        };
        const next = P.addMedia(this.project, asset);
        this.applyProject(next);
        if (info.thumbnailDataUrl) {
          this.thumbs = { ...this.thumbs, [asset.id]: info.thumbnailDataUrl };
        }
        added += 1;
      } catch (err) {
        this.toast(`Không đọc được ${filePath.split('/').pop() || filePath}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (added > 0) this.toast(`Đã thêm ${added} media vào bin`);
    return added;
  }

  async pickMedia(): Promise<number> {
    const paths = await window.kcut.openMediaDialog();
    if (!paths.length) return 0;
    return await this.importMediaPaths(paths);
  }

  async addSampleMedia(): Promise<void> {
    const names = ['main-a.mp4', 'main-b.mp4', 'overlay.mp4'];
    const paths: string[] = [];
    for (const name of names) {
      paths.push(await window.kcut.getSamplePath(name));
    }
    await this.importMediaPaths(paths);
  }

  removeMediaAsset(mediaId: string): void {
    const next = P.removeMedia(this.project, mediaId);
    if (next === this.project) return;
    this.applyProject(next);
    if (this.selectedClipId && !P.getClip(this.project, this.selectedClipId)) {
      this.selectedClipId = null;
    }
    if (this.missingIds[mediaId]) {
      const nextMissing = { ...this.missingIds };
      delete nextMissing[mediaId];
      this.missingIds = nextMissing;
    }
    this.toast('Đã xóa media khỏi bin (Ctrl+Z để hoàn tác)');
  }

  // ----- timeline operations -----

  addMediaToTrack(mediaId: string, preferredTrackId?: string, at?: number): boolean {
    const media = P.getMedia(this.project, mediaId);
    if (!media) {
      this.toast('Không tìm thấy media');
      return false;
    }
    let track: Track | undefined;
    if (preferredTrackId) {
      const preferred = P.getTrack(this.project, preferredTrackId);
      if (preferred && P.trackAcceptsMedia(preferred, media)) track = preferred;
    }
    if (!track) {
      if (media.kind === 'audio') {
        track = P.getTrack(this.project, 'A1') ?? this.project.tracks.find((t) => t.kind === 'audio');
      } else {
        track = P.getTrack(this.project, 'V1') ?? this.project.tracks.find((t) => t.kind === 'video');
      }
    }
    if (!track) {
      this.toast('Không có track phù hợp');
      return false;
    }
    if (track.locked) {
      this.toast(`Track ${track.name} đang khóa`);
      return false;
    }
    const duration = Math.max(P.MIN_CLIP_DURATION, Math.min(media.duration, 5));
    const desired = Math.max(0, at ?? this.playhead);
    const start = P.findFreeStart(this.project, track.id, desired, duration);
    const draft = P.defaultClip(media, track.id, start, {
      duration,
      ...(track.id === 'V2' && media.kind !== 'audio'
        ? { opacity: 0.85, scale: 0.32, x: Math.round(this.project.canvas.width / 2 - 20 - this.project.canvas.width * 0.32 / 2), y: Math.round(-this.project.canvas.height / 2 + 20 + this.project.canvas.height * 0.32 / 2) }
        : {}),
    });
    const res = P.addClip(this.project, draft);
    if (!this.applyResult(res)) return false;
    this.selectedClipId = res.clipId ?? draft.id;
    return true;
  }

  moveClip(clipId: string, trackId: string, start: number, opts: { silent?: boolean } = {}): boolean {
    return this.applyResult(P.moveClip(this.project, clipId, trackId, start), opts);
  }

  trimClipStart(clipId: string, newStart: number, opts: { silent?: boolean } = {}): boolean {
    return this.applyResult(P.trimClipStart(this.project, clipId, newStart), opts);
  }

  trimClipEnd(clipId: string, newEnd: number, opts: { silent?: boolean } = {}): boolean {
    return this.applyResult(P.trimClipEnd(this.project, clipId, newEnd), opts);
  }

  setClipSourceRange(clipId: string, sourceIn: number, sourceOut: number): boolean {
    return this.applyResult(P.setClipSourceRange(this.project, clipId, sourceIn, sourceOut));
  }

  updateClipProps(clipId: string, patch: ClipPatch): boolean {
    return this.applyResult(P.updateClip(this.project, clipId, patch));
  }

  setClipSpeed(clipId: string, speed: number): boolean {
    return this.applyResult(P.setClipSpeed(this.project, clipId, speed));
  }

  /**
   * Adds a recording to the bin and places it on the timeline: full video on V1
   * with game audio (stream 0) and mic audio (stream 1) on A1 as separate clips.
   * When a webcam file is provided, it is placed on V2 at the screen clip start
   * plus the measured offset, scaled/corner-anchored as a rounded PiP with muted audio.
   */
  async importRecordingToTimeline(
    filePath: string,
    webcam?: { path?: string | null; offsetMs?: number | null; pip?: P.WebcamPipConfig | null },
  ): Promise<boolean> {
    if (!filePath) return false;
    const camPath = webcam?.path || '';
    if (camPath && !this.project.media.some((m) => m.path === camPath)) {
      await this.importMediaPaths([camPath]);
    }
    let mediaId = this.project.media.find((m) => m.path === filePath)?.id ?? '';
    if (!mediaId) {
      await this.importMediaPaths([filePath]);
      mediaId = this.project.media.find((m) => m.path === filePath)?.id ?? '';
    }
    const media = mediaId ? P.getMedia(this.project, mediaId) : undefined;
    if (!media) return false;
    let streamCount = 1;
    try {
      streamCount = await window.kcut.getAudioStreamCount(filePath);
    } catch {
      streamCount = media.hasAudio ? 1 : 0;
    }
    const v1 = P.getTrack(this.project, 'V1') ?? this.project.tracks.find((t) => t.kind === 'video');
    const a1 = P.getTrack(this.project, 'A1') ?? this.project.tracks.find((t) => t.kind === 'audio');
    if (!v1) {
      this.toast('Không có track video V1');
      return false;
    }
    if (v1.locked) {
      this.toast('Track V1 đang khóa');
      return false;
    }
    const duration = Math.max(P.MIN_CLIP_DURATION, media.duration);
    const start = P.findFreeStart(this.project, v1.id, Math.max(0, this.playhead), duration);
    let next = this.project;
    const vDraft = P.defaultClip(media, v1.id, start, { duration, sourceIn: 0, sourceOut: duration, audioStream: 0 });
    const vRes = P.addClip(next, vDraft);
    if (!vRes.ok) {
      this.toast(vRes.error ?? 'Không thêm được clip video');
      return false;
    }
    next = vRes.project;
    let audioAdded = false;
    if (a1 && !a1.locked && streamCount >= 2 && media.hasAudio) {
      const aStart = P.findFreeStart(next, a1.id, start, duration);
      const aDraft = P.defaultClip(media, a1.id, aStart, { duration, sourceIn: 0, sourceOut: duration, audioStream: 1 });
      const aRes = P.addClip(next, aDraft);
      if (aRes.ok) {
        next = aRes.project;
        audioAdded = true;
      }
    }
    let webcamAdded = false;
    if (camPath) {
      const camMedia = next.media.find((m) => m.path === camPath);
      const v2 = P.getTrack(next, 'V2') ?? next.tracks.find((t) => t.kind === 'video' && t.id !== v1.id);
      if (camMedia && v2 && !v2.locked) {
        const pip = webcam?.pip ?? {
          corner: 'bottom-right' as P.PipCorner,
          scale: 0.28,
          radius: 24,
          borderWidth: 3,
          borderColor: '#ffffff',
        };
        const offsetMs = Number(webcam?.offsetMs) || 0;
        const camDur = Math.max(P.MIN_CLIP_DURATION, camMedia.duration);
        const desired = P.webcamTimelineStart(start, offsetMs);
        const camStart = P.findFreeStart(next, v2.id, desired, camDur);
        const overrides = P.webcamClipOverrides(camMedia, {
          screenStart: start,
          offsetMs,
          canvas: next.canvas,
          pip,
        });
        const camDraft = P.defaultClip(camMedia, v2.id, camStart, {
          ...overrides,
          start: camStart,
          duration: camDur,
          sourceIn: 0,
          sourceOut: camDur,
        });
        const camRes = P.addClip(next, camDraft);
        if (camRes.ok) {
          next = camRes.project;
          webcamAdded = true;
        }
      }
    }
    this.applyProject(next);
    this.selectedClipId = vRes.clipId ?? vDraft.id;
    const parts = ['video V1'];
    if (audioAdded) parts.push('tiếng game + micro (A1)');
    if (webcamAdded) parts.push('webcam (V2)');
    this.toast(`Đã đưa vào timeline: ${parts.join(' + ')}`);
    return true;
  }

  // ----- text clips & SRT subtitles -----

  textTrack(): Track | undefined {
    return P.getTrack(this.project, 'T1') ?? this.project.tracks.find((t) => t.kind === 'text');
  }

  addTextClip(): boolean {
    const track = this.textTrack();
    if (!track) {
      this.toast('Không có track chữ');
      return false;
    }
    if (track.locked) {
      this.toast(`Track ${track.name} đang khóa`);
      return false;
    }
    const start = P.findFreeStart(this.project, track.id, this.playhead, P.DEFAULT_TEXT_DURATION);
    const draft = P.defaultTextClip(track.id, start, this.project.canvas, {
      text: 'Văn bản mới',
    });
    const res = P.addClip(this.project, draft);
    if (!this.applyResult(res)) return false;
    this.selectedClipId = res.clipId ?? draft.id;
    return true;
  }

  private insertSrtCues(
    cues: SrtCue[],
    meta: { skipped: number; overlapping: number },
    sourceName = '',
    offset = 0,
    verb = 'Đã nhập',
  ): { imported: number; skipped: number; overlapping: number } {
    const track = this.textTrack();
    if (!track) {
      this.toast('Không có track chữ');
      return { imported: 0, skipped: meta.skipped, overlapping: meta.overlapping };
    }
    if (track.locked) {
      this.toast(`Track ${track.name} đang khóa`);
      return { imported: 0, skipped: meta.skipped, overlapping: meta.overlapping };
    }
    let next = this.project;
    let imported = 0;
    let skipped = meta.skipped;
    let overlapping = meta.overlapping;
    let firstId: string | null = null;
    for (const cue of cues) {
      const desiredStart = Math.max(0, cue.start + offset);
      const duration = Math.max(P.MIN_CLIP_DURATION, cue.end - cue.start);
      const start = P.findFreeStart(next, track.id, desiredStart, duration);
      if (Math.abs(start - desiredStart) > EPS) overlapping += 1;
      const draft = P.defaultTextClip(track.id, start, next.canvas, {
        text: cue.text,
        duration,
      });
      const res = P.addClip(next, draft);
      if (!res.ok) {
        skipped += 1;
        continue;
      }
      next = res.project;
      if (!firstId) firstId = res.clipId ?? draft.id;
      imported += 1;
    }
    if (imported > 0) {
      this.applyProject(next);
      if (firstId) this.selectedClipId = firstId;
    }
    const parts: string[] = [];
    if (sourceName) parts.push(`Phụ đề ${sourceName}:`);
    parts.push(`${verb} ${imported} phụ đề, bỏ qua ${skipped}`);
    if (overlapping > 0) parts.push(`· điều chỉnh ${overlapping} cue chồng nhau`);
    this.toast(parts.join(' '));
    return { imported, skipped, overlapping };
  }

  importSrtContent(
    content: string,
    sourceName = '',
    offset = 0,
  ): { imported: number; skipped: number; overlapping: number } {
    const parsed = parseSrt(content);
    return this.insertSrtCues(
      parsed.cues,
      { skipped: parsed.skipped, overlapping: parsed.overlapping },
      sourceName,
      offset,
      'Đã nhập',
    );
  }

  async importSrtDialog(): Promise<void> {
    const res = await window.kcut.openSrtDialog();
    if (!res) return;
    if ('error' in res) {
      this.toast(`Không đọc được tệp SRT: ${res.error}`);
      return;
    }
    this.importSrtContent(res.content, res.name);
  }

  // ----- automatic Vietnamese subtitles (whisper.cpp) -----

  private ensureWhisperListeners(): void {
    if (this.whisperListenersBound) return;
    this.whisperListenersBound = true;
    window.kcut.onWhisperModelProgress((p) => {
      this.whisperModelProgress = p;
      this.whisperPercent = p.percent;
      if (p.status === 'downloading') {
        this.whisperPhase = 'downloading';
        this.whisperMessage = `Đang tải mô hình ${p.modelName} ${Math.round(p.percent)}%`;
      } else if (p.status === 'done') {
        this.whisperPhase = 'done';
        this.whisperPercent = 100;
        this.whisperMessage = `Đã tải mô hình ${p.modelName}`;
      } else if (p.status === 'cancelled') {
        this.whisperPhase = 'idle';
        this.whisperMessage = p.message || 'Đã hủy tải mô hình';
      } else if (p.status === 'error') {
        this.whisperPhase = 'error';
        this.whisperMessage = p.message || 'Tải mô hình thất bại';
      }
    });
    window.kcut.onTranscribeProgress((p) => {
      if (this.transcribeId && p.id !== this.transcribeId) return;
      this.whisperPercent = p.percent;
      this.whisperPhase = 'transcribing';
      this.whisperMessage =
        p.phase === 'extract' ? 'Đang trích âm thanh...' : `Đang nghe ${Math.round(p.percent)}%`;
    });
  }

  async refreshWhisperStatus(): Promise<WhisperEngineStatus | null> {
    this.ensureWhisperListeners();
    try {
      this.whisperStatus = await window.kcut.whisperStatus();
    } catch (err) {
      this.whisperStatus = null;
      this.whisperPhase = 'error';
      this.whisperMessage = `Không kiểm tra được whisper.cpp: ${err instanceof Error ? err.message : String(err)}`;
    }
    return this.whisperStatus;
  }

  get whisperStatusLabel(): string {
    if (this.whisperPhase === 'downloading') return `Đang tải ${Math.round(this.whisperPercent)}%`;
    if (this.whisperPhase === 'transcribing') {
      return this.whisperMessage || `Đang nghe ${Math.round(this.whisperPercent)}%`;
    }
    if (this.whisperPhase === 'done') return this.whisperMessage || 'Xong';
    if (this.whisperPhase === 'error') return this.whisperMessage || 'Lỗi';
    if (this.whisperStatus && !this.whisperStatus.ok) return 'Chưa có mô hình';
    if (this.whisperStatus?.ok) return 'Sẵn sàng';
    return '';
  }

  async downloadWhisperModel(): Promise<boolean> {
    this.ensureWhisperListeners();
    if (this.whisperPhase === 'downloading') return false;
    this.whisperPhase = 'downloading';
    this.whisperPercent = 0;
    this.whisperStderrTail = '';
    this.whisperMessage = 'Đang tải mô hình...';
    try {
      const res: WhisperModelDownloadResult = await window.kcut.downloadWhisperModel();
      await this.refreshWhisperStatus();
      if (res.ok) {
        this.whisperPhase = 'done';
        this.whisperPercent = 100;
        this.whisperMessage = res.fallback
          ? 'Đã tải mô hình dự phòng ggml-small.bin'
          : 'Đã tải mô hình nhận dạng giọng nói';
        this.toast(res.fallback ? 'Đã tải mô hình dự phòng ggml-small.bin' : 'Đã tải mô hình nhận dạng giọng nói');
        return true;
      }
      if (res.cancelled) {
        this.whisperPhase = 'idle';
        this.whisperMessage = 'Đã hủy tải mô hình';
        this.toast(this.whisperMessage);
        return false;
      }
      this.whisperPhase = 'error';
      this.whisperMessage = res.error || 'Tải mô hình thất bại';
      this.toast(this.whisperMessage);
      return false;
    } catch (err) {
      this.whisperPhase = 'error';
      this.whisperMessage = `Tải mô hình thất bại: ${err instanceof Error ? err.message : String(err)}`;
      this.toast(this.whisperMessage);
      return false;
    }
  }

  async cancelWhisperDownload(): Promise<void> {
    try {
      await window.kcut.cancelWhisperDownload();
    } catch {}
  }

  async cancelTranscription(): Promise<void> {
    const id = this.transcribeId;
    if (!id) return;
    try {
      await window.kcut.cancelTranscribe(id);
      this.whisperMessage = 'Đang hủy nhận dạng phụ đề...';
    } catch {}
  }

  async transcribeClip(clipId: string): Promise<boolean> {
    const clip = P.getClip(this.project, clipId);
    if (!clip) {
      this.toast('Không tìm thấy clip để nhận dạng phụ đề');
      return false;
    }
    if (P.isTextClip(clip) || !clip.mediaId) {
      this.toast('Chỉ nhận dạng được clip media có âm thanh');
      return false;
    }
    const media = P.getMedia(this.project, clip.mediaId);
    if (!media) {
      this.toast('Không tìm thấy media của clip');
      return false;
    }
    if (!media.hasAudio || media.kind === 'image') {
      this.toast('Clip không có âm thanh để nhận dạng phụ đề');
      return false;
    }
    const span =
      clip.sourceOut - clip.sourceIn > EPS ? clip.sourceOut - clip.sourceIn : P.clipSourceSpan(clip);
    return this.runTranscription({
      mediaPath: media.path,
      sourceIn: clip.sourceIn,
      duration: Math.max(P.MIN_CLIP_DURATION, span),
      audioStream: clip.audioStream ?? 0,
      offset: clip.start,
      label: media.name,
    });
  }

  async transcribeMediaAsset(mediaId: string): Promise<boolean> {
    const media = P.getMedia(this.project, mediaId);
    if (!media) {
      this.toast('Không tìm thấy media để nhận dạng phụ đề');
      return false;
    }
    if (!media.hasAudio || media.kind === 'image') {
      this.toast('Media không có âm thanh để nhận dạng phụ đề');
      return false;
    }
    return this.runTranscription({
      mediaPath: media.path,
      sourceIn: 0,
      duration: Math.max(P.MIN_CLIP_DURATION, media.duration),
      audioStream: 0,
      offset: 0,
      label: media.name,
    });
  }

  private async runTranscription(opts: {
    mediaPath: string;
    sourceIn: number;
    duration: number;
    audioStream: number;
    offset: number;
    label: string;
  }): Promise<boolean> {
    this.ensureWhisperListeners();
    if (this.whisperPhase === 'downloading') {
      this.toast('Đang tải mô hình, vui lòng chờ');
      return false;
    }
    if (this.transcribeId) {
      this.toast('Đang có tiến trình nhận dạng phụ đề khác');
      return false;
    }
    await this.refreshWhisperStatus();
    if (this.whisperStatus && !this.whisperStatus.ok) {
      this.whisperPhase = 'error';
      this.whisperMessage = this.whisperStatus.message || 'Chưa có whisper.cpp hoặc mô hình';
      this.whisperStderrTail = '';
      this.toast(this.whisperMessage);
      return false;
    }
    const id = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.transcribeId = id;
    this.whisperPhase = 'transcribing';
    this.whisperPercent = 0;
    this.whisperMessage = 'Đang trích âm thanh...';
    this.whisperStderrTail = '';
    this.whisperTarget = opts.label;
    try {
      const res: WhisperTranscribeResult = await window.kcut.transcribeMedia({
        id,
        mediaPath: opts.mediaPath,
        sourceIn: opts.sourceIn,
        duration: opts.duration,
        audioStream: opts.audioStream,
      });
      if (res.cancelled) {
        this.whisperPhase = 'idle';
        this.whisperMessage = 'Đã hủy nhận dạng phụ đề';
        this.toast(this.whisperMessage);
        return false;
      }
      if (!res.ok || !res.srt) {
        this.whisperPhase = 'error';
        this.whisperMessage = res.error || 'Nhận dạng phụ đề thất bại';
        this.whisperStderrTail = res.stderrTail || '';
        this.toast(this.whisperMessage);
        return false;
      }
      const parsed = parseSrt(res.srt);
      if (parsed.cues.length === 0) {
        this.whisperPhase = 'error';
        this.whisperMessage = 'Không nhận dạng được lời nói nào trong clip';
        this.whisperStderrTail = res.stderrTail || '';
        this.toast(this.whisperMessage);
        return false;
      }
      const cues = offsetSrtCues(parsed.cues, opts.offset);
      const inserted = this.insertSrtCues(
        cues,
        { skipped: parsed.skipped, overlapping: parsed.overlapping },
        opts.label,
        0,
        'Đã tạo',
      );
      if (inserted.imported > 0) {
        this.whisperPhase = 'done';
        this.whisperPercent = 100;
        this.whisperMessage = `Xong: ${inserted.imported} phụ đề`;
        return true;
      }
      this.whisperPhase = 'error';
      this.whisperMessage = 'Không thêm được phụ đề nào vào track T1';
      return false;
    } catch (err) {
      this.whisperPhase = 'error';
      this.whisperMessage = `Nhận dạng phụ đề thất bại: ${err instanceof Error ? err.message : String(err)}`;
      this.whisperStderrTail = '';
      this.toast(this.whisperMessage);
      return false;
    } finally {
      if (this.transcribeId === id) this.transcribeId = null;
    }
  }

  async exportSrtDialog(): Promise<void> {
    const track = this.textTrack();
    const clips = track
      ? P.clipsOnTrack(this.project, track.id).filter((c) => P.isTextClip(c))
      : this.project.clips.filter((c) => P.isTextClip(c));
    if (!clips.length) {
      this.toast('Chưa có phụ đề trên T1 để xuất');
      return;
    }
    const content = textClipsToSrt(clips);
    if (!content.trim()) {
      this.toast('Chưa có nội dung phụ đề để xuất');
      return;
    }
    try {
      const res: SrtExportResult | null = await window.kcut.exportSrt({
        content,
        suggestedName: `${this.project.name} - phụ đề`,
      });
      if (!res) return;
      if (res.error) {
        this.toast(`Không xuất được phụ đề: ${res.error}`);
        return;
      }
      if (res.path) this.toast(`Đã xuất phụ đề: ${res.path}`);
    } catch (err) {
      this.toast(`Không xuất được phụ đề: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  setClipStart(clipId: string, start: number): boolean {
    const clip = P.getClip(this.project, clipId);
    if (!clip || !Number.isFinite(start)) return false;
    return this.moveClip(clipId, clip.trackId, start);
  }

  setClipDuration(clipId: string, duration: number): boolean {
    const clip = P.getClip(this.project, clipId);
    if (!clip || !Number.isFinite(duration)) return false;
    return this.trimClipEnd(clipId, clip.start + Math.max(0, duration));
  }

  setClipSourceIn(clipId: string, value: number): boolean {
    const clip = P.getClip(this.project, clipId);
    if (!clip || !Number.isFinite(value)) return false;
    return this.setClipSourceRange(clipId, value, clip.sourceOut);
  }

  setClipSourceOut(clipId: string, value: number): boolean {
    const clip = P.getClip(this.project, clipId);
    if (!clip || !Number.isFinite(value)) return false;
    return this.setClipSourceRange(clipId, clip.sourceIn, value);
  }

  updateTrack(trackId: string, patch: Partial<Pick<Track, 'name' | 'locked' | 'muted'>>): void {
    this.applyResult(P.updateTrack(this.project, trackId, patch));
  }

  splitAtPlayhead(): boolean {
    const time = this.playhead;
    const inside = (c: Clip) => time > c.start + EPS && time < P.clipEnd(c) - EPS;
    let target: Clip | null = null;
    const selected = this.selectedClip;
    if (selected && inside(selected)) target = selected;
    if (!target) {
      const preferredOrder = ['V1', 'V2', 'A1'];
      for (const id of preferredOrder) {
        const c = P.clipAtTime(this.project, id, time);
        if (c && inside(c)) { target = c; break; }
      }
    }
    if (!target) {
      for (const track of this.project.tracks) {
        const c = P.clipAtTime(this.project, track.id, time);
        if (c && inside(c)) { target = c; break; }
      }
    }
    if (!target) {
      this.toast('Playhead không nằm trong clip nào để tách');
      return false;
    }
    const res = P.splitClip(this.project, target.id, time);
    if (!this.applyResult(res)) return false;
    this.selectedClipId = res.clipId ?? target.id;
    this.toast('Đã tách clip tại playhead');
    return true;
  }

  deleteSelected(): boolean {
    const clip = this.selectedClip;
    if (!clip) {
      this.toast('Chưa chọn clip nào');
      return false;
    }
    const id = clip.id;
    const res = P.deleteClip(this.project, id);
    if (!this.applyResult(res)) return false;
    this.selectedClipId = null;
    return true;
  }

  duplicateSelected(): boolean {
    const clip = this.selectedClip;
    if (!clip) {
      this.toast('Chưa chọn clip nào');
      return false;
    }
    const res = P.duplicateClip(this.project, clip.id);
    if (!this.applyResult(res)) return false;
    if (res.clipId) this.selectedClipId = res.clipId;
    return true;
  }

  // ----- transport -----

  seek(time: number): void {
    this.playing = false;
    const max = Math.max(0, this.duration);
    this.playhead = Math.min(max, Math.max(0, Number.isFinite(time) ? time : 0));
  }

  togglePlay(): void {
    if (this.duration <= 0) {
      this.toast('Timeline trống — hãy thêm clip trước');
      return;
    }
    if (!this.playing && this.playhead >= this.duration - 0.001) {
      this.playhead = 0;
    }
    this.playing = !this.playing;
  }

  advance(dt: number): void {
    if (!this.playing) return;
    const dur = this.duration;
    const next = this.playhead + dt;
    if (next >= dur) {
      this.playhead = dur;
      this.playing = false;
    } else {
      this.playhead = Math.max(0, next);
    }
  }

  snapTargets(excludeClipId?: string): number[] {
    const out = [0, this.playhead, this.duration];
    for (const c of this.project.clips) {
      if (excludeClipId && c.id === excludeClipId) continue;
      out.push(c.start, P.clipEnd(c));
    }
    return out;
  }
}
