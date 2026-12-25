import { Input, ALL_FORMATS, BlobSource } from 'mediabunny';
import type { InputVideoTrack, InputAudioTrack } from 'mediabunny';

export interface Clip {
  name: string;
  input: Input;
  videoTrack: InputVideoTrack;
  audioTrack: InputAudioTrack | null;
  videoSink: any;
  audioSink: any;
  width: number;
  height: number;
  duration: number;
  fps: number;
  firstTs: number;
}

export async function loadClip(blob: Blob, name: string): Promise<Clip> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt) throw new Error('no video track');
  const at = await input.getPrimaryAudioTrack();
  const { VideoSampleSink, AudioBufferSink } = await import('mediabunny');
  const videoSink = new VideoSampleSink(vt, { optimizeForLatency: true });
  const audioSink = at ? new AudioBufferSink(at) : null;
  const width = await vt.getDisplayWidth();
  const height = await vt.getDisplayHeight();
  const duration = await vt.computeDuration();
  let fps = 30;
  try {
    const m = await vt.computeFrameRateMetrics();
    fps = m.bestGuessFrameRate || 30;
  } catch {}
  const firstTs = await vt.getFirstTimestamp();
  return { name, input, videoTrack: vt, audioTrack: at, videoSink, audioSink, width, height, duration, fps, firstTs };
}

export async function getVideoFrame(clip: Clip, t: number): Promise<{ sample: any; latencyMs: number } | null> {
  const ts = Math.max(clip.firstTs, t + clip.firstTs);
  const start = performance.now();
  const sample = await clip.videoSink.getSample(ts);
  const latencyMs = performance.now() - start;
  return sample ? { sample, latencyMs } : null;
}

export function disposeClip(clip: Clip) {
  try { clip.input.dispose(); } catch {}
}