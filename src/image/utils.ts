import { fileExists } from '@/api/downloader';
import { LRUCacheAny } from '@/LRUCache';
import * as fs from 'fs';
import * as path from 'path';
import { Canvas, loadImage, Image,CanvasRenderingContext2D as SkiaCtx } from 'skia-canvas';
import svg2img  from 'svg2img';
import { loadOrCreateDiskImage } from '@/image/renderScope';

const assetsRootPath: string = path.join(__dirname, '../../assets');

export const assetErrorImageBuffer = fs.readFileSync(`${assetsRootPath}/err.png`)
export const assetErrorImage = loadImage(fs.readFileSync(`${assetsRootPath}/err.png`))
const MAX_CACHE_SIZE = 100;  // 设置SkiaCtx最大缓存量
const ENABLE_CACHE = true; // 是否启用缓存
const FontCanvasPool = new LRUCacheAny(MAX_CACHE_SIZE);
//const FontCanvasPool = new Map<string, SkiaCtx>();

export function getFontCanvasCtxFromPool(fontArgs: string):SkiaCtx {
  if (!FontCanvasPool.has(fontArgs)) {
    //console.log('Creat new CanvasCtx: '+fontArgs)
    const canvas = new Canvas(1, 1);
    const ctx = canvas.getContext("2d");
    ctx.textBaseline = 'alphabetic'
    ctx.font = fontArgs;
    FontCanvasPool.set(fontArgs, ctx);
  }
  return FontCanvasPool.get(fontArgs);
}


//import {Worker,MessageChannel,MessagePort,SHARE_ENV} from 'node:worker_threads';
//import Piscina from 'piscina';

//const jsonWorker = new Worker('./jsonWorker.js');

//const pool = new Piscina({ filename: workerPath,minThreads:4,maxThreads:4 });


//const jsonWorker = new Worker('./jsonWorker.js');
/*
const workerPath = path.resolve(__dirname, "../readFileWorker.js");
const readFileWorker = new Worker(workerPath,{execArgv: ['--inspect=9233']}); // 如果需要debug new Worker(workerPath,{execArgv: ['--inspect=9233']})
const pending = new Map();
readFileWorker.on('message', msg => {
  const { id, result, error } = msg;
  const handler = pending.get(id);
  if (!handler) return;

  if (error) handler.reject(new Error(error));
  else handler.resolve(result);

  pending.delete(id);
});

async function callWorker<T>(action: string, text: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = Math.random();
    pending.set(id, { resolve, reject });

    readFileWorker.postMessage({ id, action, text });
  });
}
*/

export async function loadImageFromPath(path: string): Promise<Image> {
    //判断文件是否存在
    if (!await fileExists(path)) {
        return assetErrorImage;
    }
    //const stats =  fs.statSync(path);
    //const buf: Buffer = await pool.run(path, { name: 'readFiles'});
    //const buffer = new Buffer()
    return await loadImage(await fs.promises.readFile(path));
}




//指定字体，字号，文本，获取文本宽度
export function getTextWidth(text: string, textSize: number, font: string) {    // 可以转移到worker
    //const canvas = reCanvas;
    const context = getFontCanvasCtxFromPool( `${textSize}px ${font}`);;
    if (!context) {
        throw new Error("Cannot create canvas context");
    }

    //context.font = `${textSize}px ${font}`;
    if (typeof (context as any).measureTextWidth === 'function') {
        return (context as any).measureTextWidth(text);
    }
    const metrics = context.measureText(text);

    return metrics.width;
}

function convertSvgToPngBuffer(svg: string, width: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        svg2img(svg, {
            resvg: { fitTo: { mode: 'width', value: width } },
        }, (error, buffer) => {
            if (error) {
                reject(new Error(`Failed to convert SVG to PNG: ${error.message}`));
                return;
            }
            resolve(buffer);
        });
    });
}

const sizedSvgImages = new LRUCacheAny(128);
const pendingSvgImages = new Map<string, Promise<Image>>();

export function loadSizedSvgImage(
    sourceKey: string,
    targetWidth: number,
    loadSvg: () => Promise<Buffer>,
): Promise<Image> {
    const width = Number.isFinite(targetWidth) ? Math.max(1, Math.round(targetWidth)) : 100;
    const cacheKey = `${sourceKey}:w${width}`;
    const cached: Image | null = sizedSvgImages.get(cacheKey);
    if (cached) return Promise.resolve(cached);

    let pending = pendingSvgImages.get(cacheKey);
    if (!pending) {
        pending = loadSvg().then(buffer => {
            // Disk keys are hashed. Test fixtures and updated icons can share a URL
            // with a real icon, but must never share a rasterized thumbnail.
            const svg = buffer.toString('utf8');
            return loadOrCreateDiskImage('svg_icon', `${cacheKey}:${svg}`, () => convertSvgToPngBuffer(svg, width));
        }).then(image => {
            sizedSvgImages.set(cacheKey, image);
            return image;
        }).finally(() => {
            pendingSvgImages.delete(cacheKey);
        });
        pendingSvgImages.set(cacheKey, pending);
    }
    return pending;
}
