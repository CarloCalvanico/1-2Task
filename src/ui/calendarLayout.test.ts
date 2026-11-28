import { describe, expect, it } from 'vitest';
import type { Block, Task } from '../domain/models';
import { createTask } from '../domain/factory';
import {
  DAY_END_MIN,
  DAY_START_MIN,
  GRID_HEIGHT_PX,
  HOUR_PX,
  blockMoveBlocker,
  columnIndexAt,
  daySegment,
  describeRange,
  layoutLanes,
  minutesToPx,
  moveRange,
  nudgeRange,
  placeRange,
  pxToMinutes,
  rangeLabel,
  rangeToIso,
  resizeRange,
  shiftAnchor,
  snapMinutes,
  topPx,
  visibleDays,
  wallMinuteAt,
  wallRange,
  weekStart,
} from './calendarLayout';

const NY = 'America/New_York';

describe('pixel <-> minute mapping', () => {
  it('uses 48px per hour over 06:00-23:00', () => {
    expect(HOUR_PX).toBe(48);
    expect(DAY_START_MIN).toBe(6 * 60);
    expect(DAY_END_MIN).toBe(23 * 60);
    expect(GRID_HEIGHT_PX).toBe(17 * 48);
    expect(minutesToPx(60)).toBe(48);
    expect(minutesToPx(15)).toBe(12);
    expect(pxToMinutes(48)).toBe(60);
    expect(pxToMinutes(6)).toBe(7.5);
  });

  it('maps wall-clock minutes to an offset from the top of the grid and back', () => {
    expect(topPx(DAY_START_MIN)).toBe(0);
    expect(topPx(9 * 60)).toBe(144);
    expect(wallMinuteAt(144)).toBe(540);
    expect(wallMinuteAt(0)).toBe(360);
  });

  it('snaps to the nearest 15 minutes', () => {
    expect(snapMinutes(547)).toBe(540);
    expect(snapMinutes(553)).toBe(555);
    expect(snapMinutes(540)).toBe(540);
    expect(snapMinutes(52, 30)).toBe(60);
  });
});

describe('drag maths', () => {
  it('moves keeping the grab offset, snapping the start and clamping to the grid', () => {
    expect(moveRange(600, 10, 30)).toEqual({ start: 585, end: 615 });
    expect(moveRange(350, 0, 30)).toEqual({ start: 360, end: 390 });
    expect(moveRange(1375, 0, 60)).toEqual({ start: 1320, end: 1380 });
    // Longer than the grid: pinned to the top.
    expect(moveRange(700, 0, 20 * 60)).toEqual({ start: 360, end: 360 + 1200 });
  });

  it('resizes the end, snapping, with a 15 minute minimum and the grid end as maximum', () => {
    expect(resizeRange(540, 548)).toEqual({ start: 540, end: 555 });
    expect(resizeRange(540, 500)).toEqual({ start: 540, end: 555 });
    expect(resizeRange(540, 1400)).toEqual({ start: 540, end: 1380 });
    expect(resizeRange(540, 632)).toEqual({ start: 540, end: 630 });
    // A start near the end of the grid still keeps the minimum length.
    expect(resizeRange(1370, 1375)).toEqual({ start: 1370, end: 1385 });
  });

  it('places a dropped task in the slot under the pointer', () => {
    expect(placeRange(554, 45)).toEqual({ start: 540, end: 585 });
    expect(placeRange(1370, 60)).toEqual({ start: 1320, end: 1380 });
    expect(placeRange(300, 30)).toEqual({ start: 360, end: 390 });
  });

  it('nudges by 15 minutes or a day (week mode only) and refuses to leave the grid', () => {
    const r = { date: '2026-11-30', start: 540, end: 570 };
    expect(nudgeRange(r, 'ArrowDown', 'week')).toEqual({ ...r, start: 555, end: 585 });
    expect(nudgeRange(r, 'ArrowUp', 'day')).toEqual({ ...r, start: 525, end: 555 });
    expect(nudgeRange(r, 'ArrowRight', 'week')).toEqual({ ...r, date: '2026-12-01' });
    expect(nudgeRange(r, 'ArrowLeft', 'week')).toEqual({ ...r, date: '2026-11-29' });
    expect(nudgeRange(r, 'ArrowRight', 'day')).toBeNull();
    expect(nudgeRange(r, 'Enter', 'week')).toBeNull();
    expect(nudgeRange({ ...r, start: 360, end: 390 }, 'ArrowUp', 'week')).toBeNull();
    expect(nudgeRange({ ...r, start: 365, end: 395 }, 'ArrowUp', 'week')).toEqual({
      ...r,
      start: 360,
      end: 390,
    });
    expect(nudgeRange({ ...r, start: 1350, end: 1380 }, 'ArrowDown', 'week')).toBeNull();
  });

  it('finds the column under the pointer', () => {
    const cols = [
      { left: 0, right: 100 },
      { left: 100, right: 200 },
    ];
    expect(columnIndexAt(50, cols)).toBe(0);
    expect(columnIndexAt(100, cols)).toBe(1);
    expect(columnIndexAt(150, cols)).toBe(1);
    expect(columnIndexAt(250, cols)).toBe(-1);
    expect(columnIndexAt(-1, cols)).toBe(-1);
  });
});

describe('visible range', () => {
  it('starts weeks on Monday', () => {
    expect(weekStart('2026-11-30')).toBe('2026-11-30');
    expect(weekStart('2026-12-02')).toBe('2026-11-30');
    expect(weekStart('2026-12-06')).toBe('2026-11-30');
    expect(weekStart('2026-12-07')).toBe('2026-12-07');
  });

  it('lists the visible days and moves the anchor', () => {
    expect(visibleDays('week', '2026-12-02')).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(visibleDays('day', '2026-12-02')).toEqual(['2026-12-02']);
    expect(shiftAnchor('week', '2026-11-30', 1)).toBe('2026-12-07');
    expect(shiftAnchor('week', '2026-11-30', -1)).toBe('2026-11-23');
    expect(shiftAnchor('day', '2026-11-30', -1)).toBe('2026-11-29');
  });

  it('describes the visible range', () => {
    expect(rangeLabel(visibleDays('week', '2026-11-30'))).toBe('Nov 30 – Dec 6, 2026');
    expect(rangeLabel(visibleDays('week', '2026-12-07'))).toBe('Dec 7 – 13, 2026');
    expect(rangeLabel(visibleDays('week', '2026-12-28'))).toBe('Dec 28, 2026 – Jan 3, 2027');
    expect(rangeLabel(['2026-11-30'])).toBe('Mon, Nov 30, 2026');
  });

  it('describes a block range for announcements', () => {
    expect(describeRange({ date: '2026-11-30', start: 555, end: 585 })).toBe(
      'Mon Nov 30, 9:15 AM–9:45 AM',
    );
  });
});

describe('instants <-> wall clock in the settings zone', () => {
  it('clips an item to the visible part of a day', () => {
    // 05:00-07:00 EST on Dec 1 -> 06:00-07:00 visible.
    expect(
      daySegment('2026-12-01T10:00:00.000Z', '2026-12-01T12:00:00.000Z', '2026-12-01', NY),
    ).toEqual({ start: 360, end: 420 });
    // 22:30-23:30 -> 22:30-23:00.
    expect(
      daySegment('2026-12-02T03:30:00.000Z', '2026-12-02T04:30:00.000Z', '2026-12-01', NY),
    ).toEqual({ start: 1350, end: 1380 });
    // Before the grid starts.
    expect(
      daySegment('2026-12-01T09:00:00.000Z', '2026-12-01T10:30:00.000Z', '2026-12-01', NY),
    ).toBeNull();
    // A different day.
    expect(
      daySegment('2026-12-01T14:00:00.000Z', '2026-12-01T15:00:00.000Z', '2026-12-02', NY),
    ).toBeNull();
  });

  it('splits a multi-day item into one segment per day', () => {
    const start = '2026-12-01T20:00:00.000Z'; // Tue 15:00
    const end = '2026-12-02T15:00:00.000Z'; // Wed 10:00
    expect(daySegment(start, end, '2026-12-01', NY)).toEqual({ start: 900, end: 1380 });
    expect(daySegment(start, end, '2026-12-02', NY)).toEqual({ start: 360, end: 600 });
  });

  it('gives the full wall range of a block, even past midnight', () => {
    expect(wallRange('2026-11-30T14:00:00.000Z', '2026-11-30T14:30:00.000Z', NY)).toEqual({
      date: '2026-11-30',
      start: 540,
      end: 570,
    });
    expect(wallRange('2026-12-01T04:30:00.000Z', '2026-12-01T05:30:00.000Z', NY)).toEqual({
      date: '2026-11-30',
      start: 1410,
      end: 1470,
    });
  });

  it('converts a wall range back to UTC instants', () => {
    expect(rangeToIso({ date: '2026-11-30', start: 555, end: 585 }, NY)).toEqual({
      start: '2026-11-30T14:15:00.000Z',
      end: '2026-11-30T14:45:00.000Z',
    });
  });

  describe('DST: 2026-11-01 in New York has 25 hours', () => {
    it('positions by wall-clock minutes, not minutes elapsed since midnight', () => {
      // 09:00 EST = 14:00Z. Local midnight was 04:00Z (EDT), so 10 hours have elapsed.
      const seg = daySegment(
        '2026-11-01T14:00:00.000Z',
        '2026-11-01T14:30:00.000Z',
        '2026-11-01',
        NY,
      );
      expect(seg).toEqual({ start: 540, end: 570 });
      expect(topPx(seg!.start)).toBe(144);
      expect(wallRange('2026-11-01T14:00:00.000Z', '2026-11-01T15:00:00.000Z', NY)).toEqual({
        date: '2026-11-01',
        start: 540,
        end: 600,
      });
    });

    it('maps a slot on the DST day to the right instant', () => {
      const top = rangeToIso(
        { date: '2026-11-01', start: DAY_START_MIN, end: DAY_START_MIN + 15 },
        NY,
      );
      expect(top.start).toBe('2026-11-01T11:00:00.000Z'); // 06:00 EST
      // Seven real hours after local midnight, though the wall clock says six.
      expect(Date.parse(top.start) - Date.parse('2026-11-01T04:00:00.000Z')).toBe(7 * 3600_000);
      expect(rangeToIso({ date: '2026-10-31', start: 540, end: 570 }, NY).start).toBe(
        '2026-10-31T13:00:00.000Z',
      );
    });

    it('keeps the wall-clock time when a block moves across the change', () => {
      const sat = wallRange('2026-10-31T13:00:00.000Z', '2026-10-31T13:30:00.000Z', NY);
      expect(sat).toEqual({ date: '2026-10-31', start: 540, end: 570 });
      const sun = nudgeRange(sat, 'ArrowRight', 'week')!;
      expect(rangeToIso(sun, NY)).toEqual({
        start: '2026-11-01T14:00:00.000Z',
        end: '2026-11-01T14:30:00.000Z',
      });
    });

    it('splits an item that spans the repeated hour', () => {
      const start = '2026-11-01T02:00:00.000Z'; // Sat Oct 31 22:00 EDT
      const end = '2026-11-01T13:00:00.000Z'; // Sun Nov 1 08:00 EST
      expect(daySegment(start, end, '2026-10-31', NY)).toEqual({ start: 1320, end: 1380 });
      expect(daySegment(start, end, '2026-11-01', NY)).toEqual({ start: 360, end: 480 });
    });
  });
});

describe('layoutLanes', () => {
  const lanes = (items: { id: string; start: number; end: number }[]) =>
    Object.fromEntries([...layoutLanes(items)].map(([id, l]) => [id, `${l.lane}/${l.lanes}`]));

  it('gives separate items the full width', () => {
    expect(
      lanes([
        { id: 'a', start: 540, end: 570 },
        { id: 'b', start: 600, end: 630 },
      ]),
    ).toEqual({ a: '0/1', b: '0/1' });
  });

  it('treats touching items as not overlapping', () => {
    expect(
      lanes([
        { id: 'a', start: 540, end: 570 },
        { id: 'b', start: 570, end: 600 },
      ]),
    ).toEqual({ a: '0/1', b: '0/1' });
  });

  it('splits overlapping items and reuses freed lanes within a cluster', () => {
    expect(
      lanes([
        { id: 'c', start: 60, end: 120 },
        { id: 'a', start: 0, end: 60 },
        { id: 'b', start: 30, end: 90 },
      ]),
    ).toEqual({ a: '0/2', b: '1/2', c: '0/2' });
    expect(
      lanes([
        { id: 'short1', start: 0, end: 30 },
        { id: 'long', start: 0, end: 120 },
        { id: 'short2', start: 30, end: 60 },
        { id: 'x', start: 10, end: 20 },
      ]),
    ).toEqual({ long: '0/3', short1: '1/3', x: '2/3', short2: '1/3' });
  });

  it('starts a new cluster once everything before has ended', () => {
    expect(
      lanes([
        { id: 'a', start: 0, end: 60 },
        { id: 'b', start: 30, end: 60 },
        { id: 'c', start: 60, end: 90 },
      ]),
    ).toEqual({ a: '0/2', b: '1/2', c: '0/1' });
  });

  it('copes with zero-length items and an empty list', () => {
    expect(layoutLanes([]).size).toBe(0);
    expect(
      lanes([
        { id: 'a', start: 60, end: 60 },
        { id: 'b', start: 60, end: 90 },
      ]),
    ).toEqual({ a: '1/2', b: '0/2' });
  });
});

describe('blockMoveBlocker', () => {
  const task: Task = createTask(
    { title: 'T', projectId: 'inbox' },
    '2026-11-30T13:00:00.000Z',
    () => 't1',
  );
  const block: Block = {
    id: 'b1',
    taskId: task.id,
    start: '2026-11-30T14:00:00.000Z',
    end: '2026-11-30T14:30:00.000Z',
    pinned: false,
    locked: false,
    source: 'auto',
  };

  it('allows ordinary, pinned and locked task blocks', () => {
    expect(blockMoveBlocker(block, task)).toBeNull();
    expect(blockMoveBlocker({ ...block, pinned: true, locked: true }, task)).toBeNull();
  });

  it('refuses habit, external, orphan and completed-task blocks', () => {
    expect(blockMoveBlocker({ ...block, taskId: 'habit:h', habitId: 'h' }, undefined)).toMatch(
      /habit/i,
    );
    expect(blockMoveBlocker({ ...block, source: 'external' }, task)).toMatch(/calendar/i);
    expect(blockMoveBlocker(block, undefined)).toMatch(/task/i);
    expect(blockMoveBlocker(block, { ...task, completed: true })).toMatch(/completed/i);
  });
});
