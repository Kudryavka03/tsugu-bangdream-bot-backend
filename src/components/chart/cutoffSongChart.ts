import { Canvas } from 'skia-canvas';
import { drawTimeLineChart } from '@/components/chart_Timeline';
import { getPresetColor } from '@/types/Color';
import { drawList } from '@/components/list';
import { stackImage } from '@/components/utils';
import { Server } from '@/types/Server';
import { Song } from '@/types/Song';

export interface CutoffSongChartPoint {
    time: number;
    ep: number;
}

export interface CutoffSongChartEntry {
    song: Song;
    t1List: CutoffSongChartPoint[];
    tierList: CutoffSongChartPoint[];
    previousScore?: number;
}

function toChartData(
    points: CutoffSongChartPoint[],
    startAt: number,
): { x: Date; y: number }[] {
    const chartData: { x: Date; y: number }[] = [{ x: new Date(startAt), y: 0 }];
    for (const point of points) {
        chartData.push({ x: new Date(point.time), y: point.ep });
    }
    return chartData;
}

function toHorizontalLineData(
    y: number,
    startAt: number,
    endAt: number,
): { x: Date; y: number }[] {
    return [
        { x: new Date(startAt), y },
        { x: new Date(endAt), y },
    ];
}

export async function drawCutoffSongChart(
    entries: CutoffSongChartEntry[],
    tier: number,
    startAt: number,
    endAt: number,
    server: Server,
    previousTier?: number,
) {
    if (entries.length === 0) {
        return new Canvas(1, 1);
    }

    const datasets: object[] = [];
    const legendList = [];
    const onlyOne = entries.length === 1;

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const tempColor = getPresetColor(i);
        const songLabel = entry.song.musicTitle?.[server] || `歌曲${entry.song.songId}`;
        const tierTop = 'T1'
        if (tier === (1)) {
            const labelName = onlyOne ? tierTop : `${songLabel} ${tierTop}`;
            legendList.push(await drawList({
                content: [tempColor.generateColorBlock(0.8, 20), labelName],
                textSize: 20,
            }));
            datasets.push({
                label: labelName,
                data: toChartData(entry.t1List, startAt),
                borderWidth: 5,
                borderColor: [tempColor.getRGBA(1)],
                backgroundColor: [tempColor.getRGBA(0.2)],
                pointBackgroundColor: tempColor.getRGBA(1),
                pointBorderColor: tempColor.getRGBA(1),
                fill: onlyOne,
            });
            continue;
        }

        const tierTopEp = entry.t1List.at(-1)?.ep;
        const hasPreviousScore = previousTier !== undefined && previousTier !== 1 && entry.previousScore !== undefined;
        const sameReference = hasPreviousScore && entry.previousScore === tierTopEp;
        const references = [
            { names: sameReference ? `T1 / T${previousTier}` : tierTop, score: tierTopEp, opacity: 0.5, dash: [20, 10] },
        ];
        if (hasPreviousScore && !sameReference) {
            references.push({ names: `T${previousTier}`, score: entry.previousScore, opacity: 0.85, dash: [7, 6] });
        }
        for (const { names, score, opacity, dash } of references) {
            if (score === undefined) continue;
            const label = `${onlyOne ? '' : `${songLabel} `}${names} 参考线 (${score.toLocaleString('en-US')} Pt)`;
            datasets.push({
                label,
                data: toHorizontalLineData(score, startAt, endAt),
                borderWidth: 3,
                borderColor: [tempColor.getRGBA(opacity)],
                backgroundColor: [tempColor.getRGBA(opacity)],
                fill: false,
                pointRadius: 0,
                pointHoverRadius: 0,
                borderDash: dash,
                order: 1,
            });
            legendList.push(drawList({ content: [tempColor.generateColorBlock(opacity, 20), label], textSize: 20 }));
        }

        const tierLabel = onlyOne ? `T${tier}` : `${songLabel} T${tier}`;
        legendList.push(await drawList({
            content: [tempColor.generateColorBlock(0.8, 20), tierLabel],
            textSize: 20,
        }));
        datasets.push({
            label: tierLabel,
            data: toChartData(entry.tierList, startAt),
            borderWidth: 5,
            borderColor: [tempColor.getRGBA(1)],
            backgroundColor: [tempColor.getRGBA(0.2)],
            pointBackgroundColor: tempColor.getRGBA(1),
            pointBorderColor: tempColor.getRGBA(1),
            fill: false,
        });
    }

    const time = Date.now();
    if (time < endAt) {
        const tempColor = getPresetColor(0);
        datasets.push({
            label: '当前时间',
            borderColor: [tempColor.getRGBA(1)],
            backgroundColor: [tempColor.getRGBA(1)],
            data: [{ x: new Date(time), y: 0 }],
            fill: false,
            pointRadius: 10,
            pointHoverRadius: 15,
            showLine: false,
        });
    }

    const all = [stackImage(legendList)];
    all.push(await drawTimeLineChart({
        data: { datasets },
        start: new Date(startAt),
        end: new Date(endAt),
        setStartToZero: false,
        server,
    }) as Canvas);
    return stackImage(all);
}
