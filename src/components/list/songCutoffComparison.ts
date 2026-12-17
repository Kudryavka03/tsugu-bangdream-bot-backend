import { formatSongCutoffRatio } from '@/api/songCutoffData';
import { drawList, drawListMerge } from '@/components/list';

export function drawSongCutoffComparison({ current, t1, previousTier, previous }: {
    current: number;
    t1: number | undefined;
    previousTier: number;
    previous?: number;
}) {
    const t1Ratio = formatSongCutoffRatio(current, t1);
    const baseline = previousTier === 1 ? t1 : previous;
    const ratio = previousTier === 1 ? t1Ratio : formatSongCutoffRatio(current, baseline);
    const columns = [{ key: '占比T1', text: t1Ratio, width: 240 }];
    if (previousTier !== 1) columns.push({ key: `占比T${previousTier}`, text: ratio, width: 240 });

    const difference = ratio === 'N/A' ? 'N/A' : `${Math.abs(current - baseline).toLocaleString('en-US')} Pt`;
    columns.push({ key: `较T${previousTier}分差`, text: difference, width: previousTier === 1 ? 560 : 320 });

    const cells = columns.map(({ key, text, width }) => drawList({ key, text, textSize: 32, maxWidth: width }));
    return drawListMerge(cells, 800, false, 'top', columns.map(column => column.width));
}
