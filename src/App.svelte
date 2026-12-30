<script lang="ts">
  import { onMount } from 'svelte';
  import { Editor } from './lib/editor.svelte';
  import * as P from './lib/project';
  import MediaBin from './components/MediaBin.svelte';
  import Preview from './components/Preview.svelte';
  import Inspector from './components/Inspector.svelte';
  import Timeline from './components/Timeline.svelte';
  import ExportPanel from './components/ExportPanel.svelte';
  import RecorderPanel from './components/RecorderPanel.svelte';
  import kcutIcon from './assets/kcut-icon.png';

  const editor = new Editor();

  let pendingAutosave = $state<{ content: string; savedAt: number } | null>(null);
  let dragActive = $state(false);

  onMount(async () => {
    try {
      const auto = await window.kcut.autosaveRead();
      if (auto) {
        try {
          P.deserializeProject(auto.content);
          pendingAutosave = auto;
        } catch {
          void window.kcut.autosaveClear();
        }
      }
    } catch {}
  });

  // Debounced autosave to userData (atomic write in main process).
  $effect(() => {
    if (!editor.dirty) return;
    const content = P.serializeProject(editor.project);
    const timer = setTimeout(() => {
      void editor.writeAutosave();
    }, 1500);
    return () => clearTimeout(timer);
  });

  $effect(() => {
    document.title = `${editor.dirty ? '● ' : ''}${editor.project.name} — KCut`;
  });

  function restoreAutosave() {
    if (!pendingAutosave) return;
    const content = pendingAutosave.content;
    pendingAutosave = null;
    editor.restoreAutosaveContent(content);
  }

  function dismissAutosave() {
    pendingAutosave = null;
    void window.kcut.autosaveClear().catch(() => {});
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || !el.tagName) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function handleKeydown(e: KeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    if (isEditableTarget(e.target)) {
      if (e.key === 'Escape') (e.target as HTMLElement).blur();
      return;
    }
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      void editor.save(e.shiftKey);
      return;
    }
    if (mod && key === 'o') {
      e.preventDefault();
      void editor.open();
      return;
    }
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      editor.redo();
      return;
    }
    if (mod && key === 'd') {
      e.preventDefault();
      editor.duplicateSelected();
      return;
    }
    if (mod) return;
    if (e.code === 'Space') {
      e.preventDefault();
      editor.togglePlay();
      return;
    }
    if (key === 's') {
      e.preventDefault();
      editor.splitAtPlayhead();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      editor.deleteSelected();
      return;
    }
    if (e.key === 'Escape') {
      editor.selectedClipId = null;
    }
  }

  function handleWindowDragOver(e: DragEvent) {
    if (!e.dataTransfer) return;
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      dragActive = true;
    }
  }

  function handleWindowDrop(e: DragEvent) {
    if (!e.dataTransfer) return;
    if (!e.dataTransfer.types.includes('Files')) {
      dragActive = false;
      return;
    }
    e.preventDefault();
    dragActive = false;
    const files = [...e.dataTransfer.files];
    const paths = files
      .map((file) => {
        try {
          return window.kcut.getPathForFile(file);
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    if (paths.length) {
      void editor.importMediaPaths(paths);
    } else {
      editor.toast('Không lấy được đường dẫn tệp kéo thả');
    }
  }
</script>

<svelte:window
  onkeydown={handleKeydown}
  ondragover={handleWindowDragOver}
  ondrop={handleWindowDrop}
  ondragend={() => { dragActive = false; }}
/>

<div class="app">
  <header class="topbar">
    <div class="brand">
      <img class="logo" src={kcutIcon} alt="KCut" />
      <span class="brand-name">KCut</span>
      <span class="brand-sub">Dự án:</span>
      <input
        class="project-name"
        aria-label="Tên dự án"
        value={editor.project.name}
        onchange={(e) => editor.renameProject(e.currentTarget.value)}
      />
      <span class={'dirty' + (editor.dirty ? ' is-dirty' : '')} title={editor.savedPath ?? 'Chưa lưu ra tệp'}>
        {editor.dirty ? '● Chưa lưu' : 'Đã lưu'}
      </span>
    </div>
    <div class="top-actions">
      <button onclick={() => void editor.open()} title="Ctrl+O">Mở dự án</button>
      <button onclick={() => void editor.save(false)} title="Ctrl+S">Lưu</button>
      <button onclick={() => void editor.save(true)} title="Ctrl+Shift+S">Lưu thành…</button>
      <span class="sep"></span>
      <button onclick={() => editor.undo()} disabled={editor.past.length === 0} title="Ctrl+Z">↶ Hoàn tác</button>
      <button onclick={() => editor.redo()} disabled={editor.future.length === 0} title="Ctrl+Shift+Z / Ctrl+Y">↷ Làm lại</button>
      <span class="sep"></span>
      <span class="autosave-status" title="Tự động lưu vào thư mục userData">{editor.autosaveStatus || 'Tự động lưu: bật'}</span>
    </div>
  </header>

  {#if pendingAutosave}
    <div class="autosave-banner">
      <span>
        Có bản tự động lưu lúc {new Date(pendingAutosave.savedAt).toLocaleString('vi-VN')}.
      </span>
      <button onclick={restoreAutosave}>Khôi phục bản tự động lưu</button>
      <button class="ghost" onclick={dismissAutosave}>Bỏ qua</button>
    </div>
  {/if}

  <div class="main">
    <aside class="left">
      <MediaBin {editor} />
      <RecorderPanel {editor} />
    </aside>
    <main class="center">
      <Preview {editor} />
    </main>
    <aside class="right">
      <div class="inspector-wrap">
        <Inspector {editor} />
      </div>
      <ExportPanel {editor} />
    </aside>
  </div>

  <div class="timeline-wrap">
    <Timeline {editor} />
  </div>

  {#if editor.notice}
    <div class="toast">{editor.notice}</div>
  {/if}
  {#if dragActive}
    <div class="drop-overlay">Thả tệp media để thêm vào thư viện</div>
  {/if}
</div>

<style>
  :global(html, body) {
    margin: 0;
    padding: 0;
    height: 100%;
    background: #0b0e13;
  }
  :global(*) {
    box-sizing: border-box;
  }
  :global(body) {
    color: #e6edf6;
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    overflow: hidden;
  }
  :global(button) {
    background: #2a313a;
    color: #eef4fb;
    border: 1px solid #3a4450;
    padding: 5px 10px;
    border-radius: 4px;
    cursor: pointer;
    font-size: 12px;
    font-family: inherit;
  }
  :global(button:hover:not(:disabled)) {
    background: #37414d;
    border-color: #4b5a6b;
  }
  :global(button:disabled) {
    opacity: 0.45;
    cursor: default;
  }
  :global(input) {
    font-family: inherit;
  }
  :global(input[type='range']) {
    accent-color: #3b82f6;
  }
  .app {
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: #0b0e13;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 12px;
    background: #141920;
    border-bottom: 1px solid #232a33;
    flex-wrap: wrap;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .logo { width: 26px; height: 26px; border-radius: 6px; }
  .brand-name { font-size: 15px; font-weight: 700; letter-spacing: 0.3px; }
  .brand-sub { font-size: 11px; color: #7f8ea3; margin-left: 6px; }
  .project-name {
    background: #0b0f14;
    border: 1px solid #2a3542;
    color: #e6edf6;
    border-radius: 4px;
    padding: 4px 8px;
    font-size: 12px;
    width: 200px;
  }
  .project-name:focus {
    outline: none;
    border-color: #3b82f6;
  }
  .dirty {
    font-size: 11px;
    color: #7dd3a7;
    white-space: nowrap;
  }
  .dirty.is-dirty { color: #fbbf24; }
  .top-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .sep {
    width: 1px;
    height: 18px;
    background: #2a3440;
    margin: 0 2px;
  }
  .autosave-status {
    font-size: 10px;
    color: #7f8ea3;
    white-space: nowrap;
  }
  .autosave-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 12px;
    background: #1d2b1f;
    border-bottom: 1px solid #2e4632;
    font-size: 12px;
    color: #cfe8d5;
    flex-wrap: wrap;
  }
  .autosave-banner button { font-size: 11px; }
  .autosave-banner .ghost {
    background: transparent;
    border-color: #3a4b3e;
    color: #a9c4b0;
  }
  .main {
    flex: 1;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .left {
    width: 280px;
    flex: 0 0 280px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid #232a33;
  }
  .left :global(.media-bin) {
    flex: 1;
    min-height: 0;
    height: auto;
    border-right: none;
  }
  .center {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
  }
  .right {
    width: 320px;
    flex: 0 0 320px;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border-left: 1px solid #232a33;
    background: #11151a;
    overflow-y: auto;
  }
  .inspector-wrap {
    flex: 1;
    min-height: 220px;
    overflow: hidden;
    display: flex;
  }
  .inspector-wrap :global(.inspector) {
    flex: 1;
    height: 100%;
  }
  .timeline-wrap {
    flex: 0 0 auto;
  }
  .toast {
    position: fixed;
    right: 14px;
    bottom: 14px;
    background: #1e293b;
    border: 1px solid #3b4a5e;
    color: #e2edf9;
    padding: 8px 12px;
    border-radius: 6px;
    font-size: 12px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
    z-index: 50;
    max-width: 420px;
  }
  .drop-overlay {
    position: fixed;
    inset: 0;
    background: rgba(11, 20, 34, 0.72);
    border: 2px dashed #3b82f6;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    color: #bfdbfe;
    pointer-events: none;
    z-index: 60;
  }
</style>
