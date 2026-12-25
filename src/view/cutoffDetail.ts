import { Event } from '@/types/Event';
import { drawDailyIncrementList, drawList, line, drawListMerge } from '@/components/list';
import { drawDatablock } from '@/components/dataBlock'
import { Image, Canvas, CanvasRenderingContext2D } from 'skia-canvas'
import {
    changeTimePeriodFormat,
    changeTimefomant,
    formatCutoffDailyIncrementTitle,
    getDateByServerTimezone,
    normalizeTimestamp,
} from '@/components/list/time';
import { Server } from '@/types/Server';
import { drawTitle } from '@/components/title'
import { outputFinalBuffer } from '@/image/output'
import { drawTextMeasureText, setFontStyle } from '@/image/text'
import { roundedRectPath } from '@/image/surfaceShadow';
import { GUIDE_THEME, guideGradient } from '@/image/theme';
import { checkCutoffEventIfNeedFallbackToUpperServer, Cutoff, loadCutoff } from "@/types/Cutoff";
import { drawCutoffChart } from '@/components/chart/cutoffChart'
import { assetsRootPath, serverNameFullList } from '@/config';
import { drawEventDatablock } from '@/components/dataBlock/event';
import { statusName } from '@/config';
import { drawTips } from '@/components/tips';
//import path from 'path';
import { logger } from '@/logger';
import mainAPI from '@/types/_Main';
//import { drawCutoffHistoryChart } from '@/components/chart/cutoffHistoryChart';
import { CutoffEventTop } from '@/types/CutoffEventTop';
import { Band } from '@/types/Band';
import {
    classifyCutoffIntensity,
    computeCutoffRhythmMetrics,
    formatCompactWan,
    getCutoffShortSpeed,
    sampleCutoffAtSameElapsedTime,
    TimePresentEP,
} from '@/types/cutoffCompareHelper';
export type { TimePresentEP };

function formatPeakTimestamp(ms: number, server: Server): string {
    const d = getDateByServerTimezone(normalizeTimestamp(ms), server);
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mi = String(d.getUTCMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
}

function drawRhythmHeaderPill(
    ctx: CanvasRenderingContext2D,
    rightX: number,
    centerY: number,
    opts: {
        labelPrefix?: string;
        text: string;
        bg: string;
        border: string;
        color: string;
        prefixColor?: string;
        dot?: string;
    },
    fontSize = 21,
    height = 36,
): number {
    ctx.save();
    setFontStyle(ctx, fontSize, 'old');
    const prefixW = opts.labelPrefix ? ctx.measureText(opts.labelPrefix).width : 0;
    const textW = ctx.measureText(opts.text).width;
    const dotSpace = opts.dot ? 18 : 0;
    const padX = 14;
    const pillW = Math.round(dotSpace + prefixW + textW + padX * 2);
    const leftX = Math.round(rightX - pillW);
    const topY = Math.round(centerY - height / 2);

    roundedRectPath(ctx, leftX, topY, pillW, height, height / 2);
    ctx.fillStyle = opts.bg;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = opts.border;
    ctx.stroke();

    let curX = leftX + padX;
    if (opts.dot) {
        ctx.beginPath();
        ctx.arc(curX + 4.5, centerY, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = opts.dot;
        ctx.fill();
        curX += dotSpace;
    }

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    if (opts.labelPrefix) {
        ctx.fillStyle = opts.prefixColor ?? GUIDE_THEME.muted;
        ctx.fillText(opts.labelPrefix, curX, centerY + 1);
        curX += prefixW;
    }
    ctx.fillStyle = opts.color;
    ctx.fillText(opts.text, curX, centerY + 1);
    ctx.restore();
    return pillW;
}

/**
 * Draw the 1x2 rhythm twin-card panel above the cutoff chart,
 * placing the `日均增` pill right to the left of the intensity badge in the header bar.
 */
function drawCutoffRhythmTwinCards(cutoff: Cutoff): Canvas {
    const W = 800;
    const headerH = 44;
    const cardH = 132;
    const gap = 18;
    const cardW = (W - gap) / 2;
    const H = headerH + 12 + cardH;

    const avgDaily = cutoff.getAvgDailyIncrement();
    const m = computeCutoffRhythmMetrics(cutoff.cutoffs);
    const intensity = classifyCutoffIntensity(m.intensityRatio, cutoff.status === 'ended');

    const canvas = new Canvas(W, H);
    const ctx = canvas.getContext('2d');

    // Header: left pink bar + title, right [日均增 XX万] + [● 升温加速 1.36x]
    ctx.save();
    ctx.fillStyle = guideGradient(ctx, 0, 8, 6, 26);
    roundedRectPath(ctx, 0, 8, 6, 26, 3);
    ctx.fill();
    setFontStyle(ctx, 28, 'old');
    ctx.fillStyle = GUIDE_THEME.text;
    ctx.textBaseline = 'middle';
    ctx.fillText('竞争烈度与推进节奏', 18, 21);
    ctx.restore();

    const intensityW = drawRhythmHeaderPill(
        ctx,
        W,
        21,
        {
            text: intensity.badgeText,
            bg: intensity.bg,
            border: intensity.border,
            color: intensity.text,
            dot: intensity.dot,
        },
        21,
        36,
    );

    drawRhythmHeaderPill(
        ctx,
        W - intensityW - 10,
        21,
        {
            labelPrefix: '日均增 ',
            text: `${avgDaily}万`,
            bg: '#fff5f8',
            border: '#f5cddb',
            prefixColor: GUIDE_THEME.muted,
            color: '#d81b60',
        },
        21,
        36,
    );

    const topY = headerH + 12;

    // Left Card: 单小时最高爆发
    ctx.save();
    roundedRectPath(ctx, 0, topY, cardW, cardH, 16);
    ctx.fillStyle = '#fff7f9';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fbd5e0';
    ctx.stroke();

    roundedRectPath(ctx, 14, topY + 18, 4, cardH - 36, 2);
    ctx.fillStyle = '#ff3b72';
    ctx.fill();

    setFontStyle(ctx, 22, 'old');
    ctx.fillStyle = GUIDE_THEME.muted;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('单小时最高爆发', 30, topY + 36);

    setFontStyle(ctx, 38, 'old');
    ctx.fillStyle = '#d81b60';
    const peakMain = m.peak1hSpeed != null && m.peak1hSpeed > 0 ? `${formatCompactWan(m.peak1hSpeed)}/h` : '暂无记录';
    ctx.fillText(peakMain, 30, topY + 82);

    setFontStyle(ctx, 21, 'old');
    ctx.fillStyle = GUIDE_THEME.muted;
    let peakSub = '需满 1 小时连续采样';
    if (m.peak1hSpeed != null && m.peak1hSpeed > 0 && m.peak1hTime != null) {
        const tsStr = formatPeakTimestamp(m.peak1hTime, cutoff.server);
        peakSub = m.peak1hDeltaEp != null && m.peak1hDeltaEp > 0
            ? `+${m.peak1hDeltaEp.toLocaleString('en-US')}   ${tsStr}`
            : `峰值时刻   ${tsStr}`;
    }
    ctx.fillText(peakSub, 30, topY + 113);
    ctx.restore();

    // Right Card: 全程均速 / 活跃率
    const rx = cardW + gap;
    ctx.save();
    roundedRectPath(ctx, rx, topY, cardW, cardH, 16);
    ctx.fillStyle = '#faf8f9';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#e8dde1';
    ctx.stroke();

    roundedRectPath(ctx, rx + 14, topY + 18, 4, cardH - 36, 2);
    ctx.fillStyle = '#ff79a9';
    ctx.fill();

    setFontStyle(ctx, 22, 'old');
    ctx.fillStyle = GUIDE_THEME.muted;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('全程均速 / 活跃率', rx + 30, topY + 36);

    if (m.activeRate != null && Number.isFinite(m.activeRate)) {
        const barW = 78;
        const barH = 8;
        const bx = rx + cardW - barW - 20;
        const by = topY + 24;
        roundedRectPath(ctx, bx, by, barW, barH, 4);
        ctx.fillStyle = 'rgba(255, 59, 114, 0.12)';
        ctx.fill();
        const fillW = Math.max(8, Math.min(barW, Math.round(barW * (m.activeRate / 100))));
        roundedRectPath(ctx, bx, by, fillW, barH, 4);
        ctx.fillStyle = GUIDE_THEME.primarySoft;
        ctx.fill();
    }

    setFontStyle(ctx, 38, 'old');
    ctx.fillStyle = GUIDE_THEME.text;
    const avgSpeedMain =
        m.speedAll != null
            ? (m.speedAll > 0 ? `${formatCompactWan(m.speedAll)}/h` : '0/h')
            : '-';
    ctx.fillText(avgSpeedMain, rx + 30, topY + 82);

    setFontStyle(ctx, 21, 'old');
    ctx.fillStyle = GUIDE_THEME.muted;
    const rateSub = m.activeRate != null ? `采样变动率 ${m.activeRate.toFixed(1)}%` : '暂无有效采样区间';
    ctx.fillText(rateSub, rx + 30, topY + 113);
    ctx.restore();

    return canvas;
}

function drawSpeedRows(columns: Canvas[], speed: number, short: ReturnType<typeof getCutoffShortSpeed>) {
    const showBoth = short && Number.isFinite(speed) && short.speed !== speed;
    const text = showBoth ? `${short.speed}/${speed} pt/h` : `${speed} pt/h`;
    const speedColumn = drawList({
        key: showBoth ? `近${short.minutes}分/1小时 时速` : '当前时速',
        text,
    });
    // 对比页多一列数据来源，双时速或长数字可能超出剩余列宽。
    const width = drawTextMeasureText(text, 40) + 40;
    const widths = columns.length === 1 && width > 400 ? [320, 480] : undefined;
    const separate = columns.length === 1 ? width > 480 : showBoth || width > 800 / 3;
    return separate ? [drawListMerge(columns), speedColumn]
        : [drawListMerge([...columns, speedColumn], 800, false, 'top', widths)];
}

function drawSpeedTip(short: ReturnType<typeof getCutoffShortSpeed>) {
    if (short?.singleRiseAt != null) {
        const ago = changeTimePeriodFormat(Math.max(0, Date.now() - short.singleRiseAt));
        return drawTips({ text: `近${short.minutes}分钟仅记录到 1 次涨分（${ago}前）` });
    }
    if (short?.restartCount && short.speed > 0) {
        return drawTips({ text: `停涨后已涨分 ${short.restartCount} 次，按恢复后的增量计算` });
    }
    return null;
}

function predictionField(cutoff: Cutoff) {
    const model = cutoff.predictEP2;
    return model ? { key: '模型预测', text: String(model) }
        : { key: '当前预测线', text: String(cutoff.predictEP || '数据不足') };
}

export function formatCutoffPredictions(cutoff: Cutoff): string {
    if (!cutoff.canPredict) return '';
    const { key, text } = predictionField(cutoff);
    return `${key}: ${text}\n`;
}

function drawPredictionRow(cutoff: Cutoff, speed: number): Canvas {
    const latest = cutoff.cutoffs.at(-1);
    return drawListMerge([
        drawList(predictionField(cutoff)),
        drawList({
            key: '线性外推',
            text: latest && Number.isFinite(speed)
                ? String(Math.round(speed * (cutoff.endAt - latest.time) / 3600000 + latest.ep))
                : '无数据',
        }),
        drawList({ key: '与上一点变化', text: latest ? `+${getPrevDifference(cutoff)}` : '无数据' }),
    ]);
}

export async function drawCutoffDetail(eventId: number, tier: number, mainServer: Server, compress: boolean,eventId2?:number): Promise<Array<Buffer | string>> {
    //if (!mainAPI['events'][`${eventId}`]['endAt'][mainServer]) return [`错误: ${serverNameFullList[mainServer]} 活动不存在或未举办`]
    const requestedServer = mainServer
    mainServer = checkCutoffEventIfNeedFallbackToUpperServer(eventId,mainServer)
    var cutoff = loadCutoff(eventId, mainServer, tier)
    var cutoffGroup = []
    if (cutoff.isExist == false) {
        return [`错误: ${serverNameFullList[mainServer]} 活动或档线不存在`]
    }
    cutoffGroup.push(cutoff.initFull(undefined, requestedServer))
    // 获取T10分数
    var event = new Event(eventId)
    var cutoffT10AvgScoreWorkGroup = []
    var cutoffT10Record = new Map<number,number>()
    // 检查当前活动是否已经开始
    const isEndEvent = cutoff.status === 'ended'    // true为已举办
    if (isEndEvent) cutoffGroup.push(await getTop10AvgScore(event,mainServer,cutoffT10Record))


    const drawPromise = await drawEventDatablock(event, [mainServer]).catch(err => {
        logger('drawEventDatablock error:', err);
        return null;
    });
    await Promise.all(cutoffGroup);
    if (!cutoff.cutoffs) return [`错误: ${serverNameFullList[mainServer]} 活动或档线不存在`]
    //const [_, drawResult] = await Promise.all([initPromise, drawPromise]);
    //await cutoff.initFull()
    /*
    if (cutoff.isExist == false) {
        return '错误: 活动或档线数据错误'
    }
    */
    var all = []
    all.push(await drawTitle(cutoff.status === 'in_progress' && !cutoff.canPredict ? '实时档线' : '预测线', `${serverNameFullList[mainServer]} ${cutoff.tier}档线`))
    var list: Array<Image | Canvas> = []
    //状态
    var time = new Date().getTime()
   
    //如果活动在进行中    
    const shortSpeed = cutoff.status === 'in_progress' ? getCutoffShortSpeed(cutoff) : null
    if (cutoff.status == 'in_progress') {
        const speed = cutoff.getAnyCutoffSpeedByTime()
        if (cutoff.canPredict) list.push(drawPredictionRow(cutoff, speed), line)


        const tempImageList = []
        //最新分数线
        const finalCutoffImage = await drawList({
            key: '最新分数线',
            text: cutoff.latestCutoff.ep.toString()
        })
        tempImageList.push(finalCutoffImage)
        /*
        tempImageList.push(await drawList({
            key: '数据来源',
            text: `${cutoff.dataSourceName}`
        }))
*/
        list.push(...drawSpeedRows(tempImageList, speed, shortSpeed))
        list.push(line)
        const tempTimeList = []
        //活动剩余时间
        tempTimeList.push(await drawList({
            key: '活动剩余时间',
            text: `${changeTimePeriodFormat(Math.max(0, cutoff.endAt - time), false)}`
        }))
        tempTimeList.push(await drawList({
            key: '更新时间',
            text: `${changeTimePeriodFormat(Math.max(0, (new Date().getTime()) - cutoff.latestCutoff.time))}前`
        }))
        list.push(drawListMerge(tempTimeList))
        list.push(line)
        const tempList = []
        tempList.push((await drawDailyIncrementList({
            key: formatCutoffDailyIncrementTitle(cutoff),
            text: `${cutoff.dailyIncrement.length == 0?0:cutoff.dailyIncrement.join('/')}`
        })))
        list.push(drawListMerge(tempList))

        let yesterdayIncrementRate = cutoff.getYesterdayIncrementRate()
        let highestIncrementRate = cutoff.getYesterdayIncrementRate(-1)
        if (yesterdayIncrementRate){
            list.push(await drawList({
                key: `${yesterdayIncrementRate}`,
                //color:'#005737',
                RoundedRectColor:yesterdayIncrementRate.includes('↑')?'#dc3545':'#59B748'
            }))
        }
        if (highestIncrementRate && yesterdayIncrementRate!= highestIncrementRate){
            list.push(await drawList({
                key: `${highestIncrementRate}`,
                RoundedRectColor:highestIncrementRate.includes('↑')?'#dc3545':'#59B748'
            }))
        }
        list.push(line)
        list.push(drawCutoffRhythmTwinCards(cutoff))
        list.push(line)

    }
    else if (cutoff.status == 'ended') {
        list.push(await drawList({
            key: '状态',
            text: statusName[cutoff.status]
        }))
        list.push(line)

        //最新分数线
        const Line2List = []
        Line2List.push(await drawList({
            key: '最终分数线',
            text: cutoff.latestCutoff.ep.toString()
        }))
        Line2List.push(await drawList({
            key: '当期顶配',
            text: Math.round(cutoffT10Record.get(cutoff.eventId)).toString()
        }))
        if (mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']) Line2List.push(await drawList({
            key: '总参与人数',
            text:  `${mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']}`
        }))
        list.push(drawListMerge(Line2List))
        list.push(line)
        const tempList = []
        //console.log(cutoff.dailyIncrement)
        tempList.push((await drawDailyIncrementList({
            key: formatCutoffDailyIncrementTitle(cutoff),
            text: `${cutoff.dailyIncrement.join('/')}`
        })))
        list.push(drawListMerge(tempList))
        list.push(line)
        list.push(drawCutoffRhythmTwinCards(cutoff))
        list.push(line)


    }
    list.pop()
    list.push(new Canvas(800, 32))

    //折线图
    list.push(await drawCutoffChart([cutoff], false, mainServer, false, true, true))
    //创建最终输出数组
    var listImage = await drawDatablock({ list })
    all.push(drawPromise)
    all.push(listImage)
    const speedTip = await drawSpeedTip(shortSpeed)
    if (speedTip) all.push(speedTip)
    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress,
    })
    return [buffer];
}

export async function drawCutoffDetailWithCompare(eventId: number, tier: number, mainServer: Server, compress: boolean,eventId2?:string): Promise<Array<Buffer | string>> {
    // TODO: eventId2改为字符串，这样可以多个ycx一起对比。
    //eventId2 = 277
    if (eventId2 == eventId.toString()) return ['同档线。']
    //eventId2 = '  305t1000 308 292 292 308   308t500'
    //if (!mainAPI['events'][`${eventId}`]['endAt'][mainServer]) return [`错误: ${serverNameFullList[mainServer]} 活动不存在或未举办`]
    let compareEventList:number[] = [eventId]
    let compareEventTierList:number[] = [tier]
    //let compareEventScoreAvg:number[] = []
    let compareEventRateOfFirstEvent:number[] = [1]
    let compareEventObject = new Map<number,Event>()
    let compareIfHaveSame:string[] = []
    if (!isNaN(Number(eventId2))){
        compareEventList.push(Number(eventId2))
        compareEventTierList.push(tier)
    }else{
        // '301t200 302t300 303 304'
        let tierList = eventId2.split(' ')
        let tierNumber = tier
        for(let t of tierList){
            let tier = tierNumber
            let eventId = 0
            if (t.includes('t')){
                let detail = t.split('t')
                if (detail.length == 2){
                    let tierCheck = Number(detail[1])
                    let eventIdCheck = Number(detail[0])
                    if (!isNaN(tierCheck)) tier = tierCheck
                    if (!isNaN(eventIdCheck)) eventId = eventIdCheck
                    console.log(tier,eventIdCheck)
                }
                else{
                    return [`待对比的活动：${t} 输入有误。如需对比同一档线的多个tier，请用诸如ycx100 -c 300t100 300t500之类的参数来对比`]
                }
            }
            else{
                let eventIdCheck = Number(t)
                if (!isNaN(eventIdCheck)){
                    eventId = eventIdCheck
                }else{
                    return [`待对比的活动：${t} 输入有误。如需对比同一档线的多个tier，请用诸如ycx100 -c 300t100 300t500 301之类的参数来对比`]
                }
            }
            if (eventId ==0) continue
            if (compareIfHaveSame.includes(`${eventId}/${tier}`)) continue
            compareIfHaveSame.push(`${eventId}/${tier}`)
            compareEventTierList.push(tier)
            compareEventList.push(eventId)
        }
    }
    //console.log(compareEventList)
    //console.log(compareEventTierList)
    if (compareEventList.length!= compareEventTierList.length) return ['内部错误']
    if (compareEventList.length>5) return ['对比档线太多，请适当减少一些档线吧。']
    for(let e of compareEventList){
        compareEventObject.set(e,new Event(e))
    }
    let cutoffGroupResult:Cutoff[] = [] // 存放Cutoff Object
    for(let i = 0;i<compareEventList.length;i++){
        cutoffGroupResult.push(loadCutoff(compareEventList[i],mainServer,compareEventTierList[i]))
    }
    var cutoff = cutoffGroupResult[0]

    var cutoffWorkGroup = []
    for(let c of cutoffGroupResult){
        cutoffWorkGroup.push(c.initFull())
    }
    var cutoffT10AvgScoreWorkGroup = []
    var cutoffT10Record = new Map<number,number>()
    let dupRecordEvent = new Set<number>()
    for(let t = 0;t<compareEventList.length;t++){
        if (!dupRecordEvent.has(compareEventList[t])){
            cutoffT10AvgScoreWorkGroup.push(getTop10AvgScore(compareEventObject.get(compareEventList[t]),mainServer,cutoffT10Record))
            dupRecordEvent.add(compareEventList[t])
        }
    }
    const [_, compareEventScoreAvg] = await Promise.all([
        Promise.all(cutoffWorkGroup),
        Promise.all(cutoffT10AvgScoreWorkGroup)
    ])
    //console.log(compareEventScoreAvg)
    for (let c of cutoffGroupResult){
        if (c.isExist == false){
            return [`错误: ${serverNameFullList[mainServer]} ${c.eventId}T${c.tier} 不存在`]
        }
    }
    // 开始计算比例
    let baseScore = cutoffT10Record.get(eventId)
    for(let i = 1;i<compareEventList.length;i++){
        if (cutoffT10Record.get(compareEventList[i])>0){
            compareEventRateOfFirstEvent.push(baseScore / cutoffT10Record.get(compareEventList[i]))
        }
        else{
            compareEventRateOfFirstEvent.push(1)
        }
    }
    //console.log(compareEventRateOfFirstEvent)
    for (let i =1;i<compareEventList.length;i++){
        cutoffGroupResult[i].comparisonScale = compareEventRateOfFirstEvent[i]
    }
    
    var event = compareEventObject.get(eventId)
    const drawPromise = await drawEventDatablock(event, [mainServer]).catch(err => {
        logger('drawEventDatablock error:', err);
        return null;
    });


    if (!cutoff.cutoffs) return [`错误: ${serverNameFullList[mainServer]} 活动或档线不存在`]

    var all = []
    all.push(await drawTitle(cutoff.status === 'in_progress' && !cutoff.canPredict ? '实时档线' : '预测线', `${serverNameFullList[mainServer]} ${cutoff.tier}档线`))
    var list: Array<Image | Canvas> = []

    //状态
    var time = new Date().getTime()

    //如果活动在进行中    
    const shortSpeed = cutoff.status === 'in_progress' ? getCutoffShortSpeed(cutoff) : null
    if (cutoff.status == 'in_progress') {
        const speed = cutoff.getAnyCutoffSpeedByTime()
        if (cutoff.canPredict) list.push(drawPredictionRow(cutoff, speed), line)

        const tempImageList = []
        //最新分数线
        const finalCutoffImage = await drawList({
            key: '最新分数线',
            text: cutoff.latestCutoff.ep.toString()
        })
        tempImageList.push(finalCutoffImage)
        tempImageList.push(await drawList({
            key: '数据来源',
            text: `${cutoff.dataSourceName}`
        }))
        list.push(...drawSpeedRows(tempImageList, speed, shortSpeed))
        list.push(line)
        const tempTimeList = []
        //活动剩余时间
        tempTimeList.push(await drawList({
            key: '活动剩余时间',
            text: `${changeTimePeriodFormat(Math.max(0, cutoff.endAt - time), false)}`
        }))
        tempTimeList.push(await drawList({
            key: '更新时间',
            text: `${changeTimePeriodFormat(Math.max(0, (new Date().getTime()) - cutoff.latestCutoff.time))}前`
        }))
        list.push(drawListMerge(tempTimeList))
        list.push(line)
        // 2026-08-29: @Sora 日均增能更好的反映活动热度
        const tempDayIncrementList = []
        let CutoffAvgDailyIncrementVal = cutoff.getAvgDailyIncrement()
        tempDayIncrementList.push(await drawList({
            key: '日均增',
            text: `${CutoffAvgDailyIncrementVal}万`
        }))
        list.push(drawListMerge(tempDayIncrementList))
        list.push(line)
        const tempList = []
        tempList.push((await drawDailyIncrementList({
            key: formatCutoffDailyIncrementTitle(cutoff),
            text: `${cutoff.dailyIncrement.length == 0?0:cutoff.dailyIncrement.join('/')}`
        })))
        list.push(drawListMerge(tempList))

        let yesterdayIncrementRate = cutoff.getYesterdayIncrementRate()
        let highestIncrementRate = cutoff.getYesterdayIncrementRate(-1)
        if (yesterdayIncrementRate){
            list.push(await drawList({
                key: `${yesterdayIncrementRate}`,
                //color:'#005737',
                RoundedRectColor:yesterdayIncrementRate.includes('↑')?'#dc3545':'#59B748'
            }))
        }
        if (highestIncrementRate && yesterdayIncrementRate!= highestIncrementRate){
            list.push(await drawList({
                key: `${highestIncrementRate}`,
                RoundedRectColor:highestIncrementRate.includes('↑')?'#dc3545':'#59B748'
            }))
        }
        list.push(line)
    }
    else if (cutoff.status == 'ended') {
        list.push(await drawList({
            key: '状态',
            text: statusName[cutoff.status]
        }))
        list.push(line)

        //最新分数线
        const Line2List = []
        Line2List.push(await drawList({
            key: '最终分数线',
            text: cutoff.latestCutoff.ep.toString()
        }))
        if (mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']) Line2List.push(await drawList({
            key: '国服探底',
            text:  `${mainAPI['events'][event.eventId.toString()]['totalPlayerDataCN']}`
        }))
        Line2List.push(await drawList({
            key: '顶配',
            text: `${Math.round(compareEventScoreAvg[0])}`
        }))
        list.push(drawListMerge(Line2List))
        list.push(line)
                // 2026-08-29: @Sora 日均增能更好的反映活动热度
        const tempDayIncrementList = []
        // 由于每个时段不一样，因此日均增应该作为大概数值参考，以w为单位
        let CutoffAvgDailyIncrementVal = cutoff.getAvgDailyIncrement()
        //console.log(CutoffTotalTimeInRecord,CutoffTotalScoreInRecord,CutoffAvgDailyIncrementVal)
        tempDayIncrementList.push(await drawList({
            key: '日均增',
            text: `${CutoffAvgDailyIncrementVal}万`
        }))
        list.push(drawListMerge(tempDayIncrementList))
        list.push(line)
        const tempList = []
        //console.log(cutoff.dailyIncrement)
        tempList.push((await drawDailyIncrementList({
            key: formatCutoffDailyIncrementTitle(cutoff),
            text: `${cutoff.dailyIncrement.join('/')}`
        })))
        list.push(drawListMerge(tempList))
        list.push(line)

    }
    list.pop()
    list.push(new Canvas(800, 50))

    //折线图
    list.push(await drawCutoffChart(cutoffGroupResult, true, mainServer,true))
    for(let i = 1;i<compareEventList.length;i++){
        let subEvent = compareEventObject.get(compareEventList[i])
        let eventIdStr = compareEventList[i].toString()
        try{
            var bandName = new Band(subEvent.bandId[0]).bandName[0]
        }
        catch{
            var bandName = '混活'
        }
        
        list.push(line)
        list.push((await drawList({
            key: `对比档线：${compareEventList[i]} T${compareEventTierList[i]}  顶配 ${Math.round(cutoffT10Record.get(subEvent.eventId))}  ${subEvent.getTypeName()}`,
            text:`活动名称：${subEvent.eventName[mainServer]?subEvent.eventName[mainServer]:subEvent.eventName[0]}\n活动乐队：${bandName}`
        })))
        list.push(line)
        const Line2List = []
        Line2List.push(await drawList({
            key: cutoffGroupResult[i].status === 'ended' ? '最终分数线' : '最新分数线',
            text: (cutoffGroupResult[i].latestCutoff.ep).toString()
        }))
        if (cutoffGroupResult[i].canPredict) {
            Line2List.push(drawList(predictionField(cutoffGroupResult[i])))
        }
        if (mainAPI['events'][eventIdStr]['totalPlayerDataCN']) Line2List.push(await drawList({
            key: '国服探底',
            text:  `${mainAPI['events'][eventIdStr]['totalPlayerDataCN']}`
        }))
        Line2List.push(await drawList({
            key: '补偿倍率',
            text: `${Math.round(compareEventRateOfFirstEvent[i]*100)/100}`
        }))
        list.push(drawListMerge(Line2List))
        list.push(line)
        if(cutoff.status == 'in_progress'){     // 如果主ycx为正在进行状态
            let precent = (cutoff.latestCutoff.time - cutoff.startAt)/(cutoff.endAt - cutoff.startAt)
            let tpEP:TimePresentEP = getTimePresentEP(cutoffGroupResult[i],precent,compareEventRateOfFirstEvent[i],cutoff)
            if (tpEP.value!=0){
                let speedCmp = cutoffGroupResult[i].getAnyCutoffSpeedByTime(tpEP.time)
                const shortCmp = shortSpeed && getCutoffShortSpeed(cutoffGroupResult[i], tpEP.time, shortSpeed.minutes)
                let speedText = ""
                if (shortCmp && speedCmp !== shortCmp.speed) {
                    speedText = `近${shortCmp.minutes}分时速：${shortCmp.speed} / 补偿后：${Math.round(compareEventRateOfFirstEvent[i]*shortCmp.speed)}\n`
                }
                list.push(await drawList({
                    key: '同一时刻对比',
                    text: `原始分：${tpEP.value} / 补偿分: ${tpEP.valueWithRatio}\n${speedText}原始时速：${speedCmp} / 补偿时速: ${Math.round(compareEventRateOfFirstEvent[i]*speedCmp)}\n取样时间：${changeTimefomant(tpEP.time,mainServer)}`
                }))
                list.push(line)
            }

        }
        // 2026-08-29: @Sora 日均增能更好的反映活动热度
        const tempDayIncrementList = []
        // 由于每个时段不一样，因此日均增应该作为大概数值参考，以w为单位
        let CutoffAvgDailyIncrementVal = cutoffGroupResult[i].getAvgDailyIncrement()
        //console.log(CutoffTotalTimeInRecord,CutoffTotalScoreInRecord,CutoffAvgDailyIncrementVal)
        tempDayIncrementList.push(await drawList({
            key: '日均增',
            text: `${CutoffAvgDailyIncrementVal}万`
        }))
        tempDayIncrementList.push(await drawList({
            key: '日均增(补偿)',
            text: `${Math.round((compareEventRateOfFirstEvent[i] * CutoffAvgDailyIncrementVal))}万`
        }))
        list.push(drawListMerge(tempDayIncrementList))
        list.push(line)
        const tempList = []
        //console.log(cutoff2.dailyIncrement)
        tempList.push((await drawDailyIncrementList({
            key: formatCutoffDailyIncrementTitle(cutoffGroupResult[i]),
            text: `${cutoffGroupResult[i].dailyIncrement.join('/')}`
        })))
        list.push(drawListMerge(tempList))
    }

    //创建最终输出数组
    var listImage = await drawDatablock({ list })
    all.push(drawPromise)
    all.push(listImage)
    const speedTip = await drawSpeedTip(shortSpeed)
    if (speedTip) all.push(speedTip)

    var buffer = await outputFinalBuffer({
        imageList: all,
        useEasyBG: true,
        compress: compress,
    })

    return [buffer];

}

export async function getTop10AvgScore(event:Event,mainServer:Server,record:Map<number,number>,tempCutoffs?:CutoffEventTop):Promise<number>{
    if (event && event.eventType=='challenge') {
        if (record) record.set(event.eventId,0)
        return 0
    }
    const t10Cutoff = tempCutoffs?tempCutoffs:new CutoffEventTop(event.eventId, mainServer)
    //console.log(tempCutoffs.isInitfull)
    if (!t10Cutoff.isInitfull) await t10Cutoff.initFull(0)
    var userInRankings = t10Cutoff.getLatestRanking();
    if (userInRankings.length<10){
        if (record)record.set(event.eventId,0)
        return 0
    }
    let playerId = userInRankings[0].uid
    
    let scorePoint = []
    let scoreChange:number[]  = []
    if (typeof t10Cutoff.getPlayerPoints === 'function') {
        for (const d of t10Cutoff.getPlayerPoints(playerId)) {
            if (scorePoint.length == 0 || d.value != scorePoint[scorePoint.length - 1][1]) scorePoint.push([d.time, d.value])
        }
    } else {
        for(let d of t10Cutoff.points){
            if (d.uid == playerId){
                if ( scorePoint.length==0 ||  d.value != scorePoint[scorePoint.length-1][1]) scorePoint.push([d.time,d.value])
            }
        }
    }
    let leftIndex =  Math.round(scorePoint.length * 0.3)
    let rightIndex = Math.round(scorePoint.length * 0.7)
    if (rightIndex - leftIndex < 4){
        if (record)record.set(event.eventId,0)
        return 0
    }
    for(let i = leftIndex;i<rightIndex;i++){ // 避免异常数据
        if (scorePoint[i+1][0] - scorePoint[i][0] < 7*60*1000)    // 简单防炸
        scoreChange.push(scorePoint[i+1][1]-scorePoint[i][1])
    }
    let avgScore:number = 0
    for(let a of scoreChange){
        // console.log(a)
        avgScore+=a
    }
    if (scoreChange.length == 0) return 0
    const result:number = avgScore/ scoreChange.length
    if (record)record.set(event.eventId,result)
    return result
}

// 取得同一活动经过时长的EP
export function getTimePresentEP(cutoff: Cutoff, _present: number, ratio: number, cutoff2: Cutoff): TimePresentEP {
    return sampleCutoffAtSameElapsedTime(cutoff, ratio, cutoff2)
}
export function getPrevDifference(cutoff:Cutoff){
    let cutoffs =  cutoff.cutoffs
    let lastest = cutoffs.at(-1).ep
    let continueFlags = true
    let index = -2
    if (cutoffs.at(-2)){
        while(continueFlags){
            let prevPoint = cutoffs.at(index).ep
            if (prevPoint!=lastest){
                continueFlags = false
                return lastest - prevPoint
            } if (index > (-cutoffs.length)){
                index--
            }else{
                return 0
            }
        }
    }

    return 0
}
