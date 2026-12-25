# KCut Prototype

Technical prototype validating: Electron + TypeScript + Svelte 5 UI, Mediabunny + WebCodecs frame decoding, WebGL2 compositing, and native FFmpeg export (libx264 / h264_vaapi) on Linux Mint.

## Run

```bash
npm install
npm run samples      # generate deterministic sample media into samples/ (gitignored)
npm run dev          # Vite + tsc watch + Electron
npm run build        # typecheck + production build
npm run typecheck
npm run smoke        # generate/reuse samples, export both encoders, probe, extract frame
```

FFmpeg path: `KCUT_FFMPEG` env overrides, default `~/.local/bin/ffmpeg`.

## Architecture

- `electron/main.ts` – main process, contextIsolation, nodeIntegration off, narrow IPC, native FFmpeg export.
- `electron/preload.ts` – typed `window.kcut` API only.
- `src/App.svelte` – Svelte 5 UI, transport, scrubber, controls, stats.
- `src/lib/media.ts` – Mediabunny Input/BlobSource, VideoSampleSink, AudioBufferSink.
- `scripts/generate-samples.mjs` – deterministic 1080p/720p/4K samples.
- `scripts/smoke.mjs` – export verification for both encoders.

Preview decodes with Mediabunny `VideoSampleSink` and composites main + PiP overlay + text in WebGL2.

## Limitations

- Audio preview not fully mixed in WebGL path; export mixes audio via FFmpeg.
- VAAPI path needs LD_PRELOAD of a newer libva (see report) due to bundled FFmpeg build.
- No project save/load, no effects/plugin system, no packaging.
