import { Canvas, Image } from 'skia-canvas';
import { BackgroundStyle, DEFAULT_BACKGROUND_STYLE, getBackgroundColor, CreateBG, CreateBGEazy, CreateBGPure } from '@/image/BG';
import { logger } from '@/logger';
import { drawDecoratedImage, getLogicalHeight } from '@/image/surfaceShadow';
import { getJpegQuality } from '@/image/jpegQuality';
var useGpu = false  // 控制是否使用GPU
/** JPEG 色度降采样像素阈值（超过 5.0 MPx 才启用 4:2:0 降采样，不超过的不降采样） */
export const JPEG_DOWNSAMPLE_PIXEL_THRESHOLD = 5_000_000;
export const ESTIMATED_5MB_PIXEL_THRESHOLD = JPEG_DOWNSAMPLE_PIXEL_THRESHOLD;
/** highClarity 中小图（<= 5.0 MPx）使用的 JPEG 质量 */
export const HIGH_CLARITY_SMALL_JPEG_QUALITY = 0.85;
/** 绘制阶段像素上限，超出时在分配画布前按比例降分辨率绘制，兼顾体积与内存性能 */
export const MAX_PRE_ENCODE_PIXELS = 42_000_000;

interface outputFinalOptions {
    startWithSpace?: boolean;
    imageList: Array<Image | Canvas>;
    useEasyBG?: boolean;
    text?: string;
    BGimage?: Image;
    compress?: boolean;
    highClarity?: boolean;
    jpegQuality?: number;
    force444?: boolean;
    maxPixels?: number;
    releaseCanvasAfterEncode?: boolean;
    usePureBG?: boolean;
    useNoneBG?: boolean;
    backgroundStyle?: BackgroundStyle;
}

export function resolveJpegEncodeOptions(
    pixels: number,
    highClarity = false,
): { quality: number; downsample: boolean } {
    const useHighClaritySmall = highClarity && pixels <= JPEG_DOWNSAMPLE_PIXEL_THRESHOLD;
    return {
        quality: useHighClaritySmall ? HIGH_CLARITY_SMALL_JPEG_QUALITY : getJpegQuality(pixels),
        downsample: !useHighClaritySmall,
    };
}

//将图片列表从上到下叠在一起输出为一张图片
export var outputFinalCanv = async function ({ imageList,
    startWithSpace = true,
    useEasyBG = true,
    text = 'BanG Dream!',
    BGimage,
    maxPixels,
    usePureBG = false,
    useNoneBG=false,
    backgroundStyle = DEFAULT_BACKGROUND_STYLE,
}: outputFinalOptions
): Promise<Canvas> {
    //console.log(imageList)
    const componentGap = 30
    let allH = 30
    if (startWithSpace) {
        allH += 50
    }
    var maxW = 0
    for (var i = 0; i < imageList.length; i++) {
        allH = allH + getLogicalHeight(imageList[i])
        allH += componentGap
        if (imageList[i].width > maxW) {
            maxW = imageList[i].width
        }
    }
    const rawSize = maxW * allH
    let preScale = 1
    let canvasW = Math.max(1, Math.round(maxW))
    let canvasH = Math.max(1, Math.round(allH))
    if (maxPixels != null && Number.isFinite(maxPixels) && maxPixels > 0 && rawSize > maxPixels) {
        preScale = Math.sqrt(maxPixels / rawSize)
        canvasW = Math.max(1, Math.round(maxW * preScale))
        canvasH = Math.max(1, Math.round(allH * preScale))
        logger(
            'imageOutput',
            `预判像素过大 (${maxW}x${allH}, ${(rawSize / 1e6).toFixed(2)}M px > ${(maxPixels / 1e6).toFixed(1)}M px)，已降分辨率绘制 -> ${canvasW}x${canvasH} (scale=${preScale.toFixed(2)})`,
        )
    }

    var tempcanv = new Canvas(canvasW, canvasH)
    tempcanv.gpu = useGpu
    
    var ctx = tempcanv.getContext("2d")
    ctx.imageSmoothingEnabled = false
    const bgColor = getBackgroundColor(backgroundStyle)
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvasW, canvasH);
    // Size-based fallbacks may simplify the default background, but explicit
    // plain or event-artwork choices must not be overwritten.
    if (!useNoneBG && useEasyBG && !usePureBG) {
        if (rawSize >= 6150000) usePureBG = true
        if (rawSize >= 78000000) useNoneBG = true
    }
    if (useNoneBG){

    }
    else if (usePureBG){
        await CreateBGPure({
            width: canvasW,
            height: canvasH,
            canvas: tempcanv,
            backgroundStyle,
            backgroundAlreadyFilled: true,
        })
    }
    else if (useEasyBG) {
        await CreateBGEazy({
            width: canvasW,
            height: canvasH,
            canv: tempcanv,
            backgroundStyle,
            backgroundAlreadyFilled: true,
        })
            
    }
    else  {
        ctx.drawCanvas(await CreateBG({
            text,
            image: BGimage,
            width: canvasW,
            height: canvasH,
            backgroundStyle,
        }), 0, 0)
    }


    let allH2 = 0
    if (startWithSpace) {
        allH2 += 50
    }
    if (preScale < 1) {
        ctx.save()
        ctx.scale(preScale, preScale)
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
    }
    for (var i = 0; i < imageList.length; i++) {
        const component = imageList[i]
        // Replay vector drawing at the protected size without rasterizing the component first.
        drawDecoratedImage(ctx, component, 0, allH2, true)
        allH2 = allH2 + getLogicalHeight(component)
        allH2 += componentGap
    }
    if (preScale < 1) {
        ctx.restore()
    }

    return (tempcanv)
}



//输出为二进制流
export var outputFinalBuffer = async function ({
    startWithSpace = true,
    imageList,
    useEasyBG = true,
    text,
    BGimage,
    compress = true,
    highClarity = false,
    jpegQuality,
    force444 = false,
    maxPixels,
    releaseCanvasAfterEncode = false,
    usePureBG = false,
    useNoneBG = false,
    backgroundStyle = DEFAULT_BACKGROUND_STYLE,
}: outputFinalOptions): Promise<Buffer> {
    const effectiveMaxPixels = compress ? (maxPixels ?? MAX_PRE_ENCODE_PIXELS) : undefined
    var tempcanv = await outputFinalCanv({
        startWithSpace,
        imageList,
        useNoneBG,
        usePureBG,
        useEasyBG,
        text,
        BGimage,
        maxPixels: effectiveMaxPixels,
        backgroundStyle,
    })
    var tempBuffer: Buffer
    try {
        if (compress != undefined && compress) {
            const pixels = tempcanv.height * tempcanv.width
            const baseJpegOptions = resolveJpegEncodeOptions(pixels, highClarity)
            const jpegOptions = {
                quality: jpegQuality ?? baseJpegOptions.quality,
                downsample: force444 ? false : baseJpegOptions.downsample,
            }
            if (jpegOptions.downsample && pixels > JPEG_DOWNSAMPLE_PIXEL_THRESHOLD) {
                logger(
                    'imageOutput',
                    `触发降采样编码: ${tempcanv.width}x${tempcanv.height} (${(pixels / 1e6).toFixed(2)}M px), quality=${jpegOptions.quality}, downsample=true`,
                )
            }
            tempBuffer = await tempcanv.toBuffer('jpeg', jpegOptions)
        }
        else {
            tempBuffer = await tempcanv.toBuffer('png')
        }
    } finally {
        if (releaseCanvasAfterEncode) tempcanv.width = 1;
    }
    /*
    logger('imageOutput', JSON.stringify({
        width: tempcanv.width,
        height: tempcanv.height,
        pixels: tempcanv.width * tempcanv.height,
        format: compress ? 'jpeg' : 'png',
        compress,
        ...(compress ? { quality: qualityValue, downsample: true } : {}),
        bytes: tempBuffer.length,
        startWithSpace,
        requestedBackground: { useEasyBG, usePureBG, useNoneBG, backgroundStyle },
        imageCount: imageList.length,
    }))
        */
    return (tempBuffer)
    
    
}
