# KCut — Timeline Editor (Slice 2A)

Electron + TypeScript + Svelte 5 video editor on Linux Mint.
Preview uses Mediabunny + WebCodecs with WebGL2 compositing; timeline export and waveform peaks use native FFmpeg (`libx264` / `h264_vaapi`).

## Run

```bash
npm install
npm run samples      # generate deterministic sample media into samples/ (gitignored)
npm run dev          # Vite + tsc watch + Electron
npm run build        # typecheck + production build
npm run typecheck
npm test             # Vitest project-model + export graph tests
npm run test:export  # headless end-to-end timeline export + ffprobe + frame checks
npm run smoke        # prototype sample export for libx264 + h264_vaapi, probe, extract frame
```

FFmpeg: `KCUT_FFMPEG` overrides, default `~/.local/bin/ffmpeg`.
FFprobe: `KCUT_FFPROBE` overrides, default `~/.local/bin/ffprobe`.

## Features

### Project model & editing (Slice 1A)
- **Project model v2** (`src/lib/project.ts`): typed `Project`, `MediaAsset`, `Track`, `Clip`; default 1920×1080@30 canvas with tracks **T1 (chữ)**, **V2 (lớp phủ)**, **V1 (chính)**, **A1 (âm thanh)**. Schema v2 adds the `text` track kind and text clips; v1 project files still load and migrate automatically (schemaVersion 2 + an empty T1 track). Pure operations with validation:
  `createProject`, `addMedia`, `removeMedia`, `addClip`, `moveClip`, `trimClipStart`, `trimClipEnd`, `setClipSourceRange`, `splitClip`, `deleteClip`, `duplicateClip`, `updateClip`, `updateTrack`, `relinkMedia`, `clipAtTime`, `clipsAtTime`, `clipsOnTrack`, `projectDuration`, `findFreeStart`, `serializeProject`, `deserializeProject`, `defaultTextClip`, `isTextClip`.
- **Media bin**: multi-select open dialog (video/image/audio), window drag-and-drop, optional “+ Mẫu” sample loader; main-process ffprobe metadata + FFmpeg thumbnail cache in `userData/thumbnails`; double-click or “+ Thêm” adds at the playhead, drag a card onto a timeline track (compatible tracks only); remove from bin also removes its clips and is undoable.
- **Timeline**: time ruler with draggable playhead, zoom slider + Ctrl+wheel, horizontal scroll; V2/V1/A1 track rows with lock/mute toggles; clip blocks show name and duration; horizontal and cross-track drag with snapping to playhead, clip edges and 00:00 within 8px; trim by dragging left/right edges; no same-track overlap; selected clip highlighted.
- **Clip inspector**: start, duration, source in/out, volume, opacity, scale, position X/Y numeric inputs that update the model; split/duplicate/delete buttons.
- **Preview**: WebGL2 + Mediabunny/WebCodecs shows the V1 clip at the playhead composited with the V2 overlay, honouring opacity, scale and X/Y (X/Y are pixels from canvas centre, positive right/down). Play advances the playhead and switches sources across V1 clip boundaries; pause and scrub show scrub-accurate frames. Audio preview decodes clips with `AudioBufferSink` and schedules them via Web Audio gain nodes in sync on play/pause (respecting track mute and clip volume).
- **Save/load/autosave/undo**: save/open project JSON via dialogs (`.kcut.json`), dirty indicator and project name in header/window title; debounced autosave to `userData/autosave.kcut.json` via temp file + atomic rename; launch banner lets you restore or dismiss autosave; snapshot undo/redo capped at 100 covering media add/remove and all clip/track edits.

### Timeline export (Slice 1B)
- **Export engine** (`electron/exportGraph.ts`, pure + unit-tested): builds an FFmpeg `filter_complex` from the project model.
  - **Video**: V1 clips placed at their timeline start (gaps are rendered from a black base), V2 overlay clips composited on top honoring `start`, `duration`, `sourceIn`/`sourceOut`, `opacity`, `scale`, `x`, `y`; image clips are looped for their clip duration. Canvas aspect is preserved (contain-fit, matching preview) and media is letterboxed.
  - **Audio**: clip audio from V1/V2 video clips plus A1 audio clips, trimmed to source range, delayed to timeline start, volume per clip, track mute honored, mixed with `amix` (`normalize=0`) + `alimiter`; when no audio exists a silent `anullsrc` track is generated so every MP4 has AAC (`-c:a aac -b:a 128k`).
  - **Presets**: `1080p` (scale canvas proportionally to width 1920, default 1920×1080) and `720p` (width 1280, default 1280×720). Project canvas size/fps are respected.
  - **Encoders**: `libx264` (crf 20, preset medium) or `h264_vaapi` (reuses the `LD_PRELOAD` libva workaround for the bundled FFmpeg build; `KCUT_FFMPEG` override, default `~/.local/bin/ffmpeg`).
- **Export UI** (`src/components/ExportPanel.svelte`, Vietnamese): preset select (1080p/720p), encoder select (`libx264` / `h264_vaapi`), “Xuất video” button, progress bar with percent + elapsed time, “Hủy” while running, success state with output path + “Mở thư mục”, error state with message and FFmpeg stderr tail.
- **IPC**: progress events parsed from FFmpeg `-progress pipe:1`; cancel actually kills the FFmpeg process (SIGTERM then SIGKILL, partial file removed); output path chosen via save dialog defaulting to the videos folder (`~/Videos`) with the project name.
- **Pre-export validation** (Vietnamese messages, no crash): empty timeline, zero duration, missing media files (by name, asks to relink), invalid project data.
- **End-to-end test** (`npm run test:export`, `scripts/test-export.mjs`): builds a project from samples (V1 main-a trimmed + gap + main-b, V2 overlay scaled/positioned with opacity, A1 audio), runs the shared graph builder + FFmpeg headlessly, ffprobes h264 1920×1080 + AAC + duration, extracts raw frames during overlay and during the gap, and verifies gap frame is near-black while overlay frame is not.
- The old prototype sample export panel was removed and replaced by the timeline export panel. The legacy prototype IPC chain remains in main/preload for reference and `npm run smoke` still verifies both prototype encoders independently.

### Text clips & SRT subtitles (Slice 2A)
- **Text clips** on track **T1 (Chữ)** above V2: `kind: 'text'` clips need no media; fields `text` (multi-line), `fontFamily`, `fontSize`, `color`, `outlineColor`, `outlineWidth`, `backgroundColor`, `backgroundOpacity`, `bold`, `align`, `x`, `y`, `opacity`. Defaults: DejaVu Sans, 48px at 1080p, white text, black 2px outline, centred near the bottom (`y = height/2 − 120`). All existing clip operations work: add/move/trim/split/duplicate/delete/undo; same-track overlap is rejected; text clips stay on text tracks (no media drag onto T1).
- **Text UI**: “+ Chữ” toolbar button adds a 3s text clip at the playhead on T1 and selects it; the clip inspector shows a multi-line textarea, font family select (DejaVu Sans, Liberation Sans, DejaVu Sans Mono, sans-serif), size, text/outline/background colour pickers, outline width, background opacity, bold toggle, align buttons, X/Y, opacity and start/duration. Timeline renders text clips in orange with their first text line as the label.
- **Preview**: active text clips are drawn over the WebGL2 preview on a transparent 960×540 overlay texture (font, size, colour, outline, background box, alignment, opacity, position scaled from the project canvas to preview size).
- **Export**: text clips are burned in with FFmpeg's `ass` filter (libass). A pure builder in `electron/exportGraph.ts` generates one ASS file per export (`PlayResX/Y` = output size, per-clip `\an` / `\pos` / `\fn` / `\fs` / `\b` / colours / alpha / `\bord`, `Dialogue` start/end = clip timing, optional `Box` style event for background). Text is escaped for newlines, braces, quotes, colons and percent; Vietnamese diacritics are preserved. Font size and position scale with the 1080p/720p preset. The main process writes the ASS to `os.tmpdir()` and removes it after export.
- **SRT import**: “Nhập phụ đề .srt” opens a file dialog and imports cues onto T1 with the subtitle default style as a single undo step. Pure parser `src/lib/srt.ts` (unit tested) handles BOM, CRLF, missing index lines, multi-line text, HTML tags (`<i>`, `<font>`, …), clamps overlapping cues and skips malformed/empty cues; the toast reports `Đã nhập N phụ đề, bỏ qua M` plus the number of adjusted overlapping cues.
- **Tests**: model migration/round-trip/text operations, SRT parser, ASS timing/style/scaling/escaping; `npm run test:export` also exports a Vietnamese text clip plus an SRT-parsed cue and verifies burned-in pixels in the text region against the same export without text.

### Waveform on audio clips (Slice 1B)
- Main process computes peaks with `ffmpeg -i file -ac 1 -ar 8000 -f f32le -` and min/max buckets (0.05s per bucket, capped at 4000 buckets); cached as JSON in `userData/waveforms` keyed by file path + mtime + size; exposed via `waveform:get` IPC.
- Renderer draws waveforms on a canvas inside A1 clips and video clips with audio, respecting clip `sourceIn`/`sourceOut` and timeline zoom; if peaks fail or media is missing, the clip falls back to the plain colored block.

### Media relink (Slice 1B)
- On project open and autosave restore, media whose path no longer exists is detected via `media:checkPaths` and marked in the media bin with a red “Thiếu file” badge; timeline clips referencing it are shown with red hatching and a “Thiếu file” pill; preview skips missing layers with a clear Vietnamese message instead of crashing; export validation blocks with a clear message.
- **“Gắn lại”** button on each missing media card opens a file dialog, probes the new file, updates path/metadata (duration, dimensions, audio flag, thumbnail) and clamps affected clips to the new duration; the change is undoable.
- When opening a saved project, auto-relink first looks for files with the same filename in the project file's folder and applies them automatically.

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

- `electron/main.ts` — BrowserWindow (contextIsolation on, nodeIntegration off, sandbox on), narrow IPC handlers: media dialog/probe/thumbnail/checkPaths/relink, project save/open/resolveRelinks, SRT dialog (`subtitles:openDialog`), autosave atomic write/read/clear, waveform peaks cache, timeline export validate/pickOutput/start/cancel/reveal with progress parsing (writes/cleans the temporary ASS file), legacy prototype export. Optional test hooks: `KCUT_TEST_SRT_PATH` and `KCUT_TEST_EXPORT_PATH` skip the native SRT/export dialogs for scripted smoke checks.
- `electron/exportGraph.ts` — pure FFmpeg filter-graph builder, preset scaling, pre-export validation (unit tested, reused by e2e script).
- `electron/preload.ts` — typed `window.kcut` API only (includes `webUtils.getPathForFile` for drag-and-drop).
- `src/lib/project.ts` — schema v2 model (media + text clips), v1 migration, pure operations, validation, relink, serialization.
- `src/lib/srt.ts` — pure SRT subtitle parser (BOM/CRLF, tags, overlaps, malformed blocks).
- `src/lib/project.test.ts`, `src/lib/exportGraph.test.ts`, `src/lib/srt.test.ts` — Vitest unit tests (model ops, overlap, trim bounds, split, migration, round-trip, text clips, SRT parsing, ASS timing/style/scaling/escaping, export gap/overlay/audio/image/mute/preset/validation).
- `src/lib/editor.svelte.ts` — Svelte 5 runes editor state, history, autosave/save/open actions, missing-media tracking, relink flow, waveform cache.
- `src/lib/media.ts`, `src/lib/assetCache.ts`, `src/lib/audio.ts` — Mediabunny loading, blob cache, Web Audio preview engine.
- `src/components/MediaBin.svelte`, `Timeline.svelte`, `ClipWaveform.svelte`, `Inspector.svelte`, `Preview.svelte`, `ExportPanel.svelte`.
- `scripts/smoke.mjs` — prototype FFmpeg export verification for both encoders.
- `scripts/test-export.mjs` — headless timeline export end-to-end test.

## Limitations

- Export supports the built-in T1/V2/V1/A1 model: no transitions, effects, keyframes, per-clip fades or audio resampling presets; opacity/scale/x/y and text style are static per clip.
- Text clips live on one fixed text track (T1); no text animation, rotation, letter spacing or per-line styling.
- Text rendering in preview and export are close but not pixel-identical: preview uses Canvas 2D (`DejaVu Sans` etc. via fontconfig), export uses libass (ASS). Line spacing, outline thickness and background box padding differ slightly; ASS font fallback for `sans-serif` depends on fontconfig. Export positions text with `\an4/5/6` at the text block's vertical centre to match the preview anchor. Literal backslashes in text are passed through to libass, and ASS `{...}` override blocks are escaped with `\{`/`\}` (libass renders them literally in tested frames).
- SRT import supports plain text and simple HTML tags (`<i>`, `<u>`, `<b>`, `<font>` removed, not mapped to styles); ASS positioning tags such as `{\an8}` are not converted; overlapping cues are clamped to the previous cue end (or dropped when shorter than 0.1s); only `.srt` files are supported (no `.ass`/`.vtt`).
- Preview audio decodes whole media audio tracks lazily on play into memory (fine for samples/short clips; no streaming/decoding pipeline yet) and schedules clips at play start; editing while playing reschedules audio.
- Waveform peaks are capped at 4000 buckets per file (0.05s buckets for files under 200s, coarser for longer files) and cached until the file's path/mtime/size changes.
- Images use a fixed default duration of 5s (trimmable within 0–5s); GIFs are shown as still images.
- Preview video frames are decoded up to 1080p canvas; media aspect ratios are preserved with letterboxing, but no hardware decode hints/color management are tuned.
- Project files store absolute media paths; missing files must be relinked manually (or auto-relinked by same filename in the project folder on open). Auto-relink is not attempted for autosave restore.
- Export presets scale proportionally by width only (1920 or 1280); unusual portrait/aspect canvases produce correspondingly scaled even dimensions.
- VAAPI path needs `LD_PRELOAD` of a newer libva (see `PROTOTYPE-REPORT.md`) due to the bundled FFmpeg build; availability depends on `/dev/dri/renderD128`.
- No packaging, plugins, project effects or AI features.
