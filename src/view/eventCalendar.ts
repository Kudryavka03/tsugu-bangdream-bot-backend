import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas';
import pLimit from 'p-limit';
import { drawCardIcon } from '@/components/card';
import { runWithRenderScope } from '@/image/renderScope';
import { drawDatablock } from '@/components/dataBlock';
import { drawTips } from '@/components/tips';
import { drawScheduleTitle } from '@/components/title';
import { getDateByServerTimezone, getServerUtcOffset } from '@/components/list/time';
import { assetsRootPath, serverNameFullList } from '@/config';
import { outputFinalCanv } from '@/image/output';
import { drawCrispImage } from '@/image/resample';
import { loadSizedSvgImage } from '@/image/utils';
import {
    CornerRadius,
    roundedRectPath,
    titleMatchedRoundedRectPath,
} from '@/image/surfaceShadow';
import { measureCtxTextWidth, setFontStyle } from '@/image/text';
import { GUIDE_THEME, drawGuideStar, guideGradient } from '@/image/theme';
import { Attribute } from '@/types/Attribute';
import { getBandIcon } from '@/types/Band';
import { Card } from '@/types/Card';
import { Character } from '@/types/Character';
import {
    buildCalendarMonthData,
    CalendarBirthdayItem,
    CalendarCardItem,
    CalendarEventItem,
    CalendarGridCell,
    CalendarHolidayItem,
    CalendarMonthData,
    CalendarSongItem,
    CalendarSpecialSongItem,
    CalendarWeekSegment,
    resolveCalendarEventTypeLabel,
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

const BIRTHDAY_BADGE_HEIGHT = 54;
const BIRTHDAY_BADGE_GAP = 6;
const SINGLE_SONG_CARD_HEIGHT = 54;
const COMPACT_SONG_CARD_HEIGHT = 46;
const SONG_CARD_GAP = 6;
const MAX_COMPACT_SONGS = 8;
const MAX_CALENDAR_CARDS_PER_DAY = 12;
export const CALENDAR_RENDER_SCALE = 1.5;
const SERVER_ICON_HEIGHT = 34;
const ATTRIBUTE_ICON_SIZE = 20;
const EVENT_WATERMARK_SIZE = 66;
const BIRTHDAY_WATERMARK_SIZE = 60;
const SINGLE_SONG_WATERMARK_SIZE = 64;
const COMPACT_SONG_WATERMARK_SIZE = 50;
const CARD_ICON_SIZE = 62;

const CN_WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'] as const;
const JP_WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'] as const;
const CN_WEEKDAY_FULL_NAMES = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;

export function getWeekdayLabels(server: Server): readonly string[] {
    return server === Server.jp ? JP_WEEKDAY_LABELS : CN_WEEKDAY_LABELS;
}

export function formatCalendarGeneratedTips(nowMs: number, server: Server): string {
    const d = getDateByServerTimezone(nowMs, server);
    const utcOffset = getServerUtcOffset(server);
    const tzText = `UTC${utcOffset >= 0 ? `+${utcOffset}` : utcOffset}`;
    const dow = d.getUTCDay();
    const weekdayName = CN_WEEKDAY_FULL_NAMES[dow];
    const weekdaySuffix = server === Server.jp ? `${weekdayName}（${JP_WEEKDAY_LABELS[dow]}）` : weekdayName;
    const pad2 = (n: number) => String(n).padStart(2, '0');
    return `生成时间：${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${weekdaySuffix} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} (${tzText})`;
}

function calendarPixels(logicalSize: number): number {
    return Math.max(1, Math.round(logicalSize * CALENDAR_RENDER_SCALE));
}

function drawCalendarImage(
    ctx: CanvasRenderingContext2D,
    source: Image,
    x: number,
    y: number,
    width: number,
    height: number,
): void {
    const transform = ctx.currentTransform;
    const physX = Math.round(x * transform.a + transform.e);
    const physY = Math.round(y * transform.d + transform.f);
    const physW = Math.max(1, Math.round(width * transform.a));
    const physH = Math.max(1, Math.round(height * transform.d));
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawCrispImage(ctx, source, physX, physY, physW, physH);
    ctx.restore();
}

function drawAlignedRoundedCalendarThumb(
    ctx: CanvasRenderingContext2D,
    source: Image | Canvas,
    x: number,
    y: number,
    size: number,
    {
        radius,
        titleMatched = false,
        shadow = false,
        border = false,
        borderColor = GUIDE_THEME.border,
    }: {
        radius: number;
        titleMatched?: boolean;
        shadow?: boolean;
        border?: boolean;
        borderColor?: string;
    },
): { snappedX: number; snappedY: number; snappedSize: number } {
    const m = ctx.currentTransform;
    const scaleX = m.a || CALENDAR_RENDER_SCALE;
    const scaleY = m.d || CALENDAR_RENDER_SCALE;
    const physSize = Math.max(1, Math.round(size * scaleX));
    const physX = Math.round(x * scaleX + m.e);
    const physY = Math.round(y * scaleY + m.f);

    const sx = (physX - m.e) / scaleX;
    const sy = (physY - m.f) / scaleY;
    const sw = physSize / scaleX;
    const sh = physSize / scaleY;
    const pathFn = titleMatched ? titleMatchedRoundedRectPath : roundedRectPath;

    if (shadow) {
        ctx.save();
        ctx.fillStyle = 'rgba(150, 0, 51, 0.09)';
        pathFn(ctx, sx + 1, sy + 2, sw, sh, radius);
        ctx.fill();
        ctx.fillStyle = 'rgba(150, 0, 51, 0.045)';
        pathFn(ctx, sx + 2, sy + 4, sw, sh, radius);
        ctx.fill();
        ctx.restore();
    }

    ctx.save();
    pathFn(ctx, sx, sy, sw, sh, radius);
    ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (source instanceof Canvas) {
        // Card icons are already rendered at the exact physical size.
        ctx.drawCanvas(source, physX, physY);
    } else {
        drawCrispImage(ctx, source, physX, physY, physSize, physSize);
    }
    ctx.restore();

    if (border) {
        ctx.save();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1;
        pathFn(ctx, sx + 0.5, sy + 0.5, sw - 1, sh - 1, Math.max(0, radius - 0.5));
        ctx.stroke();
        ctx.restore();
    }

    return { snappedX: sx, snappedY: sy, snappedSize: sw };
}
const OFFICIAL_PINK = '#f31864';
const GRID_BORDER_COLOR = '#e1e5e5';
const SUNDAY_COLOR = '#e74566';
const SATURDAY_COLOR = '#3c9bff';
const WEEKDAY_COLOR = '#222222';
const SPECIAL_SURFACE_FILL = '#fdf3fa';
const SPECIAL_BORDER_COLOR = 'rgba(218, 62, 162, 0.44)';
const SPECIAL_JACKET_BORDER_COLOR = 'rgba(218, 62, 162, 0.30)';
const SPECIAL_ACCENT_TEXT = '#a8267d';
const SPECIAL_TITLE_HALO = 'rgba(253, 243, 250, 0.94)';

const CN_HOLIDAY_DATE_COLOR = '#e12d52';
const CN_HOLIDAY_PILL_FILL = 'rgba(244, 63, 94, 0.11)';
const CN_HOLIDAY_PILL_BORDER = 'rgba(244, 63, 94, 0.28)';
const CN_HOLIDAY_PILL_TEXT = '#d4264b';

const CN_WORKDAY_DATE_COLOR = '#4b5563';

const INTL_FESTIVAL_PILL_FILL = '#fff1f6';
const INTL_FESTIVAL_PILL_BORDER = 'rgba(243, 24, 100, 0.22)';
const INTL_FESTIVAL_PILL_TEXT = '#c42760';

interface LoadedCalendarAssets {
    serverIcon: Image | null;
    attributeIcons: Map<string, Image | null>;
    characterIcons: Map<number, Image | null>;
    songJackets: Map<number, Image | null>;
    bandIcons: Map<number, Map<number, Image>>;
    birthdayIcon: Image | null;
    cardIcons: Map<number, Canvas | null>;
}

function getDateTextColor(col: number): string {
    if (col === 0) return SUNDAY_COLOR;
    if (col === 6) return SATURDAY_COLOR;
    return WEEKDAY_COLOR;
}

function getCellDateTextColor(col: number, holiday?: CalendarHolidayItem): string {
    if (holiday?.kind === 'cn_holiday') return CN_HOLIDAY_DATE_COLOR;
    if (holiday?.kind === 'cn_workday') return CN_WORKDAY_DATE_COLOR;
    return getDateTextColor(col);
}

function resolveEventDisplayName(event: CalendarEventItem, mainServer: Server): string {
    const priority: Server[] = [...new Set([mainServer, Server.cn, Server.tw, Server.jp, Server.en, Server.kr])];
    for (const s of priority) {
        const name = event.eventName?.[s];
        if (typeof name === 'string' && name.trim()) return name.trim();
    }
    return `活动 #${event.eventId}`;
}

function resolveSongDisplayTitle(
    song: { songId: number; musicTitle: Array<string | null> },
    mainServer: Server,
): string {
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
    const fullWidth = measureCtxTextWidth(ctx, clean);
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
        if (measureCtxTextWidth(ctx, candidate) <= maxWidth) {
            best = candidate;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return { text: best, scale: 1, renderedWidth: measureCtxTextWidth(ctx, best) };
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
        dashPattern = [7, 5],
        shadow = true,
    }: {
        fill?: string;
        borderColor?: string;
        borderWidth?: number;
        dashed?: boolean;
        dashPattern?: number[];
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
            ctx.setLineDash(dashPattern);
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
        const iconH = SERVER_ICON_HEIGHT;
        const iconW = Math.round((serverIcon.width / serverIcon.height) * iconH);
        drawCalendarImage(ctx, serverIcon, leftX, centerY - iconH / 2, iconW, iconH);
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

    // Center: bang-dream.com/schedule style YYYY.MM
    ctx.save();
    const ymText = `${year}.${String(month).padStart(2, '0')}`;
    setFontStyle(ctx, 44, 'old');
    ctx.font = `700 44px ${GUIDE_THEME.fontFamily}`;
    ctx.fillStyle = OFFICIAL_PINK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ymText, centerX, centerY + 1);
    ctx.restore();

    // Right: compact legend
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';

    const legendItems: Array<{
        label: string;
        kind: 'official' | 'predicted' | 'birthday' | 'song' | 'special' | 'card' | 'holiday' | 'workday';
    }> = [
        { label: '官方活动', kind: 'official' },
        { label: '预测档期', kind: 'predicted' },
        { label: '成员生日', kind: 'birthday' },
        { label: '歌曲上架', kind: 'song' },
        { label: 'SP谱面', kind: 'special' },
        { label: '新增卡牌', kind: 'card' },
    ];
    if (server === Server.cn) {
        legendItems.push(
            { label: '休假', kind: 'holiday' },
            { label: '调休', kind: 'workday' },
        );
    }

    const isCompactLegend = legendItems.length > 6;
    setFontStyle(ctx, isCompactLegend ? 15 : 17, 'old');
    const gap = isCompactLegend ? 8 : 11;
    const iconBoxSize = isCompactLegend ? 18 : 19;
    const labelGap = isCompactLegend ? 4 : 5;
    const itemWidths = legendItems.map((item) => iconBoxSize + labelGap + measureCtxTextWidth(ctx, item.label));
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
        } else if (item.kind === 'special') {
            drawRoundedBoxWithSoftShadow(ctx, lx, iy, iconBoxSize, iconBoxSize, 5, {
                fill: SPECIAL_SURFACE_FILL,
                borderColor: 'rgba(218, 62, 162, 0.58)',
                borderWidth: 1.3,
                shadow: true,
            });
            ctx.save();
            ctx.fillStyle = '#c82b92';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `700 9.5px ${GUIDE_THEME.fontFamily}`;
            ctx.fillText('SP', lx + iconBoxSize / 2, centerY + 0.5);
            ctx.restore();
        } else if (item.kind === 'card') {
            drawRoundedBoxWithSoftShadow(ctx, lx, iy, iconBoxSize, iconBoxSize, 5, {
                fill: '#fff4f8',
                borderColor: 'rgba(255, 59, 114, 0.45)',
                borderWidth: 1.2,
                shadow: true,
            });
            drawGuideStar(ctx, lx + iconBoxSize / 2, centerY + 0.5, 5.0, OFFICIAL_PINK, false);
        } else if (item.kind === 'holiday') {
            drawCnScheduleSquareBadge(ctx, '休', lx, iy, iconBoxSize, 5, 11);
        } else if (item.kind === 'workday') {
            drawCnScheduleSquareBadge(ctx, '班', lx, iy, iconBoxSize, 5, 11);
        } else {
            drawRoundedBoxWithSoftShadow(ctx, lx, iy, iconBoxSize, iconBoxSize, 5, {
                fill: '#ffffff',
                borderColor: 'rgba(255, 59, 114, 0.35)',
                borderWidth: 1.2,
                shadow: true,
            });
        }

        ctx.fillStyle = GUIDE_THEME.muted;
        ctx.fillText(item.label, lx + iconBoxSize + labelGap, centerY);
        lx += itemWidths[i] + gap;
    }
    ctx.restore();
}

function drawWeekdayHeaderRow(ctx: CanvasRenderingContext2D, y: number, server: Server): void {
    const labels = getWeekdayLabels(server);
    ctx.save();
    setFontStyle(ctx, 20, 'old');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cy = y + WEEKDAY_ROW_HEIGHT / 2;
    for (let col = 0; col < 7; col++) {
        ctx.fillStyle = getDateTextColor(col);
        ctx.fillText(labels[col], col * CELL_WIDTH + CELL_WIDTH / 2, cy);
    }
    ctx.restore();
}

interface CardGridLayout {
    cols: number;
    iconSize: number;
    colGap: number;
    rowGap: number;
    showId: boolean;
    idHeight: number;
    shownCount: number;
}

const CARD_GROUP_TOP_PAD = 5;
const CARD_GROUP_HEADER_HEIGHT = 20;
const CARD_GROUP_HEADER_GAP = 4;
const CARD_GROUP_BOTTOM_PAD = 6;
const CARD_GROUP_FOOTER_GAP = 5;
const CARD_GROUP_FOOTER_HEIGHT = 20;

function getCardGridLayout(count: number): CardGridLayout {
    return {
        cols: 3,
        iconSize: CARD_ICON_SIZE,
        colGap: 5,
        rowGap: 5,
        showId: true,
        idHeight: 13,
        shownCount: Math.min(count, MAX_CALENDAR_CARDS_PER_DAY),
    };
}

function measureCardReleaseGroupHeight(cards: CalendarCardItem[]): number {
    if (cards.length === 0) return 0;
    const layout = getCardGridLayout(cards.length);
    const gridRows = Math.ceil(layout.shownCount / layout.cols);
    const itemHeight = layout.iconSize + (layout.showId ? layout.idHeight : 0);
    let h = CARD_GROUP_TOP_PAD + CARD_GROUP_HEADER_HEIGHT + CARD_GROUP_HEADER_GAP;
    h += gridRows * itemHeight + Math.max(0, gridRows - 1) * layout.rowGap;
    if (cards.length > layout.shownCount) {
        h += CARD_GROUP_FOOTER_GAP + CARD_GROUP_FOOTER_HEIGHT;
    }
    h += CARD_GROUP_BOTTOM_PAD;
    return h;
}

export function measureSongCardListHeight(count: number): number {
    if (count <= 0) return 0;
    if (count <= 2) {
        return count * SINGLE_SONG_CARD_HEIGHT + Math.max(0, count - 1) * SONG_CARD_GAP;
    }
    const shown = Math.min(count, MAX_COMPACT_SONGS);
    const hasLeadingSingle = shown % 2 === 1;
    const compactCount = hasLeadingSingle ? shown - 1 : shown;
    const compactRows = compactCount / 2;
    let h = 0;
    if (hasLeadingSingle) {
        h += SINGLE_SONG_CARD_HEIGHT + (compactRows > 0 ? SONG_CARD_GAP : 0);
    }
    if (compactRows > 0) {
        h += compactRows * COMPACT_SONG_CARD_HEIGHT + Math.max(0, compactRows - 1) * SONG_CARD_GAP;
    }
    if (count > MAX_COMPACT_SONGS) {
        h += SONG_CARD_GAP + 28;
    }
    return h;
}

function measureDailyCellContentHeight(
    birthdays: CalendarBirthdayItem[],
    songs: CalendarSongItem[],
    specialSongs: CalendarSpecialSongItem[],
    cards: CalendarCardItem[],
): number {
    let h = 0;
    if (birthdays.length > 0) {
        h += birthdays.length * BIRTHDAY_BADGE_HEIGHT + Math.max(0, birthdays.length - 1) * BIRTHDAY_BADGE_GAP;
    }
    if (songs.length > 0) {
        if (h > 0) h += 6;
        h += measureSongCardListHeight(songs.length);
    }
    if (specialSongs.length > 0) {
        if (h > 0) h += 6;
        h += measureSongCardListHeight(specialSongs.length);
    }
    if (cards.length > 0) {
        if (h > 0) h += 6;
        h += measureCardReleaseGroupHeight(cards);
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
            const specialSongs = data.specialSongsByDayUtc?.get(cell.dayUtcMs) ?? [];
            const cards = data.cardsByDayUtc.get(cell.dayUtcMs) ?? [];
            const dailyHeight = measureDailyCellContentHeight(birthdays, songs, specialSongs, cards);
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
    holiday?: CalendarHolidayItem,
): void {
    if (holiday?.isCnOffDay) {
        drawCnHolidayCellBackground(ctx, x, y, w, h, true);
        return;
    }
    ctx.save();
    ctx.fillStyle = holiday?.isCnWorkday ? '#f6f3f8' : '#fdf8fa';
    ctx.fillRect(x, y, w, h);
    ctx.restore();
}

function drawCnHolidayCellBackground(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    isCurrentMonth: boolean,
): void {
    ctx.save();
    if (!isCurrentMonth) ctx.globalAlpha = 0.42;
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, '#ffe8ed');
    grad.addColorStop(0.48, '#fff3f5');
    grad.addColorStop(1, '#fff9f8');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
}

function drawCnWorkdayCellBackground(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    isCurrentMonth: boolean,
): void {
    ctx.save();
    if (!isCurrentMonth) ctx.globalAlpha = 0.42;
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, '#ebeff5');
    grad.addColorStop(0.55, '#f3f5fa');
    grad.addColorStop(1, '#f8f9fc');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
}

function drawCnCellTopRibbon(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    kind: 'cn_holiday' | 'cn_workday',
    isCurrentMonth: boolean,
): void {
    ctx.save();
    if (!isCurrentMonth) ctx.globalAlpha = 0.42;
    if (kind === 'cn_holiday') {
        const grad = ctx.createLinearGradient(x, y, x + w, y);
        grad.addColorStop(0, '#f43f5e');
        grad.addColorStop(1, '#fb7185');
        ctx.fillStyle = grad;
    } else {
        ctx.fillStyle = '#7b8aa1';
    }
    ctx.fillRect(x, y, w, 3);
    ctx.restore();
}

function drawCnScheduleSquareBadge(
    ctx: CanvasRenderingContext2D,
    badge: '休' | '班',
    x: number,
    y: number,
    size: number,
    radius: number,
    fontSize: number,
): void {
    ctx.save();
    if (badge === '休') {
        ctx.shadowColor = 'rgba(244, 63, 94, 0.24)';
        ctx.shadowBlur = 3;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 1.5;
        const grad = ctx.createLinearGradient(x, y, x + size, y + size);
        grad.addColorStop(0, '#f43f5e');
        grad.addColorStop(1, '#ff6877');
        ctx.fillStyle = grad;
    } else {
        ctx.shadowColor = 'rgba(71, 85, 105, 0.18)';
        ctx.shadowBlur = 2.5;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 1.5;
        const grad = ctx.createLinearGradient(x, y, x + size, y + size);
        grad.addColorStop(0, '#64748b');
        grad.addColorStop(1, '#7d8ca3');
        ctx.fillStyle = grad;
    }
    roundedRectPath(ctx, x, y, size, size, radius);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${fontSize}px ${GUIDE_THEME.fontFamily}`;
    ctx.fillText(badge, x + size / 2, y + size / 2 + 0.5);
    ctx.restore();
}

function drawFestivalNamePill(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    centerY: number,
    maxWidth: number,
    variant: 'cn_holiday' | 'international' | 'today',
): void {
    const isCnHoliday = variant === 'cn_holiday';
    const isToday = variant === 'today';
    const height = isToday ? 18 : isCnHoliday ? 20 : 19;
    const padX = isToday ? 6 : isCnHoliday ? 7 : 6.5;
    const fontSize = isToday ? 11 : 11.5;
    const minPillW = padX * 2 + 12;
    if (maxWidth < minPillW) return;

    ctx.save();
    ctx.font = `${isCnHoliday || isToday ? 700 : 600} ${fontSize}px ${GUIDE_THEME.fontFamily}`;
    const fitted = fitSingleLineText(ctx, text, maxWidth - padX * 2, 0.84);
    if (!fitted.text) {
        ctx.restore();
        return;
    }

    const pillW = Math.min(maxWidth, fitted.renderedWidth + padX * 2);
    const pillY = centerY - height / 2;
    roundedRectPath(ctx, x, pillY, pillW, height, height / 2);

    if (isToday) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
    } else if (isCnHoliday) {
        ctx.fillStyle = CN_HOLIDAY_PILL_FILL;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = CN_HOLIDAY_PILL_BORDER;
        ctx.stroke();
        ctx.fillStyle = CN_HOLIDAY_PILL_TEXT;
    } else {
        ctx.fillStyle = INTL_FESTIVAL_PILL_FILL;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = INTL_FESTIVAL_PILL_BORDER;
        ctx.stroke();
        ctx.fillStyle = INTL_FESTIVAL_PILL_TEXT;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (fitted.scale < 1) {
        ctx.translate(x + padX, centerY + 0.5);
        ctx.scale(fitted.scale, 1);
        ctx.fillText(fitted.text, 0, 0);
    } else {
        ctx.fillText(fitted.text, x + padX, centerY + 0.5);
    }
    ctx.restore();
}

function drawTodayHeaderCapsule(
    ctx: CanvasRenderingContext2D,
    cx: number,
    rowY: number,
    label: string,
    holiday?: CalendarHolidayItem,
): void {
    const hx = cx + 7;
    const hy = rowY + 5;
    const hw = CELL_WIDTH - 14;
    const hh = 29;
    const radius = hh / 2;
    const capsuleCenterY = hy + hh / 2;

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
    drawBoldText(ctx, label, hx + 13, capsuleCenterY + 0.5, '#ffffff', 1.15);
    const labelW = measureCtxTextWidth(ctx, label);
    ctx.restore();

    // Right: optional inverted mini 休/班 badge + bold white TODAY label
    const hasBadge = Boolean(holiday?.badge);
    let todayRightX = hx + hw - 13;
    if (holiday?.badge) {
        const badgeSize = 18;
        const bx = hx + hw - 6 - badgeSize;
        const by = capsuleCenterY - badgeSize / 2;
        ctx.save();
        roundedRectPath(ctx, bx, by, badgeSize, badgeSize, 5);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.fill();
        ctx.fillStyle = holiday.badge === '休' ? CN_HOLIDAY_DATE_COLOR : '#475569';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 11px ${GUIDE_THEME.fontFamily}`;
        ctx.fillText(holiday.badge, bx + badgeSize / 2, capsuleCenterY + 0.5);
        ctx.restore();
        todayRightX = bx - 5;
    }

    ctx.save();
    setFontStyle(ctx, 12.5, 'old');
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    drawBoldText(ctx, 'TODAY', todayRightX, capsuleCenterY + 0.5, '#ffffff', 0.95);
    const todayW = measureCtxTextWidth(ctx, 'TODAY');
    ctx.restore();

    if (holiday?.name) {
        const pillX = hx + 13 + labelW + 6;
        const maxPillW = (hasBadge ? todayRightX - todayW - 6 : todayRightX - todayW - 6) - pillX;
        drawFestivalNamePill(ctx, holiday.name, pillX, capsuleCenterY, maxPillW, 'today');
    }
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
    const eventBandIcon = assets.bandIcons.get(eventBandId)?.get(EVENT_WATERMARK_SIZE) ?? null;
    const barWatermarkOpts = { targetSize: EVENT_WATERMARK_SIZE, visibleWidthRatio: 0.72, topOffset: 6, alpha: 0.26 };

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

    const barLeft = x + 10;
    let contentLeft = barLeft;
    let contentRight = x + width - 10;

    // Left attribute icon (only when there is a single UP attribute; mixed/no attribute renders without icon)
    const attrName = getSingleEventAttribute(seg.event.attributes);
    const attrIcon = attrName ? assets.attributeIcons.get(attrName) : null;
    if (attrIcon && width > 140) {
        const iconSize = ATTRIBUTE_ICON_SIZE;
        drawCalendarImage(ctx, attrIcon, contentLeft, y + 7, iconSize, iconSize);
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
                    drawCalendarImage(ctx, icon, ax, ay, avatarSize, avatarSize);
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
    const metaText = `${startLabel}～${endLabel} · ${seg.event.durationDays}天${seg.event.isPredicted ? ' (预测)' : ''}`;
    const barTextHalo = eventBandIcon ? { color: color.bg, width: 2.4 } : undefined;
    const line2CenterY = y + 39;

    ctx.save();
    ctx.fillStyle = color.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 16px ${GUIDE_THEME.fontFamily}`;
    drawFittedText(ctx, eventTitle, contentLeft, y + 18, availableTextW, 0.85, barTextHalo);

    let metaLeft = contentLeft;
    const eventTypeLabel = resolveCalendarEventTypeLabel(seg.event.eventType);
    if (eventTypeLabel) {
        const pillX = barLeft;
        const pillH = 17;
        const pillPadX = 5.5;
        const pillY = line2CenterY - pillH / 2;
        const maxPillW = Math.min(76, Math.max(28, (contentRight - pillX) * 0.44));
        ctx.font = `700 11px ${GUIDE_THEME.fontFamily}`;
        const fittedType = fitSingleLineText(ctx, eventTypeLabel, Math.max(18, maxPillW - pillPadX * 2), 0.85);
        if (fittedType.text) {
            const pillW = Math.min(maxPillW, fittedType.renderedWidth + pillPadX * 2);
            ctx.save();
            roundedRectPath(ctx, pillX, pillY, pillW, pillH, 5);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
            ctx.fill();
            ctx.globalAlpha = 0.55;
            ctx.strokeStyle = color.border;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();

            ctx.save();
            ctx.fillStyle = color.text;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.font = `700 11px ${GUIDE_THEME.fontFamily}`;
            if (fittedType.scale < 1) {
                ctx.translate(pillX + pillPadX, line2CenterY + 0.5);
                ctx.scale(fittedType.scale, 1);
                ctx.fillText(fittedType.text, 0, 0);
            } else {
                ctx.fillText(fittedType.text, pillX + pillPadX, line2CenterY + 0.5);
            }
            ctx.restore();

            metaLeft = pillX + pillW + 6;
        }
    }

    ctx.globalAlpha = 0.88;
    setFontStyle(ctx, 13, 'old');
    drawFittedText(ctx, metaText, metaLeft, line2CenterY, Math.max(30, contentRight - metaLeft), 0.82, barTextHalo);
    ctx.restore();
}

function hexToRgb(hex: string): [number, number, number] {
    const clean = String(hex ?? '').replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [243, 24, 100];
    return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
    ];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r:
                h = (g - b) / d + (g < b ? 6 : 0);
                break;
            case g:
                h = (b - r) / d + 2;
                break;
            case b:
                h = (r - g) / d + 4;
                break;
        }
        h *= 60;
    }
    return [h, s, l];
}

function hslStr(h: number, s: number, l: number, alpha = 1): string {
    const hue = Math.round(h);
    const sat = Math.round(s * 100);
    const light = Math.round(l * 100);
    return alpha < 1 ? `hsla(${hue}, ${sat}%, ${light}%, ${alpha})` : `hsl(${hue}, ${sat}%, ${light}%)`;
}

function buildAdaptiveBirthdayAccentPalette(colorCode?: string): {
    pillFill: string;
    pillBorder: string;
    pillText: string;
} {
    const [r, g, b] = hexToRgb(colorCode ?? '');
    const [h, s, l] = rgbToHsl(r, g, b);
    const mixWithWhite = (ratio: number) => {
        const mr = Math.round(r * ratio + 255 * (1 - ratio));
        const mg = Math.round(g * ratio + 255 * (1 - ratio));
        const mb = Math.round(b * ratio + 255 * (1 - ratio));
        return `rgb(${mr}, ${mg}, ${mb})`;
    };
    const isLowSat = s < 0.12;
    const isWarmYellow = !isLowSat && h >= 40 && h <= 72;
    const borderL = isLowSat ? 0.55 : Math.max(0.36, Math.min(l, isWarmYellow ? 0.45 : 0.50));
    const textL = isLowSat ? 0.32 : isWarmYellow ? 0.28 : Math.min(l, 0.33);

    return {
        pillFill: mixWithWhite(isWarmYellow ? 0.20 : 0.14),
        pillBorder: hslStr(h, s, borderL, 0.72),
        pillText: hslStr(h, s, textL),
    };
}

function drawBirthdayBadge(
    ctx: CanvasRenderingContext2D,
    item: CalendarBirthdayItem,
    month: number,
    day: number,
    x: number,
    y: number,
    width: number,
    server: Server,
    icon: Image | null,
    birthdayIcon: Image | null,
): void {
    const rawColorCode = item.character.colorCode || (item.character.data as { colorCode?: string } | undefined)?.colorCode;
    const accentColor = rawColorCode || OFFICIAL_PINK;
    const birthdayFill = '#fff2f7';
    const palette = buildAdaptiveBirthdayAccentPalette(accentColor);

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
        { targetSize: BIRTHDAY_WATERMARK_SIZE, visibleWidthRatio: 0.74, topOffset: 5, alpha: 0.25 },
    );

    let textX = x + 10;
    if (icon) {
        const avatarSize = 40;
        const ax = x + 7;
        const ay = y + (BIRTHDAY_BADGE_HEIGHT - avatarSize) / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(ax + avatarSize / 2, y + BIRTHDAY_BADGE_HEIGHT / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.clip();
        drawCalendarImage(ctx, icon, ax, ay, avatarSize, avatarSize);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.arc(ax + avatarSize / 2, y + BIRTHDAY_BADGE_HEIGHT / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();

        textX = ax + avatarSize + 8;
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

    const rightEdge = x + width - 8;
    const availW = rightEdge - textX;

    // Row 1: "ID: xx" + adaptive accent capsule "M月D日"
    const idText = `ID: ${item.characterId}`;
    const dateText = `${month}月${day}日`;
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;
    const idW = measureCtxTextWidth(ctx, idText);
    ctx.font = `700 11px ${GUIDE_THEME.fontFamily}`;
    const dateTextW = measureCtxTextWidth(ctx, dateText);
    const pillPadX = 6;
    const pillH = 17;
    const pillW = dateTextW + pillPadX * 2;
    const idDateGap = 11;
    const minPillOffsetX = 49;
    const px = Math.max(idW + idDateGap, minPillOffsetX);
    const totalRow1W = px + pillW;
    const row1Scale = totalRow1W > availW ? Math.max(0.78, availW / totalRow1W) : 1;

    ctx.translate(textX, y + 17);
    if (row1Scale < 1) ctx.scale(row1Scale, 1);

    ctx.textAlign = 'left';
    ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;
    ctx.fillStyle = '#e3286c';
    if (birthdayIcon) {
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.lineWidth = 2.3;
        ctx.strokeStyle = birthdayFill;
        ctx.strokeText(idText, 0, 0);
    }
    ctx.fillText(idText, 0, 0);

    const py = -pillH / 2;
    roundedRectPath(ctx, px, py, pillW, pillH, pillH / 2);
    ctx.fillStyle = palette.pillFill;
    ctx.fill();
    ctx.lineWidth = 1.05;
    ctx.strokeStyle = palette.pillBorder;
    ctx.stroke();

    ctx.fillStyle = palette.pillText;
    ctx.textAlign = 'center';
    ctx.font = `700 11px ${GUIDE_THEME.fontFamily}`;
    ctx.fillText(dateText, px + pillW / 2, 0.5);
    ctx.restore();

    // Row 2: "xxxx 生日"
    ctx.save();
    ctx.fillStyle = '#b81858';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 15px ${GUIDE_THEME.fontFamily}`;
    drawFittedText(
        ctx,
        `${charName} 生日`,
        textX,
        y + 38,
        availW,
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
        dashPattern = [7, 5],
        shadow = true,
    }: {
        fill?: string;
        borderColor?: string;
        borderWidth?: number;
        dashed?: boolean;
        dashPattern?: number[];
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
            dashPattern,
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
    drawCalendarImage(ctx, watermarkIcon, iconX, iconY, drawW, drawH);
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
            ctx.setLineDash(dashPattern);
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
    const isPredicted = Boolean(song.isPredicted);
    drawCardSurfaceWithWatermark(
        ctx,
        x,
        y,
        width,
        SINGLE_SONG_CARD_HEIGHT,
        10,
        isPredicted
            ? {
                fill: '#fff9fb',
                borderColor: 'rgba(255, 59, 114, 0.62)',
                borderWidth: 1.6,
                dashed: true,
                dashPattern: [6, 4],
                shadow: true,
            }
            : {
                fill: '#ffffff',
                borderColor: 'rgba(255, 59, 114, 0.24)',
                borderWidth: 1.2,
                shadow: true,
            },
        bandIcon,
        {
            targetSize: SINGLE_SONG_WATERMARK_SIZE,
            visibleWidthRatio: 0.72,
            topOffset: 7,
            alpha: 0.28,
        },
    );

    const jacketSize = 42;
    const jx = x + 7;
    const jy = y + (SINGLE_SONG_CARD_HEIGHT - jacketSize) / 2;
    if (jacket) {
        drawAlignedRoundedCalendarThumb(ctx, jacket, jx, jy, jacketSize, {
            radius: 7,
            titleMatched: true,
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
    const idWidth = measureCtxTextWidth(ctx, idText);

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
    const isPredicted = Boolean(song.isPredicted);
    drawCardSurfaceWithWatermark(
        ctx,
        x,
        y,
        width,
        COMPACT_SONG_CARD_HEIGHT,
        9,
        isPredicted
            ? {
                fill: '#fff9fb',
                borderColor: 'rgba(255, 59, 114, 0.62)',
                borderWidth: 1.5,
                dashed: true,
                dashPattern: [5, 3.5],
                shadow: true,
            }
            : {
                fill: '#ffffff',
                borderColor: 'rgba(255, 59, 114, 0.24)',
                borderWidth: 1.2,
                shadow: true,
            },
        bandIcon,
        {
            targetSize: COMPACT_SONG_WATERMARK_SIZE,
            visibleWidthRatio: 0.70,
            topOffset: 6,
            alpha: 0.28,
        },
    );

    const jacketSize = 32;
    const jx = x + 5;
    const jy = y + (COMPACT_SONG_CARD_HEIGHT - jacketSize) / 2;
    if (jacket) {
        drawAlignedRoundedCalendarThumb(ctx, jacket, jx, jy, jacketSize, {
            radius: 6,
            titleMatched: true,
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
    const songTitle = resolveSongDisplayTitle(song, server);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = GUIDE_THEME.primary;
    ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;

    drawFittedText(
        ctx,
        `#${song.songId}`,
        textX,
        y + 15,
        availW,
        bandIcon ? 0.82 : 0.85,
        bandIcon ? { color: 'rgba(255, 255, 255, 0.9)', width: 2.3 } : undefined,
    );

    ctx.fillStyle = GUIDE_THEME.text;
    setFontStyle(ctx, 11, 'old');
    drawFittedText(
        ctx,
        songTitle,
        textX,
        y + 33,
        availW,
        0.85,
        bandIcon ? { color: 'rgba(255, 255, 255, 0.92)', width: 2.4 } : undefined,
    );
    ctx.restore();
}

function drawSpecialDifficultyBadge(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    centerY: number,
    height: number,
    fontSize: number,
    padX: number,
): number {
    ctx.save();
    ctx.font = `700 ${fontSize}px ${GUIDE_THEME.fontFamily}`;
    const textW = measureCtxTextWidth(ctx, text);
    const pillW = textW + padX * 2;
    const pillY = centerY - height / 2;
    const radius = height / 2;

    ctx.fillStyle = 'rgba(200, 43, 146, 0.16)';
    roundedRectPath(ctx, x, pillY + 1.5, pillW, height, radius);
    ctx.fill();

    const grad = ctx.createLinearGradient(x, pillY, x + pillW, pillY + height);
    grad.addColorStop(0, '#c82b92');
    grad.addColorStop(0.65, '#df47ae');
    grad.addColorStop(1, '#ec62be');
    ctx.fillStyle = grad;
    roundedRectPath(ctx, x, pillY, pillW, height, radius);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + pillW / 2, centerY + 0.5);
    ctx.restore();
    return pillW;
}

function drawSingleSpecialSongCard(
    ctx: CanvasRenderingContext2D,
    song: CalendarSpecialSongItem,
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
            fill: SPECIAL_SURFACE_FILL,
            borderColor: SPECIAL_BORDER_COLOR,
            borderWidth: 1.3,
            shadow: true,
        },
        bandIcon,
        {
            targetSize: SINGLE_SONG_WATERMARK_SIZE,
            visibleWidthRatio: 0.72,
            topOffset: 7,
            alpha: 0.24,
        },
    );

    const jacketSize = 42;
    const jx = x + 7;
    const jy = y + (SINGLE_SONG_CARD_HEIGHT - jacketSize) / 2;
    if (jacket) {
        drawAlignedRoundedCalendarThumb(ctx, jacket, jx, jy, jacketSize, {
            radius: 7,
            titleMatched: true,
            shadow: true,
            border: true,
            borderColor: SPECIAL_JACKET_BORDER_COLOR,
        });
    } else {
        drawRoundedBoxWithSoftShadow(ctx, jx, jy, jacketSize, jacketSize, 7, {
            fill: '#f8eaf4',
            borderColor: SPECIAL_JACKET_BORDER_COLOR,
            shadow: false,
        });
    }

    const textX = jx + jacketSize + 8;
    const rightEdge = x + width - 6;
    const availW = rightEdge - textX;
    const songTitle = resolveSongDisplayTitle(song, server);
    const bandInfo = resolveSongBandInfo(song.bandId);

    const badgeText = song.playLevel != null ? `SP Lv.${song.playLevel}` : 'SPECIAL';
    const pillW = drawSpecialDifficultyBadge(ctx, badgeText, textX, y + 17, 18, 11, 6.5);
    const idX = textX + pillW + 6;
    const idAvailW = Math.max(24, rightEdge - idX);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = SPECIAL_ACCENT_TEXT;

    if (bandIcon) {
        ctx.font = `700 12.5px ${GUIDE_THEME.fontFamily}`;
        drawFittedText(ctx, `ID: ${song.songId}`, idX, y + 17, idAvailW - 2, 0.85, {
            color: SPECIAL_TITLE_HALO,
            width: 2.5,
        });
    } else {
        const idText = `#${song.songId}`;
        ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;
        const idWidth = measureCtxTextWidth(ctx, idText);
        const fallbackLabel = bandInfo.type === 'icon' ? `#${bandInfo.iconBandId}` : bandInfo.label;

        setFontStyle(ctx, 10.5, 'old');
        const pillPadX = 4.5;
        const pillHeight = 17;
        const maxBandPillW = Math.max(26, rightEdge - (idX + Math.min(idWidth, idAvailW * 0.55) + 4));
        const fittedBand = fitSingleLineText(ctx, fallbackLabel, Math.max(18, maxBandPillW - pillPadX * 2), 0.82);

        let drawnIdMaxW = idAvailW;
        if (fittedBand.text) {
            const bandPillW = Math.min(maxBandPillW, fittedBand.renderedWidth + pillPadX * 2);
            const bandPillX = rightEdge - bandPillW;
            const bandPillY = y + 17 - pillHeight / 2;
            drawnIdMaxW = Math.max(20, bandPillX - idX - 4);

            ctx.save();
            roundedRectPath(ctx, bandPillX, bandPillY, bandPillW, pillHeight, 5);
            ctx.fillStyle = '#f6e9f2';
            ctx.fill();
            ctx.strokeStyle = 'rgba(218, 62, 162, 0.24)';
            ctx.lineWidth = 0.8;
            ctx.stroke();

            ctx.fillStyle = '#6c5264';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            if (fittedBand.scale < 1) {
                ctx.translate(bandPillX + pillPadX, y + 17);
                ctx.scale(fittedBand.scale, 1);
                ctx.fillText(fittedBand.text, 0, 0);
            } else {
                ctx.fillText(fittedBand.text, bandPillX + pillPadX, y + 17);
            }
            ctx.restore();
        }

        ctx.fillStyle = SPECIAL_ACCENT_TEXT;
        ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;
        drawFittedText(ctx, idText, idX, y + 17, drawnIdMaxW, 0.85);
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
        bandIcon ? { color: SPECIAL_TITLE_HALO, width: 2.6 } : undefined,
    );
    ctx.restore();
}

function drawCompactSpecialSongCard(
    ctx: CanvasRenderingContext2D,
    song: CalendarSpecialSongItem,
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
            fill: SPECIAL_SURFACE_FILL,
            borderColor: SPECIAL_BORDER_COLOR,
            borderWidth: 1.25,
            shadow: true,
        },
        bandIcon,
        {
            targetSize: COMPACT_SONG_WATERMARK_SIZE,
            visibleWidthRatio: 0.70,
            topOffset: 6,
            alpha: 0.24,
        },
    );

    const jacketSize = 32;
    const jx = x + 4.5;
    const jy = y + (COMPACT_SONG_CARD_HEIGHT - jacketSize) / 2;
    if (jacket) {
        drawAlignedRoundedCalendarThumb(ctx, jacket, jx, jy, jacketSize, {
            radius: 6,
            titleMatched: true,
            shadow: true,
            border: true,
            borderColor: SPECIAL_JACKET_BORDER_COLOR,
        });
    } else {
        drawRoundedBoxWithSoftShadow(ctx, jx, jy, jacketSize, jacketSize, 6, {
            fill: '#f8eaf4',
            borderColor: SPECIAL_JACKET_BORDER_COLOR,
            shadow: false,
        });
    }

    const textX = jx + jacketSize + 4.5;
    const rightEdge = x + width - 4;
    const availW = rightEdge - textX;
    const songTitle = resolveSongDisplayTitle(song, server);

    const badgeText = song.playLevel != null ? `SP${song.playLevel}` : 'SP';
    const pillW = drawSpecialDifficultyBadge(ctx, badgeText, textX, y + 15, 14.5, 9.5, 3.5);
    const idX = textX + pillW + 2.5;
    const idAvailW = Math.max(16, rightEdge - idX);

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = SPECIAL_ACCENT_TEXT;
    ctx.font = `700 10px ${GUIDE_THEME.fontFamily}`;

    drawFittedText(
        ctx,
        `#${song.songId}`,
        idX,
        y + 15,
        idAvailW,
        0.78,
        bandIcon ? { color: SPECIAL_TITLE_HALO, width: 2.2 } : undefined,
    );

    ctx.fillStyle = GUIDE_THEME.text;
    setFontStyle(ctx, 11, 'old');
    drawFittedText(
        ctx,
        songTitle,
        textX,
        y + 33,
        availW,
        0.85,
        bandIcon ? { color: SPECIAL_TITLE_HALO, width: 2.4 } : undefined,
    );
    ctx.restore();
}

function drawSongOverflowBar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    label: string,
    {
        fill = GUIDE_THEME.surfaceTint,
        borderColor = GUIDE_THEME.border,
        textColor = GUIDE_THEME.primary,
    }: {
        fill?: string;
        borderColor?: string;
        textColor?: string;
    } = {},
): void {
    drawRoundedBoxWithSoftShadow(ctx, x, y, width, 28, 8, {
        fill,
        borderColor,
        borderWidth: 1,
        shadow: true,
    });
    ctx.save();
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    setFontStyle(ctx, 13, 'old');
    ctx.fillText(label, x + width / 2, y + 14);
    ctx.restore();
}

function drawCardReleaseGroup(
    ctx: CanvasRenderingContext2D,
    cards: CalendarCardItem[],
    x: number,
    y: number,
    width: number,
    cardIcons: Map<number, Canvas | null>,
): number {
    const groupHeight = measureCardReleaseGroupHeight(cards);
    if (groupHeight <= 0) return 0;

    const allPredicted = cards.length > 0 && cards.every((c) => Boolean(c.isPredicted));
    const hasMixedPredicted = !allPredicted && cards.some((c) => Boolean(c.isPredicted));

    drawRoundedBoxWithSoftShadow(ctx, x, y, width, groupHeight, 10, allPredicted
        ? {
            fill: '#fff9fb',
            borderColor: 'rgba(255, 59, 114, 0.62)',
            borderWidth: 1.6,
            dashed: true,
            dashPattern: [6, 4],
            shadow: true,
        }
        : {
            fill: '#ffffff',
            borderColor: 'rgba(255, 59, 114, 0.24)',
            borderWidth: 1.2,
            shadow: true,
        });

    const padX = 6;
    const innerW = width - padX * 2;
    const contentLeft = x + padX;
    const contentRight = x + width - padX;
    const headerCenterY = y + CARD_GROUP_TOP_PAD + CARD_GROUP_HEADER_HEIGHT / 2;

    // Header row: left star + count, right 5★/4★ breakdown
    drawGuideStar(ctx, contentLeft + 5.5, headerCenterY, 5.2, OFFICIAL_PINK, false);
    ctx.save();
    ctx.fillStyle = '#d91b5c';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `700 12px ${GUIDE_THEME.fontFamily}`;
    ctx.fillText(allPredicted ? `预测新卡 ×${cards.length}` : `新卡 ×${cards.length}`, contentLeft + 14, headerCenterY + 0.5);

    let count5 = 0;
    let count4 = 0;
    for (const c of cards) {
        if (c.rarity === 5) count5++;
        else if (c.rarity === 4) count4++;
    }
    const breakdownParts: string[] = [];
    if (count5 > 0) breakdownParts.push(`5★×${count5}`);
    if (count4 > 0) breakdownParts.push(`4★×${count4}`);
    if (breakdownParts.length > 0) {
        ctx.fillStyle = '#7d6b73';
        ctx.textAlign = 'right';
        setFontStyle(ctx, 11, 'old');
        ctx.fillText(breakdownParts.join(' '), contentRight, headerCenterY + 0.5);
    }
    ctx.restore();

    // Adaptive thumbnail grid
    const layout = getCardGridLayout(cards.length);
    const shownCards = cards.slice(0, layout.shownCount);
    const gridTop = y + CARD_GROUP_TOP_PAD + CARD_GROUP_HEADER_HEIGHT + CARD_GROUP_HEADER_GAP;
    const itemHeight = layout.iconSize + (layout.showId ? layout.idHeight : 0);

    for (let i = 0; i < shownCards.length; i++) {
        const card = shownCards[i];
        const colIdx = i % layout.cols;
        const rowIdx = Math.floor(i / layout.cols);
        const ix = contentLeft + colIdx * (layout.iconSize + layout.colGap);
        const iy = gridTop + rowIdx * (itemHeight + layout.rowGap);
        const icon = cardIcons.get(card.cardId) ?? null;

        let boxX = ix;
        let boxY = iy;
        let boxSize = layout.iconSize;
        if (icon) {
            const snapped = drawAlignedRoundedCalendarThumb(ctx, icon, ix, iy, layout.iconSize, {
                radius: 5,
                titleMatched: false,
                shadow: false,
                border: false,
            });
            boxX = snapped.snappedX;
            boxY = snapped.snappedY;
            boxSize = snapped.snappedSize;
        } else {
            drawRoundedBoxWithSoftShadow(ctx, ix, iy, layout.iconSize, layout.iconSize, 5, {
                fill: '#f7eef2',
                borderColor: GUIDE_THEME.border,
                borderWidth: 1,
                shadow: false,
            });
            ctx.save();
            ctx.fillStyle = GUIDE_THEME.muted;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            setFontStyle(ctx, 10, 'old');
            ctx.fillText(`${card.rarity}★`, ix + layout.iconSize / 2, iy + layout.iconSize / 2);
            ctx.restore();
        }

        if (hasMixedPredicted && card.isPredicted) {
            ctx.save();
            roundedRectPath(ctx, boxX + 0.75, boxY + 0.75, boxSize - 1.5, boxSize - 1.5, 5);
            ctx.strokeStyle = 'rgba(255, 59, 114, 0.85)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 3]);
            ctx.lineCap = 'round';
            ctx.stroke();
            ctx.restore();
        }

        if (layout.showId) {
            ctx.save();
            ctx.fillStyle = '#6e5f66';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            setFontStyle(ctx, 10, 'old');
            drawFittedText(
                ctx,
                `#${card.cardId}`,
                ix + layout.iconSize / 2,
                iy + layout.iconSize + layout.idHeight / 2 + 1,
                layout.iconSize + 2,
                0.85,
            );
            ctx.restore();
        }
    }

    if (cards.length > layout.shownCount) {
        const gridRows = Math.ceil(layout.shownCount / layout.cols);
        const footerY = gridTop + gridRows * itemHeight + Math.max(0, gridRows - 1) * layout.rowGap + CARD_GROUP_FOOTER_GAP;
        drawRoundedBoxWithSoftShadow(ctx, contentLeft, footerY, innerW, CARD_GROUP_FOOTER_HEIGHT, 6, {
            fill: GUIDE_THEME.surfaceTint,
            borderColor: GUIDE_THEME.border,
            borderWidth: 0.8,
            shadow: false,
        });
        ctx.save();
        ctx.fillStyle = GUIDE_THEME.primary;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        setFontStyle(ctx, 11, 'old');
        ctx.fillText(
            `其余 ${cards.length - layout.shownCount} 张 (共 ${cards.length} 张)`,
            contentLeft + innerW / 2,
            footerY + CARD_GROUP_FOOTER_HEIGHT / 2 + 0.5,
        );
        ctx.restore();
    }

    return groupHeight;
}

function drawSongCardListSection<T>(
    items: T[],
    x: number,
    startY: number,
    innerWidth: number,
    {
        drawSingle,
        drawCompact,
        drawOverflow,
    }: {
        drawSingle: (item: T, ix: number, iy: number, iw: number) => void;
        drawCompact: (item: T, ix: number, iy: number, iw: number) => void;
        drawOverflow: (ox: number, oy: number, ow: number) => void;
    },
): number {
    if (items.length === 0) return startY;
    let cursorY = startY;

    if (items.length <= 2) {
        for (let i = 0; i < items.length; i++) {
            drawSingle(items[i], x, cursorY, innerWidth);
            cursorY += SINGLE_SONG_CARD_HEIGHT + (i < items.length - 1 ? SONG_CARD_GAP : 0);
        }
        return cursorY;
    }

    const shown = items.slice(0, MAX_COMPACT_SONGS);
    const hasLeadingSingle = shown.length % 2 === 1;
    let compactItems = shown;

    if (hasLeadingSingle) {
        drawSingle(shown[0], x, cursorY, innerWidth);
        cursorY += SINGLE_SONG_CARD_HEIGHT;
        compactItems = shown.slice(1);
        if (compactItems.length > 0) {
            cursorY += SONG_CARD_GAP;
        }
    }

    if (compactItems.length > 0) {
        const colGap = 8;
        const compactW = Math.floor((innerWidth - colGap) / 2);
        for (let i = 0; i < compactItems.length; i++) {
            const colIdx = i % 2;
            const rowIdx = Math.floor(i / 2);
            const sx = x + colIdx * (compactW + colGap);
            const sy = cursorY + rowIdx * (COMPACT_SONG_CARD_HEIGHT + SONG_CARD_GAP);
            drawCompact(compactItems[i], sx, sy, compactW);
        }
        const compactRows = compactItems.length / 2;
        cursorY += compactRows * COMPACT_SONG_CARD_HEIGHT + Math.max(0, compactRows - 1) * SONG_CARD_GAP;
    }

    if (items.length > MAX_COMPACT_SONGS) {
        cursorY += SONG_CARD_GAP;
        drawOverflow(x, cursorY, innerWidth);
        cursorY += 28;
    }

    return cursorY;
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
    const specialSongs = data.specialSongsByDayUtc?.get(cell.dayUtcMs) ?? [];
    const cards = data.cardsByDayUtc.get(cell.dayUtcMs) ?? [];
    if (birthdays.length === 0 && songs.length === 0 && specialSongs.length === 0 && cards.length === 0) return;

    const padX = 8;
    const cellLeft = cell.col * CELL_WIDTH + padX;
    const innerWidth = CELL_WIDTH - padX * 2;
    let cursorY = rowY + barsBottomOffset;

    for (let i = 0; i < birthdays.length; i++) {
        const b = birthdays[i];
        drawBirthdayBadge(
            ctx,
            b,
            cell.month,
            cell.day,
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
        cursorY = drawSongCardListSection(songs, cellLeft, cursorY, innerWidth, {
            drawSingle: (s, ix, iy, iw) =>
                drawSingleSongCard(
                    ctx,
                    s,
                    ix,
                    iy,
                    iw,
                    data.server,
                    assets.songJackets.get(s.songId) ?? null,
                    assets.bandIcons.get(s.bandId)?.get(SINGLE_SONG_WATERMARK_SIZE) ?? null,
                ),
            drawCompact: (s, ix, iy, iw) =>
                drawCompactSongCard(
                    ctx,
                    s,
                    ix,
                    iy,
                    iw,
                    data.server,
                    assets.songJackets.get(s.songId) ?? null,
                    assets.bandIcons.get(s.bandId)?.get(COMPACT_SONG_WATERMARK_SIZE) ?? null,
                ),
            drawOverflow: (ox, oy, ow) =>
                drawSongOverflowBar(ctx, ox, oy, ow, `等共 ${songs.length} 首曲目上架`),
        });
    }

    if (specialSongs.length > 0) {
        if (birthdays.length > 0 || songs.length > 0) cursorY += 6;
        cursorY = drawSongCardListSection(specialSongs, cellLeft, cursorY, innerWidth, {
            drawSingle: (s, ix, iy, iw) =>
                drawSingleSpecialSongCard(
                    ctx,
                    s,
                    ix,
                    iy,
                    iw,
                    data.server,
                    assets.songJackets.get(s.songId) ?? null,
                    assets.bandIcons.get(s.bandId)?.get(SINGLE_SONG_WATERMARK_SIZE) ?? null,
                ),
            drawCompact: (s, ix, iy, iw) =>
                drawCompactSpecialSongCard(
                    ctx,
                    s,
                    ix,
                    iy,
                    iw,
                    data.server,
                    assets.songJackets.get(s.songId) ?? null,
                    assets.bandIcons.get(s.bandId)?.get(COMPACT_SONG_WATERMARK_SIZE) ?? null,
                ),
            drawOverflow: (ox, oy, ow) =>
                drawSongOverflowBar(ctx, ox, oy, ow, `等共 ${specialSongs.length} 首 SP 谱面追加`, {
                    fill: SPECIAL_SURFACE_FILL,
                    borderColor: SPECIAL_BORDER_COLOR,
                    textColor: SPECIAL_ACCENT_TEXT,
                }),
        });
    }

    if (cards.length > 0) {
        if (birthdays.length > 0 || songs.length > 0 || specialSongs.length > 0) cursorY += 6;
        drawCardReleaseGroup(ctx, cards, cellLeft, cursorY, innerWidth, assets.cardIcons);
    }
}

function getBirthdayWatermarkIcon(): Promise<Image | null> {
    const svgPath = path.join(assetsRootPath, 'res', 'icon', 'birthday.svg');
    return loadSizedSvgImage(svgPath, calendarPixels(BIRTHDAY_WATERMARK_SIZE), () => fs.readFile(svgPath))
        .catch(() => null);
}

export function getSingleEventAttribute(attributes?: Array<{ attribute?: string }>): string | undefined {
    return attributes?.length === 1 ? attributes[0]?.attribute : undefined;
}

async function loadCalendarAssets(data: CalendarMonthData): Promise<LoadedCalendarAssets> {
    const limit = pLimit(10);

    const attrSet = new Set<string>();
    const charMap = new Map<number, CalendarBirthdayItem['character'] | null>();
    const bandSizes = new Map<number, Set<number>>();
    function requestBandIcon(bandId: number, size: number) {
        let sizes = bandSizes.get(bandId);
        if (!sizes) {
            sizes = new Set();
            bandSizes.set(bandId, sizes);
        }
        sizes.add(size);
    }
    for (const ev of data.events) {
        const attr = getSingleEventAttribute(ev.attributes);
        if (attr) attrSet.add(attr);
        const eventBandId = resolveEventSingleBandIconId(ev.characters);
        if (eventBandId != null) requestBandIcon(eventBandId, EVENT_WATERMARK_SIZE);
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

    const songIds = new Set<number>();
    for (const list of [...data.songsByDayUtc.values(), ...(data.specialSongsByDayUtc?.values() ?? [])]) {
        const limitCount = Math.min(list.length, MAX_COMPACT_SONGS);
        for (let i = 0; i < limitCount; i++) {
            const s = list[i];
            songIds.add(s.songId);
            if (Number.isSafeInteger(s.bandId)) {
                const isSingle = list.length <= 2 || (i === 0 && limitCount % 2 === 1);
                requestBandIcon(s.bandId, isSingle ? SINGLE_SONG_WATERMARK_SIZE : COMPACT_SONG_WATERMARK_SIZE);
            }
        }
    }

    const cardMap = new Map<number, CalendarCardItem>();
    for (const list of data.cardsByDayUtc.values()) {
        const limitCount = getCardGridLayout(list.length).shownCount;
        for (let i = 0; i < limitCount; i++) {
            const c = list[i];
            if (!cardMap.has(c.cardId)) cardMap.set(c.cardId, c);
        }
    }

    const attributeIcons = new Map<string, Image | null>();
    const characterIcons = new Map<number, Image | null>();
    const songJackets = new Map<number, Image | null>();
    const bandIcons = new Map<number, Map<number, Image>>();
    const cardIcons = new Map<number, Canvas | null>();

    const serverIconPromise = getIcon(data.server, calendarPixels(SERVER_ICON_HEIGHT)).catch(() => null);
    const birthdayIconPromise = data.birthdaysByDayUtc.size > 0
        ? getBirthdayWatermarkIcon()
        : Promise.resolve(null);

    const attrPromises = [...attrSet].map((attr) =>
        limit(async () => {
            try {
                const icon = await new Attribute(attr).getIcon(calendarPixels(ATTRIBUTE_ICON_SIZE));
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

    const songPromises = [...songIds].map((songId) =>
        limit(async () => {
            try {
                const songObj = new Song(songId);
                if (!songObj.isExist) {
                    songJackets.set(songId, null);
                    return;
                }
                const jacketServer = getServerByPriority(songObj.publishedAt, [data.server, Server.jp, Server.cn]);
                const jacket = await songObj.getSongJacketImage(
                    jacketServer != null ? [jacketServer, data.server, Server.jp, Server.cn] : [data.server, Server.jp, Server.cn],
                );
                songJackets.set(songId, jacket);
            } catch {
                songJackets.set(songId, null);
            }
        }),
    );

    const bandPromises = [...bandSizes].flatMap(([bandId, sizes]) => {
        const info = resolveSongBandInfo(bandId);
        if (info.type !== 'icon') return [];
        const variants = new Map<number, Image>();
        bandIcons.set(bandId, variants);
        return [...sizes].map(size => limit(async () => {
            const icon = await getBandIcon(info.iconBandId, calendarPixels(size)).catch(() => null);
            if (icon) variants.set(size, icon);
        }));
    });

    const cardPromises = [...cardMap.values()].map((cardEntry) =>
        limit(async () => {
            try {
                const cardObj = new Card(cardEntry.cardId);
                if (!cardObj.isExist) {
                    cardIcons.set(cardEntry.cardId, null);
                    return;
                }
                const cardServer = getServerByPriority(cardObj.releasedAt, [data.server, Server.jp, Server.cn]) ?? Server.jp;
                const cardCanvas = await drawCardIcon({
                    card: cardObj,
                    trainingStatus: true,
                    skillTypeVisible: true,
                    cardTypeVisible: true,
                    cardIdVisible: false,
                    server: cardServer,
                }, calendarPixels(CARD_ICON_SIZE));
                cardIcons.set(cardEntry.cardId, cardCanvas);
            } catch {
                cardIcons.set(cardEntry.cardId, null);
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
        ...cardPromises,
    ]);

    return { serverIcon, attributeIcons, characterIcons, songJackets, bandIcons, birthdayIcon, cardIcons };
}

export async function renderCalendarContentCanvas(data: CalendarMonthData): Promise<Canvas> {
    const assets = await loadCalendarAssets(data);
    const { rowHeights, colBarsBottom } = computeRowHeights(data);
    const totalGridHeight = rowHeights.reduce((sum, h) => sum + h, 0);
    const gridTopY = HEADER_BAR_HEIGHT + WEEKDAY_ROW_HEIGHT;
    const totalHeight = gridTopY + totalGridHeight + 8;

    const canvas = new Canvas(
        Math.round(CANVAS_WIDTH * CALENDAR_RENDER_SCALE),
        Math.round(totalHeight * CALENDAR_RENDER_SCALE),
    );
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(CALENDAR_RENDER_SCALE, CALENDAR_RENDER_SCALE);

    ctx.save();
    ctx.translate(GRID_GUTTER_X, 0);

    drawHeaderBar(ctx, data, assets.serverIcon);
    drawWeekdayHeaderRow(ctx, HEADER_BAR_HEIGHT, data.server);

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

        // Cell backgrounds (today, holiday/workday & out-of-month tint)
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            const holiday = data.holidaysByDayUtc?.get(cell.dayUtcMs);
            const cx = col * CELL_WIDTH;
            if (cell.isToday) {
                drawTodayBackground(ctx, cx, rowY, CELL_WIDTH, rh, holiday);
            } else {
                if (!cell.isCurrentMonth) {
                    ctx.save();
                    ctx.fillStyle = '#f8f9fb';
                    ctx.fillRect(cx, rowY, CELL_WIDTH, rh);
                    ctx.restore();
                }
                if (holiday?.kind === 'cn_holiday') {
                    drawCnHolidayCellBackground(ctx, cx, rowY, CELL_WIDTH, rh, cell.isCurrentMonth);
                } else if (holiday?.kind === 'cn_workday') {
                    drawCnWorkdayCellBackground(ctx, cx, rowY, CELL_WIDTH, rh, cell.isCurrentMonth);
                }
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

        // Top accent ribbon for CN holiday/workday cells (drawn cleanly inside grid borders)
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            if (cell.isToday) continue;
            const holiday = data.holidaysByDayUtc?.get(cell.dayUtcMs);
            if (!holiday || (holiday.kind !== 'cn_holiday' && holiday.kind !== 'cn_workday')) continue;
            const ribbonX = col * CELL_WIDTH + (col > 0 ? 1 : 0);
            const ribbonW = CELL_WIDTH - (col > 0 ? 1 : 0);
            const ribbonY = rowY + (row > 0 ? 1 : 0);
            drawCnCellTopRibbon(ctx, ribbonX, ribbonY, ribbonW, holiday.kind, cell.isCurrentMonth);
        }

        // Date numbers, festival pills & 休/班 badges (top of each cell)
        for (let col = 0; col < 7; col++) {
            const cell = data.cells[row * 7 + col];
            const holiday = data.holidaysByDayUtc?.get(cell.dayUtcMs);
            const cx = col * CELL_WIDTH;
            const label = cell.day === 1 && !cell.isCurrentMonth ? `${cell.month}/1` : String(cell.day);
            ctx.save();
            if (cell.isToday) {
                drawTodayHeaderCapsule(ctx, cx, rowY, label, holiday);
            } else {
                const dateX = cx + 12;
                const dateY = rowY + 10;
                const headerCenterY = rowY + 21;
                if (!cell.isCurrentMonth) ctx.globalAlpha = 0.36;
                ctx.fillStyle = getCellDateTextColor(col, holiday);
                ctx.font = `600 20px ${GUIDE_THEME.fontFamily}`;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(label, dateX, dateY);
                const dateWidth = measureCtxTextWidth(ctx, label);

                if (holiday) {
                    if (!cell.isCurrentMonth) ctx.globalAlpha = 0.50;
                    const badgeSize = 22;
                    const badgeX = cx + CELL_WIDTH - 10 - badgeSize;
                    if (holiday.badge) {
                        drawCnScheduleSquareBadge(
                            ctx,
                            holiday.badge,
                            badgeX,
                            headerCenterY - badgeSize / 2,
                            badgeSize,
                            6,
                            13,
                        );
                    }
                    if (holiday.name) {
                        const pillX = dateX + dateWidth + 7;
                        const rightLimit = holiday.badge ? badgeX - 6 : cx + CELL_WIDTH - 10;
                        const pillVariant = holiday.kind === 'cn_holiday' ? 'cn_holiday' : 'international';
                        drawFestivalNamePill(ctx, holiday.name, pillX, headerCenterY, rightLimit - pillX, pillVariant);
                    }
                }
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
    return runWithRenderScope(async () => {
        const data = await buildCalendarMonthData(year, month, mainServer, now);
        const serverName = serverNameFullList[mainServer] ?? Server[mainServer];
        const ymHeading = `${year}年${month}月`;

        const [titleCanvas, calendarContent] = await Promise.all([
            drawScheduleTitle('Schedule', `${serverName} · ${ymHeading}`, { allowSubtitleOverflow: true }),
            renderCalendarContentCanvas(data),
        ]);

        const mainBlock = await drawDatablock({
            list: [calendarContent],
            topLeftText: `${serverName}活动日程 · ${year}.${String(month).padStart(2, '0')}`,
            contentPadding: { horizontal: CARD_PADDING - GRID_GUTTER_X, vertical: CARD_PADDING },
        });

        const tipsCanvas = await drawTips({
            text: formatCalendarGeneratedTips(now, mainServer),
            maxWidth: mainBlock.width - 100,
        });

        const finalCanvas = await outputFinalCanv({
            imageList: [titleCanvas, mainBlock, tipsCanvas],
            useEasyBG,
        });

        try {
            if (compress) {
                return [await finalCanvas.toBuffer('jpeg', { quality: 0.95, downsample: false })];
            }
            return [await finalCanvas.toBuffer('png')];
        } finally {
            finalCanvas.width = 1;
        }
    });
}
