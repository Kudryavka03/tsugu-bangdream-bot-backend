import { FontLibrary, Image, Canvas, CanvasRenderingContext2D, loadImageData } from 'skia-canvas';
import { assetsRootPath } from '@/config';
import { GUIDE_THEME } from '@/image/theme';
FontLibrary.use("old", [`${assetsRootPath}/Fonts/old.ttf`])
FontLibrary.use("FangZhengHeiTi", [`${assetsRootPath}/Fonts/FangZhengHeiTi_GBK.ttf`])
FontLibrary.use("Montserrat", [`${assetsRootPath}/Fonts/Montserrat-ExtraBoldItalic.ttf`])
import * as path from 'path';
import { drawChild, drawCrispImage } from './resample';
import { getFontCanvasCtxFromPool } from './utils';
import { logger } from '@/logger';
import { LRUCache, LRUCacheAny, LRUCacheNumber } from '@/LRUCache';
const workerPath = path.resolve(__dirname, "../wrapTextWorker.js");

interface warpTextOptions {
    text: string,
    textSize?: number,
    maxWidth: number,
    lineHeight?: number
    color?: string,
    font?: "FangZhengHeiTi" | "old" | "default",
    forceSingleLine?:boolean
}
interface CanvasPoolItem {
    canvas: Canvas;
    width: number;
    height: number;
    busy: boolean; // 是否被占用
}
export const canvasPool: CanvasPoolItem[] = [];
const normalCanvas = new Canvas(1, 1);
const normalCtx = normalCanvas.getContext('2d');
normalCtx.textBaseline = 'alphabetic';
const drawTextCanvas: Canvas = new Canvas(1,1)



// 绘制完成后释放 Canvas
export function releaseCanvas(canvas: Canvas) {
    return
}
/*
//画文字,自动换行
export async function drawTextInWorker({
    text,
    textSize = 40,
    maxWidth,
    lineHeight = textSize * 4 / 3,
    color = GUIDE_THEME.text,
    font = "old"
}: warpTextOptions): Promise<Canvas> {
    var wrappedTextData =  await wrapText({ text, maxWidth, lineHeight, textSize });
    if (wrappedTextData.numberOfLines == 0) {
        //var canvas: Canvas = new Canvas(1, lineHeight);
        var canvas = new Canvas(1, lineHeight)

    }
    else if (wrappedTextData.numberOfLines == 1) {
        var  ctx = getFontCanvasCtxFromPool(setFontStyleArgs(textSize, 'old'));
        var width = maxWidth = ctx.measureText(wrappedTextData.wrappedText[0]).width
        var canvas = new Canvas(width, lineHeight)

    }
    else {
        //var canvas: Canvas = new Canvas(maxWidth, lineHeight * wrappedTextData.numberOfLines);
        var canvas = new Canvas(maxWidth, lineHeight * wrappedTextData.numberOfLines)

    }
    var ctx = canvas.getContext('2d')
    var cHeight = canvas.height
    var cWidth = canvas.width
    console.log(cHeight,cWidth)
    const { resultBuffer } = await drawTextPool.run({text,textSize,maxWidth,undefined,color,font,cWidth,cHeight,wrappedTextData},{name:'drawTextInternalWorker'})
    console.log(resultBuffer.buffer)
    const imgData = ctx.createImageData(cWidth, cHeight);
    imgData.data.set(Buffer.from(resultBuffer.buffer));
    //console.log(resultBuffer.buffer)
    ctx.putImageData(imgData, 0, 0);
    return canvas;
} 
*/
export function measureCtxTextWidth(ctx: CanvasRenderingContext2D, text: string): number {
    const fastFn = (ctx as any).measureTextWidth;
    if (typeof fastFn === 'function') {
        return fastFn.call(ctx, text);
    }
    return ctx.measureText(text).width;
}

const drawTextMeasureTextCache = new LRUCacheNumber(5000);
function measureTextUncached(text: string, textSize: number, font: "FangZhengHeiTi" | "old" | "default" = "old"): number {
    const ctx = getFontCanvasCtxFromPool(setFontStyleArgs(textSize, font));
    return measureCtxTextWidth(ctx, text);
}
export function drawTextMeasureText(text:string,textSize:number,font?: "FangZhengHeiTi" | "old" | "default") {
    const resolvedFont = font ?? "old";
    var MeasureTextFlags = `${text}-${textSize}-${resolvedFont}`
    if(drawTextMeasureTextCache.has(MeasureTextFlags))return drawTextMeasureTextCache.get(MeasureTextFlags)
    const width = measureTextUncached(text, textSize, resolvedFont)
    drawTextMeasureTextCache.set(MeasureTextFlags,width)
    return width
}
function drawTextWithWrapper(
    {
        text,
        textSize = 40,
        maxWidth,
        lineHeight = textSize * 4 / 3,
        color = GUIDE_THEME.text,
        font = "old",
        forceSingleLine = false,
    }: warpTextOptions,
    wrapFn: typeof wrapText,
): Canvas {
    if (forceSingleLine) {
        var width = maxWidth = drawTextMeasureText(text, textSize, font);
        var canvas = new Canvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.round(lineHeight)));
    } else {
        var wrappedTextData = wrapFn({ text, maxWidth, lineHeight, textSize, font });
        if (wrappedTextData.numberOfLines == 0) {
            var canvas = new Canvas(1, Math.max(1, Math.round(lineHeight)));
        } else if (wrappedTextData.numberOfLines == 1) {
            var width = maxWidth = drawTextMeasureText(wrappedTextData.wrappedText[0], textSize, font);
            canvas = new Canvas(Math.max(1, Math.ceil(width)), Math.max(1, Math.round(lineHeight)));
        } else {
            var canvas = new Canvas(Math.max(1, Math.ceil(maxWidth)), Math.max(1, Math.round(lineHeight * wrappedTextData.numberOfLines)));
        }
    }

    var ctx = canvas.getContext('2d');
    let y = lineHeight / 2 + textSize / 3;
    ctx.textBaseline = 'alphabetic';

    setFontStyle(ctx, textSize, font);

    ctx.fillStyle = color;
    if (forceSingleLine) {
        ctx.fillText(text, 0, y);
    } else {
        var wrappedText = wrappedTextData.wrappedText;
        for (var i = 0; i < wrappedText.length; i++) {
            ctx.fillText(wrappedText[i], 0, y);
            y += lineHeight;
        }
    }

    return canvas;
}

export function drawText(options: warpTextOptions): Canvas {
    return drawTextWithWrapper(options, wrapText);
}

/**
 * Draws slash-separated daily increment strings without splitting individual numeric
 * tokens across wrapped lines.
 */
export function drawDailyIncrementText(options: warpTextOptions): Canvas {
    return drawTextWithWrapper(options, wrapDailyIncrementText);
}

/**
 * Draws single-line or wrapped text directly onto an existing CanvasRenderingContext2D
 * without allocating an intermediate Skia Canvas. Uses exact same baseline & wrapping as `drawText`.
 */
export function drawTextToCtx(
    ctx: CanvasRenderingContext2D,
    x: number,
    yTop: number,
    {
        text,
        textSize = 40,
        maxWidth,
        lineHeight = textSize * 4 / 3,
        color = GUIDE_THEME.text,
        font = "old",
        forceSingleLine = false,
        align = "left" as CanvasTextAlign,
    }: warpTextOptions & { align?: CanvasTextAlign },
): { width: number; height: number } {
    ctx.save();
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = align;
    setFontStyle(ctx, textSize, font);
    ctx.fillStyle = color;
    let baselineY = yTop + lineHeight / 2 + textSize / 3;
    if (forceSingleLine) {
        ctx.fillText(text, x, baselineY);
        const w = drawTextMeasureText(text, textSize, font);
        ctx.restore();
        return { width: w, height: lineHeight };
    }
    const wrapped = wrapText({ text, maxWidth, lineHeight, textSize, font });
    for (let i = 0; i < wrapped.wrappedText.length; i++) {
        ctx.fillText(wrapped.wrappedText[i], x, baselineY);
        baselineY += lineHeight;
    }
    ctx.restore();
    const width =
        wrapped.numberOfLines === 0
            ? 1
            : wrapped.numberOfLines === 1
            ? drawTextMeasureText(wrapped.wrappedText[0], textSize, font)
            : maxWidth;
    return { width, height: Math.max(1, wrapped.numberOfLines) * lineHeight };
}



const wrapTextCache = new LRUCacheAny(3000);
export function wrapText({
    text,
    textSize,
    maxWidth,
    lineHeight,
    font = "old"
}: warpTextOptions) {
    const wrapFlags = `${text}-${textSize}-${maxWidth}-${font}`;

    if (wrapTextCache.has(wrapFlags)) {
        return wrapTextCache.get(wrapFlags);
    }

    const temp = text.split('\n');

    for (let i = 0; i < temp.length; i++) {
        const temptext = temp[i];

        if (temptext === "") continue;

        // 如果整行已经能放下，不需要换行
        if (drawTextMeasureText(temptext, textSize, font) <= maxWidth) {
            continue;
        }

        let left = 0;
        let right = temptext.length;
        let fitLength = 0;

        // 二分查找时不写入全局测量缓存，防止半截子串冲刷热点缓存
        while (left <= right) {
            const mid = Math.floor((left + right) / 2);
            const width = measureTextUncached(temptext.slice(0, mid), textSize, font);

            if (width <= maxWidth) {
                fitLength = mid;
                left = mid + 1;
            } else {
                right = mid - 1;
            }
        }
        // 防止0
        if (fitLength <= 0) {
            fitLength = 1;
        }

        const currentLine = temptext.slice(0, fitLength);
        const restLine = temptext.slice(fitLength);

        temp[i] = currentLine;

        if (restLine.length > 0) {
            temp.splice(i + 1, 0, restLine);
        }
    }

    // 去除空行
    for (let i = 0; i < temp.length; i++) {
        if (temp[i] === "") {
            temp.splice(i, 1);
            i--;
        }
    }

    const result = {
        numberOfLines: temp.length,
        wrappedText: temp,
    };

    wrapTextCache.set(wrapFlags, result);

    return result;
}

/**
 * Wraps slash-separated daily increment text strictly at `/` boundaries so
 * individual values (e.g. `2828/`, `1200!/`, `-10/`) never break mid-token.
 */
export function wrapDailyIncrementText({
    text,
    textSize = 40,
    maxWidth,
    lineHeight = textSize * 4 / 3,
    font = "old",
}: warpTextOptions): { numberOfLines: number; wrappedText: string[] } {
    const cacheKey = `daily:${text}-${textSize}-${maxWidth}-${font}`;
    if (wrapTextCache.has(cacheKey)) {
        return wrapTextCache.get(cacheKey);
    }

    const lines: string[] = [];
    for (const paragraph of text.split('\n')) {
        if (paragraph === '') continue;

        if (drawTextMeasureText(paragraph, textSize, font) <= maxWidth) {
            lines.push(paragraph);
            continue;
        }

        if (!paragraph.includes('/')) {
            lines.push(...wrapText({ text: paragraph, textSize, maxWidth, lineHeight, font }).wrappedText);
            continue;
        }

        const prefixMatch = paragraph.match(/^([^/\d-]+\s*)/);
        const prefix = prefixMatch ? prefixMatch[1] : '';
        const remainder = prefix ? paragraph.slice(prefix.length) : paragraph;
        const parts = remainder.split('/');

        const segments: string[] = [];
        if (prefix) {
            segments.push(prefix);
        }
        for (let i = 0; i < parts.length; i++) {
            const segment = i < parts.length - 1 ? `${parts[i]}/` : parts[i];
            if (segment) {
                segments.push(segment);
            }
        }

        let currentLine = '';
        for (const segment of segments) {
            const candidate = currentLine + segment;
            if (measureTextUncached(candidate, textSize, font) <= maxWidth) {
                currentLine = candidate;
                continue;
            }
            if (currentLine) {
                lines.push(currentLine);
                currentLine = '';
            }
            if (measureTextUncached(segment, textSize, font) <= maxWidth) {
                currentLine = segment;
            } else {
                const broken = wrapText({ text: segment, textSize, maxWidth, lineHeight, font }).wrappedText;
                if (broken.length > 0) {
                    lines.push(...broken.slice(0, -1));
                    currentLine = broken[broken.length - 1];
                }
            }
        }
        if (currentLine) {
            lines.push(currentLine);
        }
    }

    const result = {
        numberOfLines: lines.length,
        wrappedText: lines,
    };
    wrapTextCache.set(cacheKey, result);
    return result;
}


interface TextWithImagesOptions {
    textSize?: number;
    maxWidth: number;
    lineHeight?: number;
    content: (string | Canvas | Image)[];
    spacing?: number;
    color?: string;
    font?: "default" | "old"
}

function getInlineImageWidth(image: Canvas | Image, textSize: number): number {
    return image instanceof Canvas ? image.width : textSize * image.width / image.height;
}

function getInlineLineHeight(line: Array<string | Canvas | Image>, lineHeight: number): number {
    return line.reduce((height, item) => item instanceof Canvas ? Math.max(height, item.height) : height, lineHeight);
}

const measureCache = new LRUCacheNumber(5000);
function cachedMeasureText(ctx, text,textSize, font) {                             // 缓存Measure+
    const key = `${textSize}:${font}:${text}`;
    if (measureCache.has(key)) return measureCache.get(key);
    const w = measureCtxTextWidth(ctx, text);
    measureCache.set(key, w);
    return w;
}
export function clearMeasureCache(immediately:boolean = false){
    // 当内存压力大的时候，清空缓存
    var mc = measureCache.getCacheSize()
    var wtc = wrapTextCache.getCacheSize()
    var dtmtc = drawTextMeasureTextCache.getCacheSize()
    logger('clearMeasureCache','Size of measure cache:' + mc)
    logger('clearMeasureCache','Size of warp text cache:' + wtc)
    logger('clearMeasureCache','Size of drawTextMeasureTextCache:' + dtmtc)
    var str = ''
    str += ('Size of measure cache:' + mc + '\n')
    str += ('Size of warp text cache:' + wtc+'\n')
    str += ('Size of draw Text Measure Text Cache:' + dtmtc+'\n')
    return str
}
export interface TextWithImagesLayout {
    wrappedText: Array<Array<string | Image | Canvas>>;
    lineHeights: number[];
    rawHeight: number;
    width: number;
    height: number;
    textSize: number;
    spacing: number;
    color: string;
    font: "default" | "old";
}

export function layoutTextWithImages({
    textSize = 40,
    maxWidth,
    lineHeight = textSize * 4 / 3,
    content,
    spacing = textSize / 3,
    color = GUIDE_THEME.text,
    font = 'old',
}: TextWithImagesOptions): TextWithImagesLayout {
    const wrappedText = warpTextWithImages({ textSize, maxWidth, content, spacing, font });
    const lineHeights = wrappedText.map(line => getInlineLineHeight(line, lineHeight));
    let rawWidth = wrappedText.length ? maxWidth : 1;
    if (wrappedText.length === 1) {
        const measureCtx = getFontCanvasCtxFromPool(setFontStyleArgs(textSize, font));
        rawWidth = wrappedText[0].reduce((sum, item) => sum + spacing + (typeof item === 'string'
            ? cachedMeasureText(measureCtx, item, textSize, font)
            : getInlineImageWidth(item, textSize)), 0) - spacing;
    }
    const rawHeight = Math.max(lineHeight, lineHeights.reduce((sum, line) => sum + line, 0));
    return {
        wrappedText,
        lineHeights,
        rawHeight,
        width: Math.max(1, Math.ceil(rawWidth)),
        height: Math.max(1, Math.round(rawHeight)),
        textSize,
        spacing,
        color,
        font,
    };
}

export function measureTextWithImagesHeight(options: TextWithImagesOptions): number {
    return Math.floor(layoutTextWithImages(options).rawHeight);
}

/**
 * Draws pre-laid-out or inline text+images directly onto an existing CanvasRenderingContext2D
 * without allocating an intermediate Skia Canvas.
 */
export function drawTextWithImagesToCtx(
    ctx: CanvasRenderingContext2D,
    dx: number,
    dy: number,
    layoutOrOptions: TextWithImagesLayout | TextWithImagesOptions,
): { width: number; height: number } {
    const layout = 'wrappedText' in layoutOrOptions
        ? layoutOrOptions
        : layoutTextWithImages(layoutOrOptions);
    ctx.save();
    ctx.translate(Math.round(dx), Math.round(dy));
    ctx.textBaseline = 'alphabetic';
    setFontStyle(ctx, layout.textSize, layout.font);
    ctx.fillStyle = layout.color;
    let top = 0;
    for (const [index, line] of layout.wrappedText.entries()) {
        const centerY = top + layout.lineHeights[index] / 2;
        let x = 0;
        for (const item of line) {
            if (typeof item === 'string') {
                ctx.fillText(item, x, centerY + layout.textSize / 3);
                x += cachedMeasureText(ctx, item, layout.textSize, layout.font);
            } else {
                const itemWidth = getInlineImageWidth(item, layout.textSize);
                const left = Math.round(x);
                if (item instanceof Canvas) {
                    drawChild(ctx, item, left, Math.round(centerY - item.height / 2));
                } else {
                    drawCrispImage(ctx, item, left, Math.round(centerY - layout.textSize / 2), Math.max(1, Math.round(itemWidth)), Math.max(1, Math.round(layout.textSize)));
                }
                x += itemWidth;
            }
            if (x !== 0) x += layout.spacing;
        }
        top += layout.lineHeights[index];
    }
    ctx.restore();
    return { width: layout.width, height: layout.height };
}

// 画文字包含图片
export function drawTextWithImages(options: TextWithImagesOptions) {
    const layout = layoutTextWithImages(options);
    const canvas = new Canvas(layout.width, layout.height);
    drawTextWithImagesToCtx(canvas.getContext('2d'), 0, 0, layout);
    return canvas;
}

// 画文字包含图片 的计算换行
function warpTextWithImages({
    textSize = 40,
    maxWidth,
    content,
    spacing = textSize / 3,
    font = 'old'
}: TextWithImagesOptions) {
    //console.log('warpTextWithImages Excute')
    //const canvas = reCanvas;
    const ctx = getFontCanvasCtxFromPool(setFontStyleArgs(textSize, font));
    //ctx.textBaseline = 'alphabetic';
    //setFontStyle(ctx, textSize, font);
    const temp: Array<Array<string | Image | Canvas>> = [[]];
    let lineNumber = 0;
    let tempX = 0;

    function newLine() {
        lineNumber++;
        tempX = 0;
        temp.push([]);
    }

    for (let i = 0; i < content.length; i++) {
        if (content[i] == undefined || content[i] == null) {
            content[i] = "?"
        }
        if (typeof content[i] === "string") {
            //console.log('String')
            let temptext = content[i] as string;
            while (temptext.length > 0) {
                const lineBreakIndex = temptext.indexOf("\n");
                if (lineBreakIndex !== -1) {
                    const substring = temptext.slice(0, lineBreakIndex);
                    temp[lineNumber].push(substring);
                    newLine();
                    temptext = temptext.slice(lineBreakIndex + 1);
                    continue;
                }

                const remainingWidth = maxWidth - tempX;
                const measuredWidth = cachedMeasureText(ctx, temptext,textSize, font);
                if (remainingWidth >= measuredWidth) {
                    temp[lineNumber].push(temptext);
                    tempX += measuredWidth;
                    break;
                } else {
                    
                    let splitIndex = 0;
                    let left = 0;
                    let right = temptext.length - 1;
                    while (left <= right) {
                        const mid = (left + right) >> 1;
                        const substrWidth = measureCtxTextWidth(ctx, temptext.slice(0, mid));
                        if (substrWidth <= remainingWidth) {
                            splitIndex = mid;
                            left = mid + 1;
                        } else {
                            right = mid - 1;
                        }
                    }
                    
                    if (splitIndex <= 0 && tempX === 0) {
                        splitIndex = 1;
                    }
                    const substring = temptext.slice(0, splitIndex);
                    if (substring.length > 0) {
                        temp[lineNumber].push(substring);
                    }
                    newLine();
                    temptext = temptext.slice(splitIndex);
                }
            }
        } else  {
            const image = content[i];
            if (image instanceof Canvas || image instanceof Image) {
                const imageWidth = getInlineImageWidth(image, textSize);
                if (tempX + imageWidth > maxWidth) {
                    newLine();
                }
                temp[lineNumber].push(image);
                tempX += imageWidth;
            }
            tempX += spacing;
        }
    }
    if (temp[temp.length - 1].length === 0) {
        temp.pop();
    }

    return temp;
}


export var setFontStyle = function (ctx: CanvasRenderingContext2D, textSize: number, font: string) {//设置字体大小
    ctx.font = setFontStyleArgs(textSize, font)
}
export function setFontStyleArgs (textSize: number, font: string):string {//设置字体参数
    return textSize + 'px ' + (font === 'old' ? GUIDE_THEME.fontFamily : (font || 'old') + ', "Microsoft Yahei", sans-serif')
}
