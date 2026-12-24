import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas';
import { getCardIconMetrics } from '@/components/list/cardIconLayout';
import { drawCrispImage } from '@/image/resample';
import { drawText, drawTextMeasureText } from '@/image/text';

export const eventColumnMinWidth = 1160;
const lineHeight = 156;
const { cardWidth, spacing } = getCardIconMetrics(lineHeight, true);
export const eventCardGrid = {
    lineHeight,
    cardIdVisible: true,
    leftPadding: 0,
    // drawList subtracts 40px for its default margins. Use the full event column.
    maxWidth: eventColumnMinWidth + 40,
    cardsPerRow: Math.floor((eventColumnMinWidth + spacing) / (cardWidth + spacing)),
};

export function measureEventListHeading(text: string, textSize = 25 * 3 / 4): { text: string; width: number; height: number } {
    const normalized = text.replace(/[\r\n]+/g, ' ');
    return {
        text: normalized,
        width: Math.max(1, Math.ceil(drawTextMeasureText(normalized, textSize, 'old'))),
        height: Math.max(1, Math.round(textSize * 4 / 3)),
    };
}

/** Keep the complete ID, type and localized name on one line at normal size. */
export function drawEventListHeading(text: string, textSize = 25 * 3 / 4, maxWidth = 500): Canvas {
    return drawText({ text: text.replace(/[\r\n]+/g, ' '), textSize, maxWidth, forceSingleLine: true });
}

export interface EventListCardGridOptions {
    cardCount: number;
    cardsPerRow: number;
    leftPadding?: number;
    cardIdVisible?: boolean;
}

export interface EventListCardStampGridMetrics {
    textSize: number;
    cardWidth: number;
    spacing: number;
    roundedLineHeight: number;
    thumbnailTop: number;
    leftPadding: number;
    cardsPerRow: number;
    width: number;
    height: number;
}

export function measureEventListCardStampGrid(
    cardCount: number,
    stampCount: number,
    lineHeight = eventCardGrid.lineHeight,
    grid: Pick<EventListCardGridOptions, 'cardsPerRow' | 'leftPadding' | 'cardIdVisible'> = eventCardGrid,
): EventListCardStampGridMetrics {
    const { textSize, cardWidth, spacing } = getCardIconMetrics(lineHeight, grid.cardIdVisible ?? true);
    const thumbnailTop = Math.round((lineHeight - textSize) / 2);
    const leftPadding = grid.leftPadding ?? 0;
    const cardsPerRow = Math.max(1, grid.cardsPerRow);
    const roundedLineHeight = Math.round(lineHeight);

    if (cardCount === 0 && stampCount === 0) {
        return { textSize, cardWidth, spacing, roundedLineHeight, thumbnailTop, leftPadding, cardsPerRow, width: 1, height: roundedLineHeight };
    }

    const firstRowCardCols = Math.min(cardCount, cardsPerRow);
    const usedCardsWidth = firstRowCardCols === 0
        ? 0
        : leftPadding + firstRowCardCols * cardWidth + (firstRowCardCols - 1) * spacing;
    let maxStampRight = 0;
    for (let index = 0; index < stampCount; index++) {
        const colIdx = (cardCount + index) % cardsPerRow;
        const right = leftPadding + colIdx * (cardWidth + spacing) + cardWidth;
        if (right > maxStampRight) maxStampRight = right;
    }
    const totalRows = Math.max(1, Math.ceil((cardCount + stampCount) / cardsPerRow));
    return {
        textSize,
        cardWidth,
        spacing,
        roundedLineHeight,
        thumbnailTop,
        leftPadding,
        cardsPerRow,
        width: Math.ceil(Math.max(usedCardsWidth, maxStampRight)),
        height: Math.round(totalRows * roundedLineHeight),
    };
}

export function drawEventListRewardStampsInto(
    ctx: CanvasRenderingContext2D,
    dx: number,
    dy: number,
    stamps: (Canvas | Image)[],
    cardCount: number,
    lineHeight = eventCardGrid.lineHeight,
    grid: Pick<EventListCardGridOptions, 'cardsPerRow' | 'leftPadding' | 'cardIdVisible'> = eventCardGrid,
): void {
    if (stamps.length === 0) return;
    const metrics = measureEventListCardStampGrid(cardCount, stamps.length, lineHeight, grid);
    const thumbnailSize = metrics.cardWidth;
    for (let index = 0; index < stamps.length; index++) {
        const stamp = stamps[index];
        const slot = cardCount + index;
        const rowIdx = Math.floor(slot / metrics.cardsPerRow);
        const colIdx = slot % metrics.cardsPerRow;
        const x = dx + metrics.leftPadding + colIdx * (metrics.cardWidth + metrics.spacing);
        const y = dy + rowIdx * metrics.roundedLineHeight + metrics.thumbnailTop;
        const scale = thumbnailSize / Math.max(stamp.width, stamp.height);
        const width = stamp.width * scale, height = stamp.height * scale;
        drawCrispImage(
            ctx,
            stamp,
            x + (thumbnailSize - width) / 2,
            y + (thumbnailSize - height) / 2,
            width,
            height,
        );
    }
}

/** Append stamps directly to the card grid (or single row when grid is omitted), using the same thumbnail footprint. */
export function appendEventListRewardStamps(
    cards: Canvas,
    stamps: (Canvas | Image)[],
    lineHeight = 110,
    grid?: EventListCardGridOptions,
): Canvas {
    if (stamps.length === 0) return cards;
    if (!grid) {
        const textSize = lineHeight / 200 * 180;
        // drawCardIcon with a visible ID is 180 x 210, and drawCardListInList
        // scales its complete height to textSize. The actual portrait is 180 x 180.
        const thumbnailSize = textSize * 180 / 210;
        const spacing = lineHeight / 200 * 13;
        const thumbnailTop = (lineHeight - textSize) / 2;
        const canvas = new Canvas(
            Math.ceil(cards.width + stamps.length * (thumbnailSize + spacing)),
            Math.max(cards.height, lineHeight),
        );
        const ctx = canvas.getContext('2d');
        ctx.drawCanvas(cards, 0, 0);
        for (let index = 0; index < stamps.length; index++) {
            const stamp = stamps[index];
            const scale = thumbnailSize / Math.max(stamp.width, stamp.height);
            const width = stamp.width * scale, height = stamp.height * scale;
            const x = cards.width + spacing + index * (thumbnailSize + spacing);
            drawCrispImage(ctx, stamp,
                x + (thumbnailSize - width) / 2,
                thumbnailTop + (thumbnailSize - height) / 2,
                width, height,
            );
        }
        return canvas;
    }

    const metrics = measureEventListCardStampGrid(grid.cardCount, stamps.length, lineHeight, grid);
    const canvas = new Canvas(metrics.width, Math.max(cards.height, metrics.height));
    const ctx = canvas.getContext('2d');
    ctx.drawCanvas(cards, 0, 0);
    drawEventListRewardStampsInto(ctx, 0, 0, stamps, grid.cardCount, lineHeight, grid);
    return canvas;
}
