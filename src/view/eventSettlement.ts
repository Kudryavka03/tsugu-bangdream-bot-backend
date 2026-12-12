import { drawDatablock } from '@/components/dataBlock';
import { drawEventDatablock } from '@/components/dataBlock/event';
import { drawList, drawListMerge } from '@/components/list';
import { drawPlayerRankingInList } from '@/components/list/playerRanking';
import { drawTitle } from '@/components/title';
import { drawDottedLine } from '@/image/dottedLine';
import { GUIDE_THEME } from '@/image/theme';
import type { EventSettlementRecord } from '@/eventSettlement/store';
import { outputFinalBuffer } from '@/image/output';
import { logger } from '@/logger';
import type { Event } from '@/types/Event';
import { Server } from '@/types/Server';

const PAGE_SIZE = 24;
const RANKING_WIDTH = 860;
const rankingScale = RANKING_WIDTH / 800;
const rankingSeparator = drawDottedLine({
    width: RANKING_WIDTH,
    height: Math.round(30 * rankingScale),
    startX: 5 * rankingScale,
    startY: 15 * rankingScale,
    endX: RANKING_WIDTH - 5 * rankingScale,
    endY: 15 * rankingScale,
    radius: 2 * rankingScale,
    gap: 10 * rankingScale,
    lineWidth: 2 * rankingScale,
    color: GUIDE_THEME.divider,
});

export async function drawEventSettlement(
    event: Event, records: readonly EventSettlementRecord[], groupTitle: string, compress?: boolean,
): Promise<Buffer[]> {
    const [title, activity] = await Promise.all([
        drawTitle('查结榜图', groupTitle, { allowSubtitleOverflow: true }),
        drawEventDatablock(event, [Server.cn]).catch(error => {
            logger('eventSettlement', `活动 ${event.eventId} 信息卡加载失败: ${error}`);
            return drawDatablock({ list: [drawList({ text: `${event.getTypeName()}   ID: ${event.eventId}` })] });
        }),
    ]);
    const pageCount = Math.max(1, Math.ceil(records.length / PAGE_SIZE));
    const images: Buffer[] = [];
    for (let page = 0; page < pageCount; page++) {
        const offset = page * PAGE_SIZE;
        const rows = await Promise.all(records.slice(offset, offset + PAGE_SIZE).map(record => {
            const player = {
                ...record.profile,
                uid: record.playerId,
                ranking: record.ranking,
                currentPt: record.pt,
                degrees: record.profile?.degrees ?? [],
            };
            return drawPlayerRankingInList(player, 'transparent', Server.cn, undefined, undefined, undefined, {
                signature: record.signature,
                scale: rankingScale,
                hideUserId: record.profile?.publishUserId !== true,
            });
        }));
        const list = rows.length
            ? rows.flatMap((row, index) => index === 0 ? [row] : [rankingSeparator, row])
            : [drawListMerge([drawList({ text: '本群暂无结榜记录', textSize: 30 })], RANKING_WIDTH)];
        const ranking = await drawDatablock({
            list,
            topLeftText: pageCount > 1 ? `PT榜 · ${page + 1}/${pageCount}` : 'PT榜',
            contentPadding: { horizontal: 20, vertical: 32 },
        });
        images.push(await outputFinalBuffer({ imageList: [title, activity, ranking], compress }));
    }
    return images;
}
