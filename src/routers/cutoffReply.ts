import type { Request, Response } from 'express';
import { pack } from 'msgpackr';
import { listToBase64 } from '@/routers/utils';

export type SuggestTier = (tier: number, tiers: readonly number[], scope: string) => string[];
export type RankingHint =
    | { kind: 'song-event'; eventId: number; matchedEventId?: number }
    | { kind: 'song-choices'; eventId: number; songs: { id: number; title: string }[] }
    | { kind: 'medley'; eventId: number }
    | { kind: 'monthly-empty' };
export type SetRankingHint = (hint: RankingHint) => void;

// Keep the ordinary image error handler and the legacy JSON port unchanged.
// Metadata is only attached to a single text result, never to successful charts.
export function createCutoffReply(req: Request, res: Response) {
    const actions = req.body.suggestActions === true && !req.app.locals.legacyTsugu;
    let validTiers: readonly number[] | undefined;
    let rankingHint: RankingHint | undefined;
    const suggest: SuggestTier = (tier, tiers, scope) => {
        validTiers = tiers;
        return [`错误: ${scope}不支持 ${tier} 档线，可用档位：${tiers.join(', ')}`];
    };
    const setHint: SetRankingHint = hint => { rankingHint = hint; };
    function send(result: Array<Buffer | string>) {
        if (result.length === 1 && typeof result[0] === 'string' && (validTiers || rankingHint)) {
            res.locals.skipErrorPage = true;
            const metadata = validTiers ? { validTiers } : { rankingHint };
            res.send(pack([{ type: 'text', text: result[0], ...metadata }]));
        } else {
            res.send(listToBase64(result));
        }
    }
    function sendMonthly(result: Array<Buffer | string>) {
        if (actions && typeof result[0] === 'string' &&
            /(?:月榜(?:或档线)?不存在(?:或数据不足)?|月榜暂无(?:历史)?档线数据|当前没有可用月榜|月榜在该服务器不存在|^活动(?:在该服务器)?不存在)$/.test(result[0])) {
            setHint({ kind: 'monthly-empty' });
        }
        send(result);
    }
    return { actions, suggest: req.body.suggestTier === true ? suggest : undefined,
        setHint: actions ? setHint : undefined, send, sendMonthly };
}
