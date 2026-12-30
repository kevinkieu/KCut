import { describe, expect, it } from 'vitest';
import { addClip, addMedia, createProject, defaultClip, deserializeProject, serializeProject, type MediaAsset } from './project';
import { audioStreamSpec, buildExportGraph } from '../../electron/exportGraph';

const REC: MediaAsset = {
  id: 'm-rec',
  path: '/tmp/quay.mkv',
  name: 'quay.mkv',
  kind: 'video',
  duration: 6,
  width: 1920,
  height: 1080,
  hasAudio: true,
};

function projectWithClips(audioStream?: number) {
  let p = createProject('Rec');
  p = addMedia(p, REC);
  const v = defaultClip(REC, 'V1', 0, { duration: 6, sourceIn: 0, sourceOut: 6, audioStream: 0 });
  p = addClip(p, v).project;
  if (audioStream !== undefined) {
    const a = defaultClip(REC, 'A1', 0, { duration: 6, sourceIn: 0, sourceOut: 6, audioStream });
    p = addClip(p, a).project;
  }
  return p;
}

describe('audioStream selection', () => {
  it('maps first audio stream by default and chosen stream when set', () => {
    expect(audioStreamSpec(0, {})).toBe('[0:a]');
    expect(audioStreamSpec(2, { audioStream: 1 })).toBe('[2:a:1]');
    expect(audioStreamSpec(1, { audioStream: 0 })).toBe('[1:a]');
  });

  it('export graph uses :a:0 for video clip and :a:1 for mic clip on same file', () => {
    const graph = buildExportGraph(projectWithClips(1), { preset: '1080p', encoder: 'libx264' });
    expect(graph.filterComplex).toContain('[0:a]asetpts');
    expect(graph.filterComplex).toContain('[1:a:1]asetpts');
  });

  it('round-trips optional audioStream and keeps old projects loading', () => {
    const p = projectWithClips(1);
    const loaded = deserializeProject(serializeProject(p));
    expect(loaded.clips.find((c) => c.trackId === 'A1')?.audioStream).toBe(1);
    // Old projects have no audioStream on clips (default: first audio stream).
    const raw = JSON.parse(serializeProject(projectWithClips(1)));
    for (const c of raw.clips) delete c.audioStream;
    const migrated = deserializeProject(raw);
    expect(migrated.clips.find((c) => c.trackId === 'V1')?.audioStream).toBeUndefined();
    const g = buildExportGraph(migrated, { preset: '1080p', encoder: 'libx264' });
    expect(g.filterComplex).toContain('[0:a]asetpts');
    // Plain audio clip without audioStream keeps default first-stream mapping.
    const plain = projectWithClips();
    expect(buildExportGraph(plain, { preset: '1080p', encoder: 'libx264' }).filterComplex).toContain('[0:a]asetpts');
  });
});
