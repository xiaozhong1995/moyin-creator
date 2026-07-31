export type DataStoryChartType = 'bar' | 'line' | 'step';
export type DataStoryLayout = 'top_right' | 'bottom_left' | 'bottom_right';
export type DataStoryAnimation = 'rise_then_highlight' | 'draw_line' | 'step_reveal';

export interface DataStorySpec {
  headline: string;
  disclaimer: string;
  chartType: DataStoryChartType;
  labels: string[];
  seriesName: string;
  unit: string;
  values: number[];
  highlightIndex: number;
  layoutAnchor: DataStoryLayout;
  animationPreset: DataStoryAnimation;
}

export function defaultDataStorySpec(): DataStorySpec {
  return { headline: '数据变化', disclaimer: '数据为示意，仅用于叙事表达', chartType: 'bar', labels: ['起点', '变化', '当前'], seriesName: '指标', unit: '', values: [12, 26, 18], highlightIndex: 1, layoutAnchor: 'bottom_right', animationPreset: 'rise_then_highlight' };
}

export function normalizeDataStory(value: unknown, fallback = defaultDataStorySpec()): DataStorySpec {
  const input = value && typeof value === 'object' ? value as Partial<DataStorySpec> : {};
  const values = Array.isArray(input.values) ? input.values.map(Number).filter(Number.isFinite).slice(0, 12) : fallback.values;
  const labels = Array.isArray(input.labels) ? input.labels.map(String).slice(0, 12) : fallback.labels;
  const chartType = input.chartType === 'line' || input.chartType === 'step' ? input.chartType : 'bar';
  return {
    ...fallback,
    ...input,
    headline: String(input.headline || fallback.headline),
    disclaimer: String(input.disclaimer || fallback.disclaimer),
    chartType,
    labels: labels.length ? labels : fallback.labels,
    values: values.length ? values : fallback.values,
    seriesName: String(input.seriesName || fallback.seriesName),
    unit: String(input.unit || fallback.unit),
    highlightIndex: Math.max(0, Math.min(Number(input.highlightIndex) || 0, Math.max(values.length - 1, 0))),
    layoutAnchor: input.layoutAnchor === 'top_right' || input.layoutAnchor === 'bottom_left' ? input.layoutAnchor : 'bottom_right',
    animationPreset: input.animationPreset === 'draw_line' || input.animationPreset === 'step_reveal' ? input.animationPreset : 'rise_then_highlight',
  };
}

export function dataStoryGenerationPrompts(story: string, scene: string, skillPrompt: string) {
  return {
    system: '你是数据叙事设计师。只输出合法 JSON，不要 Markdown。数值可以是模拟数据，但必须保留免责声明。',
    user: `${skillPrompt}\n请根据以下镜头生成可编辑数据叙事 JSON。字段必须包含 headline, disclaimer, chartType(bar|line|step), labels(string[]), seriesName, unit, values(number[]), highlightIndex, layoutAnchor(top_right|bottom_left|bottom_right), animationPreset(rise_then_highlight|draw_line|step_reveal)。\n镜头：${scene}\n旁白或剧本：${story}`,
  };
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.fill();
}

export function drawDataStoryFrame(context: CanvasRenderingContext2D, width: number, height: number, spec: DataStorySpec, progress: number, background?: CanvasImageSource) {
  context.clearRect(0, 0, width, height);
  context.fillStyle = '#111827';
  context.fillRect(0, 0, width, height);
  if (background) {
    context.globalAlpha = 0.32;
    context.drawImage(background, 0, 0, width, height);
    context.globalAlpha = 1;
  }
  const cardWidth = Math.min(width * 0.72, 820);
  const cardHeight = Math.min(height * 0.62, 520);
  const margin = Math.max(28, width * 0.04);
  const x = spec.layoutAnchor === 'bottom_left' ? margin : width - cardWidth - margin;
  const y = spec.layoutAnchor === 'top_right' ? margin : height - cardHeight - margin;
  context.fillStyle = 'rgba(17, 24, 39, 0.92)';
  roundedRect(context, x, y, cardWidth, cardHeight, 18);
  context.fillStyle = '#f9fafb';
  context.font = `700 ${Math.max(24, width * 0.028)}px sans-serif`;
  context.fillText(spec.headline, x + 30, y + 52, cardWidth - 60);
  const chartX = x + 36;
  const chartY = y + 96;
  const chartWidth = cardWidth - 72;
  const chartHeight = cardHeight - 160;
  const max = Math.max(...spec.values, 1);
  const reveal = spec.animationPreset === 'step_reveal' ? Math.min(1, progress * 1.3) : progress;
  context.strokeStyle = 'rgba(255,255,255,.2)';
  context.beginPath(); context.moveTo(chartX, chartY + chartHeight); context.lineTo(chartX + chartWidth, chartY + chartHeight); context.stroke();
  if (spec.chartType === 'line' || spec.chartType === 'step') {
    context.strokeStyle = '#ef694c'; context.lineWidth = 5; context.beginPath();
    spec.values.forEach((value, index) => {
      const px = chartX + (chartWidth * index) / Math.max(spec.values.length - 1, 1);
      const py = chartY + chartHeight - (value / max) * chartHeight * Math.min(1, Math.max(0.05, reveal));
      if (index === 0) context.moveTo(px, py); else if (spec.chartType === 'step') context.lineTo(px, chartY + chartHeight - (spec.values[index - 1] / max) * chartHeight * Math.min(1, Math.max(0.05, reveal))), context.lineTo(px, py); else context.lineTo(px, py);
    }); context.stroke(); context.lineWidth = 1;
  } else {
    const gap = 14; const barWidth = (chartWidth - gap * Math.max(spec.values.length - 1, 0)) / Math.max(spec.values.length, 1);
    spec.values.forEach((value, index) => { const barHeight = (value / max) * chartHeight * Math.min(1, Math.max(0.05, reveal)); context.fillStyle = index === spec.highlightIndex && progress > .78 ? '#f59e0b' : '#ef694c'; roundedRect(context, chartX + index * (barWidth + gap), chartY + chartHeight - barHeight, barWidth, barHeight, 8); });
  }
  context.fillStyle = '#d1d5db'; context.font = `${Math.max(13, width * 0.014)}px sans-serif`;
  spec.labels.forEach((label, index) => context.fillText(label, chartX + (chartWidth * index) / Math.max(spec.labels.length - 1, 1) - 20, chartY + chartHeight + 26, 80));
  context.fillStyle = '#9ca3af'; context.font = `${Math.max(11, width * 0.012)}px sans-serif`; context.fillText(spec.disclaimer, x + 30, y + cardHeight - 24, cardWidth - 60);
}

export async function renderDataStoryToWebm(spec: DataStorySpec, durationMs: number, backgroundUrl: string | undefined, onProgress?: (progress: number) => void): Promise<Blob> {
  const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
  const context = canvas.getContext('2d'); if (!context) throw new Error('无法创建数据叙事画布');
  let background: HTMLImageElement | undefined;
  if (backgroundUrl) { try { background = new Image(); background.crossOrigin = 'anonymous'; background.src = backgroundUrl; await new Promise<void>((resolve) => { background!.onload = () => resolve(); background!.onerror = () => resolve(); }); } catch { background = undefined; } }
  const stream = canvas.captureStream(30);
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType }); const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const done = new Promise<Blob>((resolve) => { recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType })); });
  recorder.start(); const started = performance.now();
  await new Promise<void>((resolve) => { const tick = (now: number) => { const progress = Math.min(1, (now - started) / Math.max(durationMs, 1000)); drawDataStoryFrame(context, canvas.width, canvas.height, spec, progress, background); onProgress?.(progress); if (progress >= 1) resolve(); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  recorder.stop(); return done;
}
