import { describe, expect, it } from 'vitest';
import { calculateGrid, RESOLUTION_PRESETS } from '@/lib/storyboard/grid-calculator';

describe('storyboard grid geometry', () => {
  it('always uses a square grid so the sheet ratio equals the panel ratio', () => {
    for (let sceneCount = 1; sceneCount <= 48; sceneCount++) {
      for (const aspectRatio of ['16:9', '9:16'] as const) {
        for (const resolution of ['2K', '4K'] as const) {
          const grid = calculateGrid({ sceneCount, aspectRatio, resolution });
          expect(grid.cols, `sceneCount=${sceneCount} ${aspectRatio} ${resolution}`).toBe(grid.rows);
          expect(grid.totalCells).toBeGreaterThanOrEqual(sceneCount);
        }
      }
    }
  });

  it('keeps each panel at the canvas aspect ratio (no crop on split)', () => {
    const grid = calculateGrid({ sceneCount: 6, aspectRatio: '16:9', resolution: '2K' });
    const canvas = RESOLUTION_PRESETS['2K']['16:9'];
    // 3x3 on a 16:9 canvas → each cell is exactly 16:9
    expect(grid.cols).toBe(3);
    expect(grid.cellWidth / grid.cellHeight).toBeCloseTo(canvas.width / canvas.height, 2);
    // 曾经的 3x2 布局会让每格变成 (16/3):(9/2)，切割时被裁掉 1/3
    expect(grid.cellHeight * grid.rows).toBeLessThanOrEqual(canvas.height);
  });

  it('never returns a panel aspect that would be cropped more than 3%', () => {
    for (let sceneCount = 2; sceneCount <= 24; sceneCount++) {
      const grid = calculateGrid({ sceneCount, aspectRatio: '16:9', resolution: '2K' });
      const canvas = RESOLUTION_PRESETS['2K']['16:9'];
      const cellRatio = grid.cellWidth / grid.cellHeight;
      const target = canvas.width / canvas.height;
      expect(Math.abs(cellRatio - target) / target).toBeLessThan(0.03);
    }
  });

  it('reports empty placeholder cells so callers can slice them off', () => {
    // 6 场景 → 3x3 = 9 格，多出的 3 格是占位灰块
    expect(calculateGrid({ sceneCount: 6, aspectRatio: '16:9', resolution: '2K' }).emptyCells).toBe(3);
    expect(calculateGrid({ sceneCount: 9, aspectRatio: '16:9', resolution: '2K' }).emptyCells).toBe(0);
    expect(calculateGrid({ sceneCount: 1, aspectRatio: '16:9', resolution: '2K' })).toMatchObject({
      cols: 1,
      rows: 1,
      emptyCells: 0,
    });
  });

  it('scales cell pixels with resolution', () => {
    const k2 = calculateGrid({ sceneCount: 4, aspectRatio: '16:9', resolution: '2K' });
    const k4 = calculateGrid({ sceneCount: 4, aspectRatio: '16:9', resolution: '4K' });
    expect(k4.cellWidth).toBe(k2.cellWidth * 2);
    expect(k4.cellHeight).toBe(k2.cellHeight * 2);
  });
});
