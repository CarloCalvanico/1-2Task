import { describe, expect, it } from 'vitest';
import { replanWorkspace } from './replan';
import * as A from '../domain/actions';
import { defaultWorkspace } from '../domain/factory';

const NOW = new Date('2026-11-30T13:00:00.000Z'); // Monday 08:00 New York

describe('replanWorkspace', () => {
  it('applies the plan to the workspace and is a no-op when nothing changes', () => {
    const { ws } = A.addTask(
      defaultWorkspace(NOW.toISOString()),
      { title: 'a', due: { date: '2026-11-30' } },
      { now: NOW.toISOString(), idGen: () => 't1' },
    );
    const r = replanWorkspace(ws, [], NOW);
    expect(Object.values(r.ws.blocks)).toHaveLength(1);
    expect(r.result.diff.create).toHaveLength(1);
    const again = replanWorkspace(r.ws, [], NOW);
    expect(again.ws).toBe(r.ws);
  });

  it('stages instead of applying when preview-first is on, unless forced', () => {
    let { ws } = A.addTask(
      defaultWorkspace(NOW.toISOString()),
      { title: 'a', due: { date: '2026-11-30' } },
      { now: NOW.toISOString(), idGen: () => 't1' },
    );
    ws = A.updateSettings(ws, { scheduler: { previewFirst: true } });
    const staged = replanWorkspace(ws, [], NOW);
    expect(staged.ws.blocks).toEqual({});
    expect(staged.result.diff.create).toHaveLength(1);
    expect(
      Object.values(replanWorkspace(ws, [], NOW, { forceApply: true }).ws.blocks),
    ).toHaveLength(1);
  });
});
