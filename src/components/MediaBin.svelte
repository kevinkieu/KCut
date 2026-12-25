<script lang="ts">
  import type { Editor } from '../lib/editor.svelte';
  import { formatDuration, kindLabel } from '../lib/format';

  let { editor }: { editor: Editor } = $props();
  let busy = $state(false);

  async function pickMedia() {
    if (busy) return;
    busy = true;
    try {
      await editor.pickMedia();
    } finally {
      busy = false;
    }
  }

  async function addSamples() {
    if (busy) return;
    busy = true;
    try {
      await editor.addSampleMedia();
    } finally {
      busy = false;
    }
  }

  function onDragStart(e: DragEvent, mediaId: string) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData('application/x-kcut-media', mediaId);
    e.dataTransfer.effectAllowed = 'copy';
  }

  function onCardKeydown(e: KeyboardEvent, mediaId: string) {
    if (e.key === 'Enter') {
      e.preventDefault();
      editor.addMediaToTrack(mediaId);
    }
  }
</script>

<section class="media-bin">
  <div class="panel-head">
    <h2>Thư viện media</h2>
    <div class="head-actions">
      <button onclick={pickMedia} disabled={busy} title="Chọn tệp video/hình ảnh/âm thanh">
        + Thêm media
      </button>
      <button onclick={addSamples} disabled={busy} title="Nạp các tệp mẫu trong samples/">
        + Mẫu
      </button>
    </div>
  </div>
  <p class="hint">Nhấp đúp để thêm vào track phù hợp tại playhead · kéo thả vào timeline · kéo tệp vào cửa sổ</p>

  {#if editor.project.media.length === 0}
    <div class="empty">
      <div class="empty-icon">🎞️</div>
      <p>Chưa có media.</p>
      <p class="tiny">Bấm “+ Thêm media” hoặc “+ Mẫu” để bắt đầu.</p>
    </div>
  {:else}
    <div class="grid">
      {#each editor.project.media as m (m.id)}
        <div
          class={'card' + (editor.selectedClip?.mediaId === m.id ? ' selected' : '')}
          draggable="true"
          role="button"
          tabindex="0"
          ondragstart={(e) => onDragStart(e, m.id)}
          ondblclick={() => editor.addMediaToTrack(m.id)}
          onkeydown={(e) => onCardKeydown(e, m.id)}
          title="Nhấp đúp để thêm vào timeline tại playhead"
        >
          <div class="thumb">
            {#if editor.thumbs[m.id]}
              <img src={editor.thumbs[m.id]} alt={m.name} draggable="false" />
            {:else}
              <span class="placeholder">{m.kind === 'video' ? '🎬' : m.kind === 'image' ? '🖼️' : '🎵'}</span>
            {/if}
            <span class="kind-badge">{kindLabel(m.kind)}</span>
            <button
              class="remove-btn"
              title="Xóa media khỏi bin (có thể hoàn tác)"
              aria-label="Xóa media"
              onclick={(e) => { e.stopPropagation(); editor.removeMediaAsset(m.id); }}
            >×</button>
          </div>
          <div class="meta">
            <div class="name" title={m.name}>{m.name}</div>
            <div class="details">
              <span>{formatDuration(m.duration)}</span>
              {#if m.width > 0 && m.height > 0}
                <span>{m.width}×{m.height}</span>
              {/if}
              {#if m.hasAudio}
                <span title="Có âm thanh">🔊</span>
              {/if}
            </div>
          </div>
          <button
            class="add-btn"
            title="Thêm vào timeline tại playhead"
            onclick={(e) => { e.stopPropagation(); editor.addMediaToTrack(m.id); }}
          >+ Thêm</button>
        </div>
      {/each}
    </div>
  {/if}
</section>

<style>
  .media-bin {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
    background: #11151a;
    border-right: 1px solid #232a33;
  }
  .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 10px 6px;
  }
  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: #dfe7f1;
  }
  .head-actions {
    display: flex;
    gap: 6px;
  }
  .head-actions button {
    font-size: 11px;
    padding: 4px 8px;
  }
  .hint {
    margin: 0 10px 8px;
    font-size: 10px;
    color: #7f8ea3;
    line-height: 1.4;
  }
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: #8b99ad;
    font-size: 12px;
    gap: 4px;
    padding: 20px;
    text-align: center;
  }
  .empty-icon { font-size: 28px; }
  .empty p { margin: 0; }
  .tiny { font-size: 11px; color: #64748b; }
  .grid {
    flex: 1;
    overflow-y: auto;
    padding: 0 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .card {
    background: #161b22;
    border: 1px solid #252e39;
    border-radius: 8px;
    overflow: hidden;
    cursor: pointer;
    transition: border-color 0.12s ease, transform 0.12s ease;
    display: flex;
    flex-direction: column;
  }
  .card:hover { border-color: #3b82f6; }
  .card:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px; }
  .thumb {
    position: relative;
    height: 96px;
    background: #0a0d11;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .placeholder { font-size: 32px; }
  .kind-badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    background: rgba(9, 12, 16, 0.82);
    color: #b9c7da;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .remove-btn {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 22px;
    height: 22px;
    padding: 0;
    line-height: 18px;
    border-radius: 50%;
    background: rgba(9, 12, 16, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f0b4b4;
  }
  .remove-btn:hover { background: #7f1d1d; color: #fff; }
  .meta { padding: 6px 8px 4px; }
  .name {
    font-size: 12px;
    color: #e6edf6;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .details {
    display: flex;
    gap: 8px;
    margin-top: 2px;
    font-size: 10px;
    color: #8896aa;
  }
  .add-btn {
    margin: 2px 8px 8px;
    font-size: 11px;
    padding: 4px 6px;
    text-align: center;
  }
</style>
