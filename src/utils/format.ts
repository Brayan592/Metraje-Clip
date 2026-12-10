export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx < 2 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

export function readLocalVideoMetadata(file: File): Promise<{
  durationSeconds: number;
  width: number;
  height: number;
  objectUrl: string;
  canPlayNatively: boolean;
}> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';

    const cleanup = (result: {
      durationSeconds: number;
      width: number;
      height: number;
      objectUrl: string;
      canPlayNatively: boolean;
    }) => {
      video.onloadedmetadata = null;
      video.onerror = null;
      resolve(result);
    };

    const timer = window.setTimeout(() => {
      cleanup({
        durationSeconds: 0,
        width: 1920,
        height: 1080,
        objectUrl,
        canPlayNatively: false,
      });
    }, 6000);

    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      cleanup({
        durationSeconds: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth || 1920,
        height: video.videoHeight || 1080,
        objectUrl,
        canPlayNatively: true,
      });
    };

    video.onerror = () => {
      window.clearTimeout(timer);
      cleanup({
        durationSeconds: 0,
        width: 1920,
        height: 1080,
        objectUrl,
        canPlayNatively: false,
      });
    };

    video.src = objectUrl;
  });
}
