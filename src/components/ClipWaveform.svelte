<script lang="ts">
  import type { Editor } from '../lib/editor.svelte';
  import type { Clip, MediaAsset } from '../lib/project';
  import type { WaveformPeaks } from '../global';

  let { editor, media, clip }: { editor: Editor; media: MediaAsset; clip: Clip } = $props();
  let canvasEl: HTMLCanvasElement | undefined = $state();

  $effect(() => {
    const mediaId = media.id;
    const missing = editor.isMediaMissing(mediaId);
    const zoom = editor.zoom;
    const sourceIn = clip.sourceIn;
    const duration = clip.duration;
    const peaks = editor.waveforms[mediaId];
    if (media.kind === 'image' || !media.hasAudio || missing) return;
    if (!(mediaId in editor.waveforms)) {
      void editor.loadWaveform(media);
    }
    if (!canvasEl || !peaks) return;
    draw(canvasEl, peaks, zoom, sourceIn, duration);
  });

  function draw(
    canvas: HTMLCanvasElement,
    peaks: WaveformPeaks,
    zoom: number,
    sourceIn: number,
    duration: number,
  ) {
    const cssWidth = Math.max(4, Math.round(duration * zoom));
    const cssHeight = 52;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const w = Math.min(4096, Math.max(1, Math.round(cssWidth * dpr)));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    const { min, max, bucketDuration } = peaks;
    if (!min.length || !(bucketDuration > 0) || !(duration > 0)) return;
    const mid = h / 2;
    const half = h * 0.42;
    ctx.fillStyle = 'rgba(190, 242, 220, 0.55)';
    for (let x = 0; x < w; x++) {
      const t0 = sourceIn + (x / w) * duration;
      const t1 = sourceIn + ((x + 1) / w) * duration;
      let i0 = Math.floor(t0 / bucketDuration);
      let i1 = Math.ceil(t1 / bucketDuration);
      if (i1 <= i0) i1 = i0 + 1;
      i0 = Math.max(0, i0);
      i1 = Math.min(min.length, i1);
      if (i0 >= i1) continue;
      let lo = 0;
      let hi = 0;
      for (let i = i0; i < i1; i++) {
        if (min[i] < lo) lo = min[i];
        if (max[i] > hi) hi = max[i];
      }
      if (lo === 0 && hi === 0) continue;
      const yTop = mid - hi * half;
      const yBot = mid - lo * half;
      ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(0, Math.round(mid), w, 1);
  }
</script>

<canvas bind:this={canvasEl} class="clip-waveform" aria-hidden="true"></canvas>

<style>
  .clip-waveform {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    opacity: 0.9;
  }
</style>
