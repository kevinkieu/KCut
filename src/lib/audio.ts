// Web Audio preview playback for timeline clips using Mediabunny AudioBufferSink.
import { ALL_FORMATS, AudioBufferSink, BlobSource, Input, type InputAudioTrack } from 'mediabunny';
import { getMediaBlob } from './assetCache';
import {
  clipEnd,
  clipFadeIn,
  clipFadeOut,
  clipSpeed,
  getMedia,
  getTrack,
  incomingTransitionDuration,
  transitionDuration,
  type MediaAsset,
  type Project,
} from './project';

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

  private async decodeMedia(media: MediaAsset, audioStream = 0): Promise<AudioBuffer | null> {
    if (!media.hasAudio || media.kind === 'image') return null;
    let blob: Blob;
    try {
      blob = await getMediaBlob(media.path);
    } catch {
      return null;
    }
    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
    try {
      const tracks = await input.getAudioTracks();
      const at: InputAudioTrack | null = tracks[audioStream] ?? (audioStream === 0 ? await input.getPrimaryAudioTrack() : null);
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

  private getBuffer(media: MediaAsset, audioStream = 0): Promise<AudioBuffer | null> {
    const key = `${media.id}:${audioStream}`;
    let pending = this.cache.get(key);
    if (!pending) {
      pending = this.decodeMedia(media, audioStream);
      this.cache.set(key, pending);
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
      if (clip.audioStream && m) {
        const stream = Math.floor(clip.audioStream);
        const m2 = { ...m, id: `${m.id}::stream${stream}` };
        mediaNeeded.set(m2.id, m2);
      }
    }
    const buffers = new Map<string, AudioBuffer | null>();
    await Promise.all(
      [...mediaNeeded.values()].map(async (m) => {
        const sep = m.id.indexOf('::stream');
        if (sep >= 0) {
          const real = mediaNeeded.get(m.id.slice(0, sep))!;
          buffers.set(m.id, await this.getBuffer(real, Number(m.id.slice(sep + 8))));
        } else {
          buffers.set(m.id, await this.getBuffer(m));
        }
      }),
    );
    if (run !== this.runId || !isPlaying()) return;
    const startTime = getTime();
    const baseWhen = ctx.currentTime + 0.04;
    // Gain envelope (clip volume * fades * crossfade ramps) at timeline time t.
    const gainAt = (clip: (typeof candidates)[number], inc: number, out: number, t: number) => {
      let g = clip.volume;
      const start = clip.start;
      const end = clipEnd(clip);
      const fi = clipFadeIn(clip);
      const fo = clipFadeOut(clip);
      if (t >= start) {
        if (fi > 0 && t < start + fi) g *= Math.max(0, Math.min(1, (t - start) / fi));
        if (fo > 0 && t > end - fo) g *= Math.max(0, Math.min(1, (end - t) / fo));
      }
      if (inc > 0 && t < start) {
        g *= Math.max(0, Math.min(1, (t - (start - inc)) / inc));
      }
      if (out > 0 && t > end - out) {
        g *= Math.max(0, Math.min(1, (end - t) / out));
      }
      return Math.max(0, g);
    };
    for (const clip of candidates) {
      if (!clip.mediaId) continue;
      const inc = incomingTransitionDuration(project, clip);
      const out = transitionDuration(project, clip);
      const streamStart = clip.start - inc;
      const streamEnd = clipEnd(clip) + inc;
      if (startTime >= streamEnd) continue;
      const buf = buffers.get(clip.audioStream ? `${clip.mediaId}::stream${Math.floor(clip.audioStream)}` : clip.mediaId);
      if (!buf) continue;
      const speed = clipSpeed(clip);
      const offsetInStream = Math.max(0, startTime - streamStart);
      const when = baseWhen + Math.max(0, streamStart - startTime);
      const startOffset = clip.sourceIn + offsetInStream * speed;
      const remainingTimeline = clip.duration + inc - offsetInStream;
      const bufferDur = Math.min(remainingTimeline * speed, buf.duration - startOffset);
      if (bufferDur / speed <= 0.02 || startOffset >= buf.duration) continue;
      const source = ctx.createBufferSource();
      source.buffer = buf;
      // Preview speed: playbackRate changes pitch too (export uses atempo to keep pitch).
      source.playbackRate.value = speed;
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      const bps = new Set<number>([streamStart, clip.start, clipEnd(clip), streamEnd]);
      const fi = clipFadeIn(clip);
      const fo = clipFadeOut(clip);
      if (fi > 0) bps.add(clip.start + fi);
      if (fo > 0) bps.add(clipEnd(clip) - fo);
      if (out > 0) bps.add(clipEnd(clip) - out);
      const points = [...bps]
        .filter((t) => t >= streamStart - 1e-6 && t <= streamEnd + 1e-6)
        .sort((a, b) => a - b);
      const t0 = Math.max(startTime, streamStart);
      gain.gain.setValueAtTime(gainAt(clip, inc, out, t0), baseWhen);
      for (const bp of points) {
        if (bp <= t0 + 1e-6) continue;
        gain.gain.linearRampToValueAtTime(
          gainAt(clip, inc, out, bp),
          baseWhen + (bp - t0),
        );
      }
      source.start(when, Math.max(0, startOffset), bufferDur);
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
