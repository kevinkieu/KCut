// Shared renderer-side blob cache so preview video/image/audio share one file read per path.
const blobCache = new Map<string, Promise<Blob>>();

export function getMediaBlob(mediaPath: string): Promise<Blob> {
  const existing = blobCache.get(mediaPath);
  if (existing) return existing;
  const pending = window.kcut.readFile(mediaPath).then((buf) => new Blob([buf]));
  pending.catch(() => {
    if (blobCache.get(mediaPath) === pending) blobCache.delete(mediaPath);
  });
  blobCache.set(mediaPath, pending);
  return pending;
}
