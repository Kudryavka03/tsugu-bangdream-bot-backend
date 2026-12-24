// @ts-nocheck
import type { Context } from "koishi";
import { getServerByName, isServer, type Server } from "./types/Server";
import * as koishi_1 from "koishi";
import * as searchCard_1 from "./commands/searchCard";
import * as searchEvent_1 from "./commands/searchEvent";
import * as eventCalendar_1 from "./commands/eventCalendar";
import * as searchEventVoice_1 from "./commands/searchEventVoice";
import * as searchStamp_1 from "./commands/searchStamp";
import * as searchResource_1 from "./commands/searchResource";
import * as searchTextInfo_1 from "./commands/searchTextInfo";
import * as songAudio_1 from "./commands/songAudio";
import * as searchMonthlyRanking_1 from "./commands/searchMonthlyRanking";
import * as searchSong_1 from "./commands/searchSong";
import { parseNoteCountInput } from "./commands/searchSongByNotes";
import { feverSearchOption, parseFeverSearch } from "./commands/feverSearch";
import * as searchGacha_1 from "./commands/searchGacha";
import * as cutoffDetail_1 from "./commands/cutoffDetail";
import {
    formatNoSpaceCutoffCommand,
    isCompareTierSupportedByServer,
    isTierSupportedByAllServers,
    isTierSupportedByServer,
    normalizeCompareTiers,
    parseNoSpaceCutoffShortcut,
    parseTierInput,
} from "./commands/tierAlias";
import * as cutoffSong_1 from "./commands/cutoffSong";
import * as cutoffCache_1 from "./commands/cutoffCache";
import { registerCutoffWatch } from "./cutoffWatch";
import { isDirectSession } from "./reminder";
import * as songTop10_1 from "./commands/songTop10";
import * as searchPlayer_1 from "./commands/searchPlayer";
import * as cutoffListOfRecentEvent_1 from "./commands/cutoffListOfRecentEvent";
import * as cutoffBorder_1 from "./commands/cutoffBorder";
import * as cutoffAll_1 from "./commands/cutoffAll";
import * as gachaSimulate_1 from "./commands/gachaSimulate";
import * as getCardIllustration_1 from "./commands/getCardIllustration";
import * as searchCharacter_1 from "./commands/searchCharacter";
import * as songMeta_1 from "./commands/songMeta";
import * as roomNumber_1 from "./commands/roomNumber";
import * as roomList_1 from "./commands/roomList";
import * as user_1 from "./commands/user";
import { resumeBinding } from './commands/playerBinding';
import * as songChart_1 from "./commands/songChart";
import * as eventStage_1 from "./commands/eventStage";
import * as songRandom_1 from "./commands/songRandom";
import * as calcLoseFire_1 from "./commands/calcLoseFire";
import * as calcFireBonus_1 from "./commands/calcFireBonus";
import * as controlScore_1 from "./commands/controlScore";
import * as calcFullFire_1 from "./commands/calcFullFire";
import * as config_1 from "./config";
import * as utils_1 from "./utils";
import * as remoteDB_1 from "./api/remoteDB";
import * as fuzzySearch_1 from "./api/fuzzySearch";
import * as topRateDetail_1 from "./commands/topRateDetail";
import { joinActivityTimeRangeArgs, resolveActivityTimeWindow, splitActivityTimeRange } from './commands/topRateWindow';
import { parseEventSleepArgs } from './commands/topRateSleepTime';
import { registerMonthlyRankingCommands } from "./registerMonthlyRankingCommands";
import { registerEventSettlementCommands } from "./commands/eventSettlement";
import { registerTeamBuilderCommands, teamBuilderKeywords } from './commands/teamBuilder';
import { controlScorePanel } from './commands/qqActions';
import { qqButtonsEnabled, replyWithActions } from './qqCards';
import { addressTeamReply, teamSendContext, type TeamReplyMode } from './teamReply';
import { withPanelSender } from './api/replyPanel';
import { plateListenerConfigSchema, registerPlateListener } from "./plateListener";
import { cutoffLiveConfigSchema, registerCutoffLive, type CutoffLiveConfig } from "./cutoffLive";
import { BandoriStationClient } from "./api/bandoriStation";
import { createTsuguHttpPool, tsuguHttpDefaults, type TsuguHttpConfig } from "./api/tsuguHttp";
import { StationRoomCache } from "./types/Room";

const TIER_WORD_VARIANTS = ['档线', '挡线', '档位', '挡位'] as const;
function expandTierWordVariants(names: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (value: string) => {
        if (!seen.has(value)) {
            seen.add(value);
            out.push(value);
        }
    };
    for (const name of names) {
        add(name);
        if (/(?:档线|挡线|档位|挡位)/.test(name)) {
            for (const variant of TIER_WORD_VARIANTS) {
                add(name.replace(/(?:档线|挡线|档位|挡位)/g, variant));
            }
        }
    }
    return out;
}
const songDiffAliases = ['songsdiffs', 'songsdiff', 'songdiffs', 'musicdiff'];
const cutoffCacheAliases = expandTierWordVariants(['预热档线', '添加档线缓存', '添加预热档线', '订阅档线', '缓存档线', '档线缓存', '添加预热', '添加订阅']).filter(name => name !== '预热档线');
const cutoffCacheDeleteAliases = expandTierWordVariants(['删除档线', '删除预热档线', '移除档线', '移除预热档线']).filter(name => name !== '删除档线');
const cutoffCacheStatusAliases = expandTierWordVariants(['档线缓存状态', '查看档线缓存', '预热档线列表']).filter(name => name !== '档线缓存状态');
const cutoffCacheRefreshAliases = expandTierWordVariants([
    '刷新档线缓存',
    '强制刷新档线缓存',
    '强刷档线缓存',
    '刷新国服档线缓存',
    '强制刷新国服档线缓存',
    '刷新缓存',
    '强制刷新缓存',
    '强刷缓存',
    '刷新国服缓存',
    '强制刷新国服缓存',
]).filter(name => name !== '刷新档线缓存');
const cutoffWatchAliases = expandTierWordVariants(['监听档线', '档线监听']);
const cutoffKeywords = expandTierWordVariants([
    '预热档线', ...cutoffCacheAliases, '删除档线', ...cutoffCacheDeleteAliases,
    '档线缓存状态', ...cutoffCacheStatusAliases,
    '刷新档线缓存', ...cutoffCacheRefreshAliases,
    '盯线', ...cutoffWatchAliases, '取消盯线',
]).sort((a, b) => b.length - a.length);
const cutoffBorderAliases = expandTierWordVariants(['查档线', '查活动档线', '查广告位', '查活动广告位', '档线玩家', '最新档线', 'cdw', 'cdx']).filter(name => name !== '查档线');
const songBorderAliases = expandTierWordVariants(['查歌榜档线', '查曲榜档线', '查歌榜广告位', '查曲榜广告位']).filter(name => name !== '查歌榜档线');
const monthlyBorderAliases = expandTierWordVariants(['查月榜档线', '查月榜广告位']).filter(name => name !== '查月榜档线');
const borderNoSpaceKeywords = expandTierWordVariants([
    '查活动广告位', '查活动档线', '查歌榜广告位', '查歌榜档线',
    '查曲榜广告位', '查曲榜档线', '查月榜广告位', '查月榜档线',
    '查广告位', '查档线', '档线玩家', '最新档线', 'cdw', 'cdx',
]).sort((a, b) => b.length - a.length);
const scatterAliases = ['查分数图', '散点图', '分数图'];
const activityFromOption = '--from <time:string> 开始时间（服务器时间，例如 15:00、11.21 或 "11.21 15:00"）';
const activityToOption = '--to <time:string> 结束时间（服务器时间，仅填日期时统计至该日结束）';

declare module 'koishi' {
    interface User {
        tsugu: {
            userId: string;
            platform: string;
            mainServer: Server;
            displayedServerList: Server[];
            shareRoomNumber: boolean;
            defaultMirrorChart: boolean;
            userPlayerIndex: number;
            userPlayerList: {
                playerId: number;
                server: Server;
            }[];
        };
    }
    interface Channel {
        tsugu_gacha: boolean;
        tsugu_run: boolean;
    }
}

export interface Config extends TsuguHttpConfig, CutoffLiveConfig {
    useEasyBG: boolean;
    compress: boolean;
    bandoriStationToken: string;
    bandoriStationWebSocketEnabled: boolean;
    bandoriStationWebSocketToken?: string;
    bandoriStationPlateDedupSeconds: number;
    bandoriStationDescriptionDedupSeconds: number;
    backendUrl: string;
    teamBuilderEnabled?: boolean;
    teamReplyMode?: TeamReplyMode;
    qqButtons?: 'all' | 'team' | 'off';
    teamBuilderToken?: string;
    calcBackendUrl?: string;
    teamBuilderBudgetSeconds?: number;
    teamBuilderMaxBudgetSeconds?: number;
    teamBuilderTimeoutMs?: number;
    eventSettlementToken?: string;
    eventSettlementGroupTitles?: Record<string, string>;
    RemoteDBSwitch: boolean;
    RemoteDBUrl: string;
    noSpace: boolean;
    reply: boolean;
    at: boolean;
    plateListenerHost: string;
    plateListenerPort: number;
    plateListenerPath: string;
    plateListenerToken?: string;
}

export const name = 'tsugu-bangdream-bot';
export const inject = ['database'];
export const Config = koishi_1.Schema.intersect([
    koishi_1.Schema.object({
        useEasyBG: koishi_1.Schema.boolean().default(false).description('是否使用简易背景, 启用这将大幅提高速度, 关闭将使部分界面效果更美观'),
        compress: koishi_1.Schema.boolean().default(true).description('是否压缩图片, 启用会使图片质量下降, 大幅提高速度, 体积减小从而减少图片传输时所需的时间, 关闭会提高画面清晰度'),
        bandoriStationToken: koishi_1.Schema.string().role('secret').description('旧版 HTTP 车牌上传口令。留空时沿用 Tsugu 口令。'),
        reply: koishi_1.Schema.boolean().default(false).description('消息是否回复用户'),
        at: koishi_1.Schema.boolean().default(false).description('消息是否@用户'),
        noSpace: koishi_1.Schema.boolean().default(false).description('是否启用无需空格触发大部分指令, 启用这将方便一些用户使用习惯, 但会增加bot误判概率, 仍然建议使用空格'),
        backendUrl: koishi_1.Schema.string().required(false).default('http://tsugubot.com:8080').description('后端服务器地址, 用于处理指令。如果有自建服务器, 可以改成自建服务器地址。默认为Tsugu公共后端服务器。如果你在本机部署后端, 请写 "http://127.0.0.1:3000"'),
        eventSettlementToken: koishi_1.Schema.string().role('secret').description('结榜图接口令牌。后端配置 EVENT_SETTLEMENT_TOKEN 时填写同一个值'),
        eventSettlementGroupTitles: koishi_1.Schema.dict(koishi_1.Schema.string()).default({}).description('结榜图自定义群标题。键为平台:群组ID，值为图上显示的完整标题'),
        RemoteDBSwitch: koishi_1.Schema.boolean().default(false).description('是否使用独立后端的数据库。启用后, 所有用户数据与车牌数据将使用远程数据库而不是koishi数据库'),
    }).description('Tsugu BangDream Bot 配置'),
    koishi_1.Schema.object({
        teamBuilderEnabled: koishi_1.Schema.boolean().default(true).description('注册组队计算、组曲选歌、PT 配队和方案查询指令。使用独立旧插件时可关闭。'),
        teamReplyMode: koishi_1.Schema.union([
            koishi_1.Schema.const('at').description('艾特发起人'),
            koishi_1.Schema.const('quote').description('引用原消息'),
            koishi_1.Schema.const('both').description('艾特发起人并引用原消息'),
            koishi_1.Schema.const('off').description('不艾特也不引用'),
            koishi_1.Schema.const('global').description('沿用全局 at 和 reply 设置'),
        ]).default('at').description('组队结果的回复方式。组队向导仅发起人可操作，向导和私聊不艾特。击打计算、击打详情和计算中的提示不艾特也不引用。'),
        qqButtons: koishi_1.Schema.union([
            koishi_1.Schema.const('all').description('玩家绑定、组队、表情冲突、档线建议和翻页'),
            koishi_1.Schema.const('team').description('仅组队和组队方案翻页'),
            koishi_1.Schema.const('off').description('关闭按钮，保留文字指令'),
        ]).default('all').description('QQ 群聊和私聊的纯文字按钮面板，需要机器人拥有自定义按钮权限。'),
        teamBuilderToken: koishi_1.Schema.string().role('secret').description('组队接口令牌。Tsugu 后端配置 TEAM_BUILDER_TOKEN 时填写相同的值。'),
        calcBackendUrl: koishi_1.Schema.string().description('可选的 Tsugu 计算接口地址，留空沿用 backendUrl。应指向提供 /calcResult 的 Tsugu 后端。'),
        teamBuilderBudgetSeconds: koishi_1.Schema.natural().min(20).max(300).default(180).description('「开始计算」默认时限（秒）。击打优化在分数最大化的基础上微调按键时机，两步共用时限。超过下方上限时按上限执行。'),
        teamBuilderMaxBudgetSeconds: koishi_1.Schema.natural().min(20).max(300).default(300).description('「开始计算」时限上限（秒）。用户可用 -d 或 --duration 指定 20 秒到此上限之间的整数。'),
        teamBuilderTimeoutMs: koishi_1.Schema.natural().min(1).max(2_147_483_647).default(660000).description('组队接口 HTTP 等待时间（毫秒）。「开始计算」至少等待本次计算时限加 30 秒，以便接收结果。'),
    }).description('组队与组曲'),
    cutoffLiveConfigSchema,
    koishi_1.Schema.union([
        koishi_1.Schema.object({
            RemoteDBSwitch: koishi_1.Schema.const(true).required(),
            RemoteDBUrl: koishi_1.Schema.string().default('http://tsugubot.com:8080').description('后端服务器地址, 用于处理用户数据库。如果有自建服务器, 可以改成自建服务器地址。默认为Tsugu公共后端服务器。如果你在本机部署后端, 请写 "http://127.0.0.1:3000"')
        }),
        koishi_1.Schema.object({}),
    ]),
    koishi_1.Schema.object({
        httpKeepAlive: koishi_1.Schema.boolean().default(tsuguHttpDefaults.httpKeepAlive).description('复用到 Tsugu 后端和远程数据库的 HTTP 连接。'),
        httpKeepWarm: koishi_1.Schema.boolean().default(tsuguHttpDefaults.httpKeepWarm).description('保持到后端的常驻热连接（启动时自动预热并定期发送轻量保活请求，防止加速隧道或空闲超时断连）。需同时开启 httpKeepAlive。'),
        httpMaxSockets: koishi_1.Schema.natural().min(1).default(tsuguHttpDefaults.httpMaxSockets).description('启用连接池时，每个后端地址允许的最大并发连接数。'),
        httpMaxFreeSockets: koishi_1.Schema.natural().min(1).default(tsuguHttpDefaults.httpMaxFreeSockets).description('每个后端地址最多保留的空闲连接数，有效上限为最大并发连接数。'),
        httpFreeSocketTimeoutMs: koishi_1.Schema.natural().min(1).max(2_147_483_647).default(tsuguHttpDefaults.httpFreeSocketTimeoutMs).description('空闲连接保留时间（毫秒）。请设为低于后端和代理的空闲超时。'),
    }).description('HTTP Keep-Alive 连接池'),
    koishi_1.Schema.object({
        bandoriStationWebSocketEnabled: koishi_1.Schema.boolean().default(false).description('通过 WebSocket 直连 BandoriStation，接收并上传车牌。'),
        bandoriStationWebSocketToken: koishi_1.Schema.string().role('secret').description('BandoriStation 登录后获得的访问 Token。留空时仅接收车牌。'),
        bandoriStationPlateDedupSeconds: koishi_1.Schema.natural().default(0).description('车牌监听的同一房间号去重时间（秒）。0 表示关闭。'),
        bandoriStationDescriptionDedupSeconds: koishi_1.Schema.natural().default(60).description('车牌监听的相同描述去重时间（秒）。0 表示关闭。'),
    }).description('BandoriStation 直连'),
    plateListenerConfigSchema,
]);
export function apply(ctx: Context, config: Config) {
    const httpPool = createTsuguHttpPool(config);
    ctx.on?.('ready', () => {
        httpPool.startKeepWarm([
            config.backendUrl,
            config.teamBuilderEnabled !== false ? config.calcBackendUrl : undefined,
            config.RemoteDBSwitch ? config.RemoteDBUrl : undefined,
        ]);
    });
    ctx.on?.('dispose', httpPool.dispose);
    const cutoffLive = registerCutoffLive(ctx, config, httpPool);
    const registerCommand: Context['command'] = (definition, description, options) => {
        const command = typeof description === 'string'
            ? ctx.command(definition, description, options)
            : ctx.command(definition, description);
        return command.action(({ session, next }) => httpPool.run(() =>
            withPanelSender(async panel => (await replyWithActions(session, config, [], panel)).length === 0, next)
        ), true);
    };

    const { receivePlate, watchUpload } = registerPlateListener(ctx, config, cmdConfig, config.bandoriStationWebSocketEnabled ? {
        numberSeconds: config.bandoriStationPlateDedupSeconds,
        descriptionSeconds: config.bandoriStationDescriptionDedupSeconds,
    } : undefined);
    const stationRooms = config.bandoriStationWebSocketEnabled ? new StationRoomCache() : undefined;
    let stationClient: BandoriStationClient | undefined;
    if (stationRooms) {
        const logger = new koishi_1.Logger('tsugu-bandoristation');
        stationClient = new BandoriStationClient(config.bandoriStationWebSocketToken?.trim() ?? '', (rooms, isHistory) => {
            stationRooms.add(rooms);
            for (const room of rooms) {
                void receivePlate({
                    number: room.number,
                    description: room.description,
                    source: 'bandoristation',
                    publishedAt: room.time,
                }, isHistory).catch(() => logger.warn('处理 BandoriStation 车牌监听推送失败'));
            }
        }, logger);
        const client = stationClient;
        ctx.on('ready', () => client.start());
        ctx.on('dispose', () => client.stop());
    }
    // 扩展 user 表存储玩家绑定数据
    ctx.model.extend('user', {
        'tsugu.userId': 'string',
        'tsugu.platform': 'string',
        'tsugu.mainServer': { type: 'unsigned', initial: config_1.globalDefaultServer[0] },
        'tsugu.displayedServerList': { type: 'list', initial: config_1.globalDefaultServer },
        'tsugu.shareRoomNumber': { type: 'boolean', initial: true },
        'tsugu.defaultMirrorChart': { type: 'boolean', initial: false },
        'tsugu.userPlayerIndex': { type: 'unsigned', initial: 0 },
        'tsugu.userPlayerList': {
            type: 'json', initial: []
        }
    });
    // 扩展 channel 表存储群聊中的查卡开关
    ctx.model.extend("channel", {
        tsugu_gacha: { type: 'boolean', initial: true },
        tsugu_run: { type: 'boolean', initial: true },
    });
    //获取用户数据函数
    async function observeUserTsugu(session) {
        async function getLocalUserData(session) {
            const localResult = await session.observeUser(['tsugu']);
            //修复数据库中的displayedServerList为string数组的问题
            localResult.tsugu.displayedServerList = (0, utils_1.stringArrayToNumberArray)(localResult.tsugu.displayedServerList);
            return localResult.tsugu;
        }
        if (config.RemoteDBSwitch) {
            const platform = session.platform;
            const userId = session.userId;
            const remoteResult = await (0, remoteDB_1.getRemoteDBUserData)(config.RemoteDBUrl, platform, userId);
            if (remoteResult.status == 'success') {
                return remoteResult.data;
            }
            else {
                session.send(remoteResult.data);
                return (await getLocalUserData(session));
            }
        }
        else {
            return (await getLocalUserData(session));
        }
    }
    async function resolveNoSpaceMainServer(session) {
        if (config.RemoteDBSwitch && session?.platform && session?.userId) {
            try {
                const remoteResult = await httpPool.run(() =>
                    remoteDB_1.getRemoteDBUserData(config.RemoteDBUrl, session.platform, session.userId)
                );
                if (remoteResult?.status === 'success' && isServer(remoteResult.data?.mainServer)) {
                    return remoteResult.data.mainServer;
                }
            } catch {
                // noSpace 模式下静默回退，不向群聊发送远端数据库错误。
            }
        }
        if (typeof session?.observeUser === 'function') {
            try {
                const localResult = await session.observeUser(['tsugu']);
                if (isServer(localResult?.tsugu?.mainServer)) {
                    return localResult.tsugu.mainServer;
                }
            } catch {
                // ignore
            }
        }
        if (isServer(session?.user?.tsugu?.mainServer)) {
            return session.user.tsugu.mainServer;
        }
        return config_1.globalDefaultServer[0];
    }
    const watches = registerCutoffWatch(ctx, cutoffLive, async (session, serverName) => serverName
        ? fuzzySearch_1.serverNameFuzzySearchResult(config, serverName)
        : (await observeUserTsugu(session)).mainServer);
    //判断是否为车牌
    ctx.middleware(async (session, next) => {
        const plate = session.content.match(/^\d{5,6}/)?.[0];
        if (!plate || Number(plate) === 0) return next();
        const reply = await httpPool.run(async () => {
            await session.observeUser(['tsugu']);
            const tsuguUserData = await observeUserTsugu(session);
            return roomNumber_1.roomNumber(config, session, tsuguUserData, plate, watchUpload, stationClient);
        });
        if (reply) await session.send(reply);
        return next();
    });
    // 使得打指令不需要加空格
    ctx.middleware(async (session, next) => {
        if (config.noSpace) {
            // 优先匹配以查卡开头的较长命令。
            const keywords = ['查询玩家', '查卡面', '查玩家', '查卡池', '查卡牌', '查卡名', '查卡', '查角色名', '查角色', '查语音', 'cyy', '查活动表情', '活动表情', '查表情', '查贴纸', 'cbq', '找资源', '查资源', '找素材', '查素材', '下载资源', 'zzy', '活动日历', '查日历', '查日程', '查活动名', '查活动', '查歌榜T10', '歌榜T10', '查歌榜10', '歌榜10', '月榜T10', '月榜前十', '月榜查散点图', '月榜散点图', '月榜分数图', '月榜前十车速', '月榜车速', '月榜分速表', '月榜分速图', '月榜查变动', '月榜查稼动', '月榜查睡眠', '月榜查停摆', '月榜查岗', '查月榜', '查分数表', '查询分数榜', '查分数榜', '查曲名', '下载歌曲', '听歌曲', '听歌', '查曲', '查谱面', '查岗', '查睡眠', '查停摆', 'm查散点图', 'm散点图', 'm查分数图', 'm分数图', 'm查岗', 'm前十车速', 'm分速表', 'm分速图', 'm查变动', 'm查稼动', 'm查稼働', 'm查睡眠', 'm查停摆', 'mycxall', 'mycx', 'mlsycx', '满火计算', '何时满火', 'mhjs', '满火', 'mh', '亏火计算', '亏火', '查询分数表', 'ycxall', 'ycx', 'lsycx', '抽卡模拟', '绑定玩家', '解除绑定', '主服务器', '设置默认服务器', '玩家状态', '开启车牌转发', '关闭车牌转发', '开启默认镜像谱面', '关闭默认镜像谱面', '开启默认镜像', '关闭默认镜像', '设置默认镜像谱面', '默认镜像谱面', '默认镜像'];
            keywords.unshift('玩家状态列表', '查活动卡牌', ...borderNoSpaceKeywords, 'ycxsongall', 'ycxsong', 'ycxmusicall', 'gball', 'ycxmusic', 'gb10', 'cgb10', 'gb', 'cgb');
            keywords.push('物量查曲');
            keywords.push('火罐抽取计算', '火罐抽取', '火罐计算', '抽火罐', '抽火');
            keywords.push('控分助手', '控分');
            if (config.teamBuilderEnabled !== false) keywords.unshift(...teamBuilderKeywords);
            keywords.push(...cutoffKeywords);
            keywords.push(...songDiffAliases, 'songdiff', '查散点图', ...scatterAliases, '前十车速', '分速表', '分速图');
            keywords.unshift('取消全群车牌监听', '取消车牌监听', '删除车牌监听', '车牌监听列表', '查看车牌监听', '监听车牌', '车牌监听', '找到车了', '上车了', '取消监听', '转移监听', '继续监听', '找到了', '上了', '已上车', '已上');

            // 检查会话内容是否以列表中的任何一个词语开头
            if (session.content === 'mycx10' || session.content.startsWith('mycx10 ')) {
                return next();
            }
            // 前十别名后仍有数字或档位单位简写时，保留完整档位，避免把 gb1000 / gb10b 拆成 gb10 00 / gb10 b。
            const songTierPrefix = session.content.match(/^(c?gb|查?歌榜)10(?:\d|(?:\.\d+)?[sbkw](?:\d+)?(?=$|\s))/i)?.[1];
            const keyword = songTierPrefix ?? keywords.find(keyword => session.content.startsWith(keyword));
            if (keyword) {
                if (session.content[keyword.length] === ' ') {
                    return next();
                }
                else {
                    const content_cut = session.content.slice(keyword.length);
                    return session.execute(`${keyword} ${content_cut}`, next);
                }
            }
            else {
                const shortcut = parseNoSpaceCutoffShortcut(session.content);
                if (!shortcut) return next();
                const isSupportedForServer = (server) => shortcut.compare !== undefined
                    ? isCompareTierSupportedByServer(shortcut.tier, server)
                        && shortcut.compareTiers.every(tier => isCompareTierSupportedByServer(tier, server))
                    : isTierSupportedByServer(shortcut.tier, server);
                if (shortcut.server !== undefined) {
                    if (!isSupportedForServer(shortcut.server)) return next();
                    return session.execute(formatNoSpaceCutoffCommand(shortcut), next);
                }
                const universal = isTierSupportedByAllServers(shortcut.tier)
                    && shortcut.compareTiers.every(tier => isTierSupportedByAllServers(tier));
                if (universal) {
                    return session.execute(formatNoSpaceCutoffCommand(shortcut), next);
                }
                const mainServer = await resolveNoSpaceMainServer(session);
                if (!isSupportedForServer(mainServer)) return next();
                return session.execute(formatNoSpaceCutoffCommand(shortcut), next);
            }
        }
        else {
            return next();
        }
    });
    //群相关
    /*
    ctx.command("抽卡 <word:text>", '开关群聊抽卡功能').usage('开关群聊抽卡功能, 需要管理员权限')
      .example('开启抽卡 :开启群聊抽卡功能').example('关闭抽卡 :关闭群聊抽卡功能')
      .shortcut('开启抽卡', { args: ['on'] })
      .shortcut('关闭抽卡', { args: ['off'] })
      .channelFields(["tsugu_gacha"])
      .userFields(['authority'])
      .action(async ({ session }, text) => {
        // 获取 session.event.member.roles 和 session.author.roles
        const eventMemberRoles = session.event.member.roles || [];
        const authorRoles = session.author.roles || [];
        // 合并两个角色列表并去重
        const roles = Array.from(new Set([...eventMemberRoles, ...authorRoles]));
        // 检查是否有所需角色
        const hasRequiredRole = roles.includes('admin') || roles.includes('owner');
        // 检查用户是否有足够的权限：authority > 1 或者角色是 admin 或 owner
        if (session.user.authority > 1 || hasRequiredRole) {
          switch (text) {
            case "on":
            case "开启":
              session.channel.tsugu_gacha = true;
              return "开启成功";
            case "off":
            case "关闭":
              session.channel.tsugu_gacha = false;
              return "关闭成功";
            default:
              return "无效指令";
          }
        } else {
          return "您没有权限执行此操作";
        }
      })
      
    ctx.command("tsugu_swc <word:text>", '开关本频道tsugu')
      .usage('[试验性功能]\n发送tsugu_swc查看当前开关状态\n使用tsugu_swc on @tsugu 开启tsugu, 使用tsugu_swc off @tsugu 关闭tsugu, 试验性功能需要管理员权限')
      .channelFields(["tsugu_run"])
      .userFields(['authority'])
      .action(async ({ session }, text) => {
        if (session.event.message.content == 'tsugu_swc') {
          return `当前tsugu运行状态为 ${session.channel.tsugu_run}`
        }
        // 获取 session.event.member.roles 和 session.author.roles
        const eventMemberRoles = session?.event?.member?.roles || [];
        const authorRoles = session?.author?.roles || [];
        // 合并两个角色列表并去重
        const roles = Array.from(new Set([...eventMemberRoles, ...authorRoles]));
  
        // 检查是否有所需角色
        const hasRequiredRole = roles.includes('admin') || roles.includes('owner');
  
        // 检查用户是否有足够的权限：authority > 1 或者角色是 admin 或 owner
        if (session.user.authority > 1 || hasRequiredRole) {
          if (session.content.includes('on') && session.content.includes(session.selfId)) {
            session.channel.tsugu_run = true;
            return '开启成功';
          }
          else if (session.content.includes('off') && session.content.includes(session.selfId)) {
            session.channel.tsugu_run = false;
            return '关闭成功';
          } else {
            return '无效指令';
          }
        } else {
          return '您没有权限执行此操作';
        }
      })
      */
    //玩家相关
    registerCommand('开启车牌转发', '开启车牌转发', cmdConfig)
        .userFields(['tsugu'])
        .action(async ({ session }) => {
        return await (0, user_1.commandSwitchShareRoomNumberMode)(config, session, true);
    });
    registerCommand('关闭车牌转发', '关闭车牌转发', cmdConfig)
        .userFields(['tsugu'])
        .action(async ({ session }) => {
        return await (0, user_1.commandSwitchShareRoomNumberMode)(config, session, false);
    });
    registerCommand('开启默认镜像谱面', '开启默认镜像谱面（仅对当前用户生效）', cmdConfig)
        .alias('开启默认镜像')
        .userFields(['tsugu'])
        .action(async ({ session }) => {
        return await (0, user_1.commandSwitchDefaultMirrorChart)(config, session, true);
    });
    registerCommand('关闭默认镜像谱面', '关闭默认镜像谱面（仅对当前用户生效）', cmdConfig)
        .alias('关闭默认镜像')
        .userFields(['tsugu'])
        .action(async ({ session }) => {
        return await (0, user_1.commandSwitchDefaultMirrorChart)(config, session, false);
    });
    registerCommand('默认镜像谱面 [mode:string]', '查看或设置是否默认镜像谱面（仅对当前用户生效）', cmdConfig)
        .alias('设置默认镜像谱面', '默认镜像')
        .usage('设置当前用户在查谱面、击打计算和击打详情时是否默认生成镜像谱面。不填参数可查看当前状态，参数支持 on/off 或 开启/关闭。')
        .example('默认镜像谱面 : 查看当前默认镜像谱面设置')
        .example('默认镜像谱面 on : 开启默认镜像谱面')
        .example('默认镜像谱面 off : 关闭默认镜像谱面')
        .userFields(['tsugu'])
        .action(async ({ session }, mode) => {
        if (mode == undefined || mode.trim() === '') {
            const tsuguUserData = await observeUserTsugu(session);
            return `当前默认镜像谱面: ${tsuguUserData?.defaultMirrorChart ? '开启' : '关闭'}（仅对当前用户生效）\n使用 默认镜像谱面 on/off 或 查谱面 --default-mirror on/off 修改`;
        }
        const parsed = songChart_1.parseDefaultMirrorMode(mode);
        if (parsed === null) {
            return '错误: 无效的默认镜像谱面参数，请使用 on/off 或 开启/关闭';
        }
        return await (0, user_1.commandSwitchDefaultMirrorChart)(config, session, parsed);
    });
    registerCommand('绑定玩家 [serverName:text]', '绑定玩家信息', cmdConfig)
        .usage('发送「绑定玩家」选择游戏账号所在的服务器，也可直接发送「绑定玩家 jp」等指令。收到验证码后再填写玩家 ID。提交 ID 后 10 分钟内可以重输 ID、换服或重新验证，超时请重新发起绑定。')
        .example('绑定玩家 jp')
        .userFields(['tsugu'])
        .action(async ({ session }, serverName) => {
        const name = serverName?.trim().toLowerCase();
        if (!name) return user_1.commandBindPlayer(config, session);
        const resumed = resumeBinding(config, session, name);
        if (resumed !== undefined) return resumed;
        let server = getServerByName(name);
        if (!isServer(server)) server = await fuzzySearch_1.serverNameFuzzySearchResult(config, name);
        if (!isServer(server)) return '错误: 服务器名未能匹配任何服务器';
        return user_1.commandBindPlayer(config, session, server);
    });
    registerCommand('解除绑定 [serverName:text]', '解除当前服务器的玩家绑定', cmdConfig)
        .alias('解绑玩家')
        .usage('解除指定服务器的玩家数据绑定。省略服务器名时, 默认为当前的主服务器')
        .userFields(['tsugu'])
        .action(async ({ session }, serverName) => {
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        return await (0, user_1.commandUnbindPlayer)(config, session, mainServer);
    });
    registerCommand('主服务器 <serverName:text>', '设置主服务器', cmdConfig)
        .alias('服务器模式', '切换服务器')
        .usage('将指定的服务器设置为你的主服务器')
        .example('主服务器 cn : 将国服设置为主服务器')
        .example('日服模式 : 将日服设置为主服务器')
        .shortcut(/^(.+服)模式$/, { args: ['$1'] })
        .userFields(['tsugu'])
        .action(async ({ session }, serverName) => {
        let mainServer;
        if (serverName) {
			if (serverName.includes("已切换")) return null
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        else {
            //return usage help and example
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 主服务器`;
        }
        return await (0, user_1.commandSwitchServerMode)(config, session, mainServer);
    });
    registerCommand('设置显示服务器 <...serverList>', '设定信息显示中的默认服务器排序', cmdConfig)
        .alias('默认服务器', '设置默认服务器')
        .usage('使用空格分隔服务器列表')
        .example('设置默认服务器 国服 日服 : 将国服设置为第一服务器, 日服设置为第二服务器')
        .userFields(['tsugu'])
        .action(async ({ session }, ...serverList) => {
        return await (0, user_1.commandSwitchDisplayedServerList)(config, session, serverList);
    });
    registerCommand('玩家状态 [index:string]', '按绑定序号或服务器查询自己的玩家状态', cmdConfig)
        .example('玩家状态 2')
        .example('日服玩家状态')
        .shortcut(/^(.+服)玩家状态$/, { args: ['$1'] })
        .userFields(['tsugu'])
        .action(async ({ session }, index) => {
        return await (0, user_1.commandPlayerInfo)(config, session, index);
    });
    registerCommand('玩家状态列表', '查询目前已经绑定的所有玩家信息', cmdConfig)
        .alias('玩家列表', '玩家信息列表')
        .userFields(['tsugu'])
        .action(async ({ session }) => {
        return await (0, user_1.commandPlayerList)(config, session);
    });
    registerCommand('玩家默认ID <index:integer>', '设置默认显示的玩家ID', cmdConfig)
        .usage('调整玩家状态指令，和发送车牌时的默认玩家信息。\n规则: \n如果该ID对应的玩家信息在当前默认服务器中, 显示。\n如果不在当前默认服务器中, 显示当前默认服务器的编号最靠前的玩家信息')
        .alias('默认玩家ID', '默认玩家', '玩家ID')
        .userFields(['tsugu'])
        .action(async ({ session }, index) => {
        if (index == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 玩家默认ID`;
        }
        return await (0, user_1.commandSwitchPlayerIndex)(config, session, index);
    });
    //其他
    registerCommand('ycm [keyword:text]', '获取车牌', cmdConfig)
        .alias('有车吗', '车来')
        .usage(`获取所有车牌车牌, 可以通过关键词过滤`)
        .example('ycm : 获取所有车牌')
        .example('ycm 大分: 获取所有车牌, 其中包含"大分"关键词的车牌')
        .action(async ({ session }, keyword) => {
        const list = await (0, roomList_1.commandRoomList)(config, keyword, stationRooms, stationClient);
        return ((0, utils_1.paresMessageList)(list));
    });
    registerCommand('查玩家 <playerQuery:string> [serverName:text]', '查询玩家信息', cmdConfig)
        .alias('查询玩家')
        .usage('按玩家 ID 或当前活动前十排名查询。使用 t1 到 t10 或 tier1 到 tier10。省略服务器名时使用主服务器。')
        .example('查玩家 10000000 : 查询你当前默认服务器中, 玩家ID为10000000的玩家信息')
        .example('查玩家 40474621 jp : 查询日服玩家ID为40474621的玩家信息')
        .example('查玩家 t1')
        .example('查玩家 tier10 jp')
        .action(async ({ session }, playerQuery, serverName) => {
        if (playerQuery == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 查玩家`;
        }
        const query = playerQuery.trim();
        const playerId = /^(?:tier|t)\d+$/i.test(query) ? query : Number(query.replace(/[,_]/g, ''));
        if (!query || (typeof playerId === 'number' && !Number.isInteger(playerId))) {
            return '请输入玩家 ID 或活动前十排名，例如 t1、tier10';
        }
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, searchPlayer_1.commandSearchPlayer)(config, playerId, mainServer);
        return ((0, utils_1.paresMessageList)(list));
    });
    registerCommand("查卡 [word:text]", "查卡", cmdConfig)
        .alias('查卡牌')
        .usage([
            '根据关键词或卡牌 ID 查询卡牌信息。可连写已收录的条件，例如 5x绿萝。',
            '也可用带点的月日查询当天生日角色的生日限定卡牌，例如 10.27、03.07、3.7、3.07、03.7；月和日可补零，生日查询必须包含点，纯数字仍按卡牌 ID 查询。',
            '不输入参数时，查询你设置的主服务器最新已开始活动期间的卡池卡牌和活动奖励卡牌。',
            '多张卡牌合并为列表，只有一张时返回卡牌详情。',
        ].join('\n'))
        .example('查卡 :查询你设置的主服务器最新活动的卡池卡牌和奖励卡牌')
        .example('查卡 10.27 :查询10月27日生日角色的生日限定卡牌')
        .example('查卡 03.07 :查询3月7日生日角色的生日限定卡牌')
        .example('查卡 5x绿萝（查找 Roselia 的绿属性五星卡牌）')
        .example('查卡 1399 :返回1399号卡牌的信息').example('查卡 绿 tsugu :返回所有属性为pure的羽泽鸫的卡牌列表')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const list = await (0, searchCard_1.commandCard)(config, displayedServerList, text, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('查活动卡牌 <eventId:posint>', '查询指定活动的卡池和奖励卡牌', { ...cmdConfig, checkArgCount: true })
        .option('serverName', '-s <serverName:string> 指定服务器')
        .example('查活动卡牌 332')
        .action(async ({ session, options }, eventId) => {
        if (!Number.isSafeInteger(eventId) || eventId < 1) return '请填写活动 ID，例如「查活动卡牌 332」。';
        const user = await observeUserTsugu(session);
        const server = options.serverName
            ? await fuzzySearch_1.serverNameFuzzySearchResult(config, options.serverName) : user.mainServer;
        if (server === -1) return '错误: 服务器名未能匹配任何服务器';
        const list = await searchCard_1.commandEventCards(config, user.displayedServerList, eventId, server);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("查卡名 [word:text]", "以文字形式查询卡牌基础信息", cmdConfig)
        .usage('以文字形式返回卡牌基础信息（不包含昵称/别名），不输入参数时查询当前活动相关卡牌。')
        .example('查卡名 1399')
        .example('查卡名 5x绿萝')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const list = await searchTextInfo_1.commandSearchCardName(config, tsuguUserData.displayedServerList, text, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('查卡面 <cardId:text>', '查卡面', cmdConfig)
        .alias('查卡插画', '查插画')
        .usage('根据卡片ID查询卡片插画').example('查卡面 1399 :返回1399号卡牌的插画')
        .usage('根据卡片描述查询卡片插画').example('查卡面 香澄 5x 花后 :返回香澄 5星的花后卡面（存在多个结果将会显示多个结果）')
        .action(async ({ session }, cardId) => {
        if (cardId == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 查卡面`;
        }
        const list = await (0, getCardIllustration_1.commandGetCardIllustration)(config, cardId);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('查角色 [word:text]', '查角色', { ...cmdConfig, strictOptions: true })
        .usage([
            '根据关键词、角色ID或生日查询角色信息。支持生日格式 10.27、1027、721、7.21、7月21日、7月21。',
            '查角色 +、++、+N 查询后续第 N 个生日日期组；查角色 -、--、-N 查询之前第 N 个生日日期组，同日的多名角色会一起显示。+0、-0 查询今天生日；今天无人生日时返回最近生日。',
            '不输入参数时，查询你设置的主服务器今天生日的角色；主服务器没有时会查询日服。',
            '如果今天没有角色生日，会提示查询方法并显示当前日期前后最近生日的角色；前后距离相同时优先显示未来生日。',
        ].join('\n'))
        .example('查角色 :查询今天生日的角色')
        .example('查角色 10 :返回10号角色的信息')
        .example('查角色 10.27 :查询10月27日生日的角色')
        .example('查角色 + :查询下一个生日日期组')
        .example('查角色 -2 :查询之前第二个生日日期组')
        .example('查角色 吉他 :返回所有角色模糊搜索标签中包含吉他的角色列表')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const list = await (0, searchCharacter_1.commandCharacter)(config, displayedServerList, text, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('查角色名 [word:text]', '以文字形式查询角色基础信息', { ...cmdConfig, strictOptions: true })
        .usage('以文字形式返回角色基础信息（不包含昵称与模糊搜索关键字），支持角色 ID、关键词或生日查询。')
        .example('查角色名 10')
        .example('查角色名 吉他')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const list = await searchTextInfo_1.commandSearchCharacterName(config, tsuguUserData.displayedServerList, text, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("查活动 [word:text]", "查活动", { ...cmdConfig, strictOptions: true })
        .option('fever', feverSearchOption)
        .usage([
            '根据关键词或活动 ID 查询活动信息，多个查询条件请用空格分隔。',
            '不输入参数时，返回你设置的主服务器最新已开始活动的详情；以下“当前活动”均指该活动。',
            'now、n、现在都代表当前活动 ID，单独使用时返回详情，也可与比较条件和其他关键词组合查询。',
            '比较条件支持 >、<、=、>=、<=；例如 >now 表示活动 ID 大于当前活动。比较符号后省略数值时，也以当前活动为基准。',
            '+N、-N 表示在当前活动 ID 上加减 N：+1 查询下一期，-1 查询上一期，+0、-0 查询当前活动。',
            'next、down、d、下、后等同于 +1；prev、up、p、上、前等同于 -1；latest、l、最新返回当前活动。n 表示当前活动。',
            '正偏移（包括 next）的目标活动不存在时，返回日服最新已开始的活动。',
            '筛选结果有多项时返回活动列表，只有一项时返回活动详情。',
            '在查询条件末尾加 --fever 150 7，可用 +150% 的分数加成和 7 秒的技能计算该活动的有 Fever 歌曲。',
        ].join('\n'))
        .example('查活动 :返回你设置的主服务器最新一期已开始活动的详情')
        .example('查活动 now :返回主服务器当前活动详情')
        .example('查活动 n :与查活动 now 等价')
        .example('查活动 现在 :与查活动 now 等价')
        .example('查活动 latest :返回主服务器最新已开始的活动详情')
        .example('查活动 +1 :返回主服务器当前活动下一期的详情')
        .example('查活动 next :同 +1，下一期不存在时返回日服最新已开始的活动')
        .example('查活动 -1 :返回主服务器当前活动上一期的详情')
        .example('查活动 prev :同 -1，返回主服务器当前活动上一期的详情')
        .example('查活动 >now :查询主服务器当前活动之后的活动，多结果返回列表，单结果返回详情')
        .example('查活动 >now 蝶 :查询活动 ID 大于主服务器当前活动的 Morfonica 加成活动；当前活动 ID 为 325 时，等同于查活动 >325 蝶')
        .example('查活动 177 :返回177号活动的信息').example('查活动 绿 tsugu :返回所有属性加成为pure, 且活动加成角色中包括羽泽鸫的活动列表')
        .example('查活动 330 --fever 150 7')
        .action(async ({ session, options }, text) => {
        const query = parseFeverSearch(text, options?.fever);
        if (!query.ok) return query.error;
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const list = await (0, searchEvent_1.commandEvent)(config, displayedServerList, query.text, tsuguUserData.mainServer, query.feverSkill);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('查活动名 [word:text]', '以文字形式查询活动基础信息', { ...cmdConfig, strictOptions: true })
        .usage('以文字形式返回活动基础信息（不包含昵称），支持活动 ID、now/+1/-1 或关键词查询。')
        .example('查活动名 177')
        .example('查活动名 now')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const list = await searchTextInfo_1.commandSearchEventName(config, tsuguUserData.displayedServerList, text, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('活动日历 [...args:string]', '查询服务器活动日历', { ...cmdConfig, strictOptions: true })
        .alias('查日历', '日历', '查日程', '日程', 'schedule', 'calendar')
        .option('serverName', '-s <serverName:string> 指定主服务器')
        .option('event', '-e <event:string> 按指定活动（活动ID或名称）所在月份查询')
        .usage([
            '按月展示指定服务器的活动日历（7×6，周日至周六，1号位于第一排），包含官方确认活动、预测档期、成员生日与歌曲上架日期。',
            '月份、活动和服务器均为可选参数：省略时默认为目标服务器当前月份，省略服务器时默认为你设置的主服务器。',
            '月份支持 12、12月、2026-12、2026.12、26.12、+1、-1、下月、上月 等写法；也可直接传入活动 ID 或活动名，按该活动在目标服务器的开始月份（无官方时间时按预测日期）展示日历，还可通过 -e 指定活动或 -s 指定服务器。',
        ].join('\n'))
        .example('活动日历 : 查询你当前主服务器本月的活动日历')
        .example('活动日历 12 : 查询主服务器当年12月的活动日历')
        .example('活动日历 2026-12 jp : 查询日服2026年12月的活动日历')
        .example('查日历 日服 +1 : 查询日服下个月的活动日历')
        .example('日程 12 -s cn : 查询国服12月的活动日历')
        .example('活动日历 330 : 查询330号活动在主服务器开始（或预测）月份的日历')
        .example('活动日历 330 jp : 查询330号活动在日服开始月份的日历')
        .example('活动日历 未来想送曲 : 按活动名称查询所在月份的日历')
        .example('活动日历 -e 5 : 查询5号活动所在月份的日历（避免与5月混淆）')
        .action(async ({ session, options }, ...args) => {
        const tsuguUserData = await observeUserTsugu(session);
        const parsed = await eventCalendar_1.parseEventCalendarCommandArgs(config, args, options?.serverName, options?.event);
        if (parsed.ok === false) return parsed.error;
        const mainServer = parsed.serverOverride ?? tsuguUserData.mainServer;
        const list = await eventCalendar_1.commandEventCalendar(
            config,
            mainServer,
            tsuguUserData.displayedServerList,
            parsed.month,
            undefined,
            parsed.eventId,
            parsed.eventQuery,
        );
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("查语音 [word:text]", "查询活动奖励语音", cmdConfig)
        .alias('cyy')
        .usage([
            '查询活动奖励语音，并直接发送语音消息。',
            '不输入参数时，返回你设置的主服务器当前活动的奖励语音。',
            'now、n、现在、latest、+N、-N、next、prev 的含义与查活动相同。',
            '也可以填写活动 ID 或关键词。匹配到多个活动时只返回列表，请再用活动 ID 查询。',
        ].join('\n'))
        .example('查语音 :返回主服务器当前活动的奖励语音')
        .example('cyy 329 :返回329号活动的奖励语音')
        .example('查语音 now :返回主服务器当前活动的奖励语音')
        .example('查语音 +1 :返回主服务器下一期活动的奖励语音')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        await (0, searchEventVoice_1.commandEventVoice)(config, session, text, tsuguUserData.mainServer, tsuguUserData.displayedServerList);
    });
    registerCommand('查表情 [...args:string]', '查询表情原图、表情列表与角色语音', { ...cmdConfig, strictOptions: true })
        .alias('cbq', '查贴纸')
        .option('serverName', '-s <serverName:string> 指定服务器')
        .usage([
            '根据表情 ID、名称、角色/乐队/分组（如 香澄、MyGO、祥子、麻里奈、Hololive）或语音/动图状态（如 有语音、动态、静态）查询表情；',
            '查询单个表情时，若为动态表情会自动转为 GIF 动图返回，带有角色语音时一并发送语音消息；匹配多个表情时显示表情列表（右上角喇叭表示含语音，左上角 GIF 表示动图）。',
            '名称可省略 stamp_ 前缀，例如 bilibili35、031010、001S01。',
            '若 1~999 的编号同时对应活动与表情，默认优先查表情并提示「查活动表情 <ID>」；若仅存在对应活动则直接返回活动奖励表情。',
            '可附加服务器名（如 国服、cn、日服、jp）或使用 -s 指定服务器；也支持括号写法，如 bilibili35（国服）。',
            '省略服务器时优先使用你的主服务器与显示服务器列表，找不到时自动回退到存在该表情的服务器。',
        ].join('\n'))
        .example('查表情 bilibili35 :返回国服 bilibili35 表情原图')
        .example('查表情 bilibili24 国服 :返回国服 bilibili24 表情原图及角色语音')
        .example('查表情 香澄 :返回户山香澄的分类表情列表')
        .example('查表情 MyGO 有语音 :返回 MyGO 含语音表情列表')
        .example('查表情 574 :返回 574 号表情原图及角色语音')
        .example('查表情 001001 jp :返回日服 stamp_001001 表情原图')
        .example('cbq 031010 -s cn :返回国服 stamp_031010 表情原图及角色语音')
        .action(async ({ session, options }, ...args) => {
        const parsed = await searchStamp_1.parseStampCommandArgs(config, args, options?.serverName);
        if (parsed.ok === false) return parsed.error;
        const tsuguUserData = await observeUserTsugu(session);
        await searchStamp_1.commandSearchStamp(
            config,
            session,
            parsed.text,
            tsuguUserData.mainServer,
            tsuguUserData.displayedServerList,
            parsed.serverOverride,
        );
    });
    registerCommand('查活动表情 [...args:string]', '查询活动奖励表情与语音', { ...cmdConfig, strictOptions: true })
        .alias('活动表情')
        .option('serverName', '-s <serverName:string> 指定服务器')
        .usage([
            '根据活动 ID（或留空 / now / +1 / -1）查询该活动的全部奖励表情原图。',
            '若活动包含多个语音表情，会返回全部奖励表情图片及第一条可用语音。',
            '可附加服务器名（如 国服、cn、日服、jp）或使用 -s 指定服务器。',
        ].join('\n'))
        .example('查活动表情 310 :返回 310 号活动的奖励表情原图（及语音）')
        .example('活动表情 299 jp :返回日服 299 号活动的奖励表情')
        .example('查活动表情 :返回主服务器当前（或下一期）活动的奖励表情')
        .action(async ({ session, options }, ...args) => {
        const parsed = await searchStamp_1.parseEventStampCommandArgs(config, args, options?.serverName);
        if (parsed.ok === false) return parsed.error;
        const tsuguUserData = await observeUserTsugu(session);
        await searchStamp_1.commandSearchEventStamp(
            config,
            session,
            parsed.text,
            tsuguUserData.mainServer,
            tsuguUserData.displayedServerList,
            parsed.serverOverride,
        );
    });
    registerCommand('找资源 [...args:string]', '搜索并下载 Bestdori 游戏图片资源（返回 PNG，不含表情与音乐）', { ...cmdConfig, strictOptions: true })
        .alias('查资源', '找素材', '查素材', '下载资源', 'zzy')
        .option('serverName', '-s <serverName:string> 指定服务器')
        .option('page', '-p <page:posint> 指定页码')
        .usage([
            '搜索并下载 Bestdori 站内所有可下载图片资源，统一返回无损 PNG（不含表情与音乐）。',
            '支持分类：专辑、牌子（含合成牌子与动态牌子首帧）、别针、道具/物件、区域道具、漫画、卡面/去背/卡头、服装/小人、角色、乐队、活动、卡池、背景、标题、皮肤、横幅、加载、生日、地图、图标。',
            '支持全站资源浏览：找资源 目录 / 找资源 浏览 <路径> / 找资源 <路径或 Bestdori 链接>。',
            '不输入参数时显示分类说明；匹配多项时返回可翻页的预览列表（-p 2 或 第2页）。',
            '表情请使用「查表情」，音乐/语音请使用「听歌」「下载歌曲」「查语音」。',
        ].join('\n'))
        .example('找资源 : 查看所有支持分类与示例')
        .example('找资源 专辑 1 : 下载 1 号歌曲专辑封面 PNG')
        .example('找资源 专辑26 : 下载 26 号歌曲全部封面 PNG')
        .example('找资源 牌子 8502 : 下载 8502 号动态牌子首帧 PNG')
        .example('找资源 牌子 活动 330 : 查询 330 号活动奖励牌子')
        .example('找资源 道具 星石 : 下载星石 PNG 图标')
        .example('找资源 别针 10 : 下载 10 号装饰别针 PNG')
        .example('找资源 漫画 2 : 下载 2 号漫画 PNG')
        .example('找资源 去背 1399 花后 : 下载 1399 号卡花后去背立绘 PNG')
        .example('找资源 服装 26 : 下载 26 号服装缩略图与 LiveSD 小人 PNG')
        .example('找资源 图标 国服 : 下载国服图标 PNG')
        .example('找资源 目录 : 浏览 Bestdori 资源根目录')
        .example('找资源 浏览 thumb : 浏览 thumb 目录')
        .example('找资源 thumb/common/star.png : 直接下载指定路径 PNG')
        .example('zzy 牌子 -p 2 -s cn : 查看国服牌子列表第 2 页')
        .action(async ({ session, options }, ...args) => {
        const parsed = await searchResource_1.parseResourceCommandArgs(config, args, options?.serverName, options?.page);
        if (parsed.ok === false) return parsed.error;
        const tsuguUserData = await observeUserTsugu(session);
        await searchResource_1.commandSearchResource(
            config,
            session,
            parsed.text,
            tsuguUserData.mainServer,
            tsuguUserData.displayedServerList,
            parsed.serverOverride,
            parsed.page,
        );
    });
    registerCommand("查月榜 <word:text>", "查月榜", cmdConfig)
        .usage('根据关键词、月榜ID或月份查询月榜信息（支持 2026.9、2026.09、2609、202609）')
        .example('查月榜 17 :返回17号月榜的信息')
        .example('查月榜 2026.9 :返回2026年9月月榜的信息')
        .action(async ({ session }, text) => {
        if (text == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 查月榜`;
        }
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const list = await (0, searchMonthlyRanking_1.commandMonthlyRanking)(config, displayedServerList, text);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("查曲 [word:text]", "查曲", cmdConfig)
        .option('fever', '-f, ' + feverSearchOption)
        .usage([
            '根据关键词或歌曲 ID 查询歌曲信息，多个查询条件请用空格分隔。',
            '不输入参数时，查询你设置的主服务器最新已开始活动的歌榜歌曲；没有歌榜歌曲时，查询该服务器在活动期间的相关歌曲。',
            'latest 查询主服务器最新发布的曲目，也可以在 latest 后指定服务器别名。',
            'note 后可填写谱面总物量，如 note560 或 note 560。也可用 + 将 PERFECT、GREAT、GOOD、BAD、MISS 的数量相加；数量为 0 的项可以省略。',
            '例如 note1018+81+20+101 等同于 note1220，也可以与乐队、等级等条件组合使用。',
            '等级可写成 lv28、Lv.28 或 Lv 28。指定等级后可再写一个难度，例如 ag lv27 ex 只查询 EX 27。支持 ez、nm、hd、ex、sp 或完整难度名。',
            '乐队昵称后可直接写 3 到 30 的等级，例如 ag 27 等同于 ag lv27。',
            '多首歌曲返回列表，只有一首时返回歌曲详情。',
            '在查询条件末尾加 -f 150 7（也可写 --fever 150 7），用 +150% 的分数加成和 7 秒的技能计算有 Fever 出分。',
        ].join('\n'))
        .example('查曲 :查询你设置的主服务器最新活动的歌榜歌曲或活动期间的相关歌曲')
        .example('查曲 latest jp（查询日服最新发布的曲目）')
        .example('查曲 note1018+81+20+101 :按 PERFECT 1018、GREAT 81、GOOD 20、BAD 0、MISS 101 查询，总物量为 1220')
        .example('查曲 note1220 :与查曲 note1018+81+20+101 等价')
        .example('查曲 1 :返回1号曲的信息').example('查曲 ag lv27 :返回至少一个难度等级为 27 的 Afterglow 歌曲')
        .example('查曲 ag lv27 ex')
        .example('查曲 ag 27')
        .example('查曲 325 -f 150 7')
        .action(async ({ session, options }, text) => {
        const query = parseFeverSearch(text, options?.fever, true);
        if (!query.ok) return query.error;
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const list = await (0, searchSong_1.commandSong)(config, displayedServerList, query.text, tsuguUserData.mainServer, query.feverSkill);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("查曲名 [word:text]", "以文字形式查询歌曲基础信息", cmdConfig)
        .usage('以文字形式返回歌曲基础信息（不包含物量信息、得分排行和昵称），支持歌曲 ID 或关键词/昵称。')
        .example('查曲名 1')
        .example('查曲名 天下')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const list = await searchTextInfo_1.commandSearchSongName(config, tsuguUserData.displayedServerList, text, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("下载歌曲 [word:text]", "上传歌曲 MP3 文件", cmdConfig)
        .usage('根据歌曲 ID 或关键词/昵称下载歌曲并以 MP3 文件形式上传至群聊或私聊；匹配多首歌曲时会列出候选 ID。')
        .example('下载歌曲 1')
        .example('下载歌曲 天下')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        await songAudio_1.commandDownloadSong(config, session, tsuguUserData.displayedServerList, text, tsuguUserData.mainServer);
    });
    registerCommand("听歌 [word:text]", "以语音形式发送歌曲", cmdConfig)
        .alias('听歌曲')
        .usage('根据歌曲 ID 或关键词/昵称发送歌曲语音消息；匹配多首歌曲时会列出候选 ID。')
        .example('听歌 1')
        .example('听歌曲 天下')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        await songAudio_1.commandListenSong(config, session, tsuguUserData.displayedServerList, text, tsuguUserData.mainServer);
    });
    registerCommand('songdiff [...word:string]', '比较两个服务器的歌曲列表', cmdConfig)
        .alias(...songDiffAliases)
        .option('sourceServer', '-s <server:string> 源服务器，默认日服')
        .option('destinationServer', '-d <server:string> 目标服务器，默认主服务器，主服务器为日服时默认国服')
        .usage('默认比较 1 到两服最新发布曲目中较小的 ID，支持查曲的模糊搜索条件。比较国服时，默认跳过已排期但尚未上线的曲目。单独输入 all 比较全部当前可用曲目。+ 表示目标服独有，− 表示源服独有。')
        .example('songdiff paspal lv25')
        .example('songdiff all')
        .example('songdiff paspal lv25 -s 日服 -d 国服')
        .action(async ({ session, options }, ...keywords) => {
        const { mainServer } = await observeUserTsugu(session);
        const text = keywords.map(word => /\s/.test(word) ? `"${word}"` : word).join(' ');
        const list = await searchSong_1.commandSongDiff(config, mainServer, text, options.sourceServer, options.destinationServer);
        return utils_1.paresMessageList(list);
    });
    registerCommand('物量查曲 [text:text]', '按谱面物量查询歌曲', cmdConfig)
        .usage([
            '仅按谱面总物量查询歌曲，无需添加 note 前缀。',
            '输入一个非负整数，或用 + 将多个非负整数相加；加号两侧可以留空格。',
            '此指令只接受物量，不接受歌曲名称、乐队、等级等其他条件；需要组合筛选时，请使用查曲的 note 条件。',
            '多首歌曲返回列表，只有一首时返回歌曲详情。',
        ].join('\n'))
        .example('物量查曲 1220 :查询总物量为 1220 的歌曲')
        .example('物量查曲 1018+81+20+101 :与物量查曲 1220 等价')
        .action(async ({ session }, text) => {
        const parsed = parseNoteCountInput(text);
        if (!parsed.ok) return parsed.error;
        const tsuguUserData = await observeUserTsugu(session);
        const list = await (0, searchSong_1.commandSong)(config, tsuguUserData.displayedServerList, parsed.value.searchText, tsuguUserData.mainServer);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("查谱面 [songId:string] [...titleOrDifficulty:string]", "查谱面", cmdConfig)
        .option('mirror', '-m 镜像谱面')
        .option('defaultMirror', '-M, --default-mirror [mode:string] 设置是否默认镜像谱面（仅对当前用户生效，支持 on/off/开/关/开启/关闭）')
        .userFields(['tsugu'])
        .usage([
            '按曲名或曲目 ID 查谱面。曲名可以含空格，难度放在最后，省略时默认 EX。曲名本身以难度词结尾时请用引号括住完整曲名。',
            '可用 -m 或 镜像 生成镜像谱面；若当前用户已开启默认镜像谱面且再次传入镜像选项，本次将生成非镜像谱面。',
            '可用 查谱面 --default-mirror on/off 或 默认镜像谱面 开启/关闭 设置当前用户的默认镜像谱面偏好（仅对当前用户生效）。',
        ].join('\n'))
        .example('查谱面 1 :返回1号曲的谱面')
        .example('查谱面 1 expert :返回1号曲的expert难度谱面')
        .example('查谱面 [FULL] FIRE BIRD ex')
        .example('查谱面 1 expert -m :返回1号曲expert难度的镜像谱面（若用户默认镜像已开启，则本次返回非镜像谱面）')
        .example('查谱面 1 expert 镜像 :返回1号曲expert难度的镜像谱面')
        .example('查谱面 --default-mirror on :为当前用户开启默认镜像谱面')
        .example('查谱面 --default-mirror off :为当前用户关闭默认镜像谱面')
        .action(async ({ session, options }, songId, ...titleOrDifficulty) => {
        let settingNotice: string | undefined;
        let overrideDefaultMirror: boolean | undefined;

        if (options.defaultMirror !== undefined) {
            const rawMode = String(options.defaultMirror).trim();
            if (rawMode === '') {
                const tsuguUserData = await observeUserTsugu(session);
                return `当前默认镜像谱面: ${tsuguUserData?.defaultMirrorChart ? '开启' : '关闭'}（仅对当前用户生效）\n使用 查谱面 --default-mirror on/off 修改`;
            }
            const parsedMode = songChart_1.parseDefaultMirrorMode(rawMode);
            if (parsedMode === null) {
                return '错误: 无效的默认镜像谱面参数，请使用 on/off 或 开启/关闭';
            }
            const res = await (0, user_1.setUserDefaultMirrorChart)(config, session, parsedMode);
            if (!res.ok) {
                return res.message;
            }
            if (songId == undefined) {
                return res.message;
            }
            settingNotice = res.message;
            overrideDefaultMirror = parsedMode;
        }

        if (songId === '默认镜像' || songId === '默认镜像谱面') {
            if (titleOrDifficulty.length === 0) {
                const tsuguUserData = await observeUserTsugu(session);
                return `当前默认镜像谱面: ${tsuguUserData?.defaultMirrorChart ? '开启' : '关闭'}（仅对当前用户生效）\n使用 默认镜像谱面 on/off 或 查谱面 --default-mirror on/off 修改`;
            }
            const parsedMode = songChart_1.parseDefaultMirrorMode(titleOrDifficulty[0]);
            if (parsedMode === null) {
                return '错误: 无效的默认镜像谱面参数，请使用 on/off 或 开启/关闭';
            }
            return await (0, user_1.commandSwitchDefaultMirrorChart)(config, session, parsedMode);
        }

        const { args, requested: mirrorRequested } = songChart_1.chartMirrorArgs(songId == null ? [] : [songId, ...titleOrDifficulty], options.mirror);
        if (!args.length) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 查谱面`;
        }
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const userDefaultMirror = overrideDefaultMirror ?? Boolean(tsuguUserData?.defaultMirrorChart);
        let difficultyId;
        const last = args.at(-1);
        if (args.length > 1 && !/\s/.test(last)) {
            const match = await fuzzySearch_1.getFuzzySearchResult(config, last);
            difficultyId = match?.difficulty?.[0];
            if (difficultyId != null) {
                args.pop();
            } else if (/^\d+$/.test(args[0]) && args.length === 2) {
                return '错误: 难度名未能匹配任何难度';
            }
        }
        const titleOrId = args.join(' ');
        const mirrorState = songChart_1.resolveChartMirrorState(userDefaultMirror, mirrorRequested);
        const list = await songChart_1.commandSongChart(config, displayedServerList, titleOrId, difficultyId, mirrorState.effectiveMirror);
        const withMirrorNotice = songChart_1.applySongChartMirrorNotice(list, mirrorState);
        const finalList = settingNotice ? [settingNotice, ...withMirrorNotice] : withMirrorNotice;
        return (0, utils_1.paresMessageList)(finalList);
    });
    registerCommand("随机曲 [word:text]", "随机曲", cmdConfig)
        .usage('根据关键词或曲目ID查询曲目信息')
        .alias('随机')
        .example('随机曲 lv24 :在所有包含24等级难度的曲中, 随机返回其中一个').example('随机曲 lv24 ag :在所有包含24等级难度的afterglow曲中, 随机返回其中一个')
        .action(async ({ session }, text) => {
        const tsuguUserData = await observeUserTsugu(session);
        const mainServer = tsuguUserData.mainServer;
        const list = await (0, songRandom_1.commandSongRandom)(config, mainServer, text);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('查询分数表 [searchCondition:text]', '查询分数表', cmdConfig)
        .option('serverName', '-s [serverName:string] 指定数据服务器')
        .option('fever', feverSearchOption)
        .usage('默认显示主服务器的有 Fever 和无 Fever 两份榜单。加「无Fever」或「无 Fever」只查无 Fever 榜，可指定名次。只写名次默认查有 Fever 榜。\n用 #100、#50-#100 或 #50-100 查出分名次，包含首尾及并列谱面。按乐队、等级、难度筛选或加「效率」排序时，保留全服出分名次。\n用 -s 指定服务器。--fever 加成 秒数只影响有 Fever 榜，无 Fever 榜固定使用 +100% 7 秒。')
        .alias('查分数表', '查询分数榜', '查分数榜')
        .example('查询分数表 Popipa lv20 hd -s cn')
        .example('查询分数表 #50-#100')
        .example('查询分数表 无Fever')
        .example('查询分数表 无Fever #50-100 ag lv26 ex')
        .example('查询分数表 #50-100 ag lv26 ex 效率 -s jp --fever 150 6.5')
        .example('查询分数表 ex 效率 -s jp --fever 150 6.5')
        .action(async ({ session, options }, searchCondition) => {
        const query = songMeta_1.parseSongMetaSearch(searchCondition, options);
        if (!query.ok) return query.error;
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        let mainServer = tsuguUserData.mainServer;
        if (query.serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, query.serverName);
            if (serverFromServerNameFuzzySearch != -1) {
                mainServer = serverFromServerNameFuzzySearch;
            }
        }
        const list = await (0, songMeta_1.commandSongMeta)(config, displayedServerList, mainServer, query.text, query.feverSkill);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('亏火计算 <text:text>', '计算两首曲目之间的亏火情况', cmdConfig)
        .alias('亏火')
        .alias('缺火计算')
        .alias('缺火')
        .usage('示例:\n亏火计算 1 ex 2 sp\n亏火计算 1 2\n亏火计算 天下 ex vs 六兆年 sp\n亏火计算 天下 和 六兆年')
        .action(async ({ session }, text) => {
        const parsed = await (0, calcLoseFire_1.parseCalcLoseFireInput)(config, text);
        if (!parsed) {
            return `错误: 指令不完整或格式无法识别\n使用以下指令以查看帮助:\n  help 亏火计算`;
        }
        const tsuguUserData = await observeUserTsugu(session);
        const mainServer = tsuguUserData.mainServer;
        const list = await (0, calcLoseFire_1.commandCalcLoseFire)(config, mainServer, parsed.song1, parsed.song2, parsed.diff1, parsed.diff2);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('满火计算 <text:text>', '计算火完全回复满的时间', cmdConfig)
        .alias('满火')
        .alias('mhjs')
        .alias('mh')
        .alias('何时满火')
        .usage('输入当前火值、可选的下一火剩余时间和服务器名。时间默认为 30:00，服务器默认为 cn。\n示例：\n满火计算 23 1:00 cn\n满火计算 8 jp\n满火计算 0 0130')
        .action(({ session }, text) => {
        return (0, calcFullFire_1.commandCalcFullFire)(text);
    });
	registerCommand("查试炼 [origin:string] [index:number]", "查试炼", cmdConfig)
		.usage("查询当前服务器当前活动试炼信息\n可以自定义活动ID和日期")
		.alias("查stage", "查舞台", "查festival", "查5v5")
		.example("查试炼 2024.12.25 :返回2024.12.25对应活动的试炼信息, 包含歌曲meta")
		.example("查试炼 12.25 :返回当年12.25对应活动的试炼信息, 包含歌曲meta")
		.example("查试炼 261:返回261号活动第一天的试炼信息, 包含歌曲meta")
		.example("查试炼 261 7:返回261号活动第七天的试炼信息, 包含歌曲meta")
        .action(async ({ session, options }, origin, index) => {
         function parseDate(origin2) {
			const list2 = origin2?.match(/\d+/gim);
			if (!list2 || list2.length == 0)
				return {};
			if (list2.length == 1 && parseInt(list2[0]) > 31) {
				return { eventId: parseInt(list2[0]) };
			}
			const now = /* @__PURE__ */ new Date();
			return { date: new Date(list2.at(-3) ?? now.getFullYear(), (list2.at(-2) ?? now.getMonth() + 1) - 1, list2.at(-1)) };
		}
		const { eventId, date } = parseDate(origin);
        const tsuguUserData = await observeUserTsugu(session);
        const mainServer = tsuguUserData.mainServer;
        const list = await (0, eventStage_1.commandEventStage)(config, mainServer, eventId, index, date, true);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('火罐计算 [text:text]', '计算活动换箱抽取策略', cmdConfig)
        .alias('抽火罐')
        .alias('抽火')
        .alias('火罐抽取')
        .alias('火罐抽取计算')
        .usage('不填写参数时，后端按当前活动类型使用默认值：festival 为 230 抽、10 火罐、1 大奖，其他活动为 180 抽、10 火罐、1 大奖。\n填写参数时，总抽数、火罐数、大奖数必须同时提供。')
        .example('抽火罐 :计算当前活动的默认策略')
        .example('火罐计算 230 10 1 :按指定参数计算')
        .action(async ({ session }, text) => {
        const parsed = (0, calcFireBonus_1.parseCalcFireBonusInput)(text);
        if (parsed.ok === false) {
            return `错误: ${parsed.error}`;
        }
        const tsuguUserData = await observeUserTsugu(session);
        const list = await (0, calcFireBonus_1.commandCalcFireBonus)(config, tsuguUserData.mainServer, parsed.value);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('控分 [text:text]', '计算活动控分方案', cmdConfig)
        .alias('控分助手')
        .usage(controlScore_1.CONTROL_SCORE_GUIDE)
        .example('控分 500 :使用当前活动、0%加成计算')
        .example('控分 500 120 300 :使用活动300、120%加成计算')
        .example('控分 500 加成120 支援282000 :计算当前任务Live')
        .example('控分 500 清CP :计算当前CP活动的清CP方案')
        .example('控分 500 胜利 精简 :计算当前5v5的胜利精简方案')
        .example('控分 500 失败 完整 :计算当前5v5的失败完整方案')
        .example('控分 500 完整 :计算当前对邦的完整排名方案')
        .example('控分 500 活动300 失败 完整 :指定5v5活动并计算失败完整方案')
        .action(async ({ session }, text) => {
        const parsed = (0, controlScore_1.parseControlScoreInput)(text);
        if (parsed.ok === false) {
            return parsed.error;
        }
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (parsed.value.serverName) {
            const targetServer = config_1.Server[parsed.value.serverName];
            if (targetServer === undefined) {
                return '错误: 未能识别服务器名。';
            }
            mainServer = targetServer;
        }
        const list = await (0, controlScore_1.commandControlScore)(config, mainServer, parsed.value);
        return replyWithActions(session, config, list, controlScorePanel(parsed.value, mainServer, list));
    });
    registerCommand("查卡池 <gachaId:integer>", "查卡池", cmdConfig)
        .usage('根据卡池ID查询卡池信息')
        .action(async ({ session }, gachaId) => {
        if (gachaId == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 查卡池`;
        }
        const tsuguUserData = await observeUserTsugu(session);
        const displayedServerList = tsuguUserData.displayedServerList;
        const list = await (0, searchGacha_1.commandGacha)(config, displayedServerList, gachaId);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("ycx <tier:string> [eventId:string] [serverName]", "查询指定档位的预测线", cmdConfig)
        .option('compare', '-c <compare:text> 与其他活动的同一档线进行对比 如ycx1000 -c 305t1000 307t2000 302')
        .option('memorial', '-m, --memorial 生成活动前十纪念图，使用无损 PNG')
        .option('latestPlayerData', '-u, --latest-player-data 查询最新玩家资料，仅限本期活动前十')
        .usage(`查询指定档位的预测线。档位支持数字及 s(十)/b(百)/k(千)/w(万) 简写（如 1s、1b、1k、1.5k、1w）。省略服务器时使用默认服务器，省略活动 ID 时查询当前活动。\n可用档线\n${(0, utils_1.tierListOfServerToString)()}`)
        .example('ycx 1000 查看默认服务器本期活动的 T1000 档线')
        .example('ycx 1b jp 查看日服本期活动的 T100 档线')
        .example('ycx 1000 177 jp 查看日服 177 号活动的 T1000 档线')
        .example('ycx 10 331 cn --memorial 生成国服 331 号活动前十纪念图')
        .example('ycx 10 --memorial --latest-player-data 使用最新玩家资料生成本期前十纪念图')
        .action(async ({ session, options }, tierText, eventId, serverName) => {
        if (tierText == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help ycx`;
        }
        const tier = parseTierInput(tierText, { allowNonPositive: true });
        if (tier === undefined) {
            return '错误: 请填写有效的档位，例如 1000、1b、1k、1.5k、1w、2s';
        }
        const { memorial, latestPlayerData } = options;
        const compare = normalizeCompareTiers(options.compare);
        if (eventId !== undefined && !/^\d+$/.test(eventId)) {
            if (serverName !== undefined) return '错误: 活动 ID 必须为正整数';
            serverName = eventId;
            eventId = undefined;
        }
        if (eventId !== undefined) {
            eventId = Number(eventId);
            if (!Number.isSafeInteger(eventId) || eventId < 1) return '错误: 活动 ID 必须为正整数';
        }
        if (tier !== 10 && eventId !== 10 && (memorial || latestPlayerData)) {
            return '纪念模式和最新玩家资料仅适用于 ycx 10。';
        }
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器。如果你是希望多个相同或不同的档线进行对比，请手动在-c后手动加入英文的单引号或双引号，具体的档线在引号内填写。单个档线不需要。\n填写规则：如302后面不加Tier则表示与 ycx档线 中的档线相同。如ycx500 -c \'305t1000 302\' 此时302就是t500';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, cutoffDetail_1.commandCutoffDetail)(config, mainServer, tier, eventId, compare, { memorial, latestPlayerData }, session);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand('盯线 <tier:string> <threshold:string> [serverName:string]', '当前活动档线超过警告值时提醒一次', { ...cmdConfig, checkArgCount: true })
        .alias(...cutoffWatchAliases)
        .usage('填写档位、警告值和可选的服务器名。默认使用主服务器。警告值可写为 380w、3800k 或 3800000。重复设置同一档位可修改警告值，活动结束自动停止。好友私聊单独提醒，群内合并提及。切换群聊与私聊时，请先在原会话取消盯线。')
        .example('盯线 1000 380w')
        .example('盯线 T1000 3800000 日服')
        .action(({ session }, tier, threshold, serverName) => watches.start(session, tier, threshold, serverName));
    registerCommand('取消盯线 <tier:string> [serverName:string]', '取消你在当前会话中的指定档位提醒', { ...cmdConfig, checkArgCount: true })
        .example('取消盯线 1000')
        .example('取消盯线 T1000 日服')
        .action(({ session }, tier, serverName) => watches.cancel(session, tier, serverName));
    registerCommand("预热档线 <tier:string> [eventId:string] [serverName:text]", "添加档线缓存订阅", cmdConfig)
        .alias(...cutoffCacheAliases)
        .usage('添加指定活动与档线的档线缓存订阅。档线支持纯数字、T加数字及 s/b/k/w 简写（如 1000、T1000、1b、1k）。省略活动ID时默认当前活动，省略服务器时使用用户的主服务器')
        .example('预热档线 T1000 :添加主服务器当前活动的1000档线缓存')
        .example('预热档线 1k 320 国服 :添加国服320号活动的1000档线缓存')
        .action(async ({ session }, tierText, eventId, serverName) => {
        if (tierText == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 预热档线`;
        }
        const tier = parseTierInput(tierText);
        if (tier === undefined) {
            return '错误: 档线格式无效，请使用纯数字、T加数字或 s/b/k/w 简写，例如 1000、T1000、1b、1k';
        }
        if (eventId != undefined && isNaN(Number(eventId))) {
            if (serverName != undefined) {
                return '错误: 活动ID必须为数字';
            }
            serverName = eventId;
            eventId = undefined;
        }
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, cutoffCache_1.commandAddCutoffCache)(config, mainServer, tier, eventId == undefined ? undefined : Number(eventId));
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("删除档线 <id:string>", "删除档线缓存订阅", cmdConfig)
        .alias(...cutoffCacheDeleteAliases)
        .usage('根据档线缓存状态中显示的预热ID删除订阅')
        .example('删除档线 S3E320T100D300 :删除预热ID为S3E320T100D300的档线缓存订阅')
        .action(async ({ session }, id) => {
        if (id == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 删除档线`;
        }
        const list = await (0, cutoffCache_1.commandDelCutoffCache)(config, id);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("档线缓存状态", "查询档线缓存订阅列表", cmdConfig)
        .alias(...cutoffCacheStatusAliases)
        .action(async () => {
        const list = await (0, cutoffCache_1.commandCutoffCacheStatus)(config);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("刷新档线缓存 [eventId:posint]", "强制刷新后端国服档线缓存", cmdConfig)
        .alias(...cutoffCacheRefreshAliases)
        .usage('强制刷新后端的国服档线、前十、歌榜与月榜缓存，用于补齐因增量同步遗漏的历史数据。不填参数刷新当期及近期国服缓存，传入活动ID时仅强刷该国服活动缓存。')
        .example('刷新档线缓存 : 强制刷新当期及近期国服缓存')
        .example('刷新缓存 332 : 强制刷新国服332号活动缓存')
        .action(async (_argv, eventId) => {
        const list = await (0, cutoffCache_1.commandRefreshCutoffCache)(config, eventId == undefined ? undefined : Number(eventId));
        return (0, utils_1.paresMessageList)(list);
    });
    
    registerCommand("ycxall [eventId:integer] [serverName]", "查询所有档位的预测线", cmdConfig)
        .usage(`查询所有档位的预测线, 如果没有服务器名的话, 服务器为用户的默认服务器。如果没有活动ID的话, 活动为当前活动\n可用档线:\n${(0, utils_1.tierListOfServerToString)()}`)
        .example('ycxall :返回默认服务器当前活动所有档位的档线与预测线').example('ycxall 177 jp:返回日服177号活动所有档位的档线与预测线')
        .alias('myycx')
        .action(async ({ session }, eventId, serverName) => {
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, cutoffAll_1.commandCutoffAll)(config, mainServer, eventId);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("lsycx <tier:string> [eventId:string] [serverName]", "查询指定档位的预测线", cmdConfig)
        .usage(`查询指定档位的预测线, 与最近的4期活动类型相同的活动的档线数据。档位支持数字及 s/b/k/w 简写（如 1s、1b、1k、1w）。如果没有服务器名的话, 服务器为用户的默认服务器。如果没有活动ID的话, 活动为当前活动\n可用档线:\n${(0, utils_1.tierListOfServerToString)()}`)
        .example('lsycx 1000 :返回默认服务器当前活动的档线与预测线, 与最近的4期活动类型相同的活动的档线数据').example('lsycx 1k 177 jp:返回日服177号活动1000档位档线与最近的4期活动类型相同的活动的档线数据')
        .action(async ({ session }, tierText, eventId, serverName) => {
        if (tierText == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help lsycx`;
        }
        const tier = parseTierInput(tierText, { allowNonPositive: true });
        if (tier === undefined) {
            return '错误: 请填写有效的档位，例如 1000、1b、1k、1.5k、1w、2s';
        }
        if (eventId !== undefined && !/^\d+$/.test(eventId)) {
            if (serverName !== undefined) return '错误: 活动 ID 必须为正整数';
            serverName = eventId;
            eventId = undefined;
        }
        if (eventId !== undefined) {
            eventId = Number(eventId);
            if (!Number.isSafeInteger(eventId) || eventId < 1) return '错误: 活动 ID 必须为正整数';
        }
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, cutoffListOfRecentEvent_1.commandCutoffListOfRecentEvent)(config, mainServer, tier, eventId, session);
        return (0, utils_1.paresMessageList)(list);
    });
    const runCutoffBorderQuery = async (fixedType, session, options, args, allowTypeOverride = false) => {
        let resolvedType = fixedType;
        let tier;
        if (options.tier !== undefined) {
            tier = parseTierInput(options.tier);
            if (tier === undefined) {
                return '错误: 档位必须为正整数（支持 s/b/k/w 简写）';
            }
        }
        let eventId = options.event;
        let songId = options.song;
        let songIndex = undefined;
        let serverName = undefined;
        let includeTop10 = Boolean(options.top10);
        const numericTokens = [];
        for (const raw of args) {
            const tok = String(raw || '').trim();
            if (!tok) continue;
            const low = tok.toLowerCase();
            if (low === 'top10') { includeTop10 = true; continue; }
            if (allowTypeOverride) {
                if (low === '月榜' || low === 'monthly') { resolvedType = 'monthly'; continue; }
                if (low === '歌榜' || low === '曲榜' || low === 'song') { resolvedType = 'song'; continue; }
                if (low === '活动' || low === '活动榜' || low === 'event') { resolvedType = 'event'; continue; }
                if (low === 'all' || low === '总览') { resolvedType = 'all'; continue; }
            }
            if (tier === undefined) {
                const parsedTier = parseTierInput(tok, { requireTPrefix: true })
                    ?? parseTierInput(tok, { allowTPrefix: false, requireUnit: true });
                if (parsedTier !== undefined) {
                    tier = parsedTier;
                    continue;
                }
            }
            if (/^\d+$/.test(low)) {
                numericTokens.push(Number(low));
                continue;
            }
            if (!serverName) serverName = tok;
        }
        for (const n of numericTokens) {
            if (resolvedType === 'song') {
                if (n === 0 && songId === undefined) { songId = 0; continue; }
                if (n >= 1 && n <= 3 && songIndex === undefined) { songIndex = n; continue; }
                if (n > 3 && eventId === undefined) { eventId = n; continue; }
            } else {
                if (n >= 1 && eventId === undefined) { eventId = n; continue; }
            }
        }
        if (songId !== undefined && (!Number.isSafeInteger(songId) || songId < 0)) {
            return '错误: 歌曲 ID 必须为非负整数';
        }
        if (eventId !== undefined && (!Number.isSafeInteger(eventId) || eventId < 1)) {
            return '错误: 活动/月榜 ID 必须为正整数';
        }
        if (tier !== undefined && (!Number.isSafeInteger(tier) || tier < 1)) {
            return '错误: 档位必须为正整数';
        }
        let mainServer = 3;
        if (serverName) {
            const matched = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (matched == -1) return '错误: 服务器名未能匹配任何服务器';
            mainServer = matched;
        }
        const list = await (0, cutoffBorder_1.commandCutoffBorder)(
            config,
            mainServer,
            resolvedType,
            eventId,
            songId,
            tier,
            includeTop10,
            songIndex,
        );
        return (0, utils_1.paresMessageList)(list);
    };
    registerCommand('查档线 [...args:string]', '查询最新国服活动档线/档位玩家与分数', cmdConfig)
        .alias(...cutoffBorderAliases)
        .option('event', '-e <eventId:integer> 指定活动 ID')
        .option('tier', '-t <tier:string> 指定档位（支持 s/b/k/w 简写）')
        .option('top10', '--top10 同时显示 Top10 玩家')
        .usage('国服专属自建数据源查档位/档线玩家与分数。参数顺序随意，均可省略：[活动|歌榜|月榜|all] [活动/期数ID] [t档位|1b/1k/1w/2s] [top10]。')
        .example('查档位')
        .example('查档位 月榜')
        .example('查档位 歌榜 2')
        .example('查档位 all')
        .example('查档线 --top10')
        .action(({ session, options }, ...args) => runCutoffBorderQuery('event', session, options, args, true));
    registerCommand('查歌榜档线 [...args:string]', '查询最新国服歌榜档线/档位玩家与分数（每次显示一首歌）', cmdConfig)
        .alias(...songBorderAliases)
        .option('song', '-s <songId:integer> 直接指定歌曲 ID')
        .option('event', '-e <eventId:integer> 指定活动 ID')
        .option('tier', '-t <tier:string> 指定档位（支持 s/b/k/w 简写）')
        .option('top10', '--top10 同时显示 Top10 玩家')
        .usage('国服专属自建数据源查询最新歌榜档位（含单曲、3曲挑战与组曲）。参数顺序随意，均可省略：1~3 为第几首歌（不存在时自动显示第 1 首），大于 3 为活动 ID。')
        .example('查歌榜档位')
        .example('查歌榜档线 2')
        .example('查歌榜档位 2 332')
        .example('查歌榜广告位 332')
        .action(({ session, options }, ...args) => runCutoffBorderQuery('song', session, options, args));
    registerCommand('查月榜档线 [...args:string]', '查询最新国服月榜档线/档位玩家与分数', cmdConfig)
        .alias(...monthlyBorderAliases)
        .option('event', '-e <eventId:integer> 指定月榜期数 ID')
        .option('tier', '-t <tier:string> 指定档位（支持 s/b/k/w 简写）')
        .option('top10', '--top10 同时显示 Top10 玩家')
        .usage('国服专属自建数据源查询最新月榜档位玩家与分数。参数顺序随意，均可省略：[月榜期数ID] [t档位|1b/1k/2s] [top10]。')
        .example('查月榜档位')
        .example('查月榜档线 23')
        .example('查月榜广告位')
        .action(({ session, options }, ...args) => runCutoffBorderQuery('monthly', session, options, args));
    registerCommand('歌榜 <tier:string> [...args:string]', '查询歌榜档位分数', cmdConfig)
        .alias('查歌榜', 'gb', 'cgb', 'ycxmusic', 'ycxsong')
        .alias('gball', { args: ['all'] })
        .alias('ycxmusicall', { args: ['all'] })
        .alias('ycxsongall', { args: ['all'] })
        .option('song', '-s <songId:integer> 指定歌曲 ID')
        .option('event', '-e <eventId:integer> 指定活动 ID')
        .usage('用 all 查询所有常用档位的实测档线与 T1 占比，也可以直接输入 gball 或 ycxmusicall。档位支持数字及 s/b/k/w 简写（如 1s、1b、1k、1w），档位后可依次填歌曲 ID、活动 ID 和服务器名。默认使用主服务器最近一期符合条件的歌榜活动。可用 -e 只指定活动，或用旧写法 [活动 ID] [服务器] -s <歌曲 ID>。\n可用档线：1、10、20、30、40、50、100、200、300、400、500、1000、2000、5000、10000、20000')
        .example('gb all')
        .example('gball -e 317')
        .example('gb 100 -e 317')
        .example('gb 1b -e 317')
        .example('ycxsong 1000 767 320 cn')
        .example('gball 789 329 cn')
        .example('ycxmusic all cn -e 329')
        .example('ycxmusic 10 789')
        .example('歌榜 1000 jp -e 300')
        .example('ycxmusic t10 767 320 cn')
        .example('gb t10 320 cn -s 767')
        .action(async ({ session, options }, tierText, ...args) => {
        if (!tierText && qqButtonsEnabled(session, config)) {
            if ([options.event, options.song].some(id => id !== undefined && (!Number.isSafeInteger(id) || id < 1))) {
                return '歌曲和活动 ID 必须为正整数。';
            }
            const suffix = (options.event ? ' -e ' + options.event : '') + (options.song ? ' -s ' + options.song : '');
            return replyWithActions(session, config, [], {
                title: '歌榜查询', description: '请选择档位。按活动查歌榜可以发送「gball -e 317」。',
                rows: [[{ label: '全部档位', command: 'gball' + suffix }, { label: '歌榜前十', command: 'gb 10' + suffix }]],
            });
        }
        const tier = tierText?.toLowerCase() === 'all' ? 'all' : parseTierInput(tierText, { allowNonPositive: true });
        if (tier === undefined) {
            return '错误: 请填写数字档位（支持 s/b/k/w 简写）或 all，例如「ycxsong 1000」「gb 1b」。';
        }

        const serverName = args.length && !/^\d+$/.test(args.at(-1)) ? args.pop() : undefined;
        if (args.length > 2 || args.some(arg => !/^\d+$/.test(arg) || !Number.isSafeInteger(Number(arg)) || Number(arg) < 1)) {
            return '错误: 请填写 <档位> [歌曲ID] [活动ID] [服务器]';
        }
        const [firstId, secondId] = args.map(Number);
        const positionalSongId = secondId !== undefined || options.song === undefined ? firstId : undefined;
        const positionalEventId = secondId ?? (options.song !== undefined ? firstId : undefined);
        if (positionalSongId !== undefined && options.song !== undefined && positionalSongId !== options.song) {
            return '错误: 位置参数与 -s 指定的歌曲 ID 不一致';
        }
        const songId = positionalSongId ?? options.song;
        if (songId !== undefined && (!Number.isSafeInteger(songId) || songId < 1)) {
            return '错误: 歌曲 ID 必须为正整数';
        }
        if (positionalEventId !== undefined && options.event !== undefined && positionalEventId !== options.event) {
            return '错误: 位置参数与 -e 指定的活动 ID 不一致';
        }
        const eventId = positionalEventId ?? options.event;
        if (eventId !== undefined && (!Number.isSafeInteger(eventId) || eventId < 1)) {
            return '错误: 活动 ID 必须为正整数';
        }

        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const context = { explicitServer: !!serverName, explicitSong: options.song !== undefined };
        if (tier === 10 && songId !== undefined) {
            const list = await (0, songTop10_1.commandSongTop10)(config, mainServer, eventId, songId, session, context);
            return (0, utils_1.paresMessageList)(list);
        }
        const list = await (0, cutoffSong_1.commandCutoffSong)(config, mainServer, tier, eventId, songId, session, context);
        return (0, utils_1.paresMessageList)(list);
    });
    registerCommand("歌榜T10 [eventId] [serverName]", "查询歌榜T10", cmdConfig)
        .alias('查歌榜T10').alias('歌榜10').alias('查歌榜10').alias('歌榜前十').alias('gb10').alias('cgb10')
        .option('song', '-s <songId:integer> 指定歌曲ID')
        .usage('查询活动歌曲的T10；多歌曲活动需要使用 -s 指定歌曲ID。')
        .example('歌榜T10 320 cn :返回国服320号活动歌曲767的T10')
        .example('歌榜T10 320 cn -s 767 :只返回歌曲767的T10')
        .action(async ({ session, options }, eventId, serverName) => {
            if (eventId != undefined && isNaN(Number(eventId))) {
                serverName = eventId;
                eventId = undefined;
            }
            const tsuguUserData = await observeUserTsugu(session);
            let mainServer = tsuguUserData.mainServer;
            if (serverName) {
                const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
                if (serverFromServerNameFuzzySearch == -1) {
                    return '错误: 服务器名未能匹配任何服务器';
                }
                mainServer = serverFromServerNameFuzzySearch;
            }
            const list = await (0, songTop10_1.commandSongTop10)(config, mainServer, eventId == undefined ? undefined : Number(eventId), options.song, session, { explicitServer: !!serverName, explicitSong: options.song !== undefined });
            return (0, utils_1.paresMessageList)(list);
        });
    registerCommand('抽卡模拟 [times:integer] [gachaId:integer]', cmdConfig)
        .usage('模拟抽卡, 如果没有卡池ID的话, 卡池为当前活动的卡池')
        .example('抽卡模拟:模拟抽卡10次').example('抽卡模拟 300 922 :模拟抽卡300次, 卡池为922号卡池')
        .channelFields(['tsugu_gacha'])
        .action(async ({ session }, times, gachaId) => {
        if (times == undefined) {
            return `错误: 指令不完整\n使用以下指令以查看帮助:\n  help 抽卡模拟`;
        }
        const status = session.channel?.tsugu_gacha ?? true;
        if (status) {
            const tsuguUserData = await observeUserTsugu(session);
            const mainServer = tsuguUserData.mainServer;
            const list = await (0, gachaSimulate_1.commandGachaSimulate)(config, mainServer, times, gachaId);
            return ((0, utils_1.paresMessageList)(list));
        }
        else {
            return '抽卡功能已关闭';
        }
    });
    async function resolveTopRateActivity(session, args) {
        const eventArgs = [];
        let range;
        for (const arg of joinActivityTimeRangeArgs(args)) {
            const period = splitActivityTimeRange(arg);
            if (period) {
                if (range) return { error: '错误: 只能指定一个时间范围' };
                range = period;
            } else {
                eventArgs.push(arg);
            }
        }
        if (eventArgs.length > 2) return { error: '错误: 可指定一个活动 ID 和一个服务器，时间范围示例为 15:00-17:00' };
        let [eventIdOrServer, serverName] = eventArgs;
        let eventId;
        if (eventIdOrServer !== undefined) {
            if (/^\d+$/.test(eventIdOrServer)) {
                eventId = Number(eventIdOrServer);
                if (!Number.isSafeInteger(eventId) || eventId < 1) return { error: '错误: 活动 ID 必须为正整数' };
            } else if (serverName === undefined) {
                serverName = eventIdOrServer;
            } else {
                return { error: '错误: 活动 ID 必须为正整数' };
            }
        }
        let { mainServer } = await observeUserTsugu(session);
        if (serverName !== undefined) {
            mainServer = await fuzzySearch_1.serverNameFuzzySearchResult(config, serverName);
            if (mainServer === -1) return { error: '错误: 服务器名未能匹配任何服务器' };
        }
        return { eventId, mainServer, range };
    }

    registerCommand('查散点图 <playerId:string> [...参数:string]', '查询前十玩家的活动分数变动散点图', { ...cmdConfig, strictOptions: true })
        .alias(...scatterAliases)
        .option('count', '-c <count:posint> 只显示最近指定次数的分数变动')
        .option('day', '-d <day:posint> 只显示活动第几天的记录')
        .option('from', activityFromOption)
        .option('to', activityToOption)
        .usage('输入玩家 ID 或 t1 到 t10 的档位，可选活动 ID、服务器和开始-结束时间。默认统计整个活动时段。')
        .example('散点图 t10')
        .example('查散点图 t10 15:00-17:00')
        .example('查分数图 t3 300 日服 -d 2')
        .example('查散点图 t10 "11.20 15:00-17:00"')
        .action(async ({ session, options }, playerId, ...args) => {
        const rank = /^t(10|[1-9])$/i.exec(playerId ?? '');
        if (!rank && !/^\d+$/.test(playerId ?? '')) {
            return '错误: 请输入玩家 ID 或 t1 到 t10 的档位';
        }
        const { error, eventId, mainServer, range } = await resolveTopRateActivity(session, args);
        if (error) return error;
        const window = resolveActivityTimeWindow(options, range, mainServer);
        if (!window.ok) return window.error;
        const list = await topRateDetail_1.commandTopRateDetail(config, options.count,
            rank ? undefined : playerId, rank ? Number(rank[1]) : undefined, mainServer, 4, eventId, options.day, undefined, window.value);
        return utils_1.paresMessageList(list);
    });
    registerCommand('前十车速 [...参数:string]', '查询活动前十车速', { ...cmdConfig, strictOptions: true })
        .option('from', activityFromOption)
        .option('to', activityToOption)
        .usage('默认查询当前活动的即时车速。可选活动 ID、服务器和开始-结束时间，按服务器时间计算。')
        .example('前十车速')
        .example('前十车速 329 国服 11.20T15:00-17:00')
        .action(async ({ session, options }, ...args) => {
        const { error, eventId, mainServer, range } = await resolveTopRateActivity(session, args);
        if (error) return error;
        const window = resolveActivityTimeWindow(options, range, mainServer);
        if (!window.ok) return window.error;
        const list = await topRateDetail_1.commandTopRateDetail(config, undefined, undefined, undefined, mainServer, 1,
            eventId, undefined, undefined, window.value);
        return utils_1.paresMessageList(list);
    });
    registerCommand('分速表 [...参数:string]', '查询活动前十分速表', { ...cmdConfig, strictOptions: true })
        .alias('分速图')
        .option('from', activityFromOption)
        .option('to', activityToOption)
        .usage('默认查询当前活动最近一小时的每分钟分速。可选活动 ID、服务器和开始-结束时间，时段最长 1 小时。')
        .example('分速表')
        .example('分速表 329 国服 15:00-16:00')
        .action(async ({ session, options }, ...args) => {
        const { error, eventId, mainServer, range } = await resolveTopRateActivity(session, args);
        if (error) return error;
        const window = resolveActivityTimeWindow(options, range, mainServer);
        if (!window.ok) return window.error;
        const list = await topRateDetail_1.commandTopRateDetail(config, undefined, undefined, undefined, mainServer, 5,
            eventId, undefined, undefined, window.value);
        return utils_1.paresMessageList(list);
    });
    registerCommand('查岗 [playerId:string] [...参数:string]', '查询前十车速', { ...cmdConfig, strictOptions: true })
        .option('count', '-c <count:number> 指定显示最近的几次分数变化，默认20次')
        .option('day', '-d <day:number> 指定活动开始的第几天的分数变动详情')
        .option('from', activityFromOption)
        .option('to', activityToOption)
        .example('查岗 0 15:00-17:00')
        .action(async ({ session, options }, ...positionals) => {
        let [playerId, ...args] = joinActivityTimeRangeArgs(positionals);
        var mode = 0;
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        var tier;
        let cgLimit;
        let cgEventId;
        let serverName;
        let range = playerId === undefined ? undefined : splitActivityTimeRange(playerId);
        if (range) playerId = undefined;
        const isSpeedTable = playerId === undefined || ['0', '1'].includes(playerId);
        for (const arg of args) {
            const text = String(arg);
            const normalizedLimit = text.trim()
                .replace(/＞/g, '>')
                .replace(/＜/g, '<')
                .replace(/＝/g, '=')
                .replace(/\s/g, '');
            const isScoreLimit = /^(?:(?:>=?|<=?)\d+|\d+-\d+)$/.test(normalizedLimit);
            const period = isSpeedTable || !isScoreLimit ? splitActivityTimeRange(text) : undefined;
            if (period) {
                if (range) return '错误: 只能指定一个时间范围';
                range = period;
            }
            else if (isScoreLimit) {
                cgLimit = text;
            }
            else if (/^\d+$/.test(text)) {
                cgEventId = Number(text);
            }
            else {
                serverName = text;
            }
        }
        if (playerId == undefined) {
            mode = 1;
        } else if (isNaN(parseInt(playerId))) {
            if (playerId[0] == 't' && !isNaN(parseInt(playerId.slice(1)))) {
                tier = parseInt(playerId.slice(1));
                playerId = undefined;
            }
            else {
                return `请确认输入玩家id或者排名格式正确`;
            }
            if (tier > 10 || tier < 1) {
                return `请确认输入的排名在1到10之间`;
            }
        }
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const window = resolveActivityTimeWindow(options, range, mainServer);
        if (!window.ok) return window.error;
        if ((window.value.from !== undefined || window.value.to !== undefined) && mode !== 1 && !['0', '1'].includes(playerId)) {
            return '错误: 此时段选项用于前十车速总表，请使用前十车速命令';
        }
        const list = await (0, topRateDetail_1.commandTopRateDetail)(config, options.count, playerId, tier, mainServer, mode, cgEventId, options.day, cgLimit, window.value);
        return ((0, utils_1.paresMessageList)(list));
    });
    registerCommand('查变动 <playerId:string> [serverName:string]', '查询任意Top10玩家的分数变动统计情况', cmdConfig)
        .option('count', '-c <count:number> 无作用')
        .option('cgEventId', '-e <count:number> 指定活动编号')
        .action(async ({ session, options }, playerId, serverName) => {
        var mode = 2;
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (playerId == undefined) {
            return `请确认输入玩家ID或者排名格式正确`;
        }
        var tier;
        if (isNaN(parseInt(playerId))) {
            if (playerId[0] == 't' && !isNaN(parseInt(playerId.slice(1)))) {
                tier = parseInt(playerId.slice(1));
                playerId = undefined;
            }
            else {
                return `请确认输入玩家id或者排名格式正确`;
            }
            if (tier > 10 || tier < 1) {
                return `请确认输入的排名在1到10之间`;
            }
        }
        if (serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, topRateDetail_1.commandTopRateDetail)(config, options.count, playerId, tier, mainServer, mode,options.cgEventId);
        return ((0, utils_1.paresMessageList)(list));
    });
    registerCommand('查停摆 <playerId:string> [...参数:string]', '查询任意Top10玩家的睡眠/停摆情况', { ...cmdConfig, strictOptions: true })
        .alias('查睡眠')
        .option('count', '-c <count:number> 无作用')
        .option('time', '-t <time:string> 指定睡眠/停摆判定时长，默认25分钟（如 30、30m、1.5h）')
        .option('cgEventId', '-e <eventId:number> 指定活动编号')
        .usage('输入玩家 ID 或 t1..t10，可选睡眠时间阈值（默认25分钟，支持 30、30m、1.5h 等或 -t）、活动 ID（-e 或搭配带单位时长/ -t 时直接传）和服务器。')
        .example('查睡眠 t1')
        .example('查睡眠 t1 30')
        .example('查睡眠 t1 1.5h cn')
        .example('查停摆 t2 -t 45 -e 329 cn')
        .action(async ({ session, options }, playerId, ...args) => {
        var mode = 3;
        const tsuguUserData = await observeUserTsugu(session);
        let mainServer = tsuguUserData.mainServer;
        if (playerId == undefined) {
            return `请确认输入玩家ID或者排名格式正确`;
        }
        const trimmedPlayer = String(playerId).trim();
        let resolvedPlayerId;
        let tier;
        const rankMatch = /^t(\d+)$/i.exec(trimmedPlayer);
        if (rankMatch) {
            tier = Number(rankMatch[1]);
            if (tier > 10 || tier < 1) {
                return `请确认输入的排名在1到10之间`;
            }
        } else if (/^\d+$/.test(trimmedPlayer)) {
            resolvedPlayerId = trimmedPlayer;
        } else {
            return `请确认输入玩家id或者排名格式正确`;
        }
        const parsedArgs = parseEventSleepArgs(options, args);
        if (!parsedArgs.ok) {
            return parsedArgs.error;
        }
        if (parsedArgs.serverName) {
            const serverFromServerNameFuzzySearch = await (0, fuzzySearch_1.serverNameFuzzySearchResult)(config, parsedArgs.serverName);
            if (serverFromServerNameFuzzySearch == -1) {
                return '错误: 服务器名未能匹配任何服务器';
            }
            mainServer = serverFromServerNameFuzzySearch;
        }
        const list = await (0, topRateDetail_1.commandTopRateDetail)(
            config,
            options.count,
            resolvedPlayerId,
            tier,
            mainServer,
            mode,
            parsedArgs.eventId,
            undefined,
            undefined,
            {},
            parsedArgs.sleepMinutes !== undefined ? { sleepMinutes: parsedArgs.sleepMinutes } : {},
        );
        return ((0, utils_1.paresMessageList)(list));
    });
    registerMonthlyRankingCommands(ctx, config, observeUserTsugu, cmdConfig, registerCommand);
    registerEventSettlementCommands(ctx, config, observeUserTsugu, cmdConfig, registerCommand);
    if (config.teamBuilderEnabled !== false) registerTeamBuilderCommands(config, cmdConfig, registerCommand);
    /*
  ctx.on('command/before-execute', (argv) => {
    const { command, session } = argv;
    const now_channel = session.channelId;
    // 其他逻辑代码继续执行
    async function getChannelData() {
      const channel_get = await ctx.database.get('channel', { id: now_channel });
      if (channel_get[0]?.tsugu_run === false) {
        const keywords = ['查询玩家', '查卡面', '查玩家', '查卡', '查角色', '查活动广告位', '查活动档线', '查歌榜广告位', '查歌榜档线', '查曲榜广告位', '查曲榜档线', '查月榜广告位', '查月榜档线', '查广告位', '查活动', '查档线', '档线玩家', '最新档线', '查歌榜T10', '歌榜T10', '查歌榜10', '歌榜10', '月榜T10', '月榜前十', '月榜查散点图', '月榜散点图', '月榜分数图', '月榜前十车速', '月榜车速', '月榜分速表', '月榜分速图', '月榜查变动', '月榜查稼动', '月榜查睡眠', '月榜查停摆', '月榜查岗', 'mycx10', '查月榜', 'm查散点图', 'm散点图', 'm查分数图', 'm分数图', 'm查岗', 'm前十车速', 'm分速表', 'm分速图', 'm查变动', 'm查稼动', 'm查稼働', 'm查睡眠', 'm查停摆', 'mycxall', 'mycx', 'mlsycx', '查分数表', '查询分数榜', '查分数榜', '查曲', '查谱面', '查卡池', '查询分数表', 'ycx', 'ycxall', 'lsycx', '抽卡模拟', '绑定玩家', '解除绑定', '主服务器', '设置默认服务器', '玩家状态', '开启车牌转发', '关闭车牌转发'];
        const messageContent = session.event.message.content;
        keywords.push('物量查曲');
        // 检查消息是否以数组中的任意一个词开始
        const startsWithKeyword = keywords.some(keyword => messageContent.startsWith(keyword));
        if (startsWithKeyword) {
          console.log('尝试关闭');
          return '';
        }
      }
    }
    return getChannelData(); // 将结果返回给原始的命令执行过程
  });
  */
    // 为bot添加回复/at功能
    ctx.before('send', (session, options) => {
        const source = options?.session;
        if (!source || !session.elements?.length) return;
        if (session.elements.some((el) => el?.type === 'audio' || el?.type === 'file')) return;
        const command = teamSendContext(source);
        if (command) return addressTeamReply(source, session, config, command);
        const event = source.event;
        if (!event) return;
        if (config.at && event.user?.id && !isDirectSession(options.session) && !isDirectSession(session)) {
            session.elements.unshift((0, koishi_1.h)('at', { id: event.user.id }));
        }
        if (config.reply && event.message?.id) {
            session.elements.unshift((0, koishi_1.h)('quote', { id: event.message.id }));
        }
    });
}
const CommandLogger = new koishi_1.Logger('tsugu-command');
export const cmdConfig = {
    checkUnknown: true,
    checkArgCount: false,
    handleError: (err, { command }) => {
        CommandLogger.error(err);
        return `执行指令 ${command.displayName} 失败`;
    },
};
