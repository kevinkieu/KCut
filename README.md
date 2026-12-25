# KCut — Timeline Editor Foundation (Slice 1A)

Electron + TypeScript + Svelte 5 video editor foundation on Linux Mint.
Preview uses Mediabunny + WebCodecs with WebGL2 compositing; export uses native FFmpeg (`libx264` / `h264_vaapi`).

## Run

```bash
npm install
npm run samples      # generate deterministic sample media into samples/ (gitignored)
npm run dev          # Vite + tsc watch + Electron
npm run build        # typecheck + production build
npm run typecheck
npm test             # Vitest project-model tests
npm run smoke        # sample export for libx264 + h264_vaapi, probe, extract frame
```

FFmpeg: `KCUT_FFMPEG` overrides, default `~/.local/bin/ffmpeg`.
FFprobe: `KCUT_FFPROBE` overrides, default `~/.local/bin/ffprobe`.

## Features (Slice 1A)

- **Project model v1** (`src/lib/project.ts`): typed `Project`, `MediaAsset`, `Track`, `Clip`; default 1920×1080@30 canvas with tracks **V2 (lớp phủ)**, **V1 (chính)**, **A1 (âm thanh)**. Pure operations with validation:
  `createProject`, `addMedia`, `removeMedia`, `addClip`, `moveClip`, `trimClipStart`, `trimClipEnd`, `setClipSourceRange`, `splitClip`, `deleteClip`, `duplicateClip`, `updateClip`, `updateTrack`, `clipAtTime`, `clipsAtTime`, `clipsOnTrack`, `projectDuration`, `findFreeStart`, `serializeProject`, `deserializeProject`.
- **Media bin**: multi-select open dialog (video/image/audio), window drag-and-drop, optional “+ Mẫu” sample loader; main-process ffprobe metadata + FFmpeg thumbnail cache in `userData/thumbnails`; double-click or “+ Thêm” adds at the playhead, drag a card onto a timeline track (compatible tracks only); remove from bin also removes its clips and is undoable.
- **Timeline**: time ruler with draggable playhead, zoom slider + Ctrl+wheel, horizontal scroll; V2/V1/A1 track rows with lock/mute toggles; clip blocks show name and duration; horizontal and cross-track drag with snapping to playhead, clip edges and 00:00 within 8px; trim by dragging left/right edges; no same-track overlap; selected clip highlighted.
- **Clip inspector**: start, duration, source in/out, volume, opacity, scale, position X/Y numeric inputs that update the model; split/duplicate/delete buttons.
- **Preview**: WebGL2 + Mediabunny/WebCodecs shows the V1 clip at the playhead composited with the V2 overlay, honouring opacity, scale and X/Y (X/Y are pixels from canvas centre, positive right/down). Play advances the playhead and switches sources across V1 clip boundaries; pause and scrub show scrub-accurate frames. Audio preview decodes clips with `AudioBufferSink` and schedules them via Web Audio gain nodes in sync on play/pause (respecting track mute and clip volume).
- **Save/load/autosave/undo**: save/open project JSON via dialogs (`.kcut.json`), dirty indicator and project name in header/window title; debounced autosave to `userData/autosave.kcut.json` via temp file + atomic rename; launch banner lets you restore or dismiss autosave; snapshot undo/redo capped at 100 covering media add/remove and all clip/track edits.
- **Prototype export**: sample demo export buttons (`libx264`, `h264_vaapi`) remain in the right sidebar with the original FFmpeg filter chain; `npm run smoke` still verifies both encoders.

## Shortcuts

| Key | Action |
|---|---|
| `Space` | Play / pause |
| `S` | Split clip at playhead (selected clip if under playhead, else clip under playhead) |
| `Delete` / `Backspace` | Delete selected clip |
| `Ctrl+D` | Duplicate selected clip |
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` / `Ctrl+Y` | Redo |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save As |
| `Ctrl+O` | Open project |
| `Esc` | Clear selection / blur input |
| `Ctrl` + mouse wheel | Zoom timeline |

## Architecture

- `electron/main.ts` — BrowserWindow (contextIsolation on, nodeIntegration off, sandbox on), narrow IPC handlers: media dialog/probe/thumbnail, project save/open, autosave atomic write/read/clear, prototype FFmpeg export.
- `electron/preload.ts` — typed `window.kcut` API only (includes `webUtils.getPathForFile` for drag-and-drop).
- `src/lib/project.ts` — schema v1 model, pure operations, validation, serialization.
- `src/lib/project.test.ts` — Vitest unit tests (model ops, overlap, trim bounds, split, round-trip, validation).
- `src/lib/editor.svelte.ts` — Svelte 5 runes editor state, history, autosave/save/open actions.
- `src/lib/media.ts`, `src/lib/assetCache.ts`, `src/lib/audio.ts` — Mediabunny loading, blob cache, Web Audio preview engine.
- `src/components/MediaBin.svelte`, `Timeline.svelte`, `Inspector.svelte`, `Preview.svelte`, `PrototypeExport.svelte`.
- `scripts/smoke.mjs` — FFmpeg export verification for both encoders.

## Limitations / Next (Slice 1B)

- Timeline export is not implemented yet; only the prototype demo export buttons remain.
- Audio preview decodes whole media audio tracks lazily on play into memory (fine for samples/short clips; no streaming/decoding pipeline yet) and schedules clips at play start; editing while playing reschedules audio. Audio clips on A1 play in preview but have no waveform drawing.
- Images use a fixed default duration of 5s (trimmable within 0–5s); GIFs are shown as still images.
- Preview video frames are decoded up to 1080p canvas; media aspect ratios are preserved with letterboxing, but no hardware decode hints/color management are tuned.
- Project files store absolute media paths; moved/deleted source files will show a preview error until the media is re-linked (no relink UI yet).
- No packaging, plugins, effects, transitions, text clips or AI features.
- VAAPI path needs `LD_PRELOAD` of a newer libva (see `PROTOTYPE-REPORT.md`) due to the bundled FFmpeg build.
