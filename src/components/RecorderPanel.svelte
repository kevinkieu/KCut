<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { Editor } from '../lib/editor.svelte';
  import { formatTime } from '../lib/format';
  import type { RecorderOptions, RecorderProgress, RecorderResult } from '../global';

  let { editor }: { editor: Editor } = $props();

  let fps = $state<30 | 60>(60);
  let bitrate = $state<8 | 12 | 20>(12);
  let desktopAudio = $state(true);
  let micAudio = $state(true);

  let recording = $state(false);
  let starting = $state(false);
  let stopping = $state(false);
  let elapsed = $state(0);
  let sizeBytes = $state(0);
  let dropped = $state<number | null>(null);
  let encoder = $state<'h264_vaapi' | 'libx264' | ''>('');
  let warnings = $state<string[]>([]);
  let last = $state<RecorderResult | null>(null);
  let errorMsg = $state('');
  let stderrTail = $state('');
  let importing = $state(false);

  let unsubProgress: (() => void) | null = null;
  let unsubState: (() => void) | null = null;

  function applyProgress(p: RecorderProgress) {
    recording = p.recording;
    elapsed = p.elapsed;
    sizeBytes = p.sizeBytes;
    dropped = p.droppedFrames;
    encoder = p.encoder;
    warnings = p.warnings || [];
  }

  onMount(async () => {
    unsubProgress = window.kcut.onRecordProgress((p) => applyProgress(p));
    unsubState = window.kcut.onRecordState((s) => {
      if (s.recording) {
        recording = true;
        if (s.status) applyProgress(s.status);
      } else if (!stopping) {
        recording = false;
      }
    });
    try {
      const st = await window.kcut.recordStatus();
      if (st.status) applyProgress(st.status);
      recording = st.recording;
    } catch {}
  });

  onDestroy(() => {
    if (unsubProgress) unsubProgress();
    if (unsubState) unsubState();
  });

  function formatBytes(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return '0 MB';
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fmtClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  async function start() {
    if (recording || starting) return;
    starting = true;
    errorMsg = '';
    stderrTail = '';
    elapsed = 0;
    sizeBytes = 0;
    dropped = null;
    last = null;
    try {
      const opts: RecorderOptions = { fps, bitrateMbps: bitrate, desktopAudio, micAudio };
      const res = await window.kcut.recordStart(opts);
      if (res.ok) {
        recording = true;
        encoder = res.encoder;
        warnings = res.warnings || [];
      } else {
        recording = false;
        errorMsg = res.error || 'Không bắt đầu được ghi màn hình.';
        stderrTail = res.stderrTail || '';
        warnings = res.warnings || [];
      }
    } catch (err) {
      recording = false;
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      starting = false;
    }
  }

  async function stop() {
    if (!recording || stopping) return;
    stopping = true;
    errorMsg = '';
    stderrTail = '';
    try {
      const res = await window.kcut.recordStop();
      recording = false;
      if (res.ok) {
        last = res;
        warnings = res.warnings || [];
        encoder = res.encoder;
        await editor.importMediaPaths([res.outputPath]);
      } else {
        errorMsg = res.error || 'Dừng ghi thất bại.';
        stderrTail = res.stderrTail || '';
        warnings = res.warnings || [];
      }
    } catch (err) {
      recording = false;
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      stopping = false;
    }
  }

  async function putOnTimeline() {
    if (!last || importing) return;
    importing = true;
    try {
      await editor.importRecordingToTimeline(last.outputPath);
    } finally {
      importing = false;
    }
  }
</script>

<section class="record-panel">
  <div class="head">
    <h3>Quay màn hình</h3>
    {#if recording}
      <span class="rec-live"><span class="red-dot"></span>Đang quay · {fmtClock(elapsed)}</span>
    {/if}
  </div>

  <div class="grid2">
    <div class="field">
      <label for="rec-fps">Khung hình/giây</label>
      <select id="rec-fps" bind:value={fps} disabled={recording}>
        <option value={30}>30 fps</option>
        <option value={60}>60 fps</option>
      </select>
    </div>
    <div class="field">
      <label for="rec-rate">Chất lượng</label>
      <select id="rec-rate" bind:value={bitrate} disabled={recording}>
        <option value={8}>8 Mb/giây</option>
        <option value={12}>12 Mb/giây</option>
        <option value={20}>20 Mb/giây</option>
      </select>
    </div>
  </div>

  <div class="checks">
    <label><input type="checkbox" bind:checked={desktopAudio} disabled={recording} /> Tiếng game</label>
    <label><input type="checkbox" bind:checked={micAudio} disabled={recording} /> Micro</label>
  </div>

  {#if recording}
    <button class="stop-btn" onclick={stop} disabled={stopping}>
      {stopping ? 'Đang dừng…' : 'Dừng quay'}
    </button>
    <div class="live-meta">
      <span>{formatBytes(sizeBytes)}</span>
      {#if encoder}<span>· {encoder === 'h264_vaapi' ? 'VAAPI (GPU)' : 'libx264 (CPU)'}</span>{/if}
      {#if dropped !== null}<span>· rớt khung: {dropped}</span>{/if}
    </div>
  {:else}
    <button class="start-btn" onclick={start} disabled={starting || stopping}>
      {starting ? 'Đang khởi động…' : '● Bắt đầu quay'}
    </button>
  {/if}

  <p class="hint">Phím tắt: Ctrl+Shift+R · Lưu tệp vào ~/Videos/KCut</p>

  {#if warnings.length}
    <div class="warn">
      {#each warnings as w (w)}
        <div>{w}</div>
      {/each}
    </div>
  {/if}

  {#if errorMsg}
    <div class="error">
      <div class="error-title">Lỗi ghi màn hình</div>
      <div class="error-msg">{errorMsg}</div>
      {#if stderrTail}
        <pre class="stderr">{stderrTail}</pre>
      {/if}
    </div>
  {/if}

  {#if last}
    <div class="result">
      <div class="result-title">Đã quay xong · {formatTime(last.duration, 1)} · {formatBytes(last.sizeBytes)}</div>
      <div class="out-path" title={last.outputPath}>{last.outputPath}</div>
      {#if last.warnings.length}
        {#each last.warnings as w (w)}
          <div class="warn-line">{w}</div>
        {/each}
      {/if}
      <button class="put-btn" onclick={putOnTimeline} disabled={importing}>
        {importing ? 'Đang thêm…' : 'Đưa vào timeline'}
      </button>
    </div>
  {/if}
</section>

<style>
  .record-panel {
    padding: 10px 12px;
    border-top: 1px solid #232a33;
    background: #0f1318;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  h3 {
    margin: 0;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #7f8ea3;
  }
  .rec-live {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    color: #fca5a5;
    font-variant-numeric: tabular-nums;
  }
  .red-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ef4444;
    box-shadow: 0 0 6px #ef4444;
    animation: pulse 1s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-bottom: 7px;
    font-size: 10px;
    color: #8b99ad;
  }
  select {
    background: #0b0f14;
    border: 1px solid #2a3542;
    color: #e6edf6;
    border-radius: 4px;
    padding: 5px 6px;
    font-size: 11px;
    font-family: inherit;
  }
  select:focus {
    outline: none;
    border-color: #3b82f6;
  }
  .checks {
    display: flex;
    gap: 12px;
    font-size: 11px;
    color: #9fb2c8;
    margin-bottom: 8px;
  }
  .checks label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .start-btn, .stop-btn {
    width: 100%;
    font-size: 12px;
    padding: 8px 10px;
    font-weight: 600;
  }
  .start-btn {
    background: #7f1d1d;
    border-color: #b91c1c;
    color: #fee2e2;
  }
  .start-btn:hover:not(:disabled) {
    background: #991b1b;
  }
  .stop-btn {
    background: #374151;
    border-color: #4b5563;
  }
  .live-meta {
    display: flex;
    gap: 6px;
    margin-top: 5px;
    font-size: 10px;
    color: #9fb2c8;
    font-variant-numeric: tabular-nums;
  }
  .hint {
    margin: 8px 0 0;
    font-size: 10px;
    color: #64748b;
    line-height: 1.4;
  }
  .warn {
    margin-top: 7px;
    padding: 5px 7px;
    border: 1px solid #6b5a2a;
    background: #241f12;
    border-radius: 4px;
    font-size: 10px;
    color: #fde68a;
    line-height: 1.4;
  }
  .warn-line {
    font-size: 10px;
    color: #fde68a;
    line-height: 1.4;
  }
  .error {
    margin-top: 8px;
    padding: 7px 8px;
    border: 1px solid #6b2a2a;
    background: #241414;
    border-radius: 5px;
  }
  .error-title {
    font-size: 11px;
    color: #fca5a5;
    font-weight: 600;
    margin-bottom: 3px;
  }
  .error-msg {
    font-size: 10px;
    color: #fecaca;
    line-height: 1.4;
    word-break: break-word;
  }
  .stderr {
    margin: 6px 0 0;
    font-size: 9px;
    color: #f88;
    max-height: 100px;
    overflow: auto;
    white-space: pre-wrap;
    background: #0a0d11;
    padding: 6px;
    border-radius: 4px;
  }
  .result {
    margin-top: 8px;
    padding: 7px 8px;
    border: 1px solid #24553a;
    background: #12241a;
    border-radius: 5px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .result-title {
    font-size: 11px;
    color: #86efac;
    font-weight: 600;
  }
  .out-path {
    font-size: 10px;
    color: #b7d7c2;
    word-break: break-all;
  }
  .put-btn {
    align-self: flex-start;
    font-size: 10px;
    padding: 4px 9px;
    background: #1d4ed8;
    border-color: #2563eb;
    font-weight: 600;
  }
  .put-btn:hover:not(:disabled) {
    background: #2563eb;
  }
</style>
