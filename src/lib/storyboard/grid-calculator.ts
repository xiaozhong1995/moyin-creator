// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * Grid Calculator for Storyboard
 * 
 * Calculates optimal grid layout (cols x rows) and cell dimensions
 * based on scene count, aspect ratio, and resolution.
 */

// Resolution presets
export const RESOLUTION_PRESETS = {
  '2K': {
    '16:9': { width: 1920, height: 1080 },
    '9:16': { width: 1080, height: 1920 },
  },
  '4K': {
    '16:9': { width: 3840, height: 2160 },
    '9:16': { width: 2160, height: 3840 },
  },
} as const;

// Scene count limits per resolution
export const SCENE_LIMITS = {
  '2K': 12,
  '4K': 48,
} as const;

export type AspectRatio = '16:9' | '9:16';
export type Resolution = '2K' | '4K';

export interface GridConfig {
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  totalCells: number;
  emptyCells: number;
}

export interface GridCalculatorInput {
  sceneCount: number;
  aspectRatio: AspectRatio;
  resolution: Resolution;
}

/**
 * 计算方形网格的边长（格数 = side × side，可能多于场景数）。
 *
 * 为什么**只能**用方阵：整图宽高比只有当 cols === rows 时才等于每格宽高比。
 * 非方阵（如 3×2、5×2）下，API 被强制产出 16:9 整图，每格实际比例是
 * (16/cols):(9/rows)，与提示词里声明的「每格 16:9」互相矛盾；
 * 切割阶段再把多出来的那一维居中裁掉 —— 2 场景丢 50%、10 场景丢 60%，且无任何告警。
 * 多出来的格子按提示词约定画成占位灰块，切割时只取前 sceneCount 格。
 */
function squareSideFor(sceneCount: number): number {
  return Math.max(1, Math.ceil(Math.sqrt(sceneCount)));
}

/**
 * Calculate optimal grid configuration
 */
export function calculateGrid(input: GridCalculatorInput): GridConfig {
  const { sceneCount, aspectRatio, resolution } = input;

  // Get canvas dimensions from resolution preset
  const preset = RESOLUTION_PRESETS[resolution][aspectRatio];
  const { width: canvasWidth, height: canvasHeight } = preset;

  if (sceneCount <= 0) {
    return {
      cols: 1,
      rows: 1,
      cellWidth: canvasWidth,
      cellHeight: canvasHeight,
      canvasWidth,
      canvasHeight,
      totalCells: 1,
      emptyCells: 1,
    };
  }

  // 方阵：整图比例 == 每格比例，因此格子尺寸直接按画布等分即可，
  // 不再需要「按目标比例反推 cellHeight」那套（那正是比例漂移的来源）。
  const side = squareSideFor(sceneCount);
  const cellWidth = Math.floor(canvasWidth / side);
  const cellHeight = Math.floor(canvasHeight / side);

  console.log(`[GridCalculator] Square grid for ${sceneCount} scenes: ${side}x${side} (${aspectRatio})`);

  return {
    cols: side,
    rows: side,
    cellWidth,
    cellHeight,
    canvasWidth,
    canvasHeight,
    totalCells: side * side,
    emptyCells: side * side - sceneCount,
  };
}

/**
 * Validate scene count against resolution limit
 */
export function validateSceneCount(sceneCount: number, resolution: Resolution): {
  isValid: boolean;
  limit: number;
  message: string;
} {
  const limit = SCENE_LIMITS[resolution];
  const isValid = sceneCount <= limit;
  
  return {
    isValid,
    limit,
    message: isValid 
      ? '' 
      : `场景数量超出 ${resolution} 分辨率上限（最多 ${limit} 个）。请切换到更高分辨率或减少场景数量。`,
  };
}

/**
 * Get recommended resolution based on scene count
 */
export function getRecommendedResolution(sceneCount: number): Resolution {
  if (sceneCount <= SCENE_LIMITS['2K']) {
    return '2K';
  }
  return '4K';
}
