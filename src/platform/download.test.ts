import { describe, expect, it, vi } from 'vitest';
import { artifactDownload } from './download';

describe('artifactDownload (claude.ai downloads capability)', () => {
  it('offers the file through downloads.save and reports "saved" when the viewer accepts', async () => {
    const save = vi.fn().mockResolvedValue({ status: 'saved' });
    const dl = artifactDownload({ save });
    await expect(dl('backup.json', '{"a":1}', 'application/json')).resolves.toBe('saved');
    expect(save).toHaveBeenCalledWith({ filename: 'backup.json', data: '{"a":1}' });
  });

  it('maps rejections to declined / busy / unavailable', async () => {
    const reject = (code: string) =>
      artifactDownload({ save: vi.fn().mockRejectedValue({ code }) })('b.json', '{}', 'x');
    await expect(reject('declined')).resolves.toBe('declined');
    await expect(reject('rate_limited')).resolves.toBe('busy');
    await expect(reject('unavailable')).resolves.toBe('unavailable');
    await expect(reject('host_unavailable')).resolves.toBe('unavailable');
    await expect(reject('something_new')).resolves.toBe('unavailable');
  });
});
