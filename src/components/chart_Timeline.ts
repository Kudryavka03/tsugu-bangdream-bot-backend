import { BasicPlatform, Chart, ChartOptions, registerables } from 'chart.js';
import { Chart as ChartJSNode } from 'chart.js/auto';
import { Canvas, FontLibrary, loadImage } from 'skia-canvas';
import 'chartjs-adapter-moment';
import { assetsRootPath } from '@/config';
import { assetErrorImageBuffer } from '@/image/utils';
import { detachCanvasForChartDestroy, disposeChartButKeepingCanvas } from './utils';
import { Server } from '@/types/Server';
import { getDateByServerTimezone, getServerUtcOffset } from './list/time';
import { GUIDE_THEME } from '@/image/theme';

// 2. 注册 Chart.js 所有组件
Chart.register(...registerables);

// 3. 强制使用 `basic` platform，避免 DOM 相关错误
// ChartJSNode.defaults.platform = 'basic';

// 4. 配置字体（如果有的话）
FontLibrary.use("old", [`${assetsRootPath}/Fonts/old.ttf`]);

// 5. 定义参数接口
export interface RightYAxisOptions {
  max: number;
  stepSize: number;
  displayMax?: number;
  tickValues?: number[];
  capLabel?: string;
  color?: string;
  borderColor?: string;
  unitLabel?: string;
  formatTick?: (value: number) => string;
}

export interface TimelineYAxisRange {
  min: number;
  max: number;
}

interface drawTimeLineChartOptions {
  start: number | Date;
  end: number | Date;
  setStartToZero?: boolean;
  data: {
    datasets: any[];
  };
  server: Server;
  leftYAxis?: TimelineYAxisRange;
  rightYAxis?: RightYAxisOptions;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Build daily tick positions aligned to midnight in the target server's timezone. */
export function buildTimelineDayTicks(
  minTs: number,
  maxTs: number,
  server: Server,
  maxTicks = 14,
): { value: number }[] {
  if (!Number.isFinite(minTs) || !Number.isFinite(maxTs) || maxTs <= minTs) {
    return [];
  }
  const offsetMs = getServerUtcOffset(server) * 60 * 60 * 1000;
  const firstDay = Math.ceil((minTs + offsetMs) / DAY_MS);
  const lastDay = Math.floor((maxTs + offsetMs) / DAY_MS);
  const totalDays = lastDay - firstDay + 1;
  if (totalDays <= 0) {
    return [];
  }
  const stepDays = totalDays <= maxTicks ? 1 : Math.ceil(totalDays / Math.min(10, maxTicks));
  const ticks: { value: number }[] = [];
  for (let day = firstDay; day <= lastDay; day += stepDays) {
    ticks.push({ value: day * DAY_MS - offsetMs });
  }
  return ticks;
}

/** Build daily tick positions at exact 24-hour elapsed intervals from 0. */
export function buildElapsedDayTicks(
  minTs: number,
  maxTs: number,
  maxTicks = 14,
): { value: number }[] {
  if (!Number.isFinite(minTs) || !Number.isFinite(maxTs) || maxTs <= minTs) {
    return [];
  }
  const firstDay = Math.max(0, Math.ceil(minTs / DAY_MS));
  const lastDay = Math.floor(maxTs / DAY_MS);
  const totalDays = lastDay - firstDay + 1;
  if (totalDays <= 0) {
    return [];
  }
  const stepDays = totalDays <= maxTicks ? 1 : Math.ceil(totalDays / Math.min(10, maxTicks));
  const ticks: { value: number }[] = [];
  for (let day = firstDay; day <= lastDay; day += stepDays) {
    ticks.push({ value: day * DAY_MS });
  }
  return ticks;
}

export const MAX_CHART_POINTS_PER_DATASET = 1000

export function buildLttbSeriesFromTimeline(
  points: readonly { time: number; value: number }[],
  startAt: number,
  setStartToZero = false,
  threshold = MAX_CHART_POINTS_PER_DATASET,
): { x: number; y: number }[] {
  if (!points || points.length === 0) return []
  const n = points.length
  const totalLen = n + 1
  const x0 = setStartToZero ? 0 : startAt
  const timeSub = setStartToZero ? startAt : 0

  if (threshold >= totalLen || threshold < 3) {
    const out = new Array<{ x: number; y: number }>(totalLen)
    out[0] = { x: x0, y: 0 }
    for (let i = 0; i < n; i++) {
      out[i + 1] = { x: points[i].time - timeSub, y: points[i].value }
    }
    return out
  }

  const sampled = new Array<{ x: number; y: number }>(threshold)
  sampled[0] = { x: x0, y: 0 }
  const bucketSize = (totalLen - 2) / (threshold - 2)
  let anchorIndex = 0

  for (let i = 0; i < threshold - 2; i++) {
    const avgRangeStart = Math.floor((i + 1) * bucketSize) + 1
    const avgRangeEnd = Math.min(Math.floor((i + 2) * bucketSize) + 1, totalLen)
    let avgX = 0
    let avgY = 0
    const avgCount = Math.max(1, avgRangeEnd - avgRangeStart)
    for (let j = avgRangeStart; j < avgRangeEnd; j++) {
      const p = points[j - 1]
      avgX += p.time - timeSub
      avgY += p.value
    }
    avgX /= avgCount
    avgY /= avgCount

    const rangeStart = Math.floor(i * bucketSize) + 1
    const rangeEnd = Math.min(Math.floor((i + 1) * bucketSize) + 1, totalLen - 1)
    const anchorX = anchorIndex === 0 ? x0 : points[anchorIndex - 1].time - timeSub
    const anchorY = anchorIndex === 0 ? 0 : points[anchorIndex - 1].value
    let maxArea = -1
    let selectedIndex = rangeStart
    for (let j = rangeStart; j < rangeEnd; j++) {
      const p = points[j - 1]
      const px = p.time - timeSub
      const py = p.value
      const area = Math.abs((anchorX - avgX) * (py - anchorY) - (anchorX - px) * (avgY - anchorY))
      if (area > maxArea) {
        maxArea = area
        selectedIndex = j
      }
    }
    const chosen = points[selectedIndex - 1]
    sampled[i + 1] = { x: chosen.time - timeSub, y: chosen.value }
    anchorIndex = selectedIndex
  }

  const last = points[n - 1]
  sampled[threshold - 1] = { x: last.time - timeSub, y: last.value }
  return sampled
}

function getChartPointX(point: any): number {
  return point.x instanceof Date ? point.x.getTime() : Number(point.x)
}

function downsampleLTTB<T extends { x: any; y: number }>(data: T[], threshold: number): T[] {
  if (threshold >= data.length || threshold < 3) return data
  const sampled: T[] = [data[0]]
  const bucketSize = (data.length - 2) / (threshold - 2)
  let anchorIndex = 0
  for (let i = 0; i < threshold - 2; i++) {
    const avgRangeStart = Math.floor((i + 1) * bucketSize) + 1
    const avgRangeEnd = Math.min(Math.floor((i + 2) * bucketSize) + 1, data.length)
    let avgX = 0
    let avgY = 0
    const avgCount = Math.max(1, avgRangeEnd - avgRangeStart)
    for (let j = avgRangeStart; j < avgRangeEnd; j++) {
      avgX += getChartPointX(data[j])
      avgY += data[j].y
    }
    avgX /= avgCount
    avgY /= avgCount

    const rangeStart = Math.floor(i * bucketSize) + 1
    const rangeEnd = Math.min(Math.floor((i + 1) * bucketSize) + 1, data.length - 1)
    const anchorX = getChartPointX(data[anchorIndex])
    const anchorY = data[anchorIndex].y
    let maxArea = -1
    let selectedIndex = rangeStart
    for (let j = rangeStart; j < rangeEnd; j++) {
      const area = Math.abs(
        (anchorX - avgX) * (data[j].y - anchorY) -
        (anchorX - getChartPointX(data[j])) * (avgY - anchorY)
      )
      if (area > maxArea) {
        maxArea = area
        selectedIndex = j
      }
    }
    sampled.push(data[selectedIndex])
    anchorIndex = selectedIndex
  }
  sampled.push(data[data.length - 1])
  return sampled
}

function normalizeNumericChartPoints(data: any[]): { points: { x: number; y: number }[]; monotonic: boolean } {
  const sampled = downsampleLTTB(data, MAX_CHART_POINTS_PER_DATASET)
  let allNumeric = true
  let monotonic = true
  let prevX = -Infinity
  for (let i = 0; i < sampled.length; i++) {
    const pt = sampled[i]
    if (typeof pt?.x !== 'number') {
      allNumeric = false
      break
    }
    if (i > 0 && pt.x < prevX) {
      monotonic = false
    }
    prevX = pt.x
  }
  if (allNumeric) {
    return { points: sampled, monotonic }
  }
  const normalized = new Array<{ x: number; y: number }>(sampled.length)
  monotonic = true
  prevX = -Infinity
  for (let i = 0; i < sampled.length; i++) {
    const pt = sampled[i]
    const x = getChartPointX(pt)
    if (i > 0 && x < prevX) {
      monotonic = false
    }
    prevX = x
    normalized[i] = { x, y: pt.y }
  }
  return { points: normalized, monotonic }
}

// 6. 主函数：生成时间轴图表
export async function drawTimeLineChart(
  { start, end, setStartToZero = false, data, server, leftYAxis, rightYAxis }: drawTimeLineChartOptions,
  displayLabel = false,widthNum:number = 800,heightNum:number =900
) {
  const width = widthNum;
  const height = heightNum;
  let isAllMonotonic = true
  const chartDatasets = data.datasets.map((dataset: any) => {
    if (!Array.isArray(dataset.data)) return dataset
    const { points, monotonic } = normalizeNumericChartPoints(dataset.data)
    if (!monotonic) isAllMonotonic = false
    return { ...dataset, data: points }
  })
  const chartData = { ...data, datasets: chartDatasets }
  const minTs = start instanceof Date ? start.getTime() : Number(start)
  const maxTs = end instanceof Date ? end.getTime() : Number(end)
  const weekMap = server== Server.jp?['日', '月', '火', '水', '木', '金', '土']:['日', '一', '二', '三', '四', '五', '六'];
  // 7. 创建 skia-canvas 实例
  const canvas = new Canvas(width, height);
  const ctx = canvas.getContext('2d');
  //console.log(start,end)
  // scales options
  let xOptions = {}
  if (!setStartToZero){
    xOptions = {
          type: 'time',
          offset: false,
          time: {
            unit: 'day',
          },
          min: minTs,
          max: maxTs,
          display: !setStartToZero,
          border: { color: GUIDE_THEME.border },
          grid: { color: GUIDE_THEME.border, drawTicks: false },
          afterBuildTicks(scale: any) {
            const ticks = buildTimelineDayTicks(minTs, maxTs, server);
            if (ticks.length > 0) scale.ticks = ticks;
          },
          ticks: {
            color: GUIDE_THEME.muted,
            font: { family: GUIDE_THEME.fontFamily, size: 16 },
            padding: 10,
            callback(value: any) {
              const date = getDateByServerTimezone(value,server);
              const month = date.getUTCMonth() + 1;
              const day = date.getUTCDate();
              const week = weekMap[date.getUTCDay()];
              return [`${month}/${day}`, week];
            },
          },
        }
  }else{
    xOptions = {
          type: 'time',
          offset: false,
          time: {
            unit: 'day',
          },
          min: minTs,
          max: maxTs,
          display: true,
          border: { color: GUIDE_THEME.border },
          grid: { color: GUIDE_THEME.border, drawTicks: false },
          afterBuildTicks(scale: any) {
            const ticks = buildElapsedDayTicks(minTs, maxTs);
            if (ticks.length > 0) scale.ticks = ticks;
          },
          ticks: {
            color: GUIDE_THEME.muted,
            font: { family: GUIDE_THEME.fontFamily, size: 16 },
            padding: 10,
            callback(value: any) {
              const day = Math.floor(Math.max(0, Number(value)) / DAY_MS);
              return [`Day${day + 1}`];
            },
          },
        }
  }

  // 8. 计算 y 轴最大值
  let yMax = 0
  for (const dataset of chartDatasets) {
    if (dataset.yAxisID && dataset.yAxisID !== 'y') continue;
    for (const point of dataset.data ?? []) {
      if (Number.isFinite(point?.y) && point.y > yMax) yMax = point.y
    }
  }

  const scales: any = {
    x: xOptions,
    y: {
      min: leftYAxis?.min ?? 0,
      max: leftYAxis?.max ?? Math.floor((yMax + 1000) * 1.1),
      border: { color: GUIDE_THEME.border },
      grid: { color: GUIDE_THEME.divider, drawTicks: false },
      ticks: {
        color: GUIDE_THEME.muted,
        font: { family: GUIDE_THEME.fontFamily, size: 16 },
        padding: 10,
        ...(leftYAxis ? { precision: 0 } : {}),
      },
    },
  };

  if (rightYAxis) {
    scales.ySpeed = {
      type: 'linear',
      position: 'right',
      min: 0,
      max: rightYAxis.max,
      border: { color: rightYAxis.borderColor ?? 'rgba(0, 132, 255, 0.35)' },
      grid: { drawOnChartArea: false, drawTicks: false },
      ...(rightYAxis.tickValues
        ? {
            afterBuildTicks(scale: any) {
              scale.ticks = rightYAxis.tickValues!.map((value) => ({ value }));
            },
          }
        : {}),
      ticks: {
        stepSize: rightYAxis.stepSize,
        autoSkip: false,
        color: rightYAxis.color ?? 'rgba(0, 114, 224, 0.92)',
        font: { family: GUIDE_THEME.fontFamily, size: 14 },
        padding: 8,
        callback(value: any) {
          const numeric = Number(value);
          if (!Number.isFinite(numeric)) return '';
          if (rightYAxis.displayMax != null && numeric > rightYAxis.displayMax) return '';
          return rightYAxis.formatTick ? rightYAxis.formatTick(numeric) : String(numeric);
        },
      },
    };
  }
  
  // 9. 配置 Chart.js 选项
  const options: ChartOptions<'line'> = {
    color: GUIDE_THEME.text,
    font: { family: GUIDE_THEME.fontFamily, size: 16 },
    ...(rightYAxis
      ? { layout: { padding: { top: rightYAxis.unitLabel ? 26 : 0, right: 6 } } }
      : {}),
    elements: {
      line: {
        // Explicit dataset colors remain unchanged.
        borderColor: GUIDE_THEME.primary,
        backgroundColor: GUIDE_THEME.surfaceTint,
      },
      point: {
        borderColor: GUIDE_THEME.primary,
        backgroundColor: GUIDE_THEME.surface,
      },
    },
    plugins: {
      legend: {
        labels: {
          color: GUIDE_THEME.text,
          font: {
            family: GUIDE_THEME.fontFamily,
            size: 20,
          },
          padding: 18,
          boxWidth: 16,
        },
        display: displayLabel,
      },
      tooltip: {
        backgroundColor: GUIDE_THEME.surface,
        titleColor: GUIDE_THEME.text,
        bodyColor: GUIDE_THEME.text,
        borderColor: GUIDE_THEME.border,
        borderWidth: 1,
        titleFont: { family: GUIDE_THEME.fontFamily },
        bodyFont: { family: GUIDE_THEME.fontFamily },
        cornerRadius: 8,
      },
    },
    scales,
  };

  const plugins: any[] = [];
  if (rightYAxis?.unitLabel) {
    plugins.push({
      id: 'rightYAxisUnit',
      afterDraw(chart: any) {
        const area = chart.chartArea;
        if (!area) return;
        const drawCtx = chart.ctx;
        drawCtx.save();
        drawCtx.font = `14px ${GUIDE_THEME.fontFamily}`;
        drawCtx.fillStyle = rightYAxis.color ?? 'rgba(0, 114, 224, 0.92)';
        drawCtx.textAlign = 'left';
        drawCtx.textBaseline = 'bottom';
        const textWidth = drawCtx.measureText(rightYAxis.unitLabel).width;
        const textX = Math.min(area.right + 8, chart.width - 4 - textWidth);
        drawCtx.fillText(rightYAxis.unitLabel, textX, area.top - 10);
        drawCtx.restore();
      },
    });
  }
  if (rightYAxis?.capLabel && rightYAxis.displayMax != null) {
    plugins.push({
      id: 'rightYAxisUnderlayCap',
      afterDraw(chart: any) {
        const area = chart.chartArea;
        const yScale = chart.scales?.ySpeed;
        if (!area || !yScale) return;
        const topY = yScale.getPixelForValue(rightYAxis.displayMax);
        const drawCtx = chart.ctx;
        drawCtx.save();
        drawCtx.setLineDash([4, 4]);
        drawCtx.beginPath();
        drawCtx.moveTo(area.left, topY);
        drawCtx.lineTo(area.right, topY);
        drawCtx.strokeStyle = 'rgba(14, 165, 233, 0.22)';
        drawCtx.lineWidth = 1;
        drawCtx.stroke();

        drawCtx.setLineDash([]);
        drawCtx.font = `13px ${GUIDE_THEME.fontFamily}`;
        drawCtx.fillStyle = rightYAxis.color ?? 'rgba(2, 132, 199, 0.80)';
        drawCtx.textAlign = 'right';
        drawCtx.textBaseline = 'bottom';
        drawCtx.fillText(rightYAxis.capLabel, area.right - 6, topY - 4);
        drawCtx.restore();
      },
    });
  }

  // 10. Chart.js 配置
  const config = {
    type: 'line' as const,
    platform: BasicPlatform,
    data: chartData,
    ...(plugins.length > 0 ? { plugins } : {}),
    options: {
      ...options,
      responsive: false, // 重要：关闭 Chart.js 自适应模式
      animation: false,
      parsing: false,
      normalized: isAllMonotonic,
    },
  };

  try {
    // 11. 生成 Chart.js 图表
    const chart = new Chart(ctx as any, config as any);
    detachCanvasForChartDestroy(chart)
    chart.destroy()
    // 12. 返回 skia-canvas 的 Image 对象
    return canvas
  } catch (e) {
    console.error(e);
    return loadImage(assetErrorImageBuffer);
  }
}




interface TierRatioPoint {
  x: number;
  y: number;
}

function readTierRatioPoints(data: any): TierRatioPoint[] {
  if (!Array.isArray(data)) return [];
  return data
    .map((point: any) => ({ x: Number(point?.x), y: Number(point?.y) }))
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))
    .sort((a, b) => a.x - b.x);
}

function ratioAxisStep(span: number): number {
  const target = span / 5;
  for (const step of [0.5, 1, 2, 5, 10, 20]) {
    if (step >= target) return step;
  }
  return 20;
}

function formatRatioTick(value: number | string): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '';
  const text = Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(1).replace(/\.0$/, '');
  return `${text}%`;
}

// 歌榜占比曲线。分数线按档位等距排列；参考线按档位名次的真实间距排列。
export async function drawTierChart(
  { data }: { data: drawTimeLineChartOptions['data'] },
  displayLabel = true,widthNum:number = 800,heightNum:number = 380
) {
  const width = widthNum;
  const height = heightNum;
  const sourceSets = data.datasets.map((dataset: any) => ({
    dataset,
    points: readTierRatioPoints(dataset?.data),
  })).filter(item => item.points.length > 0);
  if (sourceSets.length === 0) return new Canvas(1, 1);

  const points = sourceSets[0].points;
  const tiers = points.map(point => point.x);
  const tierSpan = tiers[tiers.length - 1] - tiers[0];
  const xMax = tiers.length === 1 ? 1 : tiers.length - 1;
  const realTierLabels = [10, 100, 200, 300, 500, 1000, 2000]
    .filter(tier => tier >= tiers[0] && tier <= tiers[tiers.length - 1]);
  const realTierX = (tier: number) => tierSpan > 0 ? ((tier - tiers[0]) / tierSpan) * (tiers.length - 1) : 0;
  const realTicks = realTierLabels.map(tier => ({ tier, x: realTierX(tier), label: `T${tier}` }));
  const realTickBand = 24;
  const scoreColor = sourceSets[0].dataset.borderColor ?? 'rgba(179, 49, 255, 1)';
  const scorePoints = points.map((point, index) => ({ x: tiers.length === 1 ? 0 : index, y: point.y }));
  const actualPoints = points.map(point => ({
    x: tierSpan > 0 ? ((point.x - tiers[0]) / tierSpan) * (tiers.length - 1) : 0,
    y: point.y,
  }));
  const chartData = {
    datasets: [
      {
        label: '线1：分数线',
        data: scorePoints,
        borderWidth: 4,
        borderColor: scoreColor,
        backgroundColor: scoreColor,
        pointBackgroundColor: scoreColor,
        pointBorderColor: scoreColor,
        pointRadius: 4,
        pointHoverRadius: 5,
        tension: 0,
        fill: false,
        order: 1,
        xAxisID: 'x',
      },
      {
        label: '线2：平滑参考线',
        data: actualPoints,
        borderWidth: 3,
        borderColor: 'rgba(64, 87, 227, 1)',
        backgroundColor: 'rgba(64, 87, 227, 1)',
        pointRadius: 0,
        pointHoverRadius: 0,
        borderDash: [8, 6],
        tension: 0,
        fill: false,
        order: 2,
        xAxisID: 'x',
      },
    ],
  };
  // 7. 创建 skia-canvas 实例
  const canvas = new Canvas(width, height);
  const ctx = canvas.getContext('2d');
  const ratios = points.map(point => point.y);
  const dataMin = Math.min(...ratios);
  const dataMax = Math.max(...ratios);
  const margin = Math.max((dataMax - dataMin) * 0.12, 0.6);
  const axisMin = dataMin - margin;
  const axisMax = dataMax + margin * 0.4;
  const yStep = ratioAxisStep(axisMax - axisMin);

  // 9. 配置 Chart.js 选项
  const options: ChartOptions<'line'> = {
    color: GUIDE_THEME.text,
    font: { family: GUIDE_THEME.fontFamily, size: 16 },
    layout: { padding: { left: 8, right: 16, top: 4, bottom: 4 } },
    elements: {
      line: {
        borderColor: GUIDE_THEME.primary,
        backgroundColor: GUIDE_THEME.surfaceTint,
      },
      point: {
        borderColor: GUIDE_THEME.primary,
        backgroundColor: GUIDE_THEME.surface,
      },
    },
    plugins: {
      legend: {
        position: 'top',
        align: 'start',
        labels: {
          color: GUIDE_THEME.text,
          font: {
            family: GUIDE_THEME.fontFamily,
            size: 18,
          },
          padding: 16,
          boxWidth: 28,
          boxHeight: 4,
        },
        display: displayLabel,
      },
      tooltip: {
        backgroundColor: GUIDE_THEME.surface,
        titleColor: GUIDE_THEME.text,
        bodyColor: GUIDE_THEME.text,
        borderColor: GUIDE_THEME.border,
        borderWidth: 1,
        titleFont: { family: GUIDE_THEME.fontFamily },
        bodyFont: { family: GUIDE_THEME.fontFamily },
        cornerRadius: 8,
      },
    },
    scales: {
      xReal: {
        type: 'linear',
        position: 'bottom',
        min: 0,
        max: xMax,
        display: true,
        border: { color: GUIDE_THEME.border },
        grid: { display: false, drawTicks: false },
        title: {
          display: true,
          text: '档位',
          color: GUIDE_THEME.text,
          font: { family: GUIDE_THEME.fontFamily, size: 16 },
          padding: { top: realTickBand + 6 },
        },
        ticks: { display: false },
      },
      x: {
        type: 'linear',
        position: 'top',
        min: 0,
        max: xMax,
        display: true,
        offset: false,
        border: { color: GUIDE_THEME.border },
        grid: { color: GUIDE_THEME.border, drawTicks: false },
        ticks: {
          stepSize: 1,
          autoSkip: false,
          maxRotation: 0,
          minRotation: 0,
          color: GUIDE_THEME.muted,
          font: { family: GUIDE_THEME.fontFamily, size: 14 },
          padding: 8,
          callback(value: number | string) {
            const index = Number(value);
            if (!Number.isInteger(index) || index < 0 || index >= tiers.length) return '';
            return `T${tiers[index]}`;
          },
        },
      },
      y: {
        type: 'linear',
        min: axisMin,
        max: axisMax,
        border: { color: GUIDE_THEME.border },
        grid: { color: GUIDE_THEME.divider, drawTicks: false },
        title: {
          display: true,
          text: '占比T1',
          color: GUIDE_THEME.muted,
          font: { family: GUIDE_THEME.fontFamily, size: 16 },
          padding: { bottom: 8 },
        },
        afterBuildTicks(scale) {
          scale.ticks = scale.ticks.filter(tick => Math.abs(tick.value / yStep - Math.round(tick.value / yStep)) < 0.05);
        },
        ticks: {
          stepSize: yStep,
          color: GUIDE_THEME.muted,
          font: { family: GUIDE_THEME.fontFamily, size: 16 },
          padding: 10,
          callback(value: number | string) {
            return formatRatioTick(value);
          },
        },
      },
    },
  };

  const realTierTickPlugin = {
    id: 'realTierTicks',
    afterDraw(chart: any) {
      const xScale = chart.scales?.x;
      const area = chart.chartArea;
      if (!xScale || !area || realTicks.length === 0) return;
      const drawCtx = chart.ctx;
      drawCtx.save();
      drawCtx.font = `13px ${GUIDE_THEME.fontFamily}`;
      drawCtx.fillStyle = GUIDE_THEME.text;
      drawCtx.strokeStyle = GUIDE_THEME.text;
      drawCtx.lineWidth = 1;
      drawCtx.textAlign = 'center';
      drawCtx.textBaseline = 'top';
      for (const tick of realTicks) {
        const x = xScale.getPixelForValue(tick.x);
        const half = drawCtx.measureText(tick.label).width / 2;
        const textX = Math.min(Math.max(x, half + 2), chart.width - half - 2);
        drawCtx.beginPath();
        drawCtx.moveTo(x, area.bottom);
        drawCtx.lineTo(x, area.bottom + 5);
        drawCtx.stroke();
        drawCtx.fillText(tick.label, textX, area.bottom + 7);
      }
      drawCtx.restore();
    },
  };
  // 10. Chart.js 配置
  const config = {
    type: 'line' as const,
    platform: BasicPlatform,
    data: chartData,
    plugins: [realTierTickPlugin],
    options: {
      ...options,
      responsive: false, // 重要：关闭 Chart.js 自适应模式
      animation: false,
      parsing: false,
      normalized: true,
    },
  };

  try {
    // 11. 生成 Chart.js 图表
    const chart = new Chart(ctx as any, config as any);
    detachCanvasForChartDestroy(chart)
    chart.destroy()
    // 12. 返回 skia-canvas 的 Image 对象
    return canvas
  } catch (e) {
    console.error(e);
    return loadImage(assetErrorImageBuffer);
  }
}

