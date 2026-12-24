import { Canvas, CanvasRenderingContext2D, Image, loadImage } from 'skia-canvas';
import pLimit from 'p-limit';
import { drawDatablockHorizontal } from '@/components/dataBlock';
import { line } from '@/components/list';
import { drawTips } from '@/components/tips';
import { drawScheduleTitle } from '@/components/title';
import { stackImage } from '@/components/utils';
import { outputFinalBuffer } from '@/image/output';
import { runWithRenderScope } from '@/image/renderScope';
import { drawCrispImage } from '@/image/resample';
import { roundedRectPath } from '@/image/surfaceShadow';
import { setFontStyle } from '@/image/text';
import { GUIDE_THEME } from '@/image/theme';
import {
    CATEGORY_ACCENTS,
    CATEGORY_LABELS,
    prefetchResourcePreview,
    type ResourceCatalogEntry,
    type ResourceCategory,
    type ResourceLayoutKind,
} from '@/types/Resource';
import type { ResourceFetchDeps } from '@/types/ResourceExplorer';

export const DEFAULT_RESOURCE_PAGE_SIZE = 36;
const BLOCK_MIN_WIDTH = 1160;
const HEADER_HEIGHT = 54;
const HEADER_GAP = 10;
const TILE_GAP = 14;
const CHECKER_SIZE = 12;

interface TileLayoutSpec {
    cols: number;
    tileW: number;
    tileH: number;
    imgPadX: number;
    imgTop: number;
    imgH: number;
    titleY: number;
    subY: number;
}

const TILE_SPECS: Record<ResourceLayoutKind, TileLayoutSpec> = {
    square: {
        cols: 6,
        tileW: 180,
        tileH: 214,
        imgPadX: 12,
        imgTop: 10,
        imgH: 138,
        titleY: 168,
        subY: 194,
    },
    wide: {
        cols: 3,
        tileW: 374,
        tileH: 168,
        imgPadX: 12,
        imgTop: 10,
        imgH: 92,
        titleY: 122,
        subY: 148,
    },
    tall: {
        cols: 4,
        tileW: 277,
        tileH: 340,
        imgPadX: 12,
        imgTop: 10,
        imgH: 264,
        titleY: 294,
        subY: 320,
    },
};

export interface ResourceListOptions {
    page?: number;
    pageSize?: number;
    subtitle?: string;
    tips?: string;
    compress?: boolean;
    deps?: ResourceFetchDeps;
}

interface ResourceGroup {
    category: ResourceCategory;
    label: string;
    accent: string;
    layout: ResourceLayoutKind;
    items: ResourceCatalogEntry[];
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
    const display = text.length > 44 ? `${text.slice(0, 41)}...` : text;
    const width = typeof (ctx as any).measureTextWidth === 'function'
        ? (ctx as any).measureTextWidth(display)
        : ctx.measureText(display).width;
    const scaleX = width > maxWidth && width > 0 ? maxWidth / width : 1;
    ctx.translate(cx, cy);
    if (scaleX < 1) {
        ctx.scale(scaleX, 1);
    }
    ctx.fillText(display, 0, 0);
    ctx.restore();
}

function drawCheckerboard(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
): void {
    ctx.save();
    roundedRectPath(ctx, x, y, w, h, 8);
    ctx.clip();
    ctx.fillStyle = '#f7f4f6';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#ece6ea';
    for (let cy = 0; cy < h; cy += CHECKER_SIZE) {
        const rowOffset = Math.floor(cy / CHECKER_SIZE) % 2;
        for (let cx = rowOffset * CHECKER_SIZE; cx < w; cx += CHECKER_SIZE * 2) {
            ctx.fillRect(x + cx, y + cy, CHECKER_SIZE, CHECKER_SIZE);
        }
    }
    ctx.restore();
}

function groupPageEntries(entries: ResourceCatalogEntry[]): ResourceGroup[] {
    const groups: ResourceGroup[] = [];
    const byCategory = new Map<ResourceCategory, ResourceGroup>();
    for (const entry of entries) {
        let group = byCategory.get(entry.category);
        if (!group) {
            group = {
                category: entry.category,
                label: entry.categoryLabel || CATEGORY_LABELS[entry.category],
                accent: CATEGORY_ACCENTS[entry.category] ?? '#8c8589',
                layout: entry.layout,
                items: [],
            };
            byCategory.set(entry.category, group);
            groups.push(group);
        }
        group.items.push(entry);
    }
    return groups;
}

async function loadThumbnail(
    entry: ResourceCatalogEntry,
    deps?: ResourceFetchDeps,
): Promise<Image | null> {
    try {
        const buf = await prefetchResourcePreview(entry, deps);
        if (!buf) return null;
        const img = await loadImage(buf);
        if (img.width <= 0 || img.height <= 0) return null;
        return img;
    } catch {
        return null;
    }
}

async function renderGroupSection(
    group: ResourceGroup,
    limit: ReturnType<typeof pLimit>,
    deps?: ResourceFetchDeps,
): Promise<Canvas> {
    const spec = TILE_SPECS[group.layout];
    const rows = Math.max(1, Math.ceil(group.items.length / spec.cols));
    const gridW = spec.cols * spec.tileW + (spec.cols - 1) * TILE_GAP;
    const offsetX = Math.floor((BLOCK_MIN_WIDTH - gridW) / 2);
    const gridH = rows * spec.tileH + (rows - 1) * TILE_GAP;
    const totalH = HEADER_HEIGHT + HEADER_GAP + gridH;

    const canvas = new Canvas(BLOCK_MIN_WIDTH, totalH);
    canvas.gpu = false;
    const ctx = canvas.getContext('2d');

    // Header bar
    ctx.fillStyle = group.accent;
    roundedRectPath(ctx, 4, 12, 8, HEADER_HEIGHT - 24, 4);
    ctx.fill();

    setFontStyle(ctx, 28, 'old');
    ctx.fillStyle = GUIDE_THEME.text;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(group.label, 22, HEADER_HEIGHT / 2);

    const labelW = typeof (ctx as any).measureTextWidth === 'function'
        ? (ctx as any).measureTextWidth(group.label)
        : ctx.measureText(group.label).width;
    setFontStyle(ctx, 20, 'old');
    ctx.fillStyle = GUIDE_THEME.muted;
    ctx.fillText(`本页 ${group.items.length} 项`, 22 + labelW + 16, HEADER_HEIGHT / 2 + 1);

    ctx.fillStyle = GUIDE_THEME.divider;
    ctx.fillRect(0, HEADER_HEIGHT - 2, BLOCK_MIN_WIDTH, 2);
    ctx.fillStyle = group.accent;
    ctx.fillRect(0, HEADER_HEIGHT - 3, 120, 3);

    const loaded = await Promise.all(
        group.items.map(entry => limit(() => loadThumbnail(entry, deps))),
    );

    const gridTop = HEADER_HEIGHT + HEADER_GAP;
    for (let i = 0; i < group.items.length; i++) {
        const entry = group.items[i];
        const col = i % spec.cols;
        const row = Math.floor(i / spec.cols);
        const tileX = offsetX + col * (spec.tileW + TILE_GAP);
        const tileY = gridTop + row * (spec.tileH + TILE_GAP);

        // Card container
        ctx.save();
        roundedRectPath(ctx, tileX, tileY, spec.tileW, spec.tileH, 12);
        ctx.fillStyle = '#fbf8fa';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = GUIDE_THEME.divider;
        ctx.stroke();
        ctx.restore();

        // Image box with soft checkerboard for transparent PNG clarity
        const imgX = tileX + spec.imgPadX;
        const imgY = tileY + spec.imgTop;
        const imgW = spec.tileW - spec.imgPadX * 2;
        const imgH = spec.imgH;
        drawCheckerboard(ctx, imgX, imgY, imgW, imgH);

        const img = loaded[i];
        if (img) {
            const scale = Math.min(imgW / img.width, imgH / img.height);
            const drawW = img.width * scale;
            const drawH = img.height * scale;
            drawCrispImage(
                ctx,
                img,
                imgX + (imgW - drawW) / 2,
                imgY + (imgH - drawH) / 2,
                drawW,
                drawH,
            );
        } else {
            ctx.save();
            setFontStyle(ctx, 18, 'old');
            ctx.fillStyle = GUIDE_THEME.muted;
            drawCenteredFitText(ctx, '加载失败', tileX + spec.tileW / 2, imgY + imgH / 2, imgW - 8);
            ctx.restore();
        }

        // Optional server tag badge
        if (entry.serverTag) {
            ctx.save();
            roundedRectPath(ctx, tileX + 8, tileY + 8, 38, 22, 6);
            ctx.fillStyle = group.accent;
            ctx.fill();
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
            setFontStyle(ctx, 13, 'old');
            ctx.fillStyle = '#ffffff';
            drawCenteredFitText(ctx, entry.serverTag, tileX + 27, tileY + 19.5, 32);
            ctx.restore();
        }

        // Title & fetch subcommand
        ctx.save();
        setFontStyle(ctx, 19, 'old');
        ctx.fillStyle = GUIDE_THEME.text;
        drawCenteredFitText(ctx, entry.name, tileX + spec.tileW / 2, tileY + spec.titleY, spec.tileW - 18);

        setFontStyle(ctx, 14, 'old');
        ctx.fillStyle = GUIDE_THEME.muted;
        const hintLabel = entry.subLabel || entry.fetchCommand;
        drawCenteredFitText(ctx, hintLabel, tileX + spec.tileW / 2, tileY + spec.subY, spec.tileW - 18);
        ctx.restore();
    }

    return canvas;
}

export async function drawResourceList(
    entries: ResourceCatalogEntry[],
    options: ResourceListOptions = {},
): Promise<Array<Buffer | string>> {
    if (!entries || entries.length === 0) {
        return ['没有搜索到符合条件的资源'];
    }

    const pageSize = Math.max(1, options.pageSize ?? DEFAULT_RESOURCE_PAGE_SIZE);
    const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
    const page = options.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) {
        return [`错误: 页码超出范围（共 ${totalPages} 页）`];
    }

    const pageEntries = entries.slice((page - 1) * pageSize, page * pageSize);
    const groups = groupPageEntries(pageEntries);
    const limit = pLimit(10);

    const summary = totalPages > 1
        ? `${options.subtitle ? `${options.subtitle} · ` : ''}共 ${entries.length} 项（第 ${page}/${totalPages} 页）`
        : `${options.subtitle ? `${options.subtitle} · ` : ''}共 ${entries.length} 项`;
    const tipsText = options.tips
        ?? (totalPages > 1
            ? `提示: 发送「找资源 <编号/名称/路径>」下载 PNG 原图 · 翻页请加「-p ${Math.min(page + 1, totalPages)}」或「第${Math.min(page + 1, totalPages)}页」`
            : '提示: 发送「找资源 <编号/名称/路径>」下载无损 PNG 原图（不包含表情与音乐）');

    return runWithRenderScope(async () => {
        const [title, tips] = await Promise.all([
            drawScheduleTitle('Resource List', summary),
            drawTips({ text: tipsText, maxWidth: BLOCK_MIN_WIDTH + 100 }),
        ]);

        const sectionCanvases: Canvas[] = [];
        for (const group of groups) {
            sectionCanvases.push(await renderGroupSection(group, limit, options.deps));
        }

        const stackedParts: Canvas[] = [];
        for (let i = 0; i < sectionCanvases.length; i++) {
            if (i > 0) stackedParts.push(line);
            stackedParts.push(sectionCanvases[i]);
        }
        const stacked = stackImage(stackedParts);
        const body = await drawDatablockHorizontal({ list: [stacked] });

        const buf = await outputFinalBuffer({
            imageList: [title, body, tips],
            useEasyBG: true,
            compress: options.compress ?? true,
        });
        return [buf];
    }, { crisp: true });
}
