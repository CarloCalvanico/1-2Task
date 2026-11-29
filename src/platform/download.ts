/** Saving a generated file (JSON backup, CSV) in each mode. */
export type DownloadFn = (filename: string, text: string, mime: string) => Promise<boolean>;

export interface DownloadsLike {
  save(req: { filename: string; data: string }): Promise<{ status: string }>;
}

/**
 * claude.ai artifact: the frame can't download directly; the `downloads` capability shows the
 * viewer a confirmation. Any rejection (declined, unavailable, …) returns false and the UI offers
 * copyable text instead. Call it from the click handler.
 */
export function artifactDownload(downloads: DownloadsLike): DownloadFn {
  return async (filename, text) => {
    try {
      await downloads.save({ filename, data: text });
      return true;
    } catch {
      return false;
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
  return true;
};
