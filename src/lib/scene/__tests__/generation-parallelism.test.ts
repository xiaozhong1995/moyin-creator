import { describe, expect, it } from 'vitest';
import {
  analyzeParallelism,
  compareAnchorCost,
  type RequestTiming,
} from '@/lib/scene/generation-parallelism';
import { isContentPolicyRefusal } from '@/lib/scene/viewpoint-image-generator';

/**
 * 回归护栏：用户问的「6 张图为什么要 1100 多秒，能不能多线程」。
 *
 * 现场数据（2026-09 灵堂场景，真实一次跑完）：6 张逐视角图共 1116 秒。
 * 这恰好等于「单张 ≈186 秒 × 6」——也就是**没有任何重叠**：
 * 客户端虽然开了 2 路并发，但端点是排队串行处理的。
 * 结论：加大并发不会更快（只会让排队更长、更容易撞超时），
 * 提速只能靠换更快的模型。
 *
 * 这个体检必须只统计视角请求：锚图是设计上就要串行先跑的，
 * 把它算进来会让并行度虚低，从而误判成「端点串行」。
 */
describe('generation parallelism diagnosis', () => {
  const SECOND = 1000;

  /** 串行端点：6 张首尾相接，各 186 秒 */
  const serialTimings: RequestTiming[] = Array.from({ length: 6 }, (_, i) => ({
    viewpointId: `vp${i}`,
    name: `视角${i}`,
    startedAt: i * 186 * SECOND,
    endedAt: (i + 1) * 186 * SECOND,
  }));

  it('flags the real anomaly: client only ever had 1 request in flight', () => {
    const report = analyzeParallelism(serialTimings, 0, 1116 * SECOND, 2);
    expect(report.count).toBe(6);
    expect(Math.round(report.wallMs / SECOND)).toBe(1116);
    expect(Math.round(report.avgMs / SECOND)).toBe(186);
    expect(report.peakInFlight).toBe(1);
    expect(report.verdict).toContain('只有 1 条请求在飞');
    expect(report.verdict).toContain('并发没有真正生效');
  });

  it('reports facts, not a guess, when requests did overlap', () => {
    // 6 张首尾相接在客户端侧是重叠不了的（这就是那个异常），
    // 而一旦有重叠，就**不能**凭 parallelism 断言「端点串行」——
    // 本模块第一版正是这么误报的，被下面这条测试抓了出来。
    const overlapping: RequestTiming[] = [
      { viewpointId: 'a', name: 'A', startedAt: 0, endedAt: 186 * SECOND },
      { viewpointId: 'b', name: 'B', startedAt: 0, endedAt: 372 * SECOND },
      { viewpointId: 'c', name: 'C', startedAt: 186 * SECOND, endedAt: 558 * SECOND },
    ];
    const report = analyzeParallelism(overlapping, 0, 558 * SECOND, 4);
    expect(report.peakInFlight).toBe(2);
    expect(report.verdict).not.toContain('端点实际是串行');
    expect(report.verdict).toContain('客户端峰值 2 条在飞');
    // 结论必须给出「怎么验证」而不是直接下判断
    expect(report.verdict).toContain('把并发改成 1');
  });

  it('records the configured concurrency alongside the observed peak', () => {
    const overlapping: RequestTiming[] = [
      { viewpointId: 'a', name: 'A', startedAt: 0, endedAt: 372 * SECOND },
      { viewpointId: 'b', name: 'B', startedAt: 0, endedAt: 372 * SECOND },
      { viewpointId: 'c', name: 'C', startedAt: 372 * SECOND, endedAt: 744 * SECOND },
      { viewpointId: 'd', name: 'D', startedAt: 372 * SECOND, endedAt: 744 * SECOND },
    ];
    const report = analyzeParallelism(overlapping, 0, 744 * SECOND, 4);
    expect(report.peakInFlight).toBe(2);
    expect(report.concurrentCount).toBe(4);
    // 峰值 2 < 配置 4：确实重叠了，但没跑满；如实报告差额，让用户自己判断
    expect(report.verdict).toContain('客户端峰值 2 条在飞（配置 4）');
    expect(report.parallelism).toBeCloseTo(2, 2);
  });

  it('reports true parallelism when the endpoint really runs them together', () => {
    const parallel: RequestTiming[] = Array.from({ length: 4 }, (_, i) => ({
      viewpointId: `vp${i}`,
      name: `视角${i}`,
      startedAt: 0,
      endedAt: 200 * SECOND,
    }));
    const report = analyzeParallelism(parallel, 0, 200 * SECOND, 4);
    expect(report.parallelism).toBeCloseTo(4, 2);
    expect(report.peakInFlight).toBe(4);
    expect(report.verdict).toContain('客户端峰值 4 条在飞（配置 4）');
    expect(Math.round(report.avgMs / SECOND)).toBe(200);
  });

  it('handles the single-image case without dividing by a phantom batch', () => {
    const report = analyzeParallelism(
      [{ viewpointId: 'a', name: 'A', startedAt: 0, endedAt: 150 * SECOND }],
      0,
      150 * SECOND,
    );
    expect(report.count).toBe(1);
    expect(report.verdict).toContain('仅 1 张');
    expect(report.verdict).not.toContain('并发没有真正生效');
  });

  it('never divides by zero on an empty batch', () => {
    const report = analyzeParallelism([], 0, 0);
    expect(report.parallelism).toBe(0);
    expect(report.avgMs).toBe(0);
  });
});

/**
 * 锚图 vs 视角单张的成本对比 —— 一次免费对照实验。
 * 同模型、同端点、同分辨率，差别只在「带不带参考图」。
 */
describe('anchor vs viewpoint cost comparison', () => {
  it('points at the reference images when they dominate the cost', () => {
    const line = compareAnchorCost({ anchorMs: 45_000, avgViewpointMs: 186_000 });
    expect(line).toContain('45 秒');
    expect(line).toContain('186 秒');
    expect(line).toContain('4.1 倍');
    expect(line).toContain('参考图');
  });

  it('rules the reference images out when both kinds cost the same', () => {
    const line = compareAnchorCost({ anchorMs: 180_000, avgViewpointMs: 186_000 });
    expect(line).toContain('参考图没有额外代价');
    expect(line).not.toContain('倍');
  });

  it('stays silent when the anchor was reused (no comparable measurement)', () => {
    expect(compareAnchorCost({ anchorMs: undefined, avgViewpointMs: 186_000 })).toBeNull();
    expect(compareAnchorCost({ anchorMs: 0, avgViewpointMs: 186_000 })).toBeNull();
  });
});

/**
 * 上游「内容政策」拒绝是确定性的 —— 重试只是白等。
 * 实测（2026-09-25，灵堂场景）：一个视角被拒要等 68/122/244/351 秒，
 * 四个全拒的视角串行重试一遍就是 20 分钟起步，而且注定还是被拒。
 */
describe('content policy refusal detection', () => {
  it('recognises the real refusal messages seen in production', () => {
    expect(isContentPolicyRefusal(400, '无法完成请求。')).toBe(false); // 笼统的上游错误，仍值得重试一次
    expect(isContentPolicyRefusal(400,
      'image generation produced no asset (conversation=6ab64975-…): 非常抱歉，该提示可能违反了我们的内容政策。如果你认为此判断有误，请重试或修改提示语。'
    )).toBe(true);
    expect(isContentPolicyRefusal(400, 'This prompt may violate our content policy.')).toBe(true);
    expect(isContentPolicyRefusal(403, 'request was blocked by safety filters')).toBe(true);
  });

  it('never treats transport/timeout failures as policy refusals', () => {
    expect(isContentPolicyRefusal(500, '上游服务暂时不可用')).toBe(false);
    expect(isContentPolicyRefusal(429, 'too many requests')).toBe(false);
    expect(isContentPolicyRefusal(undefined, 'API 请求超时（已等待 600 秒）')).toBe(false);
    expect(isContentPolicyRefusal(undefined, undefined)).toBe(false);
  });

  it('ignores policy-sounding words on non-refusal statuses', () => {
    expect(isContentPolicyRefusal(500, 'content policy backend error')).toBe(false);
  });
});
