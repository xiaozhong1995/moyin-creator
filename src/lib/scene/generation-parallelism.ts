// Copyright (c) 2025 hotflow2024
// Licensed under AGPL-3.0-or-later. See LICENSE for details.
// Commercial licensing available. See COMMERCIAL_LICENSE.md.
/**
 * 生图并发体检 —— 纯函数，便于单测。
 *
 * 用来回答一个反复纠结的问题：「我明明开了并发，为什么 6 张图还是 1100 秒？」
 *
 * 这里只报**能直接观测到的事实**，不硬下结论：
 *   - peakInFlight：客户端同一时刻真正发出了几条请求（直接观测我们自己）
 *   - avgMs / wallMs：单张平均耗时（含排队等待）与整批墙钟
 *   - parallelism = sumMs / wallMs：平均在飞请求数
 *
 * 为什么不直接说「parallelism ≈1 就是端点串行」——那是错的：
 * 请求之间有 800ms 的限流间隔、而请求本身又很快时，平均在飞数本来就会很低，
 * 跟端点串行毫无关系。（这个错误结论在本模块第一版里就出现过，被测试抓了出来。）
 * 要区分「端点排队」和「模型本身慢」，唯一干净的办法是**同批同参数跑两遍**：
 * 并发 1 作基线（此时单张耗时 = 纯服务时间）对比并发 N，差值就是排队时间。
 */

export interface RequestTiming {
  viewpointId: string;
  name: string;
  /** 请求发出的时刻（Date.now()） */
  startedAt: number;
  /** 请求拿到结果的时刻 */
  endedAt: number;
  /** 这张图带了几张参考图（用于与不带参考图的锚图做对照） */
  refCount?: number;
  /** 这次请求是否成功。**失败也必须记**：失败往往才是耗时大头 */
  ok?: boolean;
  /** 失败原因（中转站返回的原文） */
  error?: string;
  /** 失败时的 HTTP 状态码 */
  status?: number;
}

export interface ParallelismReport {
  count: number;
  /** 各请求耗时之和 */
  sumMs: number;
  /** 整批墙钟时间 */
  wallMs: number;
  /** 单张平均耗时（含排队等待） */
  avgMs: number;
  /** 平均在飞请求数 = sumMs / wallMs（≈ 配置并发说明跑满了；偏低说明批次很"锯齿"） */
  parallelism: number;
  /** 客户端确实同时在飞的峰值请求数（客观事实） */
  peakInFlight: number;
  /** 本次配置的并发数 */
  concurrentCount: number;
  /** 一句话结论，可直接展示/写日志 */
  verdict: string;
}

export function analyzeParallelism(
  timings: RequestTiming[],
  wallStartedAt: number,
  wallEndedAt: number,
  /** 本次配置的并发数 */
  concurrentCount = 2,
): ParallelismReport {
  const wallMs = Math.max(0, wallEndedAt - wallStartedAt);
  const durations = timings.map((t) => Math.max(0, t.endedAt - t.startedAt));
  const sumMs = durations.reduce((a, b) => a + b, 0);
  const failedCount = timings.filter((t) => t.ok === false).length;
  const avgMs = durations.length > 0 ? sumMs / durations.length : 0;
  const parallelism = wallMs > 0 ? sumMs / wallMs : 0;

  // 扫描线求客户端同时在飞的峰值
  const events: Array<{ at: number; delta: number }> = [];
  for (const t of timings) {
    events.push({ at: t.startedAt, delta: 1 });
    events.push({ at: t.endedAt, delta: -1 });
  }
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);
  let inFlight = 0;
  let peakInFlight = 0;
  for (const e of events) {
    inFlight += e.delta;
    if (inFlight > peakInFlight) peakInFlight = inFlight;
  }

  const seconds = (ms: number) => Math.round(ms / 1000);
  let verdict: string;
  if (timings.length <= 1) {
    verdict = `仅 1 张，单张耗时 ${seconds(avgMs)} 秒`;
  } else if (peakInFlight <= 1) {
    verdict = `客户端同一时刻只有 1 条请求在飞（配置并发 ${concurrentCount}）：`
      + `${timings.length} 张共 ${seconds(wallMs)} 秒 —— 并发没有真正生效。`;
  } else {
    verdict = `客户端峰值 ${peakInFlight} 条在飞（配置 ${concurrentCount}）：`
      + `单张平均 ${seconds(avgMs)} 秒（含排队），${timings.length} 次请求共 ${seconds(wallMs)} 秒`
      + (failedCount > 0 ? `，其中 ${failedCount} 次失败` : '')
      + `，平均在飞 ${parallelism.toFixed(2)} 条。`
      + '要区分「端点排队」和「模型本身慢」，把并发改成 1 再跑一批对比单张耗时即可（差别大就是排队）。';
  }

  return {
    count: timings.length,
    sumMs,
    wallMs,
    avgMs,
    parallelism,
    peakInFlight,
    concurrentCount,
    verdict,
  };
}

/**
 * 锚图 vs 视角图的单张成本对比。
 *
 * 这是一次**免费**的对照实验：同一模型、同一端点、同一分辨率，
 * 锚图请求不带参考图，视角请求带 2 张（锚图 + 构图格）。
 * 如果视角单张明显更慢，那慢的就不是「模型本身」，而是参考图这条路 ——
 * 那么「减少/压缩参考图」会比「调大并发」有效得多。
 * 实测锚图约 45 秒、视角约 186 秒时，这个差异必须被指出来。
 */
export function compareAnchorCost(input: {
  anchorMs?: number;
  avgViewpointMs: number;
  viewpointRefCount?: number;
}): string | null {
  const { anchorMs, avgViewpointMs, viewpointRefCount = 2 } = input;
  if (!anchorMs || !avgViewpointMs) return null;
  const ratio = avgViewpointMs / anchorMs;
  const s = (ms: number) => Math.round(ms / 1000);
  if (ratio < 1.5) {
    return `锚图（0 张参考图）${s(anchorMs)} 秒 ≈ 视角（${viewpointRefCount} 张参考图）${s(avgViewpointMs)} 秒，`
      + '说明参考图没有额外代价，慢的是模型本身的出图速度。';
  }
  return `锚图（0 张参考图）${s(anchorMs)} 秒，视角（${viewpointRefCount} 张参考图）平均 ${s(avgViewpointMs)} 秒，`
    + `带参考图慢了 ${ratio.toFixed(1)} 倍 —— 减少/压缩参考图可能比调并发更有效。`;
}
