// Web Audio preview playback for timeline clips using Mediabunny AudioBufferSink.
import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny';
import { getMediaBlob } from './assetCache';
import { clipEnd, getMedia, getTrack, type MediaAsset, type Project } from './project';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private nodes: AudioBufferSourceNode[] = [];
  private cache = new Map<string, Promise<AudioBuffer | null>>();
  private runId = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new Ctor();
    }
    return this.ctx;
  }

  /** Must be called from a user gesture to unlock audio playback. */
  async unlock(): Promise<void> {
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') await ctx.resume();
    } catch {}
  }

  private async decodeMedia(media: MediaAsset): Promise<AudioBuffer | null> {
    if (!media.hasAudio || media.kind === 'image') return null;
    let blob: Blob;
    try {
      blob = await getMediaBlob(media.path);
    } catch {
      return null;
    }
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
    try {
      const at = await input.getPrimaryAudioTrack();
      if (!at) return null;
      const sink = new AudioBufferSink(at);
      const chunks: { buffer: AudioBuffer; timestamp: number; duration: number }[] = [];
      for await (const wrapped of sink.buffers()) {
        chunks.push(wrapped);
      }
      if (!chunks.length) return null;
      const sampleRate = chunks[0].buffer.sampleRate;
      const channels = Math.max(1, ...chunks.map((c) => c.buffer.numberOfChannels));
      let end = media.duration;
      for (const c of chunks) end = Math.max(end, c.timestamp + c.duration);
      const ctx = this.ensureContext();
      const out = ctx.createBuffer(channels, Math.max(1, Math.ceil(end * sampleRate)), sampleRate);
      for (const chunk of chunks) {
        const offset = Math.max(0, Math.round(chunk.timestamp * sampleRate));
        const nCh = Math.min(channels, chunk.buffer.numberOfChannels);
        for (let ch = 0; ch < nCh; ch++) {
          const src = chunk.buffer.getChannelData(ch);
          const dst = out.getChannelData(ch);
          const len = Math.min(src.length, dst.length - offset);
          if (len > 0) dst.set(src.subarray(0, len), offset);
        }
      }
      return out;
    } catch {
      return null;
    } finally {
      try { input.dispose(); } catch {}
    }
  }

  private getBuffer(media: MediaAsset): Promise<AudioBuffer | null> {
    let pending = this.cache.get(media.id);
    if (!pending) {
      pending = this.decodeMedia(media);
      this.cache.set(media.id, pending);
    }
    return pending;
  }

  get cachedMediaIds(): string[] {
    return [...this.cache.keys()];
  }

  async start(
    project: Project,
    getTime: () => number,
    isPlaying: () => boolean,
  ): Promise<void> {
    this.stop();
    const run = ++this.runId;
    let ctx: AudioContext;
    try {
      ctx = this.ensureContext();
      if (ctx.state === 'suspended') await ctx.resume();
    } catch {
      return;
    }
    // Collect clips that can produce audio.
    const candidates = project.clips.filter((clip) => {
      const track = getTrack(project, clip.trackId);
      if (!track || track.kind === 'text' || track.muted || clip.volume <= 0) return false;
      if (!clip.mediaId) return false;
      const media = getMedia(project, clip.mediaId);
      return Boolean(media && media.hasAudio && media.kind !== 'image');
    });
    if (!candidates.length) return;
    const mediaNeeded = new Map<string, MediaAsset>();
    for (const clip of candidates) {
      if (!clip.mediaId) continue;
      const m = getMedia(project, clip.mediaId);
      if (m) mediaNeeded.set(m.id, m);
    }
    const buffers = new Map<string, AudioBuffer | null>();
    await Promise.all(
      [...mediaNeeded.values()].map(async (m) => {
        buffers.set(m.id, await this.getBuffer(m));
      }),
    );
    if (run !== this.runId || !isPlaying()) return;
    const startTime = getTime();
    const baseWhen = ctx.currentTime + 0.04;
    for (const clip of candidates) {
      const end = clipEnd(clip);
      if (startTime >= end || !clip.mediaId) continue;
      const buf = buffers.get(clip.mediaId);
      if (!buf) continue;
      const offsetInClip = Math.max(0, startTime - clip.start);
      const when = baseWhen + Math.max(0, clip.start - startTime);
      const offset = clip.sourceIn + offsetInClip;
      const playDur = Math.min(clip.duration - offsetInClip, buf.duration - offset);
      if (playDur <= 0.02 || offset >= buf.duration) continue;
      const source = ctx.createBufferSource();
      source.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = clip.volume;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.start(when, Math.max(0, offset), playDur);
      source.onended = () => {
        try { source.disconnect(); gain.disconnect(); } catch {}
        this.nodes = this.nodes.filter((n) => n !== source);
      };
      this.nodes.push(source);
    }
  }

  stop(): void {
    this.runId += 1;
    for (const node of this.nodes) {
      try { node.stop(); } catch {}
      try { node.disconnect(); } catch {}
    }
    this.nodes = [];
  }

  dispose(): void {
    this.stop();
    try { this.ctx?.close(); } catch {}
    this.ctx = null;
    this.cache.clear();
  }
}
