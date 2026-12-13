import { Canvas, Image } from 'skia-canvas';
import { GUIDE_THEME } from '@/image/theme';

interface DrawDottedLineOptions {
  width: number;
  height: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  radius: number;
  gap: number;
  color: string;
  lineWidth?: number;
  shadowColor?: string;
}

export function drawDottedLine(options: DrawDottedLineOptions): Canvas {
  const {
    width,
    height,
    startX,
    startY,
    endX,
    endY,
    color,
    lineWidth = 2,
    shadowColor = 'rgba(255, 59, 114, 0.025)',
  } = options;

  const canvas = new Canvas(width, height);
  canvas.gpu = false;
  const ctx = canvas.getContext('2d');
  if (width <= 0 || height <= 0) return canvas;

  // Keep the existing Canvas dimensions so every caller retains exactly the
  // same layout. Legacy neutral separators receive the guide's lighter
  // dotted divider; semantic custom colors
  // remain untouched.
  const strokeColor = color.toLowerCase() === '#a8a8a8' ? GUIDE_THEME.divider : color;
  const safeLineWidth = Math.max(1, lineWidth);
  const edgePadding = safeLineWidth / 2 + 1;
  const clampX = (value: number) => Math.max(edgePadding, Math.min(width - edgePadding, value));
  const clampY = (value: number) => Math.max(edgePadding, Math.min(height - edgePadding, value));
  const x1 = clampX(startX);
  const y1 = clampY(startY);
  const x2 = clampX(endX);
  const y2 = clampY(endY);
  const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
  const shadowOffsetX = horizontal ? 0 : 1;
  const shadowOffsetY = horizontal ? 1 : 0;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.setLineDash([Math.max(1, options.radius), Math.max(2, options.gap)]);

  if (x1 === x2 && y1 === y2) {
    ctx.fillStyle = shadowColor;
    ctx.beginPath();
    ctx.arc(x1 + shadowOffsetX, y1 + shadowOffsetY, (safeLineWidth + 1) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = strokeColor;
    ctx.beginPath();
    ctx.arc(x1, y1, safeLineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return canvas;
  }

  // Cheap contact shadow: a second rounded stroke avoids the 5-10x cost of
  // shadowBlur on dense lists.
  ctx.beginPath();
  ctx.moveTo(x1 + shadowOffsetX, y1 + shadowOffsetY);
  ctx.lineTo(x2 + shadowOffsetX, y2 + shadowOffsetY);
  ctx.lineWidth = safeLineWidth + 1;
  ctx.strokeStyle = shadowColor;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineWidth = safeLineWidth;
  ctx.strokeStyle = strokeColor;
  ctx.stroke();
  ctx.restore();

  return canvas;
}

/** Pre-rasterized dotted separator Image so long lists reuse one bitmap instead of replaying dash paths. */
export function drawDottedLineImage(options: DrawDottedLineOptions): Image {
  return new Image(drawDottedLine(options).toBufferSync('png'));
}
