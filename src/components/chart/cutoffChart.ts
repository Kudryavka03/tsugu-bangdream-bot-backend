import { Canvas } from 'skia-canvas';
import { Cutoff } from "@/types/Cutoff";
import { drawTierChart, drawTimeLineChart, RightYAxisOptions, type TimelineYAxisRange } from "@/components/chart_Timeline";
import { Event } from '@/types/Event';
import { Server } from '@/types/Server';
import { CutoffEventTop } from '@/types/CutoffEventTop';
import { getColorFromHex, getPresetColor } from '@/types/Color';
import {
    computeCutoffRhythmMetrics,
    computeNiceSpeedAxis,
    formatCompactWan,
    HourlySpeedPoint,
} from '@/types/cutoffCompareHelper';
import { GUIDE_THEME } from '@/image/theme';
import { getMonthlyRankingDisplayName } from '@/types/monthlyRankingPeriod';
import { drawList } from '@/components/list'
import { stackImage } from '@/components/utils'

const historyColors = ['#008477', '#B66812', '#177891', '#93619C', '#9B4539'];

function legendNote(...parts: string[]): string {
    const note = parts.filter(Boolean).join('，');
    return note ? `（${note}）` : '';
}

function getAlignedHourlySpeedSeries(cutoff: Cutoff): HourlySpeedPoint[] {
    const base = cutoff.getHourlySpeedData().map((p) => ({ ...p }));
    if (base.length === 0) return base;
    const m = computeCutoffRhythmMetrics(cutoff.cutoffs);
    if (m.peak1hSpeed != null && m.peak1hSpeed > 0 && m.peak1hTime != null) {
        let nearestIdx = -1;
        let bestDt = Infinity;
        for (let i = 0; i < base.length; i++) {
            const dt = Math.abs(base[i].time - m.peak1hTime);
            if (dt < bestDt) {
                bestDt = dt;
                nearestIdx = i;
            }
        }
        if (nearestIdx >= 0 && bestDt <= 35 * 60_000) {
            if (m.peak1hSpeed > base[nearestIdx].speed) {
                base[nearestIdx] = { time: m.peak1hTime, speed: m.peak1hSpeed };
            }
        } else {
            base.push({ time: m.peak1hTime, speed: m.peak1hSpeed });
            base.sort((a, b) => a.time - b.time);
        }
    }
    return base;
}

export async function drawCutoffChart(cutoffList: Cutoff[], setStartToZero = false, server: Server = Server['jp'], drawComparison = false, prediction: boolean | 'current' = true, drawSpeed = false) {
    //setStartToZero:是否将开始时间设置为0
    var datasets = []
    const time = Date.now()
    if (cutoffList.length == 0) {
        return (new Canvas(1, 1))
    }
    const cutoffServer = cutoffList[0].server;
    const start = setStartToZero ? 0 : cutoffList[0].startAt;
    const end = setStartToZero
        ? cutoffList.reduce((longest, c) => Math.max(longest, c.endAt - c.startAt), 0)
        : cutoffList[0].endAt;
    // getDateByServerTimezone
    const list = []

    var onlyOne = cutoffList.length == 1
    for (let i = 0; i < cutoffList.length; i++) {
        const tempColor = getPresetColor(i)

        const cutoff = cutoffList[i];
        const observed = cutoff.getChartData(setStartToZero);
        const future = cutoff.getPredictChartData(setStartToZero);
        const hasForecast = future.length > 1;
        const useRegression = !hasForecast && prediction && cutoff.canPredict && cutoff.predictEP > 0;
        const scaled = drawComparison && cutoff.comparisonScale > 0 && cutoff.comparisonScale !== 1;
        const isMonthly = cutoff.eventType === 'monthly';
        const forecastNote = hasForecast ? '虚线为模型预测'
            : useRegression && !isMonthly && cutoff.server === Server.cn ? '虚线为回归预测' : '';
        const legend = legendNote(forecastNote, scaled ? '点线为补偿分' : '');
        const tempEvent = isMonthly ? null : new Event(cutoff.eventId);
        const eventTitle = isMonthly
            ? getMonthlyRankingDisplayName(cutoff.server ?? server, cutoff.eventId)
            : (tempEvent.eventName[server] ?? tempEvent.eventName[Server.jp] ?? '');

        const label = setStartToZero ? `[${cutoff.eventId}] ${eventTitle} T${cutoff.tier}` : `T${cutoff.tier}`;
        list.push(drawList({
            content: [tempColor.generateColorBlock(0.8, 20), label + legend],
            textSize: 20,
        }));
        datasets.push({
            label,
            data: observed,
            borderWidth: 5,
            borderColor: [tempColor.getRGBA(1)],
            backgroundColor: [tempColor.getRGBA(0.2)],
            pointBackgroundColor: tempColor.getRGBA(1),
            pointBorderColor: tempColor.getRGBA(1),
            fill: onlyOne,
            order: 2,
        })
        if (scaled) {
            datasets.push({
                label: label + ' 补偿分',
                data: observed.map(p => ({ x: p.x, y: Math.round(p.y * cutoff.comparisonScale) })),
                borderWidth: 5,
                borderColor: [tempColor.getRGBA(1)],
                backgroundColor: [tempColor.getRGBA(1)],
                fill: false,
                pointRadius: 0,
                pointHoverRadius: 0,
                borderDash: [3, 7],
                order: 2,
            }) 
        }
        if (cutoff.canPredict) {
            const modelHistory = prediction === true ? cutoff.getForecastHistory() : [];
            if (hasForecast) {
                datasets.push({
                    label: label + ' 模型预测',
                    data: future,
                    borderWidth: 5,
                    borderColor: [tempColor.getRGBA(1)],
                    backgroundColor: [tempColor.getRGBA(1)],
                    fill: false,
                    pointRadius: 0,
                    pointHoverRadius: 0,
                    borderDash: [10, 10],
                    order: 2,
                })
            }
            if (prediction === true && (modelHistory.length || hasForecast)) {
                const color = getColorFromHex(historyColors[i % historyColors.length]);
                if (hasForecast) {
                    const y = future.at(-1).y;
                    datasets.push({
                        label: label + ' 预测终值参考线',
                        data: [{ x: start, y }, { x: end, y }],
                        borderColor: color.getRGBA(0.6),
                        borderWidth: 2,
                        pointRadius: 0,
                        pointHoverRadius: 0,
                        fill: false,
                        order: 3, // Draw behind the forecast and its history.
                    });
                }
                // Keep estimates of the final PT on their original issue times.
                // Older services may supply only the future curve. In that case
                // show the regression's own history, never splice the two models.
                const history = modelHistory.length ? modelHistory : cutoff.getPredictionHistory();
                if (history.length) {
                    const offset = setStartToZero ? cutoff.startAt : 0;
                    const source = modelHistory.length ? '' : '预测线1';
                    const historyLabel = (onlyOne ? '' : `[${cutoff.eventId}] T${cutoff.tier} `) + '预测终值变化';
                    const previous = history.at(-2);
                    const delta = previous ? history.at(-1).ep - previous.ep : 0;
                    const adjustment = !onlyOne || !previous ? '' : delta === 0 ? '本次不变' :
                        `本次${delta > 0 ? '上调' : '下调'} ${Math.abs(delta)} PT`;
                    list.push(drawList({
                        content: [color.generateColorBlock(1, 20), historyLabel + legendNote(source, adjustment)],
                        textSize: 20,
                    }));
                    datasets.push({
                        label: historyLabel + legendNote(source),
                        data: history.map(p => ({ x: p.time - offset, y: p.ep })),
                        borderWidth: 3,
                        borderColor: color.getRGBA(1),
                        pointBackgroundColor: color.getRGBA(1),
                        pointBorderWidth: 0,
                        pointRadius: history.map((_, j) => j === history.length - 1 ? 5 : 1.6),
                        pointHoverRadius: 0,
                        fill: false,
                        order: 2,
                    });
                }
            }
            // 实测可能已超过模型终值。保留此前的模型历史，但之后的预测改用本档回归值。
            if (useRegression) {
                const timeOffset = setStartToZero ? cutoff.startAt : 0;
                const history = prediction === 'current' || modelHistory.length
                    ? [cutoff.latestCutoff] : cutoff.getPredictionHistory();
                const data = history.length > 0
                    ? history.map(point => ({ x: point.time - timeOffset, y: point.ep }))
                    : [{ x: cutoff.predictionStartAt - timeOffset, y: cutoff.predictEP }];
                data.push({ x: cutoff.endAt - timeOffset, y: cutoff.predictEP });
                datasets.push({
                    label: `T${cutoff.tier} 预测线`,
                    borderColor: [tempColor.getRGBA(1)],
                    backgroundColor: [tempColor.getRGBA(1)],
                    data: data,
                    borderWidth: 5,
                    borderDash: [20, 10],
                    fill: false,
                    pointRadius: 0,
                    pointHoverRadius: 0,
                    order: 2,
                })


            }

        }
    }
    let rightYAxis: RightYAxisOptions | undefined;
    if (drawSpeed && onlyOne && cutoffList[0].eventType !== 'monthly') {
        const speedPoints = getAlignedHourlySpeedSeries(cutoffList[0]);
        if (speedPoints.length > 0) {
            const maxSpeed = speedPoints.reduce((max, pt) => Math.max(max, pt.speed), 0);
            const speedAxis = computeNiceSpeedAxis(maxSpeed);
            const headroomMax = speedAxis.max * 3.5;
            const underlayColor = getColorFromHex('#38bdf8');
            const timeOffset = setStartToZero ? cutoffList[0].startAt : 0;
            const speedLabel = `每小时增速（底部脉冲层  峰值 ${formatCompactWan(maxSpeed)}/h）`;
            list.push(await drawList({
                content: [underlayColor.generateColorBlock(0.65, 20), speedLabel],
                textSize: 20,
            }));
            const speedData = speedPoints.map((point) => ({
                x: point.time - timeOffset,
                y: point.speed,
            }));
            datasets.push({
                type: 'bar',
                label: speedLabel + ' 柱状',
                yAxisID: 'ySpeed',
                data: speedData,
                backgroundColor: 'rgba(56, 189, 248, 0.28)',
                borderColor: 'rgba(14, 165, 233, 0.45)',
                borderWidth: 1,
                borderRadius: 2,
                barThickness: 3.5,
                maxBarThickness: 5,
                order: 10,
            });
            datasets.push({
                type: 'line',
                label: speedLabel,
                yAxisID: 'ySpeed',
                data: speedData,
                borderWidth: 2,
                borderColor: 'rgba(2, 132, 199, 0.68)',
                backgroundColor: 'rgba(56, 189, 248, 0.10)',
                pointBackgroundColor: 'rgba(2, 132, 199, 0.85)',
                pointBorderColor: 'rgba(2, 132, 199, 0.85)',
                tension: 0.35,
                pointRadius: speedData.length === 1 ? 4 : 0,
                pointHoverRadius: 0,
                fill: true,
                order: 9,
            });
            rightYAxis = {
                max: headroomMax,
                displayMax: speedAxis.max,
                tickValues: [0, Math.round(speedAxis.max / 2), speedAxis.max],
                capLabel: '时速区上限',
                stepSize: Math.round(speedAxis.max / 2),
                color: 'rgba(2, 132, 199, 0.88)',
                borderColor: GUIDE_THEME.border,
                formatTick: (value) => value === 0 ? '0' : `${formatCompactWan(value)}/h`,
            };
        }
    }
    if (!setStartToZero) {
        if (time < cutoffList[0].endAt) {
            const tempColor = getPresetColor(0)
            datasets.push({
                label: "当前时间",
                borderColor: [tempColor.getRGBA(1)],
                backgroundColor: [tempColor.getRGBA(1)],
                data: [{ x: time, y: 0 }],
                fill: false,
                pointRadius: 10,
                pointHoverRadius: 15,
                showLine: false,
                order: 1,
            })
        }
    }
    let all = []
    all.push(stackImage(list))

    var data = {
        datasets: datasets
    }
    const chartHeight = onlyOne && cutoffList[0].eventType !== 'monthly' ? 760 : 900;
    all.push(await drawTimeLineChart({ data, start, end, setStartToZero, server: cutoffServer, rightYAxis }, false, 800, chartHeight))
    return stackImage(all)

}
export async function drawCutoffEventTopChart(
    CutoffEventTop: Pick<CutoffEventTop, 'getChartData' | 'getUserNameById' | 'startAt' | 'endAt'>,
    setStartToZero = false,
    server: Server = Server.jp,
    playerId?: number,
    w = 800,
    h = 900,
    excludedPlayerIds?: ReadonlySet<number>,
    leftYAxis?: TimelineYAxisRange,
) {
    var datasets = []
    if (CutoffEventTop == undefined) {
        return (new Canvas(1, 1))
    }
    var allData = CutoffEventTop.getChartData(setStartToZero, playerId, excludedPlayerIds);
    function removeBraces(text: string): string {
        var newText = text.replace(/\[[^\]]*\]/g, "");
        return newText;
    }
    let colorNumber = 0
    const originTime = setStartToZero ? 0 : CutoffEventTop.startAt;
    for (const key in allData) {
        if (excludedPlayerIds?.has(Number(key))) continue;
        const tempColor = getPresetColor(colorNumber)
        const points = allData[key];
        // A bounded score chart should start at the first real score.
        const data = leftYAxis && points[0]?.x === originTime && points[0].y === 0 ? points.slice(1) : points;
        const singlePoint = leftYAxis !== undefined && data.length === 1;
        datasets.push({
            label: removeBraces(CutoffEventTop.getUserNameById(Number(key))),
            data,
            borderWidth: 4,
            borderColor: [tempColor.getRGBA(1)],
            backgroundColor: [tempColor.getRGBA(0.2)],
            pointBackgroundColor: tempColor.getRGBA(singlePoint ? 1 : 0),
            pointBorderColor: tempColor.getRGBA(singlePoint ? 1 : 0),
            pointStyle: singlePoint ? 'circle' : false,
            fill: false
        })
        colorNumber++
    }
    var data = { datasets: datasets }
    return await drawTimeLineChart({ data, start: CutoffEventTop.startAt, end: CutoffEventTop.endAt, setStartToZero, server, leftYAxis }, true,w,h)
}
// 歌榜仅展示各档位实测分数相对 T1 的占比。
export async function drawCutoffChartSongAll(cutoffList: Cutoff[], t1: number | undefined) {
    if (!Number.isFinite(t1) || t1 <= 0) return new Canvas(1, 1);
    const points = cutoffList
        .filter(cutoff => Number.isFinite(cutoff.latestCutoff?.ep))
        .map(cutoff => ({ x: cutoff.tier, y: cutoff.tier === 1 ? 100 : (cutoff.latestCutoff.ep / t1) * 100 }));
    const dataset = { label: '占比T1', data: points, borderColor: [getPresetColor(1).getRGBA(1)] };
    return drawTierChart({ data: { datasets: [dataset] } });
}
