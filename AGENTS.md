# AGENTS.md — KCut prototype

- No commit or push without owner approval after Tony verifies.
- Clean up all processes (Electron, Vite, FFmpeg) started during dev/test.
- Verify typecheck, build, and smoke before reporting.
- Keep scope tight: no AI features, no plugins, no project save/load, no packaging.
- Samples are generated under `samples/` (gitignored); never use personal media.
- Use `KCUT_FFMPEG` override; default `~/.local/bin/ffmpeg`.
