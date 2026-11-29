/** Saving a generated file (JSON backup, CSV) in each mode. */
/** `declined`: the viewer said no. `busy`: a save prompt is already open. `unavailable`: no saving here. */
export type DownloadResult = 'saved' | 'declined' | 'busy' | 'unavailable';
export type DownloadFn = (filename: string, text: string, mime: string) => Promise<DownloadResult>;

export interface DownloadsLike {
  save(req: { filename: string; data: string }): Promise<{ status: string }>;
}

/**
 * claude.ai artifact: the frame can't download directly; the `downloads` capability shows the
 * viewer a confirmation. Error codes follow downloads.d.ts; unknown ones count as unavailable (the
 * UI then offers copyable text). Call it straight from the click handler (user gesture).
 */
export function artifactDownload(downloads: DownloadsLike): DownloadFn {
  return async (filename, text) => {
    try {
      await downloads.save({ filename, data: text });
      return 'saved';
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'declined') return 'declined';
      if (code === 'rate_limited') return 'busy';
      return 'unavailable';
    }
  };
}

/** Hosted web app: a normal browser download through a temporary object URL. */
export const webDownload: DownloadFn = async (filename, text, mime) => {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'saved';
};
