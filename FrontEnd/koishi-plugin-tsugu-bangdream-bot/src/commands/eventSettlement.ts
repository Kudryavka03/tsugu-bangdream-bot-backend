import type { Command, Context, Session, User } from 'koishi';
import type { Config } from '../index';
import { getReplyFromBackend } from '../api/getReplyFromBackend';
import { Server } from '../types/Server';
import { paresMessageList } from '../utils';
import { bindingPrompt, getUser } from './user';

const groupOnly = '结榜图指令仅限群聊使用。';
const eventOption = '--event <eventId:posint> 指定国服活动 ID';
const decimal = /^\d+$/;
const playerIdFormat = /^\d{1,20}$/;

function getNativeGroupId(session?: Session): string | undefined {
    if (!session || session.isDirect || !session.platform) return;

    return session.guildId || session.channelId;
}

async function getGroupName(session: Session): Promise<string> {
    const { channel, guild } = session.event;
    if (guild?.name?.trim()) return guild.name;
    const channelIsGroup = channel && (!guild?.id || channel.id === guild.id);
    if (channelIsGroup && channel.name?.trim()) return channel.name;

    try {
        if (guild?.id && session.bot.getGuild) {
            return (await session.bot.getGuild(guild.id))?.name || '本群';
        }
        if (channelIsGroup && session.bot.getChannel) {
            return (await session.bot.getChannel(channel.id, guild?.id))?.name || '本群';
        }
    } catch {
        // Not every adapter can fetch group details outside the message event.
    }
    return '本群';
}

function normalizeGroupTitle(value: string | undefined, limit = 128): string {
    return Array.from((value ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim()).slice(0, limit).join('');
}

async function lookupGroupName(bot: Session['bot'] | undefined, groupId: string): Promise<string | undefined> {
    if (!bot) return;
    try {
        const guild = await bot.getGuild?.(groupId);
        if (guild?.name) return guild.name;
    } catch {
        // Group IDs can refer to channels when the adapter has no guild lookup.
    }
    try {
        return (await bot.getChannel?.(groupId))?.name;
    } catch {
        return undefined;
    }
}

export function registerEventSettlementCommands(
    ctx: Context,
    config: Config,
    observeUserTsugu: (session: Session) => Promise<User['tsugu']>,
    commandConfig: Command.Config,
    registerCommand: Context['command'] = ctx.command.bind(ctx),
): void {
    const url = `${config.backendUrl}/eventSettlement`;
    const headers = config.eventSettlementToken ? { Authorization: `Bearer ${config.eventSettlementToken}` } : undefined;
    const settings = { ...commandConfig, captureQuote: false };

    async function request(path: string, data: object) {
        const reply = await getReplyFromBackend(`${url}${path}`, data, headers)
            .catch(() => ['错误：结榜图后端请求失败。']);
        return paresMessageList(reply);
    }

    registerCommand('结榜图 [...args:string]', '登记本群的国服活动 PT 结榜成绩', settings)
        .usage('结榜图 [玩家ID] 排名 PT [自定义签名]\n省略玩家 ID 时使用绑定的国服主 ID。普通登记须在活动结束后的 72 小时内提交。')
        .option('force', '--force 覆盖该玩家已有的成绩')
        .option('eventId', `${eventOption}，登记时须同时使用 --force`)
        .option('main', '--main 使用绑定的国服主 ID，自定义签名以纯数字开头时可显式指定')
        .option('remove', '--remove 移除指定玩家的成绩，省略玩家 ID 时使用主 ID')
        .option('refresh', '--refresh 强制更新指定玩家的资料快照，省略玩家 ID 时使用主 ID')
        .example('结榜图 1006089441 1 1000000')
        .example('结榜图 100 500000 毎日が Holiday')
        .example('结榜图 1006089441 100 500000 --event 329 --force')
        .example('结榜图 --refresh --event 329')
        .example('结榜图 --remove')
        .action(async ({ session, options }, ...args) => {
            const nativeGroupId = getNativeGroupId(session);
            if (!nativeGroupId) return groupOnly;

            const groupId = `${session.platform}:${nativeGroupId}`;
            const { eventId, force, main, remove, refresh } = options;
            if (remove && refresh) return '请单独使用 --remove 或 --refresh。';
            let playerId: string | undefined;
            let ranking: number | undefined;
            let pt: number | undefined;
            let signature: string | undefined;

            if (remove || refresh) {
                if (args.length > 1 || (main && args.length)) {
                    return '移除成绩或刷新资料时只需填写玩家 ID，可通过 --event 指定活动。';
                }
                playerId = args[0];
            } else {
                // Three leading numbers retain the explicit player ID syntax.
                const hasPlayerId = !main && args.length >= 3 && args.slice(0, 3).every(arg => decimal.test(arg));
                if (hasPlayerId) playerId = args[0];
                const [rankingText, ptText, ...signatureParts] = args.slice(hasPlayerId ? 1 : 0);
                if (rankingText === undefined || ptText === undefined) {
                    return '用法：结榜图 [玩家ID] 排名 PT [自定义签名]';
                }

                ranking = Number(rankingText);
                pt = Number(ptText);
                if (!decimal.test(rankingText) || !Number.isSafeInteger(ranking) || ranking <= 0
                    || !decimal.test(ptText) || !Number.isSafeInteger(pt)) {
                    return '排名必须是正整数，PT 必须是非负整数。';
                }
                signature = signatureParts.join(' ') || undefined;
            }

            if (playerId === undefined) {
                const user: User['tsugu'] = await (config.RemoteDBSwitch ? getUser(session, config) : observeUserTsugu(session))
                    .catch(() => undefined);
                if (!Array.isArray(user?.userPlayerList)) return '读取玩家绑定失败，请稍后重试或直接填写玩家 ID。';
                if (!user.userPlayerList.some(player => Number(player.server) === Server.cn)) {
                    return bindingPrompt(config, session, user.mainServer, '尚未绑定国服玩家。绑定后请设置「玩家默认ID」，也可直接填写国服玩家 ID。', 'settlement');
                }
                const primaryPlayer = user.userPlayerList[user.userPlayerIndex ?? 0];
                if (!primaryPlayer) return '请先设置「玩家默认ID」或直接填写国服玩家 ID。';
                if (Number(primaryPlayer.server) !== Server.cn) return '当前默认玩家 ID 不在国服，请切换「玩家默认ID」或填写国服玩家 ID。';
                playerId = String(primaryPlayer.playerId);
            }
            if (!playerIdFormat.test(playerId) || !/[1-9]/.test(playerId)) return '请填写有效的玩家 ID。';

            if (remove) return request('', { groupId, playerId, eventId, remove });
            if (refresh) return request('', { groupId, playerId, eventId, refresh });
            return request('', { groupId, playerId, ranking, pt, signature, eventId, force });
        });

    registerCommand('查结榜图', '查看本群的国服活动 PT 结榜图', { ...settings, checkArgCount: true })
        .usage('仅限群聊。默认查看最近一期已收官的国服活动。')
        .option('eventId', eventOption)
        .option('group', '--group <group:string> 指定群组 ID，也可写为 平台:群组ID')
        .example('查结榜图 --event 329')
        .example('查结榜图 --event 329 --group onebot:123456789')
        .action(async ({ session, options }) => {
            const nativeGroupId = getNativeGroupId(session);
            if (!nativeGroupId) return groupOnly;

            const groupId = `${session.platform}:${nativeGroupId}`;
            const selectedGroup = options.group?.trim();
            const targetGroupId = selectedGroup && (selectedGroup.includes(':') ? selectedGroup : `${session.platform}:${selectedGroup}`);
            const displayGroupId = targetGroupId || groupId;
            const separator = displayGroupId.indexOf(':');
            if ((options.group !== undefined && !targetGroupId) || separator <= 0 || separator === displayGroupId.length - 1
                || displayGroupId.length > 256 || /[\s\p{Cc}]/u.test(displayGroupId)) {
                return '请填写有效的群组 ID，支持「群号」或「平台:群组ID」。';
            }

            const targetPlatform = displayGroupId.slice(0, separator);
            const targetNativeGroupId = displayGroupId.slice(separator + 1);
            let groupTitle = normalizeGroupTitle(config.eventSettlementGroupTitles?.[displayGroupId]);
            if (!groupTitle) {
                const isCurrentGroup = displayGroupId === groupId;
                const targetBot = targetPlatform === session.platform ? session.bot : ctx.bots.find(bot => bot.platform === targetPlatform);
                const name = isCurrentGroup ? await getGroupName(session) : await lookupGroupName(targetBot, targetNativeGroupId);
                groupTitle = `${normalizeGroupTitle(name, 80) || (isCurrentGroup ? '本群' : '群聊')}（${normalizeGroupTitle(targetNativeGroupId)}）`;
            }
            return request('/query', { groupId, targetGroupId, groupTitle, eventId: options.eventId, compress: config.compress });
        });
}
