import { describe, expect, it } from 'vitest';
import { mapViewpointsToScene } from '@/lib/script/approved-shot-viewpoints';

describe('approved shot viewpoints', () => {
  it('maps 1-based analyzed shot indexes to approved Shot ids', () => {
    const viewpoints = mapViewpointsToScene([
      { id: 'door', name: '门口', nameEn: 'Door', description: '', descriptionEn: '', keyProps: ['门把手'], keyPropsEn: [], shotIndexes: [1, 3] },
    ], [{ id: 'shot_1' }, { id: 'shot_2' }, { id: 'shot_3' }]);

    expect(viewpoints).toEqual([{ id: 'door', name: '门口', nameEn: 'Door', shotIds: ['shot_1', 'shot_3'], keyProps: ['门把手'], gridIndex: 0 }]);
  });
});
