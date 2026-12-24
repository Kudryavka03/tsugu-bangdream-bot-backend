import type { RequestHandler } from 'express';
import { Server, isServer } from '@/types/Server';
import { parseMonthlyRankingMonthToken, resolveMonthlyRankingIdInput } from '@/types/monthlyRankingPeriod';
import { classifyErrorMessage } from '@/view/errorPage';

export interface PanelButton {
    label: string;
    command: string;
    prefillOnly?: boolean;
}

export interface ReplyPanel {
    type: 'panel';
    version: 1;
    code: number;
    title: string;
    description: string;
    rows: PanelButton[][];
    fallback: string;
}

export interface TextReply {
    type: 'text';
    text: string;
    validTiers?: readonly number[];
    rankingHint?:
        | { kind: 'song-choices'; eventId: number; songs: { id: number; title: string }[] }
        | { kind: 'song-event'; eventId: number; matchedEventId?: number }
        | { kind: 'medley'; eventId: number }
        | { kind: 'monthly-empty' };
}

const rankingCommands = new Map([
    ['/cutoffDetail', 'ycx'], ['/cutoffListOfRecentEvent', 'lsycx'],
    ['/cutoffSong', 'gb'], ['/songTop10', 'gb'],
    ['/monthlyRankingCutoffDetail', 'mycx'], ['/monthlyRankingCutoffListOfRecent', 'mlsycx'],
    ['/monthlyRankingTop10', 'mycx'], ['/monthlyRankingCutoffAll', 'mycxall'],
]);

// Ask the ranking routes for typed choices after parsing the body. Other clients
// and other commands retain their original request options.
export const requestRankingHints: RequestHandler = (req, res, next) => {
    if (rankingCommands.has(res.locals.replyPanelPath) && req.body) {
        req.body = { suggestActions: true, suggestTier: true, ...req.body };
    }
    next();
};

const button = (label: string, command: string): PanelButton => ({ label, command });
const prefill = (command: string): PanelButton => ({ label: '重新输入', command: command + ' ', prefillOnly: true });

const searchActions = new Map<string, PanelButton[][]>([
    ['/searchEvent', [[button('当前活动', '查活动 now'), button('活动日历', '活动日历')], [prefill('查活动')]]],
    ['/searchCard', [[button('当期卡牌', '查卡'), prefill('查卡')]]],
    ['/searchCard/event', [[button('当期卡牌', '查卡'), prefill('查活动卡牌')]]],
    ['/searchSong', [[prefill('查曲')]]],
    ['/searchCharacter', [[button('下个生日', '查角色 +'), prefill('查角色')]]],
    ['/searchStamp', [[button('活动表情', '查活动表情'), prefill('查表情')]]],
    ['/searchResource', [[button('资源目录', '找资源 目录'), button('常用道具', '找资源 道具')], [prefill('找资源')]]],
    ['/searchEventStamp', [[button('当前活动', '查活动 now'), prefill('查活动表情')]]],
    ['/searchEventVoice', [[button('当前活动', '查活动 now'), prefill('查活动表情')]]],
    ['/eventCalendar', [[button('本月日历', '活动日历'), prefill('活动日历')]]],
    ['/songChart', [[prefill('查谱面')]]],
    ['/searchPlayer', [[prefill('查玩家')]]],
    ['/searchGacha', [[prefill('查卡池')]]],
    ['/getCardIllustration', [[prefill('查卡面')]]],
]);

// Mirror Express's default case-insensitive routing, including a trailing slash.
const panelPaths = new Map([...rankingCommands.keys(), ...searchActions.keys()].map(path => [path.toLowerCase(), path]));
export function panelPath(path: string): string {
    const normalized = path.replace(/\/+$/, '').toLowerCase();
    return panelPaths.get(normalized) ?? normalized;
}

function int(value: unknown): number | undefined {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+$/.test(value))) return;
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : undefined;
}

function positive(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

type Query = Record<string, unknown>;

function applyRankingActions(panel: ReplyPanel, path: string, query: Query, item: TextReply) {
    const command = rankingCommands.get(path);
    if (!command || !isServer(query.mainServer)) return;
    const server = Server[query.mainServer as Server];
    const tier = path.endsWith('Top10') ? 10 : command === 'mycxall' || query.tier === 'all' ? 'all' : int(query.tier);
    if (tier === undefined) return;
    const event = int(query.eventId);
    const song = int(query.songId);
    if ((query.eventId != null && !positive(event)) || (query.songId != null && !positive(song))) return;
    const hint = item.rankingHint;
    const tiers = item.validTiers;
    let nearest: number | undefined;
    if (typeof tier === 'number' && Array.isArray(tiers) && tiers.length && tiers.every(positive) && !tiers.includes(tier)) {
        nearest = tiers.reduce((a, b) => {
            const delta = Math.abs(a - tier) - Math.abs(b - tier);
            return delta < 0 || (delta === 0 && a < b) ? a : b;
        });
    }

    if (command === 'gb' && hint && hint.kind !== 'monthly-empty') {
        if (!positive(hint.eventId) || (event != null && hint.eventId !== event)) return;
        const target = hint.eventId;
        const prefix = tier === 'all' ? 'gball' : 'gb ' + tier;
        panel.title = '第 ' + target + ' 期活动歌榜';
        if (hint.kind === 'song-choices') {
            if (!Array.isArray(hint.songs) || !hint.songs.length || hint.songs.length > 5 ||
                !hint.songs.every(s => positive(s?.id) && typeof s.title === 'string')) return;
            panel.code = song ? 404 : 200;
            panel.description = song ? '本期没有歌曲 ' + song + '，请选择下方的歌曲。' : '请选择一首歌曲查询。';
            panel.rows = hint.songs.map(({ id, title }) => [
                button(id + ' ' + title.replace(/[\r\n]+/g, ' ').trim(), [prefix, id, target, server].join(' ')),
            ]);
        } else if (hint.kind === 'medley') {
            panel.code = 400;
            panel.description = '组曲活动只提供整组歌榜，请按活动查询。';
            panel.rows = [[button('查看整组歌榜', prefix + ' ' + server + ' -e ' + target)]];
        } else if (hint.kind === 'song-event' && event == null && song === target) {
            panel.code = 404;
            panel.title = '歌榜查询';
            if (positive(hint.matchedEventId)) panel.description += '\n歌曲 ' + song + ' 属于第 ' + hint.matchedEventId + ' 期活动。';
            panel.description += '\n要按活动编号查询吗？';
            panel.rows = [[button('第 ' + target + ' 期歌榜', prefix + ' ' + server + ' -e ' + target)]];
        }
        return;
    }

    const monthly = path.startsWith('/monthlyRanking');
    let period = '';
    if (monthly && query.monthlyRankingId != null) {
        const raw = query.monthlyRankingId;
        if (typeof raw !== 'string' && typeof raw !== 'number') return;
        const resolved = resolveMonthlyRankingIdInput(raw, query.mainServer as Server);
        if (!resolved.ok || !positive(resolved.monthlyRankingId)) return;
        period = ' ' + resolved.monthlyRankingId;
    }
    if (monthly && hint?.kind === 'monthly-empty') {
        panel.code = 404;
        panel.title = '月榜查询';
        const choices: PanelButton[] = [];
        if (tier !== 'all') choices.push(button('查看全部档位', 'mycxall' + period + ' ' + server));
        if (period) choices.push(button('查询本月', (tier === 'all' ? 'mycxall' : command + ' ' + tier) + ' ' + server));
        if (choices.length) panel.rows = [choices];
        return;
    }
    if (!nearest) return;
    let retry = command + ' ' + nearest;
    if (command === 'gb') {
        retry += ' ' + server + (song ? ' -s ' + song : '') + (event ? ' -e ' + event : '');
    } else if (monthly) {
        retry += period + ' ' + server;
        const month = parseMonthlyRankingMonthToken(String(tier));
        if (!period && month.kind === 'month' && resolveMonthlyRankingIdInput(String(tier), query.mainServer as Server).ok) {
            const label = month.year + '.' + month.month;
            panel.rows.push([button(label + ' 月榜', 'mycxall ' + label + ' ' + server)]);
        }
    } else {
        retry += (event ? ' ' + event : '') + ' ' + server;
        if (query.compare) {
            if (typeof query.compare !== 'string' || !/^\d+(?:t\d+)?(?: +\d+(?:t\d+)?){0,3}$/i.test(query.compare.trim())) return;
            retry += ' -c ' + query.compare.trim().toLowerCase();
        }
    }
    panel.code = 400;
    panel.title = '没有 T' + tier + ' 档线';
    panel.description = '最接近的可用档线是 T' + nearest + '。';
    panel.rows.push([button('查询 T' + nearest, retry)]);
}

export function buildReplyPanel(
    path: string, query: Query, items: TextReply[], status = 200, skipClassification = false,
): ReplyPanel {
    const text = items.map(item => item.text).join('\n') || '没有可显示的结果';
    const single = items.length === 1 ? items[0] : undefined;
    const classify = single && (!skipClassification || single.rankingHint || single.validTiers);
    const classified = status === 200 && classify ? classifyErrorMessage(text) : undefined;
    let code = classified?.isError ? classified.code : status;
    if (status === 200 && items.length === 0) code = 404;
    if (status === 200 && single?.validTiers) code = 400;
    const panel: ReplyPanel = {
        type: 'panel', version: 1, code,
        title: code >= 500 ? '服务暂时不可用' : code === 404 ? '未找到结果' : code >= 400 ? '请求未完成' : '查询结果',
        description: classified?.isError ? classified.displayMessage : text,
        rows: [], fallback: text,
    };
    if (code >= 400 && code < 500) panel.rows = searchActions.get(path) ?? [];
    if (status === 200 && single) applyRankingActions(panel, path, query, single);
    return panel;
}
