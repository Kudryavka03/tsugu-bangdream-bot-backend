import { Canvas, Image } from 'skia-canvas';
import { getCardIconMetrics } from '@/components/list/cardIconLayout';
import { drawCrispImage } from '@/image/resample';
import { drawText } from '@/image/text';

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

    const { textSize, cardWidth, spacing } = getCardIconMetrics(lineHeight, grid.cardIdVisible ?? true);
    const thumbnailSize = cardWidth;
    const thumbnailTop = Math.round((lineHeight - textSize) / 2);
    const leftPadding = grid.leftPadding ?? 0;
    const cardsPerRow = Math.max(1, grid.cardsPerRow);
    const roundedLineHeight = Math.round(lineHeight);

    const firstRowCardCols = Math.min(grid.cardCount, cardsPerRow);
    const usedCardsWidth = firstRowCardCols === 0
        ? 0
        : leftPadding + firstRowCardCols * cardWidth + (firstRowCardCols - 1) * spacing;
    const maxStampRight = Math.max(
        ...stamps.map((_, index) => {
            const colIdx = (grid.cardCount + index) % cardsPerRow;
            return leftPadding + colIdx * (cardWidth + spacing) + thumbnailSize;
        }),
    );
    const totalRows = Math.max(1, Math.ceil((grid.cardCount + stamps.length) / cardsPerRow));
    const canvas = new Canvas(
        Math.ceil(Math.max(usedCardsWidth, maxStampRight)),
        Math.max(cards.height, Math.round(totalRows * roundedLineHeight)),
    );
    const ctx = canvas.getContext('2d');
    ctx.drawCanvas(cards, 0, 0);
    for (let index = 0; index < stamps.length; index++) {
        const stamp = stamps[index];
        const slot = grid.cardCount + index;
        const rowIdx = Math.floor(slot / cardsPerRow);
        const colIdx = slot % cardsPerRow;
        const x = leftPadding + colIdx * (cardWidth + spacing);
        const y = rowIdx * roundedLineHeight + thumbnailTop;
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
    return canvas;
}
