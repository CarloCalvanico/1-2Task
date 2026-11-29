/**
 * Property test (fast-check, fixed seed 20261128): random mixes of user changes, automatic changes
 * (sync-style renames and Google drags), undo and redo never leave an empty or inverted block, or a
 * block whose task is gone.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createAppStore } from './appStore';
import { MemoryStorage } from '../../platform/storage/memory';
import { NoneAi } from '../../platform/ai/ai';
import * as A from '../../domain/actions';

const SEED = 20261128;
const START = Date.parse('2026-11-30T13:00:00.000Z');

type Op =
  | { k: 'add'; dur: number }
  | { k: 'prio'; i: number; p: 1 | 2 | 3 | 4 }
  | { k: 'dur'; i: number; dur: number }
  | { k: 'move'; i: number; at: number; len: number }
  | { k: 'syncRename'; i: number }
  | { k: 'googleDrag'; i: number; at: number }
  | { k: 'delete'; i: number }
  | { k: 'undo' }
  | { k: 'redo' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ k: fc.constant('add' as const), dur: fc.constantFrom(15, 30, 60, 150) }),
  fc.record({
    k: fc.constant('prio' as const),
    i: fc.nat(5),
    p: fc.constantFrom(1 as const, 2 as const, 3 as const, 4 as const),
  }),
  fc.record({ k: fc.constant('dur' as const), i: fc.nat(5), dur: fc.constantFrom(15, 45, 90) }),
  fc.record({
    k: fc.constant('move' as const),
    i: fc.nat(8),
    at: fc.integer({ min: 0, max: 96 }),
    len: fc.constantFrom(15, 30, 60),
  }),
  fc.record({ k: fc.constant('syncRename' as const), i: fc.nat(5) }),
  fc.record({
    k: fc.constant('googleDrag' as const),
    i: fc.nat(8),
    at: fc.integer({ min: 0, max: 96 }),
  }),
  fc.record({ k: fc.constant('delete' as const), i: fc.nat(5) }),
  fc.constant({ k: 'undo' as const }),
  fc.constant({ k: 'redo' as const }),
);

const at15 = (n: number) => new Date(START + n * 15 * 60000).toISOString();

describe('undo/redo property', () => {
  it('never produces an empty/inverted block or an orphan block', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(opArb, { minLength: 1, maxLength: 25 }),
        fc.boolean(),
        async (ops, defence) => {
          const store = createAppStore({
            storage: new MemoryStorage(),
            calendar: null,
            busy: null,
            ai: new NoneAi(),
            now: () => new Date(START),
          });
          await store.getState().init();
          if (defence)
            store
              .getState()
              .amend((ws) => A.updateSettings(ws, { scheduler: { freeBusyDefence: true } }));
          let n = 0;
          for (const op of ops) {
            const s = store.getState();
            const tasks = Object.keys(s.ws().tasks).sort();
            const blocks = Object.keys(s.ws().blocks).sort();
            const task = tasks.length ? tasks[('i' in op ? op.i : 0) % tasks.length] : undefined;
            const block = blocks.length
              ? blocks[('i' in op ? op.i : 0) % blocks.length]
              : undefined;
            switch (op.k) {
              case 'add':
                s.dispatch(
                  'add',
                  (ws, ctx) =>
                    A.addTask(
                      ws,
                      { title: `t${++n}`, due: { date: '2026-11-30' }, durationMin: op.dur },
                      ctx,
                    ).ws,
                );
                break;
              case 'prio':
                if (task)
                  s.dispatch('p', (ws, ctx) => A.updateTask(ws, task, { priority: op.p }, ctx));
                break;
              case 'dur':
                if (task)
                  s.dispatch('d', (ws, ctx) =>
                    A.updateTask(ws, task, { durationMin: op.dur }, ctx),
                  );
                break;
              case 'move':
                if (block) s.moveBlockByUser(block, at15(op.at), at15(op.at + op.len / 15));
                break;
              case 'syncRename':
                if (task)
                  s.amend((ws) => A.updateTask(ws, task, { title: `sync ${n}` }, { now: at15(0) }));
                break;
              case 'googleDrag':
                if (block) s.amend((ws) => A.moveBlock(ws, block, at15(op.at), at15(op.at + 2)));
                break;
              case 'delete':
                if (task) s.dispatch('del', (ws) => A.deleteTask(ws, task));
                break;
              case 'undo':
                s.undo();
                break;
              case 'redo':
                s.redo();
                break;
            }
            const ws = store.getState().ws();
            for (const b of Object.values(ws.blocks)) {
              expect(Date.parse(b.end)).toBeGreaterThan(Date.parse(b.start));
              if (!b.habitId) expect(ws.tasks[b.taskId]).toBeDefined();
            }
          }
        },
      ),
      { seed: SEED, numRuns: 150 },
    );
  });
});
