import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas';
import pLimit from 'p-limit';
import { Bestdoriurl } from '@/config';
import { downloadFileCache } from '@/api/downloadFileCache';
import { drawDatablockHorizontal } from '@/components/dataBlock';
import { line } from '@/components/list';
import { drawTips } from '@/components/tips';
import { drawScheduleTitle } from '@/components/title';
import { stackImage } from '@/components/utils';
import { drawDottedLine } from '@/image/dottedLine';
import { MAX_PRE_ENCODE_PIXELS, outputFinalBuffer } from '@/image/output';
import { createPageEncodePipeline } from '@/image/pageEncodePipeline';
import { loadImageScoped, runWithRenderScope } from '@/image/renderScope';
import { drawCrispImage } from '@/image/resample';
import { getLogicalHeight, roundedRectPath } from '@/image/surfaceShadow';
import { setFontStyle } from '@/image/text';
import { GUIDE_THEME } from '@/image/theme';
import { assetErrorImageBuffer } from '@/image/utils';
import { Server } from '@/types/Server';
import {
    getStampCharacterColor,
    type StampCatalogEntry,
    type StampFetchDeps,
} from '@/types/Stamp';
import { planEventListLayout } from '@/view/eventListLayout';

const TILES_PER_ROW = 6;
const MAX_ROWS_PER_CHUNK = 4;
const MAX_TILES_PER_CHUNK = TILES_PER_ROW * MAX_ROWS_PER_CHUNK;

const TILE_W = 180;
const TILE_H = 208;
const TILE_GAP = 14;
const COLUMN_MIN_WIDTH = TILES_PER_ROW * TILE_W + (TILES_PER_ROW - 1) * TILE_GAP; // 1150 -> fits 1160 cleanly
const BLOCK_MIN_WIDTH = 1160;
export const STAMP_LIST_TIPS_TEXT = '提示: 发送「查表情 <编号>」获取原图/动图与语音（喇叭含语音，GIF为动图）';
export const STAMP_LIST_TIPS_MIN_WIDTH = BLOCK_MIN_WIDTH + 100; // 1260: matches 1-column body card width and fits tips on 1 line

const HEADER_HEIGHT = 56;
const HEADER_GAP = 10;

const MAX_HEIGHT = 7000;
const MAX_COLUMNS = 3;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff]);

const SERVER_SHORT_LABELS: Record<Server, string> = {
    [Server.jp]: 'JP',
    [Server.en]: 'EN',
    [Server.tw]: 'TW',
    [Server.cn]: 'CN',
    [Server.kr]: 'KR',
};

export interface StampGroup {
    key: string;
    label: string;
    characterId?: number;
    accentColor: string;
    items: StampCatalogEntry[];
    voicedCount: number;
    animatedCount: number;
}

export interface StampChunk {
    group: StampGroup;
    items: StampCatalogEntry[];
    startOffset: number;
}

export interface StampColumnSection {
    group: StampGroup;
    items: StampCatalogEntry[];
    isContinuation: boolean;
}

export interface PlannedStampColumn {
    width: number;
    sections: StampColumnSection[];
}

export interface PlannedStampPage {
    columns: PlannedStampColumn[];
}

function isValidImageBytes(buf: unknown): buf is Buffer {
    if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
    if (assetErrorImageBuffer && buf.equals(assetErrorImageBuffer)) return false;
    return buf.subarray(0, PNG_SIG.length).equals(PNG_SIG)
        || buf.subarray(0, JPEG_SIG.length).equals(JPEG_SIG);
}

function getGroupKey(entry: StampCatalogEntry): string {
    const c = entry.classification;
    if (c.characterIds && c.characterIds.length > 1) {
        return `chars:${c.characterIds.join('+')}`;
    }
    if (c.category === 'character' && c.characterId !== undefined) {
        return `char:${c.characterId}`;
    }
    if (c.specialGroup) {
        return `${c.category}:${c.specialGroup}`;
    }
    return c.category;
}

function getGroupAccentColor(entry: StampCatalogEntry): string {
    const c = entry.classification;
    if (c.category === 'character' && c.characterId !== undefined) {
        return getStampCharacterColor(c.characterId);
    }
    if (c.category === 'npc') return '#ff79a9';
    if (c.category === 'collab') return '#44aadd';
    if (c.category === 'item') return '#f0a52b';
    return '#8c8589';
}

function groupStampEntries(entries: StampCatalogEntry[]): StampGroup[] {
    const groups: StampGroup[] = [];
    const byKey = new Map<string, StampGroup>();

    for (const entry of entries) {
        const key = getGroupKey(entry);
        let group = byKey.get(key);
        if (!group) {
            const isMultiChar = Boolean(entry.classification.characterIds && entry.classification.characterIds.length > 1);
            group = {
                key,
                label: entry.classification.label,
                characterId: isMultiChar ? undefined : entry.classification.characterId,
                accentColor: getGroupAccentColor(entry),
                items: [],
                voicedCount: 0,
                animatedCount: 0,
            };
            byKey.set(key, group);
            groups.push(group);
        }
        group.items.push(entry);
        if (entry.hasVoice) {
            group.voicedCount += 1;
        }
        if (entry.hasAnimation) {
            group.animatedCount += 1;
        }
    }
    return groups;
}

function splitGroupsIntoChunks(groups: StampGroup[]): StampChunk[] {
    const chunks: StampChunk[] = [];
    for (const group of groups) {
        for (let start = 0; start < group.items.length; start += MAX_TILES_PER_CHUNK) {
            chunks.push({
                group,
                items: group.items.slice(start, start + MAX_TILES_PER_CHUNK),
                startOffset: start,
            });
        }
    }
    return chunks;
}

function estimateStampChunkSize(chunk: StampChunk): { width: number; height: number } {
    const rows = Math.max(1, Math.ceil(chunk.items.length / TILES_PER_ROW));
    const gridHeight = rows * TILE_H + (rows - 1) * TILE_GAP;
    return {
        width: BLOCK_MIN_WIDTH,
        height: HEADER_HEIGHT + HEADER_GAP + gridHeight,
    };
}

/** Merge consecutive chunks of the same group within one column so "（续）" appears only across column/page breaks. */
export function mergeColumnChunks(columnChunks: readonly StampChunk[]): StampColumnSection[] {
    const sections: StampColumnSection[] = [];
    for (const chunk of columnChunks) {
        const last = sections[sections.length - 1];
        if (last && last.group.key === chunk.group.key) {
            last.items.push(...chunk.items);
        } else {
            sections.push({
                group: chunk.group,
                items: [...chunk.items],
                isContinuation: chunk.startOffset > 0,
            });
        }
    }
    return sections;
}

/** Plan stamp list pages and merge contiguous same-group chunks inside each column. */
export function planStampListPages(
    entries: StampCatalogEntry[],
    layoutOptions?: Parameters<typeof planEventListLayout>[1],
): { groups: StampGroup[]; pages: PlannedStampPage[] } {
    const groups = groupStampEntries(entries);
    const chunks = splitGroupsIntoChunks(groups);
    const planned = planEventListLayout(chunks.map(estimateStampChunkSize), layoutOptions);
    const pages: PlannedStampPage[] = planned.map(page => ({
        columns: page.columns.map(column => ({
            width: column.width,
            sections: mergeColumnChunks(chunks.slice(column.start, column.end)),
        })),
    }));
    return { groups, pages };
}

/** Draw a crisp vector speaker badge indicating that the stamp includes a character voice. */
export function drawVoiceSpeakerBadge(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius = 15,
): void {
    ctx.save();

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = GUIDE_THEME.primary;
    ctx.fill();
    ctx.lineWidth = Math.max(2, radius * 0.16);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // Speaker cone (centered slightly left to make room for sound waves)
    const s = radius / 15;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx - 7 * s, cy - 2.6 * s);
    ctx.lineTo(cx - 3.6 * s, cy - 2.6 * s);
    ctx.lineTo(cx + 0.6 * s, cy - 6.2 * s);
    ctx.lineTo(cx + 0.6 * s, cy + 6.2 * s);
    ctx.lineTo(cx - 3.6 * s, cy + 2.6 * s);
    ctx.lineTo(cx - 7 * s, cy + 2.6 * s);
    ctx.closePath();
    ctx.fill();

    // Sound waves
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1.6, 1.8 * s);
    ctx.beginPath();
    ctx.arc(cx + 1.2 * s, cy, 4.2 * s, -0.34 * Math.PI, 0.34 * Math.PI);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx + 1.2 * s, cy, 7.2 * s, -0.36 * Math.PI, 0.36 * Math.PI);
    ctx.stroke();

    ctx.restore();
}

/** Draw a crisp rounded pill badge indicating that the stamp has an animated GIF version. */
export function drawAnimatedGifBadge(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
): void {
    const w = 40;
    const h = 22;
    ctx.save();
    roundedRectPath(ctx, x, y, w, h, 8);
    ctx.fillStyle = '#2b7de9';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    setFontStyle(ctx, 13, 'old');
    ctx.fillStyle = '#ffffff';
    drawCenteredFitText(ctx, 'GIF', x + w / 2, y + h / 2 + 0.5, w - 8);
    ctx.restore();
}

function drawCenteredFitText(
    ctx: CanvasRenderingContext2D,
    text: string,
    cx: number,
    cy: number,
    maxWidth: number,
): void {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.textWrap = false;
    const width = typeof (ctx as any).measureTextWidth === 'function'
        ? (ctx as any).measureTextWidth(text)
        : ctx.measureText(text).width;
    const scaleX = width > maxWidth && width > 0 ? maxWidth / width : 1;
    ctx.translate(cx, cy);
    if (scaleX < 1) {
        ctx.scale(scaleX, 1);
    }
    ctx.fillText(text, 0, 0);
    ctx.restore();
}

export function formatEntrySubLabel(entry: StampCatalogEntry, preferredServer?: Server): string {
    const showServerTag =
        (preferredServer !== undefined && entry.assetServer !== preferredServer)
        || !entry.availableServers.includes(Server.jp)
        || entry.classification.isTwSpecial
        || entry.classification.isEnExtra;
    const parts: string[] = [];
    if (showServerTag) {
        parts.push(SERVER_SHORT_LABELS[entry.assetServer]);
    }
    if (entry.eventId !== undefined) {
        parts.push(`活动${entry.eventId}`);
    }
    return parts.length > 0
        ? `#${entry.stampId} (${parts.join(', ')})`
        : `#${entry.stampId}`;
}

async function loadCharacterBadgeIcon(
    characterId: number,
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
): Promise<Image | null> {
    const url = `${Bestdoriurl}/res/icon/chara_icon_${characterId}.png`;
    try {
        return await loadImageScoped(url, async () => {
            const buffer = await fetchFile(url, false);
            if (!isValidImageBytes(buffer)) {
                throw new Error('invalid character icon');
            }
            return buffer;
        });
    } catch {
        return null;
    }
}

async function loadStampImage(
    entry: StampCatalogEntry,
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
    strictServer = false,
): Promise<Image | null> {
    const candidateServers = strictServer
        ? [entry.assetServer]
        : [
            entry.assetServer,
            ...entry.availableServers.filter(s => s !== entry.assetServer),
        ];
    for (const server of candidateServers) {
        const url = `${Bestdoriurl}/assets/${Server[server]}/stamp/01_rip/${entry.imageName}.png`;
        try {
            return await loadImageScoped(url, async () => {
                const buffer = await fetchFile(url, false);
                if (!isValidImageBytes(buffer)) {
                    throw new Error('invalid stamp image');
                }
                return buffer;
            });
        } catch {
            // Try next available server if any.
        }
    }
    return null;
}

async function renderStampSection(
    section: StampColumnSection,
    characterIcons: Map<number, Image | null>,
    fetchFile: NonNullable<StampFetchDeps['downloadFileCache']>,
    limit: ReturnType<typeof pLimit>,
    strictServer = false,
    preferredServer?: Server,
): Promise<Canvas> {
    const rows = Math.max(1, Math.ceil(section.items.length / TILES_PER_ROW));
    const gridHeight = rows * TILE_H + (rows - 1) * TILE_GAP;
    const totalHeight = HEADER_HEIGHT + HEADER_GAP + gridHeight;

    const canvas = new Canvas(BLOCK_MIN_WIDTH, totalHeight);
    canvas.gpu = false;
    const ctx = canvas.getContext('2d');

    // Section header
    const { group } = section;
    const iconSize = 46;
    const iconY = Math.floor((HEADER_HEIGHT - iconSize) / 2);
    const charIcon = group.characterId !== undefined ? characterIcons.get(group.characterId) : null;
    if (charIcon) {
        drawCrispImage(ctx, charIcon, 4, iconY, iconSize, iconSize);
    } else {
        ctx.save();
        ctx.beginPath();
        ctx.arc(4 + iconSize / 2, iconY + iconSize / 2, iconSize / 2 - 4, 0, Math.PI * 2);
        ctx.fillStyle = group.accentColor;
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        setFontStyle(ctx, 22, 'old');
        const badgeText = group.characterId !== undefined
            ? String(group.characterId)
            : group.label.slice(0, 1);
        drawCenteredFitText(ctx, badgeText, 4 + iconSize / 2, iconY + iconSize / 2 + 1, iconSize - 12);
        ctx.restore();
    }

    const titleX = 62;
    const titleY = HEADER_HEIGHT / 2;
    setFontStyle(ctx, 30, 'old');
    ctx.fillStyle = GUIDE_THEME.text;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const headerTitle = section.isContinuation ? `${group.label}（续）` : group.label;
    ctx.fillText(headerTitle, titleX, titleY);

    if (!section.isContinuation) {
        const titleW = ctx.measureText(headerTitle).width;
        const details: string[] = [];
        if (group.voicedCount > 0) details.push(`含语音 ${group.voicedCount} 个`);
        if (group.animatedCount > 0) details.push(`动图 ${group.animatedCount} 个`);
        const countSummary = details.length > 0
            ? `共 ${group.items.length} 个（${details.join('，')}）`
            : `共 ${group.items.length} 个`;
        setFontStyle(ctx, 22, 'old');
        ctx.fillStyle = GUIDE_THEME.muted;
        ctx.fillText(countSummary, titleX + titleW + 18, titleY + 1);
    }

    // Subtle header accent underline
    ctx.fillStyle = GUIDE_THEME.divider;
    ctx.fillRect(0, HEADER_HEIGHT - 2, BLOCK_MIN_WIDTH, 2);
    ctx.fillStyle = group.accentColor;
    ctx.fillRect(0, HEADER_HEIGHT - 3, 120, 3);

    // Fetch all tile stamp images concurrently
    const loadedImages = await Promise.all(
        section.items.map(entry => limit(() => loadStampImage(entry, fetchFile, strictServer))),
    );

    const gridTop = HEADER_HEIGHT + HEADER_GAP;
    for (let idx = 0; idx < section.items.length; idx++) {
        const entry = section.items[idx];
        const col = idx % TILES_PER_ROW;
        const row = Math.floor(idx / TILES_PER_ROW);
        const tileX = col * (TILE_W + TILE_GAP);
        const tileY = gridTop + row * (TILE_H + TILE_GAP);

        // Tile card
        ctx.save();
        roundedRectPath(ctx, tileX, tileY, TILE_W, TILE_H, 14);
        ctx.fillStyle = '#fbf8fa';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = GUIDE_THEME.divider;
        ctx.stroke();
        ctx.restore();

        // Stamp image
        const img = loadedImages[idx];
        const imgAreaX = tileX + 12;
        const imgAreaY = tileY + 8;
        const imgAreaW = TILE_W - 24;
        const imgAreaH = 138;
        if (img && img.width > 0 && img.height > 0) {
            const scale = Math.min(imgAreaW / img.width, imgAreaH / img.height);
            const drawW = img.width * scale;
            const drawH = img.height * scale;
            drawCrispImage(
                ctx,
                img,
                imgAreaX + (imgAreaW - drawW) / 2,
                imgAreaY + (imgAreaH - drawH) / 2,
                drawW,
                drawH,
            );
        } else {
            ctx.save();
            setFontStyle(ctx, 18, 'old');
            ctx.fillStyle = GUIDE_THEME.muted;
            drawCenteredFitText(ctx, '加载失败', tileX + TILE_W / 2, imgAreaY + imgAreaH / 2, imgAreaW);
            ctx.restore();
        }

        // Animated GIF badge when stamp has animation
        if (entry.hasAnimation) {
            drawAnimatedGifBadge(ctx, tileX + 8, tileY + 8);
        }

        // Speaker badge when stamp has voice
        if (entry.hasVoice) {
            drawVoiceSpeakerBadge(ctx, tileX + TILE_W - 20, tileY + 20, 15);
        }

        // Bottom labels
        ctx.save();
        setFontStyle(ctx, 20, 'old');
        ctx.fillStyle = GUIDE_THEME.text;
        drawCenteredFitText(ctx, entry.shortName, tileX + TILE_W / 2, tileY + 164, TILE_W - 18);

        setFontStyle(ctx, 15, 'old');
        ctx.fillStyle = GUIDE_THEME.muted;
        drawCenteredFitText(ctx, formatEntrySubLabel(entry, preferredServer), tileX + TILE_W / 2, tileY + 188, TILE_W - 18);
        ctx.restore();
    }

    return canvas;
}

function drawStampColumn(sectionCanvases: Canvas[], columnWidth: number): Canvas {
    const images: Canvas[] = [];
    const rowLine = columnWidth === line.width
        ? line
        : drawDottedLine({
            width: columnWidth,
            height: line.height,
            startX: 5,
            startY: line.height / 2,
            endX: columnWidth - 5,
            endY: line.height / 2,
            radius: 2,
            gap: 10,
            color: '#a8a8a8',
        });

    for (let index = 0; index < sectionCanvases.length; index++) {
        if (index > 0) images.push(rowLine);
        images.push(sectionCanvases[index]);
    }
    const content = stackImage(images);
    if (content.width === columnWidth) return content;
    const canvas = new Canvas(columnWidth, content.height);
    canvas.gpu = false;
    canvas.getContext('2d').drawCanvas(content, 0, 0);
    return canvas;
}

export async function drawStampList(
    entries: StampCatalogEntry[],
    options: { compress?: boolean; deps?: StampFetchDeps; strictServer?: boolean; preferredServer?: Server } = {},
): Promise<Array<Buffer | string>> {
    if (!entries || entries.length === 0) {
        return ['没有搜索到符合条件的表情'];
    }

    return runWithRenderScope(async () => {
        const fetchFile = options.deps?.downloadFileCache ?? downloadFileCache;
        const limit = pLimit(10);

        const voicedTotal = entries.filter(entry => entry.hasVoice).length;
        const animatedTotal = entries.filter(entry => entry.hasAnimation).length;
        const summaryExtras: string[] = [];
        if (voicedTotal > 0) summaryExtras.push(`含语音${voicedTotal}个`);
        if (animatedTotal > 0) summaryExtras.push(`动图${animatedTotal}个`);
        const summaryText = summaryExtras.length > 0
            ? `共${entries.length}个表情，${summaryExtras.join('，')}`
            : `共${entries.length}个表情`;

        const [title, tips] = await Promise.all([
            drawScheduleTitle('Stamp List', `表情列表（${summaryText}）`),
            drawTips({ text: STAMP_LIST_TIPS_TEXT, maxWidth: STAMP_LIST_TIPS_MIN_WIDTH }),
        ]);

        const { groups, pages } = planStampListPages(entries, {
            rowGap: line.height,
            columnGap: 30,
            minimumColumnWidth: BLOCK_MIN_WIDTH,
            maxHeight: MAX_HEIGHT,
            maxColumns: MAX_COLUMNS,
            maxPixels: options.compress === false ? undefined : MAX_PRE_ENCODE_PIXELS,
            outerWidth: 200,
            outerHeight: 100 + 80 + getLogicalHeight(title) + 34 * 3 + getLogicalHeight(tips),
            minimumOutputWidth: Math.max(title.width, tips.width),
        });

        const charIds = [...new Set(groups.map(g => g.characterId).filter((id): id is number => id !== undefined))];
        const characterIcons = new Map<number, Image | null>();
        await Promise.all(
            charIds.map(async charId => {
                const icon = await limit(() => loadCharacterBadgeIcon(charId, fetchFile));
                characterIcons.set(charId, icon);
            }),
        );

        const output: Array<Buffer | string> = [];
        const releaseAfterEncode = pages.length > 1;
        const pipeline = createPageEncodePipeline<Buffer>();

        try {
            for (const [pageIdx, page] of pages.entries()) {
                await pipeline.waitForSlot();
                const pageTitle = pages.length === 1
                    ? title
                    : await drawScheduleTitle('Stamp List', `表情列表 ${pageIdx + 1}/${pages.length}（${summaryText}）`);
                const allSectionCanvases: Canvas[] = [];
                const renderedColumns: Canvas[] = [];
                const dividerCanvases: Canvas[] = [];
                let body: Canvas | undefined;
                let pageTips: Canvas = tips;
                const releasePageCanvases = () => {
                    if (releaseAfterEncode) {
                        if (pageTitle !== title) pageTitle.width = 1;
                        if (body) body.width = 1;
                        if (pageTips !== tips) pageTips.width = 1;
                        for (const canvas of dividerCanvases) canvas.width = 1;
                        for (const canvas of renderedColumns) canvas.width = 1;
                        for (const canvas of allSectionCanvases) canvas.width = 1;
                    }
                };
                try {
                    for (const column of page.columns) {
                        const sectionCanvases = await Promise.all(
                            column.sections.map(section =>
                                renderStampSection(section, characterIcons, fetchFile, limit, Boolean(options.strictServer), options.preferredServer),
                            ),
                        );
                        allSectionCanvases.push(...sectionCanvases);
                        renderedColumns.push(drawStampColumn(sectionCanvases, column.width));
                    }

                    const actualPageHeight = Math.max(1, ...renderedColumns.map(col => col.height));
                    const columnElements: Canvas[] = [];
                    for (const [colIdx, colCanvas] of renderedColumns.entries()) {
                        if (colIdx > 0) {
                            const divider = drawDottedLine({
                                width: 30,
                                height: actualPageHeight,
                                startX: 15,
                                startY: 5,
                                endX: 15,
                                endY: actualPageHeight - 5,
                                radius: 2,
                                gap: 10,
                                color: '#a8a8a8',
                            });
                            dividerCanvases.push(divider);
                            columnElements.push(divider);
                        }
                        columnElements.push(colCanvas);
                    }

                    body = await drawDatablockHorizontal({ list: columnElements });
                    const pageTipsMaxWidth = Math.max(STAMP_LIST_TIPS_MIN_WIDTH, body.width - 100);
                    if (pageTipsMaxWidth !== STAMP_LIST_TIPS_MIN_WIDTH) {
                        pageTips = await drawTips({ text: STAMP_LIST_TIPS_TEXT, maxWidth: pageTipsMaxWidth });
                    }
                } catch (err) {
                    releasePageCanvases();
                    throw err;
                }
                const pageBody = body;
                pipeline.enqueue(
                    () => outputFinalBuffer({
                        imageList: [pageTitle, pageBody, pageTips],
                        useEasyBG: true,
                        compress: options.compress ?? true,
                        releaseCanvasAfterEncode: releaseAfterEncode,
                    }),
                    releasePageCanvases,
                );
            }
            output.push(...await pipeline.finish());
        } catch (err) {
            await pipeline.drain();
            throw err;
        }

        if (output.length > 1) {
            output.unshift('表情列表过长，已经拆分输出');
        }
        return output;
    }, { crisp: true });
}
