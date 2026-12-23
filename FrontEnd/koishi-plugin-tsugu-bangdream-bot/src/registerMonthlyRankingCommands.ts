// @ts-nocheck
import type { Context } from "koishi";
import * as utils_1 from "./utils";
import * as fuzzySearch_1 from "./api/fuzzySearch";
import * as monthlyRankingCutoffDetail_1 from "./commands/monthlyRankingCutoffDetail";
import * as monthlyRankingCutoffAll_1 from "./commands/monthlyRankingCutoffAll";
import * as monthlyRankingCutoffListOfRecent_1 from "./commands/monthlyRankingCutoffListOfRecent";
import * as monthlyRankingTop10_1 from "./commands/monthlyRankingTop10";
import * as topRateDetail_1 from "./commands/topRateDetail";
import { joinActivityTimeRangeArgs, resolveActivityTimeWindow, splitActivityTimeRange } from "./commands/topRateWindow";
import { parseMonthlySleepArgs } from "./commands/topRateSleepTime";
import { parseMonthlyRankingMonthToken, parseMonthlyRankingTargetArgs } from "./commands/monthlyRankingPeriod";
import { parseTierInput } from "./commands/tierAlias";
import { Server } from './types/Server';
import { qqButtonsEnabled, replyWithActions } from './qqCards';

export function registerMonthlyRankingCommands(
    ctx: Context,
    config,
    observeUserTsugu: (session: any) => Promise<any>,
    commandConfig,
    registerCommand: Context['command'] = ctx.command.bind(ctx),
) {
    const cmdConfig = commandConfig;
    const monthlyTierHelp = '支持服务器: jp / en / tw / cn\n可用档线: 1, 10, 20, 30, 40, 50, 100, 200, 300, 500, 1000, 2000, 3000, 4000';
    const monthlyFromOption = '-f <from:string> 开始时间，按服务器时间解析';
    const monthlyToOption = '-t <to:string> 结束时间，按服务器时间解析';

    function parseMonthlyPlayerOrTier(raw) {
        if (raw === undefined || raw === null || String(raw).trim() === '') return { ok: true };
        const text = String(raw).trim();
        const rank = /^t(10|[1-9])$/i.exec(text);
        if (rank) return { ok: true, tier: Number(rank[1]) };
        if (/^\d+$/.test(text)) return { ok: true, playerId: text };
        return { ok: false, error: '错误: 请输入玩家 ID 或 t1 到 t10 的档位' };
    }

    async function resolveMonthlyTopRateArgs(session, rawArgs, allowScoreLimit = false) {
        const rest = [];
        let range;
        let scoreLimit;
        for (const arg of joinActivityTimeRangeArgs(rawArgs)) {
            const text = String(arg);
            const normalizedLimit = text.trim()
                .replace(/＞/g, '>')
                .replace(/＜/g, '<')
                .replace(/＝/g, '=')
                .replace(/\s/g, '');
            const isScoreLimit = allowScoreLimit && /^(?:(?:>=?|<=?)\d+|\d+-\d+)$/.test(normalizedLimit);
            const period = isScoreLimit ? undefined : splitActivityTimeRange(text);
            if (period) {
                if (range) return { ok: false, error: '错误: 只能指定一个时间范围' };
                range = period;
            } else if (isScoreLimit) {
                scoreLimit = text;
            } else {
                rest.push(text);
            }
        }
        if (rest.length > 2) return { ok: false, error: '错误: 参数过多，最多可指定一个月榜ID/月份和一个服务器' };
        const tsuguUserData = await observeUserTsugu(session);
        const parsed = await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, rest[0], rest[1]);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        return { ok: true, mainServer: parsed.mainServer, monthlyRankingId: parsed.monthlyRankingId, range, scoreLimit };
    }

    registerCommand('m查岗 [playerId:string] [...参数:string]', '查询月榜前十车速或指定玩家查岗', { ...cmdConfig, strictOptions: true })
        .alias('月榜查岗')
        .option('count', '-c <count:number> 指定显示最近的几次分数变化，默认20次')
        .option('day', '-d <day:number> 指定月榜开始的第几天的分数变动详情')
        .option('from', monthlyFromOption)
        .option('to', monthlyToOption)
        .usage('不填参数或填 0/1 查询月榜前十车速总表；填 t1..t10 或玩家 UID 查询个人查岗明细。支持月榜ID/月份与服务器参数。')
        .example('m查岗')
        .example('m查岗 t1')
        .example('月榜查岗 t3 2026.12 cn -c 30')
        .example('m查岗 0 15:00-17:00')
        .action(async ({ session, options }, ...positionals) => {
            let [playerId, ...rest] = joinActivityTimeRangeArgs(positionals);
            let mode = 0;
            let rangePrefix;
            if (playerId !== undefined) {
                const maybeRange = splitActivityTimeRange(playerId);
                if (maybeRange) {
                    rangePrefix = maybeRange;
                    playerId = undefined;
                }
            }
            const isSpeedTable = playerId === undefined || ['0', '1'].includes(String(playerId));
            let tier;
            let resolvedPlayerId;
            if (playerId === undefined) {
                mode = 1;
            } else if (['0', '1'].includes(String(playerId))) {
                resolvedPlayerId = String(playerId);
                mode = 1;
            } else {
                const pt = parseMonthlyPlayerOrTier(playerId);
                if (!pt.ok) return pt.error;
                tier = pt.tier;
                resolvedPlayerId = pt.playerId;
            }
            const combinedArgs = rangePrefix ? [`${rangePrefix.from}-${rangePrefix.to}`, ...rest] : rest;
            const target = await resolveMonthlyTopRateArgs(session, combinedArgs, !isSpeedTable);
            if (!target.ok) return target.error;
            const window = resolveActivityTimeWindow(options, target.range, target.mainServer);
            if (!window.ok) return window.error;
            if ((window.value.from !== undefined || window.value.to !== undefined) && mode !== 1) {
                return '错误: 此时段选项用于月榜前十车速总表，请使用 m前十车速 或 m查散点图';
            }
            const list = await topRateDetail_1.commandTopRateDetail(
                config, options.count, resolvedPlayerId, tier, target.mainServer, mode, 0,
                options.day, target.scoreLimit, window.value,
                { targetType: 'monthly', monthlyRankingId: target.monthlyRankingId },
            );
            return utils_1.paresMessageList(list);
        });

    registerCommand('m前十车速 [...参数:string]', '查询月榜前十车速总表', { ...cmdConfig, strictOptions: true })
        .alias('月榜前十车速')
        .alias('月榜车速')
        .option('from', monthlyFromOption)
        .option('to', monthlyToOption)
        .usage('默认查询当前月榜前十即时车速。可选月榜ID/月份、服务器和开始-结束时间，按服务器时间计算。')
        .example('m前十车速')
        .example('月榜车速 2026.12 cn 15:00-17:00')
        .action(async ({ session, options }, ...args) => {
            const target = await resolveMonthlyTopRateArgs(session, args, false);
            if (!target.ok) return target.error;
            const window = resolveActivityTimeWindow(options, target.range, target.mainServer);
            if (!window.ok) return window.error;
            const list = await topRateDetail_1.commandTopRateDetail(
                config, undefined, undefined, undefined, target.mainServer, 1, 0,
                undefined, undefined, window.value,
                { targetType: 'monthly', monthlyRankingId: target.monthlyRankingId },
            );
            return utils_1.paresMessageList(list);
        });

    registerCommand('m分速表 [...参数:string]', '查询月榜前十分速表', { ...cmdConfig, strictOptions: true })
        .alias('m分速图')
        .alias('月榜分速表')
        .alias('月榜分速图')
        .option('from', monthlyFromOption)
        .option('to', monthlyToOption)
        .usage('默认查询当前月榜最近一小时的每分钟分速。可选月榜ID/月份、服务器和开始-结束时间，时段最长 1 小时。')
        .example('m分速表')
        .example('月榜分速表 2026.12 cn 15:00-16:00')
        .action(async ({ session, options }, ...args) => {
            const target = await resolveMonthlyTopRateArgs(session, args, false);
            if (!target.ok) return target.error;
            const window = resolveActivityTimeWindow(options, target.range, target.mainServer);
            if (!window.ok) return window.error;
            const list = await topRateDetail_1.commandTopRateDetail(
                config, undefined, undefined, undefined, target.mainServer, 5, 0,
                undefined, undefined, window.value,
                { targetType: 'monthly', monthlyRankingId: target.monthlyRankingId },
            );
            return utils_1.paresMessageList(list);
        });

    registerCommand('m查变动 <playerId:string> [...参数:string]', '查询月榜Top10玩家的分数变动统计情况', { ...cmdConfig, strictOptions: true })
        .alias('月榜查变动')
        .alias('m查稼动')
        .alias('m查稼働')
        .alias('月榜查稼动')
        .option('count', '-c <count:number> 无作用')
        .option('monthlyRankingId', '-e <id:string> 指定月榜ID或月份')
        .usage('输入玩家 ID 或 t1..t10，可选月榜ID/月份和服务器。')
        .example('m查变动 t1')
        .example('月榜查变动 t3 2026.12 cn')
        .action(async ({ session, options }, playerId, ...args) => {
            if (!playerId) return '请确认输入玩家ID或者排名格式正确';
            const pt = parseMonthlyPlayerOrTier(playerId);
            if (!pt.ok) return pt.error;
            const targetArgs = options.monthlyRankingId && !args.length ? [String(options.monthlyRankingId)] : args;
            const target = await resolveMonthlyTopRateArgs(session, targetArgs, false);
            if (!target.ok) return target.error;
            const list = await topRateDetail_1.commandTopRateDetail(
                config, options.count, pt.playerId, pt.tier, target.mainServer, 2, 0,
                undefined, undefined, {},
                { targetType: 'monthly', monthlyRankingId: target.monthlyRankingId ?? options.monthlyRankingId },
            );
            return utils_1.paresMessageList(list);
        });

    registerCommand('m查睡眠 <playerId:string> [...参数:string]', '查询月榜Top10玩家的睡眠/停摆情况', { ...cmdConfig, strictOptions: true })
        .alias('m查停摆')
        .alias('月榜查睡眠')
        .alias('月榜查停摆')
        .option('count', '-c <count:number> 无作用')
        .option('time', '-t <time:string> 指定睡眠/停摆判定时长，默认25分钟（如 30、30m、1.5h）')
        .option('monthlyRankingId', '-e <id:string> 指定月榜ID或月份')
        .usage('输入玩家 ID 或 t1..t10，可选睡眠时间阈值（默认25分钟，支持 30、30m、1.5h 等或 -t）、月榜ID/月份和服务器。')
        .example('m查睡眠 t1')
        .example('m查睡眠 t1 30')
        .example('月榜查睡眠 t2 2026.12 1h cn')
        .example('月榜查停摆 t2 2026.12 cn -t 45')
        .action(async ({ session, options }, playerId, ...args) => {
            if (!playerId) return '请确认输入玩家ID或者排名格式正确';
            const pt = parseMonthlyPlayerOrTier(playerId);
            if (!pt.ok) return pt.error;
            const parsedArgs = parseMonthlySleepArgs(options, args);
            if (!parsedArgs.ok) return parsedArgs.error;
            const tsuguUserData = await observeUserTsugu(session);
            const target = await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, parsedArgs.targetToken, parsedArgs.serverName);
            if (!target.ok) return target.error;
            const list = await topRateDetail_1.commandTopRateDetail(
                config, options.count, pt.playerId, pt.tier, target.mainServer, 3, 0,
                undefined, undefined, {},
                {
                    targetType: 'monthly',
                    monthlyRankingId: target.monthlyRankingId,
                    ...(parsedArgs.sleepMinutes !== undefined ? { sleepMinutes: parsedArgs.sleepMinutes } : {}),
                },
            );
            return utils_1.paresMessageList(list);
        });

    registerCommand('m查散点图 <playerId:string> [...参数:string]', '查询月榜前十玩家的分数变动散点图', { ...cmdConfig, strictOptions: true })
        .alias('m散点图')
        .alias('m查分数图')
        .alias('m分数图')
        .alias('月榜查散点图')
        .alias('月榜散点图')
        .alias('月榜分数图')
        .option('count', '-c <count:posint> 只显示最近指定次数的分数变动')
        .option('day', '-d <day:posint> 只显示月榜第几天的记录')
        .option('from', monthlyFromOption)
        .option('to', monthlyToOption)
        .usage('输入玩家 ID 或 t1..t10，可选月榜ID/月份、服务器和开始-结束时间。')
        .example('m查散点图 t1')
        .example('月榜散点图 t3 2026.12 cn -d 2')
        .example('m散点图 t10 15:00-17:00')
        .action(async ({ session, options }, playerId, ...args) => {
            if (!playerId) return '错误: 请输入玩家 ID 或 t1 到 t10 的档位';
            const pt = parseMonthlyPlayerOrTier(playerId);
            if (!pt.ok) return pt.error;
            const target = await resolveMonthlyTopRateArgs(session, args, false);
            if (!target.ok) return target.error;
            const window = resolveActivityTimeWindow(options, target.range, target.mainServer);
            if (!window.ok) return window.error;
            const list = await topRateDetail_1.commandTopRateDetail(
                config, options.count, pt.playerId, pt.tier, target.mainServer, 4, 0,
                options.day, undefined, window.value,
                { targetType: 'monthly', monthlyRankingId: target.monthlyRankingId },
            );
            return utils_1.paresMessageList(list);
        });

    registerCommand("mycx [tier:string] [monthlyRankingId:string] [serverName:string]", "查询指定档位的月榜预测线", cmdConfig)
        .usage(`查询指定档位的月榜预测线。档位支持数字及 s/b/k/w 简写（如 1s、1b、1k）。如果没有服务器名的话, 服务器为用户的默认服务器。如果没有月榜ID或月份的话, 活动为当前月榜\n支持传入月份（如 2026.9、2026.09、2609、202609）\n${monthlyTierHelp}`)
        .example('mycx 1000 :返回默认服务器当前月榜1000档位的档线与预测线')
        .example('mycx 1b 2026.9 jp :返回日服2026年9月月榜100档位的档线与预测线')
        .example('mycx 10 2026.9 :返回默认服务器2026年9月月榜T10')
        .action(async ({ session }, tierText, monthlyRankingId, serverName) => {
            const isAll = tierText?.toLowerCase() === 'all';
            const parsedTier = isAll ? undefined : parseTierInput(tierText, { allowNonPositive: true });
            const missingTier = !isAll && parsedTier === undefined;
            if (missingTier && !qqButtonsEnabled(session, config)) return '请指定月榜档位，例如「mycx 1000」「mycx 1k」或「mycxall」。';
            if (missingTier && (serverName != null || (tierText && parseMonthlyRankingMonthToken(tierText).kind === 'not_month' && monthlyRankingId != null))) {
                return '请填写档位和可选的月份、服务器，例如「mycx 1000 2026.9 cn」。';
            }
            const tsuguUserData = await observeUserTsugu(session);
            const parsed = missingTier
                ? await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, tierText, monthlyRankingId)
                : await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, monthlyRankingId, serverName);
            if (!parsed.ok) {
                return parsed.error;
            }
            if (missingTier) {
                const target = [parsed.monthlyRankingId, Server[parsed.mainServer]].filter(v => v != null).join(' ');
                return replyWithActions(session, config, [], {
                    title: '月榜查询', description: '请选择要查看的档位，也可以发送「mycx 1000」查询指定档位。',
                    rows: [[{ label: '全部档位', command: `mycxall ${target}` }, { label: '月榜前十', command: `mycx 10 ${target}` }]],
                });
            }
            if (isAll) {
                return utils_1.paresMessageList(await monthlyRankingCutoffAll_1.commandMonthlyRankingCutoffAll(config, parsed.mainServer, parsed.monthlyRankingId, session));
            }
            if (parsedTier === 10) {
                const list = await monthlyRankingTop10_1.commandMonthlyRankingTop10(config, parsed.mainServer, parsed.monthlyRankingId, session);
                return utils_1.paresMessageList(list);
            }
            const list = await monthlyRankingCutoffDetail_1.commandMonthlyRankingCutoffDetail(config, parsed.mainServer, parsedTier, parsed.monthlyRankingId, session);
            return utils_1.paresMessageList(list);
        });

    registerCommand("mycx10 [monthlyRankingId:string] [serverName:string]", "查询月榜T10", cmdConfig)
        .alias('月榜T10')
        .alias('月榜前十')
        .usage('查询月榜T10。支持传入月榜ID或月份（如 2026.9、2026.09、2609、202609），不填则查询当前月榜。')
        .example('mycx10 :返回默认服务器当前月榜T10')
        .example('mycx10 19 cn :返回国服19号月榜T10')
        .example('mycx10 2026.9 jp :返回日服2026年9月月榜T10')
        .example('mycx10 2026.9 :返回默认服务器2026年9月月榜T10')
        .action(async ({ session }, monthlyRankingId, serverName) => {
            const tsuguUserData = await observeUserTsugu(session);
            const parsed = await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, monthlyRankingId, serverName);
            if (!parsed.ok) {
                return parsed.error;
            }
            const list = await monthlyRankingTop10_1.commandMonthlyRankingTop10(config, parsed.mainServer, parsed.monthlyRankingId, session);
            return utils_1.paresMessageList(list);
        });

    registerCommand("mycxall [monthlyRankingId:string] [serverName:string]", "查询所有档位的月榜预测线", cmdConfig)
        .usage(`查询所有月榜档位的预测线, 如果没有服务器名的话, 服务器为用户的默认服务器。如果没有月榜ID或月份的话, 活动为当前月榜\n支持传入月份（如 2026.9、2026.09、2609、202609）\n${monthlyTierHelp}`)
        .example('mycxall 2026.9 :返回默认服务器2026年9月所有月榜档线')
        .example('mycxall 2026.9 jp :返回日服2026年9月所有月榜档线')
        .action(async ({ session }, monthlyRankingId, serverName) => {
            const tsuguUserData = await observeUserTsugu(session);
            const parsed = await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, monthlyRankingId, serverName);
            if (!parsed.ok) {
                return parsed.error;
            }
            const list = await monthlyRankingCutoffAll_1.commandMonthlyRankingCutoffAll(config, parsed.mainServer, parsed.monthlyRankingId, session);
            return utils_1.paresMessageList(list);
        });

    registerCommand("mlsycx <tier:string> [monthlyRankingId:string] [serverName:string]", "查询月榜历史档线对比", cmdConfig)
        .usage(`查询指定档位的预测线, 与最近的月榜档线数据对比。档位支持数字及 s/b/k/w 简写（如 1s、1b、1k）。\n支持传入月榜ID或月份（如 2026.9、2026.09、2609、202609）\n${monthlyTierHelp}`)
        .example('mlsycx 1000 2026.9 :返回2026年9月及近期1000档位月榜对比')
        .example('mlsycx 1b 2026.9 jp :返回日服2026年9月及近期100档位月榜对比')
        .action(async ({ session }, tierText, monthlyRankingId, serverName) => {
            if (tierText == undefined) {
                return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help mlsycx`;
            }
            const tier = parseTierInput(tierText, { allowNonPositive: true });
            if (tier === undefined) {
                return '错误: 请填写有效的月榜档位，例如 1000、1b、1k、2s';
            }
            const tsuguUserData = await observeUserTsugu(session);
            const parsed = await parseMonthlyRankingTargetArgs(config, tsuguUserData.mainServer, monthlyRankingId, serverName);
            if (!parsed.ok) {
                return parsed.error;
            }
            const list = await monthlyRankingCutoffListOfRecent_1.commandMonthlyRankingCutoffListOfRecent(config, parsed.mainServer, tier, parsed.monthlyRankingId, session);
            return utils_1.paresMessageList(list);
        });
}
