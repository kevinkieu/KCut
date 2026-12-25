<script lang="ts">
  import { onDestroy } from 'svelte';

  let status = $state('');
  let stderrTail = $state('');
  let running = $state(false);
  let unsub: (() => void) | null = null;

  onDestroy(() => {
    if (unsub) unsub();
  });

  async function runExport(encoder: 'libx264' | 'h264_vaapi') {
    if (running) return;
    running = true;
    status = `${encoder}: đang xuất...`;
    stderrTail = '';
    try {
      const samplesDir = await window.kcut.getSamplesDir();
      const mainA = await window.kcut.getSamplePath('main-a.mp4');
      const mainB = await window.kcut.getSamplePath('main-b.mp4');
      const overlay = await window.kcut.getSamplePath('overlay.mp4');
      const outPath = `${samplesDir}/export-${encoder}.mp4`;
      unsub = window.kcut.onExportProgress((p: any) => {
        status = `${encoder}: ${p.time}`;
      });
      const res = await window.kcut.runExport({
        encoder,
        outputPath: outPath,
        width: 1920,
        height: 1080,
        fps: 30,
        mainA,
        mainB,
        overlay,
        text: 'KCut Prototype',
        trimAStart: 0,
        trimAEnd: 3,
        trimBStart: 0,
        trimBEnd: 3,
      });
      if (res.ok) status = `${encoder}: xong → ${res.outputPath}`;
      else status = `${encoder}: LỖI (mã ${res.code ?? '?'})`;
      stderrTail = res.stderrTail || '';
    } catch (err) {
      status = `${encoder}: LỖI`;
      stderrTail = err instanceof Error ? err.message : String(err);
    } finally {
      if (unsub) { unsub(); unsub = null; }
      running = false;
    }
  }
</script>

<section class="demo-export">
  <h3>Xuất demo prototype</h3>
  <p class="hint">Giữ đường xuất FFmpeg của prototype với media mẫu (3s + 3s, xfade 1s, PiP). Xuất timeline sẽ ở slice 1B.</p>
  <div class="btn-row">
    <button disabled={running} onclick={() => runExport('libx264')}>Xuất libx264</button>
    <button disabled={running} onclick={() => runExport('h264_vaapi')}>Xuất h264_vaapi</button>
  </div>
  {#if status}
    <div class={'status' + (status.includes('LỖI') ? ' error' : '')}>{status}</div>
  {/if}
  {#if stderrTail}
    <pre class="stderr">{stderrTail}</pre>
  {/if}
</section>

<style>
  .demo-export {
    padding: 10px 12px;
    border-top: 1px solid #232a33;
    background: #0f1318;
  }
  h3 {
    margin: 0 0 4px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #7f8ea3;
  }
  .hint {
    margin: 0 0 8px;
    font-size: 10px;
    line-height: 1.4;
    color: #64748b;
  }
  .btn-row {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .btn-row button { font-size: 11px; }
  .status {
    margin-top: 8px;
    font-size: 11px;
    color: #8cf;
    word-break: break-all;
  }
  .status.error { color: #f88; }
  .stderr {
    margin: 6px 0 0;
    font-size: 9px;
    color: #f88;
    max-height: 110px;
    overflow: auto;
    white-space: pre-wrap;
    background: #0a0d11;
    padding: 6px;
    border-radius: 4px;
  }
</style>
