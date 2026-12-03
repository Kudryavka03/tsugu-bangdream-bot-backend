import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Canvas, CanvasRenderingContext2D, Image, loadImage } from 'skia-canvas';
import pLimit from 'p-limit';
import { drawDatablock } from '@/components/dataBlock';
import { drawTitle } from '@/components/title';
import { getDateByServerTimezone, getServerUtcOffset } from '@/components/list/time';
import { assetsRootPath, serverNameFullList } from '@/config';
import { outputFinalBuffer } from '@/image/output';
import {
    CornerRadius,
    drawRoundedImage,
    roundedRectPath,
    titleMatchedRoundedRectPath,
} from '@/image/surfaceShadow';
import { setFontStyle } from '@/image/text';
import { GUIDE_THEME, guideGradient } from '@/image/theme';
import { convertSvgToPngBuffer } from '@/image/utils';
import { Attribute } from '@/types/Attribute';
import { getBandIcon } from '@/types/Band';
import { Character } from '@/types/Character';
import {
    buildCalendarMonthData,
    CalendarBirthdayItem,
    CalendarEventItem,
    CalendarGridCell,
    CalendarMonthData,
    CalendarSongItem,
    CalendarWeekSegment,
    resolveEventSingleBandIconId,
    resolveSongBandInfo,
} from '@/types/EventCalendar';
import { Server, getIcon, getServerByPriority } from '@/types/Server';
import { Song } from '@/types/Song';

const CELL_WIDTH = 224;
const GRID_WIDTH = CELL_WIDTH * 7; // 1568
const GRID_GUTTER_X = 18;
const CANVAS_WIDTH = GRID_WIDTH + GRID_GUTTER_X * 2; // 1604
const HEADER_BAR_HEIGHT = 76;
const WEEKDAY_ROW_HEIGHT = 42;
const DATE_HEADER_HEIGHT = 38;
const BAR_HEIGHT = 54;
const BAR_GAP = 6;
const MIN_ROW_HEIGHT = 164;
const CARD_PADDING = 34;

const BIRTHDAY_BADGE_HEIGHT = 44;
const BIRTHDAY_BADGE_GAP = 6;
const SINGLE_SONG_CARD_HEIGHT = 54;
const COMPACT_SONG_CARD_HEIGHT = 46;
const SONG_CARD_GAP = 6;
const MAX_COMPACT_SONGS = 8;

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'] as const;
const OFFICIAL_PINK = '#f31864';
const GRID_BORDER_COLOR = '#e1e5e5';
const SUNDAY_COLOR = '#e74566';
const SATURDAY_COLOR = '#3c9bff';
const WEEKDAY_COLOR = '#222222';

interface LoadedCalendarAssets {
    serverIcon: Image | null;
    attributeIcons: Map<string, Image | null>;
    characterIcons: Map<number, Image | null>;
    songJackets: Map<number, Image | null>;
    bandIcons: Map<number, Image | null>;
    birthdayIcon: Image | null;
}

function getDateTextColor(col: number): string {
    if (col === 0) return SUNDAY_COLOR;
    if (col === 6) return SATURDAY_COLOR;
    return WEEKDAY_COLOR;
}

function resolveEventDisplayName(event: CalendarEventItem, mainServer: Server): string {
    const priority: Server[] = [...new Set([mainServer, Server.cn, Server.tw, Server.jp, Server.en, Server.kr])];
    for (const s of priority) {
        const name = event.eventName?.[s];
        if (typeof name === 'string' && name.trim()) return name.trim();
    }
    return `活动 #${event.eventId}`;
}

function resolveSongDisplayTitle(song: CalendarSongItem, mainServer: Server): string {
    const priority: Server[] = [...new Set([mainServer, Server.cn, Server.tw, Server.jp, Server.en, Server.kr])];
    for (const s of priority) {
        const title = song.musicTitle?.[s];
        if (typeof title === 'string' && title.trim()) return title.trim();
    }
    return `Song ${song.songId}`;
}

function formatShortServerDate(tsMs: number, server: Server): string {
    const d = getDateByServerTimezone(tsMs, server);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function formatShortUtcDate(utcMs: number): string {
    const d = new Date(utcMs);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function fitSingleLineText(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
    minScale = 0.85,
): { text: string; scale: number; renderedWidth: number } {
    const clean = String(text ?? '').replace(/[\r\n]+/g, ' ');
    if (maxWidth <= 4 || !clean) {
        return { text: '', scale: 1, renderedWidth: 0 };
    }
    const fullWidth = ctx.measureText(clean).width;
    if (fullWidth <= maxWidth) {
        return { text: clean, scale: 1, renderedWidth: fullWidth };
    }
    if (fullWidth * minScale <= maxWidth) {
        const scale = maxWidth / fullWidth;
        return { text: clean, scale, renderedWidth: maxWidth };
    }

    const ellipsis = '…';
    let low = 0;
    let high = clean.length;
    let best = ellipsis;
    while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const candidate = clean.slice(0, mid) + ellipsis;
        if (ctx.measureText(candidate).width <= maxWidth) {
            best = candidate;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return { text: best, scale: 1, renderedWidth: ctx.measureText(best).width };
}

/**
 * Draw single-line text, allowing minor horizontal squeeze down to minScale before truncating with ellipsis.
 */
function drawFittedText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    minScale = 0.86,
    halo?: { color: string; width: number },
): void {
    const fitted = fitSingleLineText(ctx, text, maxWidth, minScale);
    if (!fitted.text) return;
    ctx.save();
    ctx.textWrap = false;
    const drawAtOrigin = (tx: number, ty: number) => {
        if (halo) {
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.lineWidth = halo.width;
            ctx.strokeStyle = halo.color;
            ctx.strokeText(fitted.text, tx, ty);
        }
        ctx.fillText(fitted.text, tx, ty);
    };
    if (fitted.scale < 1) {
        ctx.translate(x, y);
        ctx.scale(fitted.scale, 1);
        drawAtOrigin(0, 0);
    } else {
        drawAtOrigin(x, y);
    }
    ctx.restore();
}

function drawChevronGlyph(
    ctx: CanvasRenderingContext2D,
    centerX: number,
    centerY: number,
    direction: 'left' | 'right',
    halfWidth: number,
    halfHeight: number,
    lineWidth: number,
    color: string,
): void {
    const dir = direction === 'left' ? -1 : 1;
    // Slight forward offset centers a triangular chevron optically inside circular badges.
    const tipX = centerX + dir * halfWidth;
    const backX = centerX - dir * halfWidth;
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.moveTo(backX, centerY - halfHeight);
    ctx.lineTo(tipX, centerY);
    ctx.lineTo(backX, centerY + halfHeight);
    ctx.stroke();
}

function drawNavCircleArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, direction: 'left' | 'right'): void {
    ctx.save();
    ctx.shadowColor = 'rgba(243, 24, 100, 0.16)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;

    const grad = ctx.createLinearGradient(cx, cy - radius, cx, cy + radius);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(1, '#fff3f7');
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 0.6, 0, Math.PI * 2);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(243, 24, 100, 0.30)';
    ctx.stroke();

    const dir = direction === 'left' ? -1 : 1;
    drawChevronGlyph(ctx, cx + dir * 0.8, cy, direction, 3, 5.8, 2.2, OFFICIAL_PINK);
    ctx.restore();
}

function drawBarContinuationChevron(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    direction: 'left' | 'right',
    color: string,
): void {
    ctx.save();
    ctx.globalAlpha = 0.78;
    drawChevronGlyph(ctx, cx, cy, direction, 2.6, 6.0, 2.0, color);
    ctx.restore();
}

function drawRoundedBoxWithSoftShadow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadius,
    {
        fill = '#ffffff',
        borderColor = GUIDE_THEME.border,
        borderWidth = 1,
        dashed = false,
        shadow = true,
    }: {
        fill?: string;
        borderColor?: string;
        borderWidth?: number;
        dashed?: boolean;
        shadow?: boolean;
    } = {},
): void {
    if (shadow) {
        ctx.save();
        ctx.fillStyle = 'rgba(150, 0, 51, 0.085)';
        titleMatchedRoundedRectPath(ctx, x + 1, y + 2, width, height, radius);
        ctx.fill();
        ctx.fillStyle = 'rgba(150, 0, 51, 0.04)';
        titleMatchedRoundedRectPath(ctx, x + 2, y + 4, width, height, radius);
        ctx.fill();
        ctx.restore();
    }

    ctx.save();
    titleMatchedRoundedRectPath(ctx, x, y, width, height, radius);
    ctx.fillStyle = fill;
    ctx.fill();

    if (borderWidth > 0) {
        const inset = borderWidth / 2;
        const insetRadius: CornerRadius = typeof radius === 'number'
            ? Math.max(0, radius - inset)
            : (radius.map((v) => Math.max(0, v - inset)) as [number, number, number, number]);
        titleMatchedRoundedRectPath(ctx, x + inset, y + inset, width - borderWidth, height - borderWidth, insetRadius);
        ctx.lineWidth = borderWidth;
        ctx.strokeStyle = borderColor;
        if (dashed) {
            ctx.setLineDash([7, 5]);
            ctx.lineCap = 'round';
        }
        ctx.stroke();
    }
    ctx.restore();
}

function drawHeaderBar(ctx: CanvasRenderingContext2D, data: CalendarMonthData, serverIcon: Image | null): void {
    const { year, month, server } = data;
    const centerX = GRID_WIDTH / 2;
    const centerY = HEADER_BAR_HEIGHT / 2;

    // Left: server badge
    ctx.save();
    let leftX = 8;
    if (serverIcon) {
        const iconH = 34;
        const iconW = Math.round((serverIcon.width / serverIcon.height) * iconH);
        ctx.drawImage(serverIcon, leftX, centerY - iconH / 2, iconW, iconH);
        leftX += iconW + 10;
    }
    const utcOffset = getServerUtcOffset(server);
    const tzText = `UTC${utcOffset >= 0 ? `+${utcOffset}` : utcOffset}`;
    setFontStyle(ctx, 24, 'old');
    ctx.fillStyle = GUIDE_THEME.text;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(`${serverNameFullList[server]} (${tzText})`, leftX, centerY);
    ctx.restore();

    // Center: bang-dream.com/schedule style YYYY.MM & arrows
    ctx.save();
    const ymText = `${year}.${String(month).padStart(2, '0')}`;
    setFontStyle(ctx, 44, 'old');
    ctx.font = `700 44px ${GUIDE_THEME.fontFamily}`;
    ctx.fillStyle = OFFICIAL_PINK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const textWidth = ctx.measureText(ymText).width;
    ctx.fillText(ymText, centerX, centerY + 1);

    const arrowOffset = Math.max(118, textWidth / 2 + 38);
    drawNavCircleArrow(ctx, centerX - arrowOffset, centerY, 16, 'left');
    drawNavCircleArrow(ctx, centerX + arrowOffset, centerY, 16, 'right');
    ctx.restore();

    // Right: compact legend
    ctx.save();
    setFontStyle(ctx, 18, 'old');
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    const legendItems: Array<{ label: string; kind: 'official' | 'predicted' | 'birthday' | 'song' }> = [
        { label: '官方活动', kind: 'official' },
        { label: '预测档期', kind: 'predicted' },
        { label: '成员生日', kind: 'birthday' },
        { label: '歌曲上架', kind: 'song' },
    ];

    const gap = 16;
    const iconBoxSize = 20;
    const itemWidths = legendItems.map((item) => iconBoxSize + 6 + ctx.measureText(item.label).width);
    const totalLegendWidth = itemWidths.reduce((a, b) => a + b, 0) + gap * (legendItems.length - 1);
    let lx = GRID_WIDTH - totalLegendWidth - 6;

    for (let i = 0; i < legendItems.length; i++) {
        const item = legendItems[i];
        const iy = centerY - iconBoxSize / 2;
        if (item.kind === 'official') {
            drawRoundedBoxWithSoftShadow(ctx, lx, iy, iconBoxSize, iconBoxSize, 5, {
                fill: '#ebf5ff',
                borderColor: '#1d6bff',
                borderWidth: 1.5,
                shadow: false,
            });
        } else if (item.kind === 'predicted') {
            drawRoundedBoxWithSoftShadow(ctx, lx, iy, iconBoxSize, iconBoxSize, 5, {
                fill: '#fff4e5',
                borderColor: '#f08218',
                borderWidth: 1.8,
                dashed: true,
                shadow: false,
            });
        } else if (item.kind === 'birthday') {
            ctx.save();
            ctx.beginPath();
            ctx.arc(lx + iconBoxSize / 2, centerY, iconBoxSize / 2 - 1, 0, Math.PI * 2);
            ctx.fillStyle = '#ffe5ef';
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = OFFICIAL_PINK;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(lx + iconBoxSize / 2, centerY, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = OFFICIAL_PINK;
            ctx.fill();
            ctx.restore();
        } else {
            drawRoundedBoxWithSoftShadow(ctx, lx, iy, iconBoxSize, iconBoxSize, 5, {
                fill: '#ffffff',
                borderColor: 'rgba(255, 59, 114, 0.35)',
                borderWidth: 1.2,
                shadow: true,
            });
        }

        ctx.fillStyle = GUIDE_THEME.muted;
        ctx.fillText(item.label, lx + iconBoxSize + 6, centerY);
        lx += itemWidths[i] + gap;
    }
    ctx.restore();
}

function drawWeekdayHeaderRow(ctx: CanvasRenderingContext2D, y: number): void {
    ctx.save();
    setFontStyle(ctx, 20, 'old');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cy = y + WEEKDAY_ROW_HEIGHT / 2;
    for (let col = 0; col < 7; col++) {
        ctx.fillStyle = getDateTextColor(col);
        ctx.fillText(WEEKDAY_LABELS[col], col * CELL_WIDTH + CELL_WIDTH / 2, cy);
    }
    ctx.restore();
}

function measureDailyCellContentHeight(
    birthdays: CalendarBirthdayItem[],
    songs: CalendarSongItem[],
): number {
    let h = 0;
    if (birthdays.length > 0) {
        h += birthdays.length * BIRTHDAY_BADGE_HEIGHT + Math.max(0, birthdays.length - 1) * BIRTHDAY_BADGE_GAP;
    }
    if (songs.length > 0) {
        if (h > 0) h += 6;
        if (songs.length <= 2) {
            h += songs.length * SINGLE_SONG_CARD_HEIGHT + Math.max(0, songs.length - 1) * SONG_CARD_GAP;
        } else {
            const shown = Math.min(songs.length, MAX_COMPACT_SONGS);
            const songRows = Math.ceil(shown / 2);
            h += songRows * COMPACT_SONG_CARD_HEIGHT + Math.max(0, songRows - 1) * SONG_CARD_GAP;
            if (songs.length > MAX_COMPACT_SONGS) {
                h += SONG_CARD_GAP + 28;
            }
        }
    }
    return h;
}

function computeRowHeights(data: CalendarMonthData): {
    rowHeights: number[];
    colBarsBottom: number[][];
} {
    const rowHeights: number[] = [];
    const colBarsBottom: number[][] = [];

    for (let row = 0; row < 6; row++) {
        const segments = data.weekSegments[row];
        const colLanes: number[] = Array(7).fill(0);
        for (const seg of segments) {
            for (let c = seg.colStart; c <= seg.colEnd; c++) {
                colLanes[c] = Math.max(colLanes[c], seg.lane + 1);
            }
        }

        const barsBottomForRow: number[] = [];
        let maxRowHeight = MIN_ROW_HEIGHT;
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            const laneCount = colLanes[col];
            const barsBottom = DATE_HEADER_HEIGHT + (laneCount > 0 ? laneCount * (BAR_HEIGHT + BAR_GAP) + 4 : 2);
            barsBottomForRow.push(barsBottom);

            const birthdays = data.birthdaysByDayUtc.get(cell.dayUtcMs) ?? [];
            const songs = data.songsByDayUtc.get(cell.dayUtcMs) ?? [];
            const dailyHeight = measureDailyCellContentHeight(birthdays, songs);
            const totalCellHeight = barsBottom + dailyHeight + (dailyHeight > 0 ? 12 : 8);
            if (totalCellHeight > maxRowHeight) {
                maxRowHeight = totalCellHeight;
            }
        }
        colBarsBottom.push(barsBottomForRow);
        rowHeights.push(maxRowHeight);
    }

    return { rowHeights, colBarsBottom };
}

function drawBoldText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    color: string,
    strokeWidth: number,
): void {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = strokeWidth;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
    ctx.restore();
}

function drawTodayBackground(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
): void {
    ctx.save();
    ctx.fillStyle = '#fdf8fa';
    ctx.fillRect(x, y, w, h);
    ctx.restore();
}

function drawTodayHeaderCapsule(
    ctx: CanvasRenderingContext2D,
    cx: number,
    rowY: number,
    label: string,
): void {
    const hx = cx + 7;
    const hy = rowY + 5;
    const hw = CELL_WIDTH - 14;
    const hh = 29;
    const radius = hh / 2;

    // Section-heading-matched gradient capsule banner
    ctx.save();
    ctx.shadowColor = 'rgba(255, 59, 114, 0.24)';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = guideGradient(ctx, hx, hy, hw, hh);
    roundedRectPath(ctx, hx, hy, hw, hh, radius);
    ctx.fill();
    ctx.restore();

    // Left bold white date numeral directly on capsule (no inner circle/pill wrapper)
    ctx.save();
    setFontStyle(ctx, 17.5, 'old');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawBoldText(ctx, label, hx + 13, hy + hh / 2 + 0.5, '#ffffff', 1.15);
    ctx.restore();

    // Right bold white TODAY label
    ctx.save();
    setFontStyle(ctx, 12.5, 'old');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    drawBoldText(ctx, 'TODAY', hx + hw - 13, hy + hh / 2 + 0.5, '#ffffff', 0.95);
    ctx.restore();
}

function drawWeekEventBar(
    ctx: CanvasRenderingContext2D,
    seg: CalendarWeekSegment,
    rowY: number,
    data: CalendarMonthData,
    assets: LoadedCalendarAssets,
): void {
    const color = seg.event.color ?? { bg: '#ebf5ff', border: '#1d6bff', text: '#0b46b8' };
    const leftMargin = seg.continuesLeft ? 3 : 8;
    const rightMargin = seg.continuesRight ? 3 : 8;
    const x = seg.colStart * CELL_WIDTH + leftMargin;
    const y = rowY + DATE_HEADER_HEIGHT + seg.lane * (BAR_HEIGHT + BAR_GAP);
    const width = (seg.colEnd - seg.colStart + 1) * CELL_WIDTH - leftMargin - rightMargin;
    const height = BAR_HEIGHT;

    const leftRadius = seg.continuesLeft ? 5 : 10;
    const rightRadius = seg.continuesRight ? 5 : 10;
    const radius: [number, number, number, number] = [leftRadius, rightRadius, rightRadius, leftRadius];

    const eventBandId = resolveEventSingleBandIconId(seg.event.characters);
    const eventBandIcon = eventBandId != null ? (assets.bandIcons.get(eventBandId) ?? null) : null;
    const barWatermarkOpts = { targetSize: 66, visibleWidthRatio: 0.72, topOffset: 6, alpha: 0.26 };

    drawCardSurfaceWithWatermark(
        ctx,
        x,
        y,
        width,
        height,
        radius,
        {
            fill: color.bg,
            borderColor: color.border,
            borderWidth: seg.event.isPredicted ? 2 : 1.5,
            dashed: seg.event.isPredicted,
            shadow: false,
        },
        eventBandIcon,
        barWatermarkOpts,
    );

    let contentLeft = x + 10;
    let contentRight = x + width - 10;

    // Left attribute icon (only when there is a single UP attribute; mixed/no attribute renders without icon)
    const attrName = getSingleEventAttribute(seg.event.attributes);
    const attrIcon = attrName ? assets.attributeIcons.get(attrName) : null;
    if (attrIcon && width > 140) {
        const iconSize = 20;
        ctx.drawImage(attrIcon, contentLeft, y + 7, iconSize, iconSize);
        contentLeft += iconSize + 6;
    }

    // Reserve watermark area before placing right bonus character icons on wider bars (>= 3 columns)
    const spanCols = seg.colEnd - seg.colStart + 1;
    if (spanCols >= 3 && seg.event.characters?.length) {
        const charIcons = seg.event.characters
            .slice(0, 5)
            .map((c) => assets.characterIcons.get(c.characterId))
            .filter((img): img is Image => img != null);
        if (charIcons.length > 0) {
            const avatarRightLimit = eventBandIcon
                ? Math.min(contentRight, x + width - Math.round(barWatermarkOpts.targetSize * barWatermarkOpts.visibleWidthRatio) - 6)
                : contentRight;
            const avatarSize = 26;
            const avatarGap = 3;
            const groupW = charIcons.length * avatarSize + (charIcons.length - 1) * avatarGap;
            if (avatarRightLimit - contentLeft > groupW + 170) {
                let ax = avatarRightLimit - groupW;
                const ay = y + (height - avatarSize) / 2;
                for (const icon of charIcons) {
                    ctx.drawImage(icon, ax, ay, avatarSize, avatarSize);
                    ax += avatarSize + avatarGap;
                }
                contentRight = avatarRightLimit - groupW - 10;
            }
        }
    }

    const availableTextW = Math.max(40, contentRight - contentLeft);
    const titlePrefix = `${seg.event.isPredicted ? '[预测] ' : ''}#${seg.event.eventId} `;
    const eventTitle = titlePrefix + resolveEventDisplayName(seg.event, data.server);

    const startLabel = seg.event.isPredicted
        ? formatShortUtcDate(seg.event.startDayUtc)
        : formatShortServerDate(seg.event.startAtMs, data.server);
    const endLabel = seg.event.isPredicted
        ? formatShortUtcDate(seg.event.endDayUtc)
        : formatShortServerDate(Math.max(seg.event.startAtMs, seg.event.endAtMs - 1), data.server);
    const metaText = `${startLabel} - ${endLabel} · ${seg.event.durationDays}天${seg.event.isPredicted ? ' (预测)' : ''}`;
    const barTextHalo = eventBandIcon ? { color: color.bg, width: 2.4 } : undefined;

    ctx.save();
    ctx.fillStyle = color.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 16px ${GUIDE_THEME.fontFamily}`;
    drawFittedText(ctx, eventTitle, contentLeft, y + 18, availableTextW, 0.85, barTextHalo);

    ctx.globalAlpha = 0.88;
    setFontStyle(ctx, 13, 'old');
    drawFittedText(ctx, metaText, contentLeft, y + 39, availableTextW, 0.88, barTextHalo);
    ctx.restore();
}

function drawBirthdayBadge(
    ctx: CanvasRenderingContext2D,
    item: CalendarBirthdayItem,
    x: number,
    y: number,
    width: number,
    server: Server,
    icon: Image | null,
    birthdayIcon: Image | null,
): void {
    const accentColor = item.character.colorCode || OFFICIAL_PINK;
    const birthdayFill = '#fff2f7';
    drawCardSurfaceWithWatermark(
        ctx,
        x,
        y,
        width,
        BIRTHDAY_BADGE_HEIGHT,
        10,
        {
            fill: birthdayFill,
            borderColor: 'rgba(243, 24, 100, 0.35)',
            borderWidth: 1.2,
            shadow: true,
        },
        birthdayIcon,
        { targetSize: 54, visibleWidthRatio: 0.76, topOffset: 4, alpha: 0.26 },
    );

    let textX = x + 10;
    if (icon) {
        const avatarSize = 34;
        const ay = y + (BIRTHDAY_BADGE_HEIGHT - avatarSize) / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(x + 8 + avatarSize / 2, y + BIRTHDAY_BADGE_HEIGHT / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(icon, x + 8, ay, avatarSize, avatarSize);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(x + 8 + avatarSize / 2, y + BIRTHDAY_BADGE_HEIGHT / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        textX = x + 8 + avatarSize + 8;
    }

    const priority: Server[] = [...new Set([server, Server.cn, Server.tw, Server.jp, Server.en])];
    let charName = '';
    for (const s of priority) {
        const candidate = item.character.characterName?.[s];
        if (typeof candidate === 'string' && candidate.trim()) {
            charName = candidate.trim();
            break;
        }
    }
    if (!charName) charName = `#${item.characterId}`;

    ctx.save();
    ctx.fillStyle = '#b81858';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 15px ${GUIDE_THEME.fontFamily}`;
    drawFittedText(
        ctx,
        `${charName} 生日`,
        textX,
        y + BIRTHDAY_BADGE_HEIGHT / 2,
        x + width - 8 - textX,
        0.85,
        birthdayIcon ? { color: birthdayFill, width: 2.5 } : undefined,
    );
    ctx.restore();
}

function drawCardSurfaceWithWatermark(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: CornerRadius,
    {
        fill = '#ffffff',
        borderColor = 'rgba(255, 59, 114, 0.24)',
        borderWidth = 1.2,
        dashed = false,
        shadow = true,
    }: {
        fill?: string;
        borderColor?: string;
        borderWidth?: number;
        dashed?: boolean;
        shadow?: boolean;
    },
    watermarkIcon: Image | null,
    watermarkOpts: { targetSize: number; visibleWidthRatio: number; topOffset: number; alpha?: number },
): void {
    if (!watermarkIcon) {
        drawRoundedBoxWithSoftShadow(ctx, x, y, width, height, radius, {
            fill,
            borderColor,
            borderWidth,
            dashed,
            shadow,
        });
        return;
    }

    drawRoundedBoxWithSoftShadow(ctx, x, y, width, height, radius, {
        fill,
        borderWidth: 0,
        shadow,
    });

    const inset = borderWidth / 2;
    const insetRadius: CornerRadius = typeof radius === 'number'
        ? Math.max(0, radius - inset)
        : (radius.map((v) => Math.max(0, v - inset)) as [number, number, number, number]);

    ctx.save();
    titleMatchedRoundedRectPath(
        ctx,
        x + inset,
        y + inset,
        width - borderWidth,
        height - borderWidth,
        insetRadius,
    );
    ctx.clip();

    const scale = Math.min(watermarkOpts.targetSize / watermarkIcon.width, watermarkOpts.targetSize / watermarkIcon.height);
    const drawW = Math.max(1, Math.round(watermarkIcon.width * scale));
    const drawH = Math.max(1, Math.round(watermarkIcon.height * scale));
    const iconX = x + width - Math.round(drawW * watermarkOpts.visibleWidthRatio);
    const iconY = y + watermarkOpts.topOffset;

    ctx.globalAlpha = watermarkOpts.alpha ?? 0.28;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(watermarkIcon, iconX, iconY, drawW, drawH);
    ctx.restore();

    if (borderWidth > 0) {
        ctx.save();
        titleMatchedRoundedRectPath(
            ctx,
            x + inset,
            y + inset,
            width - borderWidth,
            height - borderWidth,
            insetRadius,
        );
        ctx.lineWidth = borderWidth;
        ctx.strokeStyle = borderColor;
        if (dashed) {
            ctx.setLineDash([7, 5]);
            ctx.lineCap = 'round';
        }
        ctx.stroke();
        ctx.restore();
    }
}

function drawSingleSongCard(
    ctx: CanvasRenderingContext2D,
    song: CalendarSongItem,
    x: number,
    y: number,
    width: number,
    server: Server,
    jacket: Image | null,
    bandIcon: Image | null,
): void {
    drawCardSurfaceWithWatermark(
        ctx,
        x,
        y,
        width,
        SINGLE_SONG_CARD_HEIGHT,
        10,
        {
            fill: '#ffffff',
            borderColor: 'rgba(255, 59, 114, 0.24)',
            borderWidth: 1.2,
            shadow: true,
        },
        bandIcon,
        {
            targetSize: 64,
            visibleWidthRatio: 0.72,
            topOffset: 7,
            alpha: 0.28,
        },
    );

    const jacketSize = 42;
    const jx = x + 7;
    const jy = y + (SINGLE_SONG_CARD_HEIGHT - jacketSize) / 2;
    if (jacket) {
        drawRoundedImage(ctx, jacket, jx, jy, jacketSize, jacketSize, {
            radius: 7,
            shadow: true,
            border: true,
        });
    } else {
        drawRoundedBoxWithSoftShadow(ctx, jx, jy, jacketSize, jacketSize, 7, {
            fill: '#f7eef2',
            borderColor: GUIDE_THEME.border,
            shadow: false,
        });
    }

    const textX = jx + jacketSize + 8;
    const rightEdge = x + width - 6;
    const availW = rightEdge - textX;
    const songTitle = resolveSongDisplayTitle(song, server);
    const bandInfo = resolveSongBandInfo(song.bandId);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const idText = `ID: ${song.songId}`;
    ctx.fillStyle = GUIDE_THEME.primary;
    ctx.font = `700 13.5px ${GUIDE_THEME.fontFamily}`;
    const idWidth = ctx.measureText(idText).width;

    if (bandIcon) {
        drawFittedText(ctx, idText, textX, y + 17, availW - 2, 0.9, {
            color: 'rgba(255, 255, 255, 0.9)',
            width: 2.5,
        });
    } else {
        const fallbackLabel = bandInfo.type === 'icon' ? `#${bandInfo.iconBandId}` : bandInfo.label;
        const idMaxW = Math.min(availW, Math.max(46, idWidth));
        drawFittedText(ctx, idText, textX, y + 17, idMaxW, 0.9);

        setFontStyle(ctx, 11, 'old');
        const pillPadX = 5;
        const pillHeight = 18;
        const maxPillW = Math.max(30, rightEdge - (textX + Math.min(idWidth, idMaxW) + 5));
        const fittedBand = fitSingleLineText(ctx, fallbackLabel, Math.max(20, maxPillW - pillPadX * 2), 0.82);
        if (fittedBand.text) {
            const pillW = Math.min(maxPillW, fittedBand.renderedWidth + pillPadX * 2);
            const pillX = rightEdge - pillW;
            const pillY = y + 17 - pillHeight / 2;

            ctx.save();
            roundedRectPath(ctx, pillX, pillY, pillW, pillHeight, 5);
            ctx.fillStyle = '#f6eff3';
            ctx.fill();
            ctx.strokeStyle = 'rgba(255, 59, 114, 0.18)';
            ctx.lineWidth = 0.8;
            ctx.stroke();

            ctx.fillStyle = '#66585f';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            if (fittedBand.scale < 1) {
                ctx.translate(pillX + pillPadX, y + 17);
                ctx.scale(fittedBand.scale, 1);
                ctx.fillText(fittedBand.text, 0, 0);
            } else {
                ctx.fillText(fittedBand.text, pillX + pillPadX, y + 17);
            }
            ctx.restore();
        }
    }

    ctx.fillStyle = GUIDE_THEME.text;
    setFontStyle(ctx, 14, 'old');
    drawFittedText(
        ctx,
        songTitle,
        textX,
        y + 39,
        availW - 2,
        0.85,
        bandIcon ? { color: 'rgba(255, 255, 255, 0.92)', width: 2.6 } : undefined,
    );
    ctx.restore();
}

function drawCompactSongCard(
    ctx: CanvasRenderingContext2D,
    song: CalendarSongItem,
    x: number,
    y: number,
    width: number,
    server: Server,
    jacket: Image | null,
    bandIcon: Image | null,
): void {
    drawCardSurfaceWithWatermark(
        ctx,
        x,
        y,
        width,
        COMPACT_SONG_CARD_HEIGHT,
        9,
        {
            fill: '#ffffff',
            borderColor: 'rgba(255, 59, 114, 0.24)',
            borderWidth: 1.2,
            shadow: true,
        },
        bandIcon,
        {
            targetSize: 50,
            visibleWidthRatio: 0.70,
            topOffset: 6,
            alpha: 0.28,
        },
    );

    const jacketSize = 32;
    const jx = x + 5;
    const jy = y + (COMPACT_SONG_CARD_HEIGHT - jacketSize) / 2;
    if (jacket) {
        drawRoundedImage(ctx, jacket, jx, jy, jacketSize, jacketSize, {
            radius: 6,
            shadow: true,
            border: true,
        });
    } else {
        drawRoundedBoxWithSoftShadow(ctx, jx, jy, jacketSize, jacketSize, 6, {
            fill: '#f7eef2',
            borderColor: GUIDE_THEME.border,
            shadow: false,
        });
    }

    const textX = jx + jacketSize + 5;
    const rightEdge = x + width - 5;
    const availW = rightEdge - textX;
    const bandInfo = resolveSongBandInfo(song.bandId);
    const songTitle = resolveSongDisplayTitle(song, server);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = GUIDE_THEME.primary;
    ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;

    if (bandIcon) {
        drawFittedText(ctx, `#${song.songId}`, textX, y + 15, availW, 0.82, {
            color: 'rgba(255, 255, 255, 0.9)',
            width: 2.3,
        });

        ctx.fillStyle = GUIDE_THEME.text;
        setFontStyle(ctx, 11, 'old');
        drawFittedText(ctx, songTitle, textX, y + 33, availW, 0.85, {
            color: 'rgba(255, 255, 255, 0.92)',
            width: 2.4,
        });
    } else {
        drawFittedText(ctx, `#${song.songId}`, textX, y + 15, availW, 0.85);

        const fallbackLabel = bandInfo.type === 'icon' ? `#${bandInfo.iconBandId}` : bandInfo.label;
        ctx.fillStyle = '#66585f';
        setFontStyle(ctx, 11, 'old');
        drawFittedText(ctx, fallbackLabel, textX, y + 33, availW, 0.82);
    }
    ctx.restore();
}

function drawCellDailyItems(
    ctx: CanvasRenderingContext2D,
    cell: CalendarGridCell,
    rowY: number,
    barsBottomOffset: number,
    data: CalendarMonthData,
    assets: LoadedCalendarAssets,
): void {
    const birthdays = data.birthdaysByDayUtc.get(cell.dayUtcMs) ?? [];
    const songs = data.songsByDayUtc.get(cell.dayUtcMs) ?? [];
    if (birthdays.length === 0 && songs.length === 0) return;

    const padX = 8;
    const cellLeft = cell.col * CELL_WIDTH + padX;
    const innerWidth = CELL_WIDTH - padX * 2;
    let cursorY = rowY + barsBottomOffset;

    for (let i = 0; i < birthdays.length; i++) {
        const b = birthdays[i];
        drawBirthdayBadge(
            ctx,
            b,
            cellLeft,
            cursorY,
            innerWidth,
            data.server,
            assets.characterIcons.get(b.characterId) ?? null,
            assets.birthdayIcon,
        );
        cursorY += BIRTHDAY_BADGE_HEIGHT + (i < birthdays.length - 1 ? BIRTHDAY_BADGE_GAP : 0);
    }

    if (songs.length > 0) {
        if (birthdays.length > 0) cursorY += 6;

        if (songs.length <= 2) {
            for (let i = 0; i < songs.length; i++) {
                const s = songs[i];
                drawSingleSongCard(
                    ctx,
                    s,
                    cellLeft,
                    cursorY,
                    innerWidth,
                    data.server,
                    assets.songJackets.get(s.songId) ?? null,
                    assets.bandIcons.get(s.bandId) ?? null,
                );
                cursorY += SINGLE_SONG_CARD_HEIGHT + (i < songs.length - 1 ? SONG_CARD_GAP : 0);
            }
        } else {
            const colGap = 8;
            const compactW = Math.floor((innerWidth - colGap) / 2);
            const shown = songs.slice(0, MAX_COMPACT_SONGS);
            for (let i = 0; i < shown.length; i++) {
                const s = shown[i];
                const colIdx = i % 2;
                const rowIdx = Math.floor(i / 2);
                const sx = cellLeft + colIdx * (compactW + colGap);
                const sy = cursorY + rowIdx * (COMPACT_SONG_CARD_HEIGHT + SONG_CARD_GAP);
                drawCompactSongCard(
                    ctx,
                    s,
                    sx,
                    sy,
                    compactW,
                    data.server,
                    assets.songJackets.get(s.songId) ?? null,
                    assets.bandIcons.get(s.bandId) ?? null,
                );
            }
            const songRows = Math.ceil(shown.length / 2);
            cursorY += songRows * COMPACT_SONG_CARD_HEIGHT + Math.max(0, songRows - 1) * SONG_CARD_GAP;

            if (songs.length > MAX_COMPACT_SONGS) {
                cursorY += SONG_CARD_GAP;
                drawRoundedBoxWithSoftShadow(ctx, cellLeft, cursorY, innerWidth, 28, 8, {
                    fill: GUIDE_THEME.surfaceTint,
                    borderColor: GUIDE_THEME.border,
                    borderWidth: 1,
                    shadow: true,
                });
                ctx.save();
                ctx.fillStyle = GUIDE_THEME.primary;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                setFontStyle(ctx, 13, 'old');
                ctx.fillText(`等共 ${songs.length} 首曲目上架`, cellLeft + innerWidth / 2, cursorY + 14);
                ctx.restore();
            }
        }
    }
}

let birthdayWatermarkPromise: Promise<Image | null> | undefined;

function getBirthdayWatermarkIcon(): Promise<Image | null> {
    if (!birthdayWatermarkPromise) {
        const svgPath = path.join(assetsRootPath, 'res', 'icon', 'birthday.svg');
        birthdayWatermarkPromise = fs
            .readFile(svgPath)
            .then((svgBuf) => convertSvgToPngBuffer(svgBuf))
            .then((pngBuf) => loadImage(pngBuf))
            .catch(() => {
                birthdayWatermarkPromise = undefined;
                return null;
            });
    }
    return birthdayWatermarkPromise;
}

export function getSingleEventAttribute(attributes?: Array<{ attribute?: string }>): string | undefined {
    return attributes?.length === 1 ? attributes[0]?.attribute : undefined;
}

async function loadCalendarAssets(data: CalendarMonthData): Promise<LoadedCalendarAssets> {
    const limit = pLimit(10);

    const attrSet = new Set<string>();
    const charMap = new Map<number, CalendarBirthdayItem['character'] | null>();
    const bandIds = new Set<number>();
    for (const ev of data.events) {
        const attr = getSingleEventAttribute(ev.attributes);
        if (attr) attrSet.add(attr);
        const eventBandId = resolveEventSingleBandIconId(ev.characters);
        if (eventBandId != null) bandIds.add(eventBandId);
        for (const c of ev.characters ?? []) {
            if (!charMap.has(c.characterId)) {
                charMap.set(c.characterId, null);
            }
        }
    }
    for (const list of data.birthdaysByDayUtc.values()) {
        for (const b of list) {
            charMap.set(b.characterId, b.character);
        }
    }

    const songMap = new Map<number, CalendarSongItem>();
    for (const list of data.songsByDayUtc.values()) {
        const limitCount = Math.min(list.length, MAX_COMPACT_SONGS);
        for (let i = 0; i < limitCount; i++) {
            const s = list[i];
            if (!songMap.has(s.songId)) songMap.set(s.songId, s);
        }
    }

    const attributeIcons = new Map<string, Image | null>();
    const characterIcons = new Map<number, Image | null>();
    const songJackets = new Map<number, Image | null>();
    const bandIcons = new Map<number, Image | null>();

    for (const s of songMap.values()) {
        if (Number.isSafeInteger(s.bandId)) bandIds.add(s.bandId);
    }

    const serverIconPromise = getIcon(data.server).catch(() => null);
    const birthdayIconPromise = data.birthdaysByDayUtc.size > 0
        ? getBirthdayWatermarkIcon()
        : Promise.resolve(null);

    const attrPromises = [...attrSet].map((attr) =>
        limit(async () => {
            try {
                const icon = await new Attribute(attr).getIcon();
                attributeIcons.set(attr, icon);
            } catch {
                attributeIcons.set(attr, null);
            }
        }),
    );

    const charPromises = [...charMap.entries()].map(([charId, maybeChar]) =>
        limit(async () => {
            try {
                const charObj = maybeChar ?? new Character(charId);
                if (!charObj.isExist) {
                    characterIcons.set(charId, null);
                    return;
                }
                const icon = await charObj.getIcon();
                characterIcons.set(charId, icon);
            } catch {
                characterIcons.set(charId, null);
            }
        }),
    );

    const songPromises = [...songMap.values()].map((songEntry) =>
        limit(async () => {
            try {
                const songObj = new Song(songEntry.songId);
                if (!songObj.isExist) {
                    songJackets.set(songEntry.songId, null);
                    return;
                }
                const jacketServer = getServerByPriority(songObj.publishedAt, [data.server, Server.jp, Server.cn]);
                const jacket = await songObj.getSongJacketImage(
                    jacketServer != null ? [jacketServer, data.server, Server.jp, Server.cn] : [data.server, Server.jp, Server.cn],
                );
                songJackets.set(songEntry.songId, jacket);
            } catch {
                songJackets.set(songEntry.songId, null);
            }
        }),
    );

    const bandPromises = [...bandIds].map((bandId) =>
        limit(async () => {
            const info = resolveSongBandInfo(bandId);
            try {
                if (info.type === 'icon') {
                    bandIcons.set(bandId, await getBandIcon(info.iconBandId));
                } else {
                    bandIcons.set(bandId, null);
                }
            } catch {
                bandIcons.set(bandId, null);
            }
        }),
    );

    const [serverIcon, birthdayIcon] = await Promise.all([
        serverIconPromise,
        birthdayIconPromise,
        ...attrPromises,
        ...charPromises,
        ...songPromises,
        ...bandPromises,
    ]);

    return { serverIcon, attributeIcons, characterIcons, songJackets, bandIcons, birthdayIcon };
}

export async function renderCalendarContentCanvas(data: CalendarMonthData): Promise<Canvas> {
    const assets = await loadCalendarAssets(data);
    const { rowHeights, colBarsBottom } = computeRowHeights(data);
    const totalGridHeight = rowHeights.reduce((sum, h) => sum + h, 0);
    const gridTopY = HEADER_BAR_HEIGHT + WEEKDAY_ROW_HEIGHT;
    const totalHeight = gridTopY + totalGridHeight + 8;

    const canvas = new Canvas(CANVAS_WIDTH, totalHeight);
    const ctx = canvas.getContext('2d');

    ctx.save();
    ctx.translate(GRID_GUTTER_X, 0);

    drawHeaderBar(ctx, data, assets.serverIcon);
    drawWeekdayHeaderRow(ctx, HEADER_BAR_HEIGHT);

    // Subtle drop shadow under the 7x6 calendar grid (matching official .p-schedule-content__calendar-body)
    ctx.save();
    ctx.fillStyle = 'rgba(233, 197, 197, 0.24)';
    roundedRectPath(ctx, 2, gridTopY + 6, GRID_WIDTH, totalGridHeight, 16);
    ctx.fill();
    ctx.restore();

    // Clip and paint the 7x6 grid body
    ctx.save();
    roundedRectPath(ctx, 0, gridTopY, GRID_WIDTH, totalGridHeight, 16);
    ctx.clip();

    ctx.fillStyle = '#fdfdfd';
    ctx.fillRect(0, gridTopY, GRID_WIDTH, totalGridHeight);

    let rowY = gridTopY;
    for (let row = 0; row < 6; row++) {
        const rh = rowHeights[row];

        // Cell backgrounds (today & out-of-month tint)
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            const cx = col * CELL_WIDTH;
            if (cell.isToday) {
                drawTodayBackground(ctx, cx, rowY, CELL_WIDTH, rh);
            } else if (!cell.isCurrentMonth) {
                ctx.save();
                ctx.fillStyle = '#f8f9fb';
                ctx.fillRect(cx, rowY, CELL_WIDTH, rh);
                ctx.restore();
            }
        }

        // Cell grid lines
        ctx.save();
        ctx.strokeStyle = GRID_BORDER_COLOR;
        ctx.lineWidth = 1;
        if (row > 0) {
            ctx.beginPath();
            ctx.moveTo(0, rowY + 0.5);
            ctx.lineTo(GRID_WIDTH, rowY + 0.5);
            ctx.stroke();
        }
        for (let col = 1; col < 7; col++) {
            const lineX = col * CELL_WIDTH + 0.5;
            ctx.beginPath();
            ctx.moveTo(lineX, rowY);
            ctx.lineTo(lineX, rowY + rh);
            ctx.stroke();
        }
        ctx.restore();

        // Date numbers (top-left of each cell)
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            const cx = col * CELL_WIDTH;
            const label = cell.day === 1 && !cell.isCurrentMonth ? `${cell.month}/1` : String(cell.day);
            ctx.save();
            if (cell.isToday) {
                drawTodayHeaderCapsule(ctx, cx, rowY, label);
            } else {
                if (!cell.isCurrentMonth) ctx.globalAlpha = 0.34;
                ctx.fillStyle = getDateTextColor(col);
                ctx.font = `600 20px ${GUIDE_THEME.fontFamily}`;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(label, cx + 12, rowY + 10);
            }
            ctx.restore();
        }

        // Week-level connected event bars
        for (const seg of data.weekSegments[row]) {
            drawWeekEventBar(ctx, seg, rowY, data, assets);
        }

        // Per-day birthdays & song release cards
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            drawCellDailyItems(ctx, cell, rowY, colBarsBottom[row][col], data, assets);
        }

        rowY += rh;
    }

    ctx.restore();

    // Outer 1px border around the 7x6 grid
    ctx.save();
    roundedRectPath(ctx, 0.5, gridTopY + 0.5, GRID_WIDTH - 1, totalGridHeight - 1, 16);
    ctx.strokeStyle = GRID_BORDER_COLOR;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.restore(); // exit GRID_GUTTER_X translation

    // Week continuation chevrons placed in the outer gutters so they never cover band watermarks
    let gutterRowY = gridTopY;
    for (let row = 0; row < 6; row++) {
        for (const seg of data.weekSegments[row]) {
            const barCenterY = gutterRowY + DATE_HEADER_HEIGHT + seg.lane * (BAR_HEIGHT + BAR_GAP) + BAR_HEIGHT / 2;
            const chevronColor = seg.event.color?.border ?? '#1d6bff';
            if (seg.continuesLeft) {
                drawBarContinuationChevron(ctx, GRID_GUTTER_X - 8.5, barCenterY, 'left', chevronColor);
            }
            if (seg.continuesRight) {
                drawBarContinuationChevron(ctx, GRID_GUTTER_X + GRID_WIDTH + 8.5, barCenterY, 'right', chevronColor);
            }
        }
        gutterRowY += rowHeights[row];
    }

    return canvas;
}

export async function drawEventCalendar(
    mainServer: Server,
    year: number,
    month: number,
    useEasyBG: boolean = true,
    compress: boolean = true,
    now: number = Date.now(),
): Promise<Array<Buffer | string>> {
    const data = await buildCalendarMonthData(year, month, mainServer, now);
    const serverName = serverNameFullList[mainServer] ?? Server[mainServer];
    const ymHeading = `${year}年${month}月`;

    const [titleCanvas, calendarContent] = await Promise.all([
        drawTitle('活动日历', `${serverName} · ${ymHeading}`, { allowSubtitleOverflow: true }),
        renderCalendarContentCanvas(data),
    ]);

    const mainBlock = await drawDatablock({
        list: [calendarContent],
        topLeftText: `${serverName}活动日程 · ${year}.${String(month).padStart(2, '0')}`,
        contentPadding: { horizontal: CARD_PADDING - GRID_GUTTER_X, vertical: CARD_PADDING },
    });

    const buffer = await outputFinalBuffer({
        imageList: [titleCanvas, mainBlock],
        useEasyBG,
        compress,
        releaseCanvasAfterEncode: true,
    });

    return [buffer];
}
