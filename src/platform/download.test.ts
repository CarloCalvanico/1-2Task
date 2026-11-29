import { describe, expect, it, vi } from 'vitest';
import { artifactDownload } from './download';

describe('artifactDownload (claude.ai downloads capability)', () => {
  it('offers the file through downloads.save and reports whether the viewer accepted', async () => {
    const save = vi.fn().mockResolvedValue({ status: 'saved' });
    const dl = artifactDownload({ save });
    await expect(dl('backup.json', '{"a":1}', 'application/json')).resolves.toBe(true);
    expect(save).toHaveBeenCalledWith({ filename: 'backup.json', data: '{"a":1}' });
  });

  it('returns false when the viewer declines or saving is unavailable (UI falls back to copy)', async () => {
    const dl = artifactDownload({ save: vi.fn().mockRejectedValue({ code: 'declined' }) });
    await expect(dl('backup.json', '{}', 'application/json')).resolves.toBe(false);
  });
});
