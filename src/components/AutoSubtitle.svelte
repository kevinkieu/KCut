<script lang="ts">
  import { onMount } from 'svelte';
  import type { Editor } from '../lib/editor.svelte';

  let { editor, clipId = '', mediaId = '' }: { editor: Editor; clipId?: string; mediaId?: string } =
    $props();

  let status = $derived(editor.whisperStatus);
  let busy = $derived(editor.whisperPhase === 'downloading' || editor.whisperPhase === 'transcribing');
  let downloading = $derived(editor.whisperPhase === 'downloading');
  let transcribing = $derived(editor.whisperPhase === 'transcribing');

  onMount(() => {
    void editor.refreshWhisperStatus();
  });

  async function runTranscribe() {
    if (busy) return;
    if (clipId) await editor.transcribeClip(clipId);
    else if (mediaId) await editor.transcribeMediaAsset(mediaId);
  }

  function statusClass(): string {
    if (editor.whisperPhase === 'error') return 'err';
    if (editor.whisperPhase === 'done') return 'ok';
    if (editor.whisperPhase === 'downloading' || editor.whisperPhase === 'transcribing') return 'busy';
    if (status && !status.ok) return 'missing';
    return '';
  }
</script>

<div class="group auto-sub">
  <h3>Phụ đề tự động (tiếng Việt)</h3>
  <div class="as-actions">
    <button
      class="primary"
      onclick={() => void runTranscribe()}
      disabled={busy}
      title="Nhận dạng giọng nói tiếng Việt bằng whisper.cpp và thêm phụ đề vào track T1"
    >
      Phụ đề tự động
    </button>
    {#if downloading}
      <button class="danger" onclick={() => void editor.cancelWhisperDownload()} title="Dừng tải mô hình">
        Hủy tải
      </button>
    {/if}
    {#if transcribing}
      <button class="danger" onclick={() => void editor.cancelTranscription()} title="Dừng nhận dạng phụ đề">
        Hủy
      </button>
    {/if}
    {#if status && !status.ok && !status.testHook}
      <button
        class="download"
        onclick={() => void editor.downloadWhisperModel()}
        disabled={downloading}
        title={`Tải mô hình ${status.modelDownloadName} vào ${status.modelDir}`}
      >
        Tải mô hình
      </button>
    {/if}
  </div>

  {#if editor.whisperStatusLabel}
    <div class={'as-status ' + statusClass()}>{editor.whisperStatusLabel}</div>
  {:else if status && !status.ok && !status.testHook}
    <div class="as-status missing">Chưa có mô hình</div>
  {/if}

  {#if downloading || transcribing}
    <div class="as-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(editor.whisperPercent)}>
      <div class="as-bar" style="width:{Math.max(0, Math.min(100, editor.whisperPercent))}%"></div>
    </div>
  {/if}

  {#if status && !status.ok && !status.testHook && status.message}
    <p class="as-message">{status.message}</p>
  {/if}
  {#if status?.testHook}
    <p class="as-note">Chế độ thử nghiệm: dùng tệp SRT mẫu thay cho whisper.cpp.</p>
  {/if}
  {#if editor.whisperStderrTail}
    <pre class="as-stderr">{editor.whisperStderrTail}</pre>
  {/if}
  <p class="as-note">
    Chạy cục bộ bằng whisper.cpp, không gửi dữ liệu lên mạng. Mô hình mặc định {status?.modelDownloadName || 'ggml-small-q5_1.bin'} (~190 MB).
  </p>
</div>

<style>
  .auto-sub {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .as-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .as-actions button {
    font-size: 11px;
    padding: 4px 7px;
  }
  .as-actions .primary {
    border-color: #2563eb;
    background: #1d3a63;
    color: #dbeafe;
    font-weight: 600;
  }
  .as-actions .primary:hover:not(:disabled) {
    background: #24497b;
    border-color: #3b82f6;
  }
  .as-actions .download {
    border-color: #2563eb;
    background: #172554;
    color: #bfdbfe;
  }
  .as-actions .danger {
    border-color: #6b2a2a;
    background: #2a1717;
    color: #fca5a5;
  }
  .as-actions .danger:hover:not(:disabled) {
    background: #3d1f1f;
  }
  .as-status {
    font-size: 11px;
    color: #9cc4f5;
    background: #101c2c;
    border: 1px solid #233a55;
    border-radius: 4px;
    padding: 4px 6px;
  }
  .as-status.ok {
    color: #6ee7b7;
    background: #10231b;
    border-color: #1f4635;
  }
  .as-status.busy {
    color: #93c5fd;
    background: #111d30;
    border-color: #2b4a70;
  }
  .as-status.missing,
  .as-status.err {
    color: #fca5a5;
    background: #231414;
    border-color: #5b2525;
  }
  .as-progress {
    height: 6px;
    background: #0b0f14;
    border: 1px solid #2a3542;
    border-radius: 3px;
    overflow: hidden;
  }
  .as-bar {
    height: 100%;
    background: linear-gradient(90deg, #2563eb, #60a5fa);
    transition: width 0.15s linear;
  }
  .as-message {
    margin: 0;
    font-size: 10px;
    color: #fbbf24;
    line-height: 1.45;
    word-break: break-word;
  }
  .as-note {
    margin: 0;
    font-size: 10px;
    color: #64748b;
    line-height: 1.4;
  }
  .as-stderr {
    margin: 0;
    max-height: 110px;
    overflow: auto;
    background: #0a0f14;
    border: 1px solid #3a2323;
    border-radius: 4px;
    padding: 6px;
    font-size: 10px;
    color: #fca5a5;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
