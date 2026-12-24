import * as fs from 'fs';
import pLimit from 'p-limit';
import { Canvas, loadImage } from 'skia-canvas';
import { Bestdoriurl, globalDefaultServer, globalServerPriority, serverNameFullList } from '@/config';
import { callAPIAndCacheResponse } from '@/api/getApi';
import { downloadFileCache } from '@/api/downloadFileCache';
import { fuzzySearch } from '@/fuzzySearch';
import { AVE_MUJICA_BAND_ID, AVE_MUJICA_ICON_PATH } from '@/types/Band';
import { getCurrentEvent, getEventIdBySchedule } from '@/types/Event';
import { isServer, Server, serverList } from '@/types/Server';
import { resolveServerToken } from '@/types/Stamp';
import { formatNumber } from '@/types/utils';
import mainAPI from '@/types/_Main';
import { drawCrispImage } from '@/image/resample';
import {
    buildExplorerAssetUrl,
    ensurePngBuffer,
    type ExclusionReason,
    fetchPngFromUrls,
    getExplorerDirFiles,
    inspectExplorerNode,
    isExcludedExplorerPath,
    isPngBuffer,
    type ResourceFetchDeps,
    type ResourceMainAPIOverride,
    sanitizeExplorerPath,
    searchExplorerLeaves,
} from '@/types/ResourceExplorer';

export type ResourceCategory =
    | 'jacket'
    | 'degree'
    | 'pin'
    | 'item'
    | 'areaitem'
    | 'comic'
    | 'card'
    | 'costume'
    | 'character'
    | 'band'
    | 'event'
    | 'gacha'
    | 'bg'
    | 'title'
    | 'skin'
    | 'banner'
    | 'loading'
    | 'birthday'
    | 'map'
    | 'ui'
    | 'explorer';

export type ResourceLayoutKind = 'square' | 'wide' | 'tall';

export interface ResourceCatalogEntry {
    id: string;
    category: ResourceCategory;
    categoryLabel: string;
    name: string;
    subLabel: string;
    fetchCommand: string;
    previewUrls: string[];
    layout: ResourceLayoutKind;
    serverTag?: string;
    renderPng?: () => Promise<Buffer | null>;
}

export type ParsedResourceQuery =
    | { kind: 'guide' }
    | { kind: 'excluded'; reason: ExclusionReason; text: string }
    | { kind: 'error'; text: string }
    | {
        kind: 'search';
        category?: ResourceCategory;
        subType?: string;
        query: string;
        tokens: string[];
        page: number;
        serverOverride?: Server;
        explorerPath?: string;
        rawFlag?: boolean;
    };

export type ResourceResolveResult =
    | { kind: 'guide'; text: string }
    | { kind: 'excluded'; reason: ExclusionReason; text: string }
    | { kind: 'error'; text: string }
    | { kind: 'directory'; text: string }
    | { kind: 'images'; buffers: Buffer[]; note?: string }
    | { kind: 'list'; entries: ResourceCatalogEntry[]; page: number; subtitle: string; tips?: string };

export const CATEGORY_LABELS: Record<ResourceCategory, string> = {
    jacket: '歌曲专辑封面',
    degree: '牌子 / 称号',
    pin: '装饰别针',
    item: '道具 / 物件',
    areaitem: '区域道具',
    comic: '漫画',
    card: '卡面 / 立绘',
    costume: '服装 / LiveSD',
    character: '角色资源',
    band: '乐队资源',
    event: '活动资源',
    gacha: '卡池资源',
    bg: '背景 / 场景',
    title: '标题图',
    skin: '游戏皮肤',
    banner: '横幅 / 登录',
    loading: '加载图',
    birthday: '生日资源',
    map: '大地图',
    ui: 'UI / 图标',
    explorer: '资源浏览器',
};

export const CATEGORY_ACCENTS: Record<ResourceCategory, string> = {
    jacket: '#ff5522',
    degree: '#f0a52b',
    pin: '#ff6699',
    item: '#44aadd',
    areaitem: '#55bb77',
    comic: '#aa66dd',
    card: '#ee3377',
    costume: '#33bbaa',
    character: '#ff77aa',
    band: '#6677cc',
    event: '#ff8844',
    gacha: '#cc55cc',
    bg: '#4488cc',
    title: '#3366aa',
    skin: '#00aabb',
    banner: '#e67e22',
    loading: '#7f8c8d',
    birthday: '#ff66bb',
    map: '#27ae60',
    ui: '#8c8589',
    explorer: '#5c6bc0',
};

export const CATEGORY_LAYOUTS: Record<ResourceCategory, ResourceLayoutKind> = {
    jacket: 'square',
    degree: 'wide',
    pin: 'square',
    item: 'square',
    areaitem: 'square',
    comic: 'tall',
    card: 'wide',
    costume: 'square',
    character: 'square',
    band: 'wide',
    event: 'wide',
    gacha: 'wide',
    bg: 'wide',
    title: 'wide',
    skin: 'square',
    banner: 'wide',
    loading: 'wide',
    birthday: 'wide',
    map: 'wide',
    ui: 'square',
    explorer: 'square',
};

export const RESOURCE_GUIDE_TEXT = [
    '【找资源】支持搜索并下载 Bestdori 站内所有可下载图片资源（统一返回 PNG，不含表情与音乐）：',
    '• 专辑封面：找资源 专辑 <曲ID/曲名>（如：找资源 专辑 1、找资源 专辑26）',
    '• 牌子/称号：找资源 牌子 <ID/关键词/活动 ID>（支持合成牌子与动态牌子首帧，如：找资源 牌子 8502、找资源 牌子 活动 330）',
    '• 装饰别针：找资源 别针 <ID/名称>（含别针/相框/Live2D背景，如：找资源 别针 10）',
    '• 道具/物件：找资源 道具 <ID/名称>（碎片/火罐/券/星石/金币/贴纸/活动徽章/限定道具，如：找资源 道具 星石）',
    '• 区域道具：找资源 区域道具 <ID/名称>（如：找资源 区域道具 1）',
    '• 漫画：找资源 漫画 <ID/名称>（一格/四格漫画，如：找资源 漫画 2）',
    '• 卡面/去背/卡头：找资源 卡面|去背|卡头 <ID/关键词> [花前/花后]',
    '• 服装/SD小人：找资源 服装|小人 <ID/名称>',
    '• 角色/乐队：找资源 角色 <ID/名> [头像|立绘|名牌] / 找资源 乐队 <ID/名> [logo|图标|背景]',
    '• 活动/卡池：找资源 活动 <ID/now/+1/-1/名> [banner|logo|bg|trim|slide] / 找资源 卡池 <ID/名>',
    '• 其它分类：背景、标题、皮肤、横幅、加载、生日、地图、图标（如：找资源 标题 2018、找资源 图标 国服）',
    '• 全站浏览器：找资源 目录 / 找资源 浏览 <路径> / 找资源 <资源路径或Bestdori链接>',
    '• 可附加服务器名或 -s cn/jp/tw/en/kr，列表结果可用 -p 2 或 第2页 翻页。',
    '注：表情请使用「查表情」，音乐/语音请使用「听歌」「下载歌曲」「查语音」。',
].join('\n');

export function formatExclusionMessage(reason: ExclusionReason): string {
    if (reason === 'stamp') {
        return '提示: 表情资源不包含在「找资源」中，请使用「查表情」查询（例如：查表情 香澄 或 查活动表情 310）';
    }
    if (reason === 'audio') {
        return '提示: 音乐/音频/语音资源不包含在「找资源」中，请使用「听歌」「下载歌曲」或「查语音」查询';
    }
    return '提示: 视频资源不包含在「找资源」中，「找资源」仅提供 PNG 图片资源';
}

const EXCLUDED_STAMP_ALIASES = new Set(['表情', '贴纸', '表情包', 'stamp', 'stamps', 'animestamp', 'changedstamp']);
const EXCLUDED_AUDIO_ALIASES = new Set(['音乐', '音频', '歌曲音频', '语音', '音效', 'bgm', 'mp3', 'sound', 'sounds', 'audio', 'voice']);
const EXCLUDED_VIDEO_ALIASES = new Set(['视频', 'mv', 'movie', 'movies', 'video']);

interface CategoryAliasDef {
    alias: string;
    category: ResourceCategory;
    subType?: string;
}

const RAW_CATEGORY_ALIASES: Array<{ aliases: string[]; category: ResourceCategory; subType?: string }> = [
    { aliases: ['歌曲专辑图片', '歌曲专辑图', '歌曲专辑', '专辑图片', '专辑封面', '专辑图', '专辑', '歌封面', '歌曲封面', '曲绘', '封面', 'musicjacket', 'jacket', 'jackets', 'album', 'albums', 'song'], category: 'jacket' },
    { aliases: ['牌子', '称号', '头衔', '名牌', '勋章', 'degree', 'degrees', 'anidegree'], category: 'degree' },
    { aliases: ['装饰别针', '别针', '胸针', '装饰', '贴片', 'decopins', 'deco', 'pins', 'pin'], category: 'pin' },
    { aliases: ['限定道具', 'limiteditem'], category: 'item', subType: 'limiteditem' },
    { aliases: ['活动徽章', '徽章', 'eventbadge', 'badges', 'badge'], category: 'item', subType: 'eventbadge' },
    { aliases: ['兑换图标', 'exchangeicon'], category: 'item', subType: 'exchangeicon' },
    { aliases: ['道具', '物品', '物件', '材料', '素材', '消耗品', '碎片', '火罐', '练习券', '招募券', '星石', 'items', 'item', 'material', 'materials', 'common'], category: 'item' },
    { aliases: ['区域道具', '地图道具', '摆件', '乐器', 'areaitems', 'areaitem'], category: 'areaitem' },
    { aliases: ['四格漫画', '四格'], category: 'comic', subType: 'fourframe' },
    { aliases: ['一格漫画', '一格'], category: 'comic', subType: 'singleframe' },
    { aliases: ['漫画', 'comics', 'comic'], category: 'comic' },
    { aliases: ['去背立绘', '去背', '抠图', '扣图', 'cardtrim', 'trim'], category: 'card', subType: 'trim' },
    { aliases: ['卡头', 'cardicon'], category: 'card', subType: 'icon' },
    { aliases: ['卡面', '卡牌', '立绘', 'cards', 'card'], category: 'card' },
    { aliases: ['sd小人', 'q版', '小人', 'livesd', 'sd'], category: 'costume', subType: 'sd' },
    { aliases: ['3d服装', '发型'], category: 'costume', subType: '3d' },
    { aliases: ['服装', '衣服', '衣装', 'costumes', 'costume'], category: 'costume' },
    { aliases: ['角色立绘', 'kv'], category: 'character', subType: 'kv' },
    { aliases: ['角色头像'], category: 'character', subType: 'icon' },
    { aliases: ['角色名牌'], category: 'character', subType: 'name' },
    { aliases: ['角色', '人物', 'character', 'characters', 'chara'], category: 'character' },
    { aliases: ['乐队logo', '队徽'], category: 'band', subType: 'logo' },
    { aliases: ['乐队图标'], category: 'band', subType: 'icon' },
    { aliases: ['乐队背景'], category: 'band', subType: 'bg' },
    { aliases: ['乐队', 'logo', 'bands', 'band'], category: 'band' },
    { aliases: ['活动横幅', '活动banner'], category: 'event', subType: 'banner' },
    { aliases: ['活动logo'], category: 'event', subType: 'logo' },
    { aliases: ['活动背景'], category: 'event', subType: 'bg' },
    { aliases: ['活动立绘'], category: 'event', subType: 'trim' },
    { aliases: ['活动规则'], category: 'event', subType: 'slide' },
    { aliases: ['活动素材', '活动资源', '活动', 'events', 'event'], category: 'event' },
    { aliases: ['卡池横幅'], category: 'gacha', subType: 'banner' },
    { aliases: ['卡池logo'], category: 'gacha', subType: 'logo' },
    { aliases: ['卡池背景'], category: 'gacha', subType: 'bg' },
    { aliases: ['卡池', '招募', 'pickupsituation', 'gacha'], category: 'gacha' },
    { aliases: ['剧情背景', '场景', '背景', 'afterlive', 'photostudio', 'result', 'bg'], category: 'bg' },
    { aliases: ['标题图', '启动图', '标题', 'titlescreen', 'title'], category: 'title' },
    { aliases: ['音符', '轨道', '判定', '皮肤', 'noteskin', 'ingameskin', 'bgskin', 'liveskin', 'fieldskin', 'judgeskin', 'stageskin', 'tapeffect', 'skin'], category: 'skin' },
    { aliases: ['登录活动', '签到', '登录', 'login'], category: 'banner', subType: 'login' },
    { aliases: ['横幅', '公告', 'homebanner', 'commenthomebanner', 'banner'], category: 'banner' },
    { aliases: ['加载图', '加载', 'loading'], category: 'loading' },
    { aliases: ['生日图', '生日', 'birthday'], category: 'birthday' },
    { aliases: ['大地图', '地图', 'map'], category: 'map' },
    { aliases: ['属性图标', '属性'], category: 'ui', subType: 'attribute' },
    { aliases: ['服务器图标', '服标'], category: 'ui', subType: 'server' },
    { aliases: ['卡框', '框', 'frame'], category: 'ui', subType: 'frame' },
    { aliases: ['图标', 'ui', '其他', '其它', '杂项', 'res', 'icon', 'misc'], category: 'ui' },
    { aliases: ['目录', '浏览', '路径', '全站', 'explorer', 'path', 'assets', 'asset', 'ls', 'dir'], category: 'explorer' },
];

const CATEGORY_ALIAS_LIST: CategoryAliasDef[] = RAW_CATEGORY_ALIASES
    .flatMap(({ aliases, category, subType }) => aliases.map(alias => ({ alias: alias.toLowerCase(), category, subType })))
    .sort((a, b) => b.alias.length - a.alias.length);

const CATEGORY_ALIAS_MAP = new Map<string, { category: ResourceCategory; subType?: string }>(
    CATEGORY_ALIAS_LIST.map(entry => [entry.alias, { category: entry.category, subType: entry.subType }]),
);

const HELP_KEYWORDS = new Set(['帮助', 'help', '分类', '?', '？', '说明']);

const CURATED_ITEMS: Array<{
    id: string;
    name: string;
    dir: string;
    file: string;
    keywords: string[];
}> = [
    { id: 'star', name: '星石', dir: 'thumb/common', file: 'star.png', keywords: ['star', '星石', '钻石', '水晶', '付费星石', '免费星石'] },
    { id: 'coin', name: '金币', dir: 'thumb/common', file: 'coin.png', keywords: ['coin', '金币', '钱'] },
    { id: 'michelle_seal', name: '米歇尔贴纸', dir: 'thumb/common', file: 'michelle_seal.png', keywords: ['michelle_seal', '米歇尔贴纸', '粉贴纸', '粉币'] },
    { id: 'star_seal', name: '星光贴纸', dir: 'thumb/common', file: 'star_seal.png', keywords: ['star_seal', '星光贴纸', '金贴纸', '星星贴纸'] },
    { id: 'gacha_seal', name: '卡池贴纸', dir: 'thumb/common', file: 'gacha_seal.png', keywords: ['gacha_seal', '卡池贴纸', '井贴纸', '交换贴纸'] },
    { id: 'liveboost', name: 'Live Boost (体力/火)', dir: 'thumb/common', file: 'liveboost.png', keywords: ['liveboost', '体力', '火', 'live boost'] },
    { id: 'live_point', name: '活动PT', dir: 'thumb/common', file: 'live_point.png', keywords: ['live_point', '活动pt', 'pt'] },
    { id: 'icon_event_cp', name: '挑战PT / CP', dir: 'thumb/common', file: 'icon_event_cp.png', keywords: ['icon_event_cp', '挑战pt', 'cp'] },
    { id: 'election_ticket', name: '投票券', dir: 'thumb/common', file: 'election_ticket.png', keywords: ['election_ticket', '投票券', '总选举'] },
    { id: 'serial_code', name: '兑换码道具', dir: 'thumb/common', file: 'serial_code.png', keywords: ['serial_code', '兑换码'] },
    { id: 'limitBreakItem_1', name: '突破道具 1 (魔方)', dir: 'thumb/common', file: 'limitBreakItem_1.png', keywords: ['limitbreakitem_1', '突破道具', '魔方', '突破', '方块'] },
    { id: 'limitBreakItem_2', name: '突破道具 2 (魔方)', dir: 'thumb/common', file: 'limitBreakItem_2.png', keywords: ['limitbreakitem_2', '突破道具', '魔方', '突破', '方块'] },
    { id: 'degree', name: '通用称号图标', dir: 'thumb/common', file: 'degree.png', keywords: ['degree', '称号图标'] },
    { id: 'costume3dmakingitem001', name: '3D服装制作材料', dir: 'thumb/material', file: 'costume3dmakingitem001.png', keywords: ['costume3dmakingitem001', '3d服装材料', '服装材料', '布料'] },
    { id: 'performance', name: '演出 (Performance)', dir: 'thumb/parameter', file: 'performance.png', keywords: ['performance', '演出', 'perf', 'p值'] },
    { id: 'technique', name: '技巧 (Technique)', dir: 'thumb/parameter', file: 'technique.png', keywords: ['technique', '技巧', 'tech', 't值'] },
    { id: 'visual', name: '形象 (Visual)', dir: 'thumb/parameter', file: 'visual.png', keywords: ['visual', '形象', 'vis', 'v值'] },
];

const CURATED_UI_RES: Array<{
    id: string;
    group: 'attribute' | 'server' | 'frame' | 'band';
    name: string;
    url: string;
    keywords: string[];
}> = [
    { id: 'attr_cool', group: 'attribute', name: 'Cool 属性图标', url: `${Bestdoriurl}/res/icon/cool.svg`, keywords: ['cool', '蓝', '属性'] },
    { id: 'attr_happy', group: 'attribute', name: 'Happy 属性图标', url: `${Bestdoriurl}/res/icon/happy.svg`, keywords: ['happy', '橙', '黄', '属性'] },
    { id: 'attr_pure', group: 'attribute', name: 'Pure 属性图标', url: `${Bestdoriurl}/res/icon/pure.svg`, keywords: ['pure', '绿', '属性'] },
    { id: 'attr_powerful', group: 'attribute', name: 'Powerful 属性图标', url: `${Bestdoriurl}/res/icon/powerful.svg`, keywords: ['powerful', '红', '属性'] },
    { id: 'server_jp', group: 'server', name: '日服 (JP) 图标', url: `${Bestdoriurl}/res/icon/jp.svg`, keywords: ['jp', '日服', '服务器'] },
    { id: 'server_en', group: 'server', name: '国际服 (EN) 图标', url: `${Bestdoriurl}/res/icon/en.svg`, keywords: ['en', '国际服', '美服', '服务器'] },
    { id: 'server_tw', group: 'server', name: '台服 (TW) 图标', url: `${Bestdoriurl}/res/icon/tw.svg`, keywords: ['tw', '台服', '繁中', '服务器'] },
    { id: 'server_cn', group: 'server', name: '国服 (CN) 图标', url: `${Bestdoriurl}/res/icon/cn.svg`, keywords: ['cn', '国服', '简中', '服务器'] },
    { id: 'server_kr', group: 'server', name: '韩服 (KR) 图标', url: `${Bestdoriurl}/res/icon/kr.svg`, keywords: ['kr', '韩服', '服务器'] },
    { id: 'card_1', group: 'frame', name: '卡框 1星', url: `${Bestdoriurl}/res/image/card-1.png`, keywords: ['card-1', '1星', '一星', '卡框', '框'] },
    { id: 'card_2', group: 'frame', name: '卡框 2星', url: `${Bestdoriurl}/res/image/card-2.png`, keywords: ['card-2', '2星', '二星', '卡框', '框'] },
    { id: 'card_3', group: 'frame', name: '卡框 3星', url: `${Bestdoriurl}/res/image/card-3.png`, keywords: ['card-3', '3星', '三星', '卡框', '框'] },
    { id: 'card_4', group: 'frame', name: '卡框 4星', url: `${Bestdoriurl}/res/image/card-4.png`, keywords: ['card-4', '4星', '四星', '卡框', '框'] },
    { id: 'card_5', group: 'frame', name: '卡框 5星', url: `${Bestdoriurl}/res/image/card-5.png`, keywords: ['card-5', '5星', '五星', '卡框', '框'] },
    { id: 'frame_1', group: 'frame', name: '缩略框 1星', url: `${Bestdoriurl}/res/image/frame-1.png`, keywords: ['frame-1', '1星', '卡框', '框', 'frame'] },
    { id: 'frame_2', group: 'frame', name: '缩略框 2星', url: `${Bestdoriurl}/res/image/frame-2.png`, keywords: ['frame-2', '2星', '卡框', '框', 'frame'] },
    { id: 'frame_3', group: 'frame', name: '缩略框 3星', url: `${Bestdoriurl}/res/image/frame-3.png`, keywords: ['frame-3', '3星', '卡框', '框', 'frame'] },
    { id: 'frame_4', group: 'frame', name: '缩略框 4星', url: `${Bestdoriurl}/res/image/frame-4.png`, keywords: ['frame-4', '4星', '卡框', '框', 'frame'] },
    { id: 'frame_5', group: 'frame', name: '缩略框 5星', url: `${Bestdoriurl}/res/image/frame-5.png`, keywords: ['frame-5', '5星', '卡框', '框', 'frame'] },
    { id: 'frame_ss', group: 'frame', name: '缩略框 SS/Birthday', url: `${Bestdoriurl}/res/image/frame-ss.png`, keywords: ['frame-ss', 'ss', 'birthday', '生日框', '卡框', '框', 'frame'] },
];

const BIRTHDAY_ROMAJI_MAP: Record<number, { romaji: string; aliases: string[] }> = {
    1: { romaji: 'kasumi', aliases: ['香澄', '户山香澄', 'kasumi'] },
    2: { romaji: 'tae', aliases: ['多惠', '花园多惠', 'tae'] },
    3: { romaji: 'rimi', aliases: ['里美', '牛込里美', 'rimi'] },
    4: { romaji: 'saaya', aliases: ['沙绫', '山吹沙绫', 'saaya', 'saya'] },
    5: { romaji: 'arisa', aliases: ['有咲', '市谷有咲', 'arisa'] },
    6: { romaji: 'ran', aliases: ['兰', '美竹兰', 'ran'] },
    7: { romaji: 'moca', aliases: ['摩卡', '青叶摩卡', 'moca'] },
    8: { romaji: 'himari', aliases: ['绯玛丽', '上原绯玛丽', 'himari'] },
    9: { romaji: 'tomoe', aliases: ['巴', '宇田川巴', 'tomoe'] },
    10: { romaji: 'tsugumi', aliases: ['鸫', '羽泽鸫', 'tsugumi', 'tsugu'] },
    11: { romaji: 'kokoro', aliases: ['心', '弦卷心', 'kokoro'] },
    12: { romaji: 'kaoru', aliases: ['薰', '濑田薰', 'kaoru'] },
    13: { romaji: 'hagumi', aliases: ['育美', '北泽育美', 'hagumi'] },
    14: { romaji: 'kanon', aliases: ['花音', '松原花音', 'kanon'] },
    15: { romaji: 'misaki', aliases: ['美咲', '奥泽美咲', '米歇尔', 'misaki', 'michelle'] },
    16: { romaji: 'aya', aliases: ['彩', '丸山彩', 'aya'] },
    17: { romaji: 'hina', aliases: ['日菜', '冰川日菜', 'hina'] },
    18: { romaji: 'chisato', aliases: ['千圣', '白鹭千圣', 'chisato'] },
    19: { romaji: 'maya', aliases: ['麻弥', '大和麻弥', 'maya'] },
    20: { romaji: 'eve', aliases: ['伊芙', '若宫伊芙', 'eve'] },
    21: { romaji: 'yukina', aliases: ['友希那', '凑友希那', 'yukina'] },
    22: { romaji: 'sayo', aliases: ['纱夜', '冰川纱夜', 'sayo'] },
    23: { romaji: 'lisa', aliases: ['莉莎', '今井莉莎', 'lisa'] },
    24: { romaji: 'ako', aliases: ['亚子', '宇田川亚子', 'ako'] },
    25: { romaji: 'rinko', aliases: ['燐子', '白金燐子', 'rinko'] },
    26: { romaji: 'mashiro', aliases: ['真白', '仓田真白', 'mashiro'] },
    27: { romaji: 'touko', aliases: ['透子', '桐谷透子', 'touko', 'toko'] },
    28: { romaji: 'nanami', aliases: ['七深', '广町七深', 'nanami'] },
    29: { romaji: 'tsukushi', aliases: ['筑紫', '二叶筑紫', 'tsukushi'] },
    30: { romaji: 'rui', aliases: ['瑠唯', '八潮瑠唯', 'rui'] },
    31: { romaji: 'layer', aliases: ['瑞依', '和奏瑞依', 'layer', 'rei'] },
    32: { romaji: 'lock', aliases: ['六花', '朝日六花', 'lock', 'rokka'] },
    33: { romaji: 'masking', aliases: ['益木', '佐藤益木', 'masking', 'masuki'] },
    34: { romaji: 'pareo', aliases: ['令王那', '鳰原令王那', 'pareo', 'reona'] },
    35: { romaji: 'chu2', aliases: ['知由', '珠手知由', 'chu2', 'chiyu'] },
    36: { romaji: 'tomori', aliases: ['灯', '高松灯', 'tomori'] },
    37: { romaji: 'anon', aliases: ['爱音', '千早爱音', 'anon'] },
    38: { romaji: 'raana', aliases: ['乐奈', '要乐奈', 'raana', 'rana'] },
    39: { romaji: 'soyo', aliases: ['爽世', '长崎爽世', 'soyo'] },
    40: { romaji: 'taki', aliases: ['立希', '椎名立希', 'taki'] },
    41: { romaji: 'uika', aliases: ['初华', '三角初华', '初音', 'uika', 'doloris'] },
    42: { romaji: 'mutsumi', aliases: ['睦', '若叶睦', 'mutsumi', 'mortis'] },
    43: { romaji: 'umiri', aliases: ['海铃', '八幡海铃', 'umiri', 'timoris'] },
    44: { romaji: 'nyamu', aliases: ['若麦', '祐天寺若麦', '喵梦', 'nyamu', 'amoris'] },
    45: { romaji: 'sakiko', aliases: ['祥子', '丰川祥子', 'sakiko', 'oblivionis'] },
};

const EXPLORER_CATEGORY_PREFIXES: Partial<Record<ResourceCategory, string[]>> = {
    bg: ['bg', 'story/bg', 'thumb/photostudio/bg', 'animationbg'],
    title: ['title'],
    skin: ['ingameskin', 'thumb/liveskinlane', 'thumb/limitedskin'],
    banner: ['homebanner', 'commenthomebanner', 'story/banner', 'limitedmission', 'addressbanner', 'graphicalinfo'],
    loading: ['loading'],
    birthday: ['birthday', 'birthdayintroduction'],
    map: ['map'],
    ui: [
        'ui', 'multiplay', 'panel_mission', 'limitedpage', 'exchange', 'starshop',
        'newyearholidays', 'speciallottery', 'stage_challenge_', 'bili', 'effect_degree',
        'backstage', 'biography', 'memorial', 'appeal', 'popipa_10th', 'mygo',
        'eventcommon', 'thumbnail',
    ],
};

const ITEM_EXPLORER_DIRS = [
    'thumb/common',
    'thumb/material',
    'thumb/eventbadge',
    'thumb/exchangeicon',
    'thumb/limiteditem',
    'thumb/billinggoods/group00000',
    'thumb/parameter',
    'thumb/total_param',
    'thumb/characterrank_exp',
    'thumb/potential_level',
];

const SERVER_SHORT_LABELS: Record<Server, string> = {
    [Server.jp]: 'JP',
    [Server.en]: 'EN',
    [Server.tw]: 'TW',
    [Server.cn]: 'CN',
    [Server.kr]: 'KR',
};

const ITEM_TYPE_PREFIXES: Array<{ prefix: string; resolve: (resourceId: number) => Array<{ dir: string; file: string }> }> = [
    {
        prefix: 'item_',
        resolve: id => [{ dir: 'thumb/material', file: `material${formatNumber(id, 3)}.png` }],
    },
    {
        prefix: 'live_boost_recovery_item_',
        resolve: id => [
            { dir: 'thumb/common', file: `boostdrink_${id}.png` },
            { dir: 'thumb/common', file: `boostdrink${id}.png` },
        ],
    },
    {
        prefix: 'skill_practice',
        resolve: id => [
            { dir: 'thumb/common', file: `skillticket_${id}.png` },
            { dir: 'thumb/common', file: `skillticket${id}.png` },
        ],
    },
    {
        prefix: 'gacha_ticket_',
        resolve: id => [
            { dir: 'thumb/common', file: `gachaTicket${id}.png` },
            { dir: 'thumb/common', file: `gachaTicket_${id}.png` },
        ],
    },
    {
        prefix: 'practice_ticket_',
        resolve: id => [
            { dir: 'thumb/common', file: `practiceTicket${id}.png` },
            { dir: 'thumb/common', file: `practiceTicket_${id}.png` },
        ],
    },
    {
        prefix: 'miracle_ticket_',
        resolve: id => [
            { dir: 'thumb/common', file: `miracleTicket${id}.png` },
            { dir: 'thumb/common', file: `miracleTicket_${id}.png` },
        ],
    },
];

function getMainSlice<K extends keyof ResourceMainAPIOverride>(
    key: K,
    deps?: ResourceFetchDeps,
): Record<string, any> {
    if (deps?.mainAPI && Object.prototype.hasOwnProperty.call(deps.mainAPI, key)) {
        return deps.mainAPI[key] ?? {};
    }
    return ((mainAPI as Record<string, any>)?.[key] ?? {}) as Record<string, any>;
}

function dedupeServers(servers: Array<Server | undefined>): Server[] {
    const out: Server[] = [];
    const seen = new Set<Server>();
    for (const s of servers) {
        if (s !== undefined && isServer(s) && !seen.has(s)) {
            seen.add(s);
            out.push(s);
        }
    }
    return out;
}

function buildServerOrder(
    mainServer?: Server,
    displayedServerList?: Server[],
    serverOverride?: Server,
): Server[] {
    if (serverOverride !== undefined) {
        return [serverOverride];
    }
    const primary = mainServer ?? displayedServerList?.[0] ?? globalDefaultServer[0];
    return dedupeServers([primary, ...(displayedServerList ?? []), ...globalServerPriority]);
}

function pickLocalizedString(
    values: Array<string | null | undefined> | undefined,
    serverOrder: Server[],
    fallback = '',
): string {
    if (!Array.isArray(values)) return fallback;
    for (const s of [...serverOrder, Server.cn, Server.jp, ...serverList]) {
        const v = values[s];
        if (typeof v === 'string' && v.trim()) {
            return v.trim();
        }
    }
    return fallback;
}

function getAvailableServersFromArray(arr: unknown[] | undefined): Server[] {
    if (!Array.isArray(arr)) return [];
    const out: Server[] = [];
    for (const s of serverList) {
        if (arr[s] !== null && arr[s] !== undefined && arr[s] !== '') {
            out.push(s);
        }
    }
    return out;
}

function extractTrailingPage(tokens: string[]): { tokens: string[]; page?: number; error?: string } {
    const remaining = [...tokens];
    let page: number | undefined;
    const matchPageToken = (tok: string): number | null => {
        let m = tok.match(/^第(\d+)页$/);
        if (m) return Number(m[1]);
        m = tok.match(/^(?:page|p)(\d+)$/i);
        if (m) return Number(m[1]);
        return null;
    };

    if (remaining.length > 0) {
        const last = remaining[remaining.length - 1];
        const parsed = matchPageToken(last);
        if (parsed !== null) {
            if (!Number.isSafeInteger(parsed) || parsed < 1) {
                return { tokens: [], error: '错误: 页码必须是正整数' };
            }
            page = parsed;
            remaining.pop();
        }
    }
    return { tokens: remaining, page };
}

function extractServerTokens(
    rawText: string,
    explicitServer?: Server,
    preserveSingleServerToken = false,
): { ok: true; tokens: string[]; serverOverride?: Server } | { ok: false; error: string } {
    let text = (rawText ?? '').trim();
    let serverOverride: Server | undefined = explicitServer;

    const parenMatch = text.match(/[（(]([^（）()]+)[）)]\s*$/);
    if (parenMatch) {
        const maybeServer = resolveServerToken(parenMatch[1].trim());
        if (maybeServer !== undefined) {
            if (serverOverride !== undefined && serverOverride !== maybeServer) {
                return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
            }
            serverOverride = maybeServer;
            text = text.slice(0, parenMatch.index).trim();
        }
    }

    const tokens = text.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return { ok: true, tokens: [], serverOverride };
    }

    // Special guard: e.g. `找资源 图标 国服` wants the server icon itself!
    if (preserveSingleServerToken && tokens.length === 1 && resolveServerToken(tokens[0]) !== undefined) {
        return { ok: true, tokens, serverOverride };
    }

    // Check trailing server token
    if (tokens.length >= 1) {
        const lastServer = resolveServerToken(tokens[tokens.length - 1]);
        if (lastServer !== undefined) {
            if (tokens.length === 1) {
                if (preserveSingleServerToken) {
                    return { ok: true, tokens, serverOverride };
                }
                if (serverOverride !== undefined && serverOverride !== lastServer) {
                    return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
                }
                return { ok: true, tokens: [], serverOverride: lastServer };
            }
            if (serverOverride !== undefined && serverOverride !== lastServer) {
                return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
            }
            serverOverride = lastServer;
            tokens.pop();
        }
    }

    // Check leading server token (only if more than 1 token or non-preserved)
    if (tokens.length >= 2) {
        const firstServer = resolveServerToken(tokens[0]);
        if (firstServer !== undefined) {
            if (serverOverride !== undefined && serverOverride !== firstServer) {
                return { ok: false, error: '错误: 不能同时指定多个不同的服务器' };
            }
            serverOverride = firstServer;
            tokens.shift();
        }
    }

    return { ok: true, tokens, serverOverride };
}

function trySplitCategoryPrefix(token: string): { category: ResourceCategory; subType?: string; rest: string } | null {
    const lower = token.toLowerCase();
    for (const def of CATEGORY_ALIAS_LIST) {
        if (!lower.startsWith(def.alias) || lower.length === def.alias.length) continue;
        const rest = token.slice(def.alias.length);
        // Only split no-space prefix when followed by digits, #, +, -, or clear non-ASCII/Latin boundary after CJK prefix
        const isCjkPrefix = /[\u4e00-\u9fa5]$/.test(def.alias);
        if (isCjkPrefix) {
            return { category: def.category, subType: def.subType, rest };
        }
        if (/^[#0-9+\-]/.test(rest)) {
            return { category: def.category, subType: def.subType, rest };
        }
    }
    return null;
}

export function parseResourceQuery(
    rawText: string,
    explicitServer?: Server,
    explicitPage?: number,
): ParsedResourceQuery {
    const trimmed = (rawText ?? '').trim();
    if (explicitPage !== undefined && (!Number.isSafeInteger(explicitPage) || explicitPage < 1)) {
        return { kind: 'error', text: '错误: 页码必须是正整数' };
    }
    if (!trimmed) {
        return { kind: 'guide' };
    }

    const baseTokens = trimmed.split(/\s+/).filter(Boolean);
    if (baseTokens.length === 1 && HELP_KEYWORDS.has(baseTokens[0].toLowerCase())) {
        return { kind: 'guide' };
    }

    // Check explicit excluded category words at head or exact match
    const firstLower = baseTokens[0].toLowerCase();
    if (EXCLUDED_STAMP_ALIASES.has(firstLower)) {
        return { kind: 'excluded', reason: 'stamp', text: formatExclusionMessage('stamp') };
    }
    if (EXCLUDED_AUDIO_ALIASES.has(firstLower)) {
        return { kind: 'excluded', reason: 'audio', text: formatExclusionMessage('audio') };
    }
    if (EXCLUDED_VIDEO_ALIASES.has(firstLower)) {
        return { kind: 'excluded', reason: 'video', text: formatExclusionMessage('video') };
    }

    // Check direct bestdori URL or slash path
    const looksLikePath = (tok: string) =>
        /^https?:\/\/(?:www\.)?bestdori\.com\//i.test(tok)
        || /^bestdori\.com\//i.test(tok)
        || tok.includes('/')
        || /^animestamp_/i.test(tok);

    // Extract page from end
    const pageExtracted = extractTrailingPage(baseTokens);
    if (pageExtracted.error) {
        return { kind: 'error', text: pageExtracted.error };
    }
    const page = explicitPage ?? pageExtracted.page ?? 1;
    let tokens = pageExtracted.tokens;
    if (tokens.length === 0) {
        return { kind: 'guide' };
    }

    // Detect category on first token (before server extraction so `图标 国服` preserves `国服`)
    let category: ResourceCategory | undefined;
    let subType: string | undefined;
    const headLower = tokens[0].toLowerCase();
    if (CATEGORY_ALIAS_MAP.has(headLower)) {
        const matched = CATEGORY_ALIAS_MAP.get(headLower)!;
        category = matched.category;
        subType = matched.subType;
        tokens = tokens.slice(1);
    } else if (!looksLikePath(tokens[0])) {
        const split = trySplitCategoryPrefix(tokens[0]);
        if (split) {
            category = split.category;
            subType = split.subType;
            tokens = [split.rest, ...tokens.slice(1)];
        }
    }

    const joinedRest = tokens.join(' ').trim();

    // Direct explorer path check (either standalone or after `路径`/`浏览`/`explorer`)
    if (
        (category === 'explorer' && joinedRest && (looksLikePath(tokens[0]) || /^[\w.-]+(?:\/[\w.-]+)*$/.test(tokens[0])))
        || (category === undefined && tokens.length >= 1 && looksLikePath(tokens[0]))
    ) {
        const serverCheck = extractServerTokens(tokens.slice(1).join(' '), explicitServer, false);
        const pathCandidate = tokens[0];
        if (serverCheck.ok === false) {
            return { kind: 'error', text: serverCheck.error };
        }
        const sanitized = sanitizeExplorerPath(pathCandidate);
        if (sanitized.ok === false) {
            return { kind: 'error', text: sanitized.error };
        }
        const excl = isExcludedExplorerPath(sanitized.path);
        if (excl.excluded) {
            return { kind: 'excluded', reason: excl.reason, text: formatExclusionMessage(excl.reason) };
        }
        const effectiveServer = serverCheck.serverOverride ?? sanitized.serverFromUrl;
        if (
            serverCheck.serverOverride !== undefined
            && sanitized.serverFromUrl !== undefined
            && serverCheck.serverOverride !== sanitized.serverFromUrl
        ) {
            return { kind: 'error', text: '错误: 不能同时指定多个不同的服务器' };
        }
        if (sanitized.fileName && !/\.png$/i.test(sanitized.fileName)) {
            return { kind: 'error', text: `错误: 「找资源」仅支持 PNG 图片资源，不支持 ${sanitized.fileName}` };
        }
        return {
            kind: 'search',
            category: 'explorer',
            query: sanitized.path,
            tokens: sanitized.path ? [sanitized.path] : [],
            page,
            serverOverride: effectiveServer,
            explorerPath: sanitized.path,
        };
    }

    // Check raw flag for degrees/cards
    let rawFlag = false;
    if (category === 'degree' && tokens.length > 0) {
        const rawIdx = tokens.findIndex(t => t === '底图' || t.toLowerCase() === 'raw');
        if (rawIdx !== -1) {
            rawFlag = true;
            tokens = tokens.filter((_, idx) => idx !== rawIdx);
        }
    }

    // Server override extraction
    const preserveSingleServer = category === 'ui' || (category === 'item' && tokens.length === 1 && resolveServerToken(tokens[0]) !== undefined);
    const serverRes = extractServerTokens(tokens.join(' '), explicitServer, preserveSingleServer);
    if (serverRes.ok === false) {
        return { kind: 'error', text: serverRes.error };
    }
    tokens = serverRes.tokens;
    const serverOverride = serverRes.serverOverride;

    // Handle bare excluded path/token inside global search (e.g. `找资源 animestamp_bilibili112`)
    if (category === undefined && tokens.length > 0) {
        for (const tok of tokens) {
            const excl = isExcludedExplorerPath(tok);
            if (excl.excluded) {
                return { kind: 'excluded', reason: excl.reason, text: formatExclusionMessage(excl.reason) };
            }
            const tl = tok.toLowerCase();
            if (EXCLUDED_STAMP_ALIASES.has(tl)) {
                return { kind: 'excluded', reason: 'stamp', text: formatExclusionMessage('stamp') };
            }
            if (EXCLUDED_AUDIO_ALIASES.has(tl)) {
                return { kind: 'excluded', reason: 'audio', text: formatExclusionMessage('audio') };
            }
        }
    }

    return {
        kind: 'search',
        category,
        subType,
        query: tokens.join(' ').trim(),
        tokens,
        page,
        serverOverride,
        rawFlag,
    };
}

function dedupeBuffers(buffers: Buffer[]): Buffer[] {
    const out: Buffer[] = [];
    for (const buf of buffers) {
        if (!out.some(existing => existing.equals(buf))) {
            out.push(buf);
        }
    }
    return out;
}

function makeSongRip(songId: number): number {
    if (songId === 13 || songId === 40) return 30;
    return Math.ceil(songId / 10) * 10;
}

function getSongJacketUrls(
    songId: number,
    jacketName: string,
    serverOrder: Server[],
    strictServer: boolean,
): string[] {
    const rip = makeSongRip(songId);
    const orderedServers = strictServer
        ? serverOrder
        : songId === 273
            ? dedupeServers([Server.cn, ...serverOrder, ...serverList])
            : dedupeServers([...serverOrder, ...serverList]);
    const lowerName = jacketName.toLowerCase();
    return orderedServers.map(
        s => `${Bestdoriurl}/assets/${Server[s]}/musicjacket/musicjacket${rip}_rip/assets-star-forassetbundle-startapp-musicjacket-musicjacket${rip}-${lowerName}-jacket.png`,
    );
}

function findMatchingSongs(
    query: string,
    deps?: ResourceFetchDeps,
): Array<{ songId: number; song: any }> {
    const songs = getMainSlice('songs', deps);
    const q = query.trim();
    if (!q) {
        return Object.entries(songs)
            .map(([id, song]) => ({ songId: Number(id), song }))
            .filter(item => Number.isSafeInteger(item.songId) && Array.isArray(item.song?.jacketImage) && item.song.jacketImage.length > 0)
            .sort((a, b) => a.songId - b.songId);
    }

    if (/^\d+$/.test(q)) {
        const song = songs[q];
        return song ? [{ songId: Number(q), song }] : [];
    }

    const qLower = q.toLowerCase();
    const directHits: Array<{ songId: number; song: any }> = [];
    for (const [id, song] of Object.entries(songs)) {
        if (!song || typeof song !== 'object') continue;
        const titles = Array.isArray(song.musicTitle) ? song.musicTitle : [];
        const jackets = Array.isArray(song.jacketImage) ? song.jacketImage : [];
        const nickname = typeof song.nickname === 'string' ? song.nickname : '';
        const matched = titles.some((t: any) => typeof t === 'string' && t.toLowerCase().includes(qLower))
            || jackets.some((j: any) => typeof j === 'string' && j.toLowerCase().includes(qLower))
            || (nickname && nickname.toLowerCase().includes(qLower));
        if (matched) {
            directHits.push({ songId: Number(id), song });
        }
    }

    if (directHits.length > 0) {
        return directHits.sort((a, b) => {
            const aExact = (a.song.musicTitle ?? []).some((t: any) => typeof t === 'string' && t.toLowerCase() === qLower)
                || (a.song.jacketImage ?? []).some((j: any) => typeof j === 'string' && j.toLowerCase() === qLower);
            const bExact = (b.song.musicTitle ?? []).some((t: any) => typeof t === 'string' && t.toLowerCase() === qLower)
                || (b.song.jacketImage ?? []).some((j: any) => typeof j === 'string' && j.toLowerCase() === qLower);
            if (aExact !== bExact) return aExact ? -1 : 1;
            return a.songId - b.songId;
        });
    }

    // Fallback to fuzzy search when available
    try {
        const fuzzy = fuzzySearch(q, 'song');
        if (Array.isArray(fuzzy.songId) && fuzzy.songId.length > 0) {
            return fuzzy.songId
                .map(id => Number(id))
                .filter(id => Boolean(songs[String(id)]))
                .map(id => ({ songId: id, song: songs[String(id)] }));
        }
        if (Array.isArray(fuzzy.bandId) && fuzzy.bandId.length > 0) {
            const bandSet = new Set(fuzzy.bandId.map(Number));
            return Object.entries(songs)
                .map(([id, song]) => ({ songId: Number(id), song }))
                .filter(item => bandSet.has(Number(item.song?.bandId)))
                .sort((a, b) => a.songId - b.songId);
        }
    } catch {
        // Ignore fuzzy search fallback errors.
    }

    return [];
}

async function fetchSongJacketBuffers(
    songId: number,
    song: any,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<Buffer[]> {
    const jackets: string[] = Array.isArray(song?.jacketImage)
        ? song.jacketImage.filter((j: unknown): j is string => typeof j === 'string' && Boolean(j.trim()))
        : [];
    const results: Buffer[] = [];
    for (const jacketName of jackets) {
        const urls = getSongJacketUrls(songId, jacketName.trim(), serverOrder, strictServer);
        const buf = await fetchPngFromUrls(urls, deps);
        if (buf) {
            results.push(buf);
        }
    }
    return dedupeBuffers(results);
}

function buildSongEntries(
    matched: Array<{ songId: number; song: any }>,
    serverOrder: Server[],
    strictServer: boolean,
): ResourceCatalogEntry[] {
    return matched.map(({ songId, song }) => {
        const title = pickLocalizedString(song.musicTitle, serverOrder, `song_${songId}`);
        const jackets: string[] = Array.isArray(song.jacketImage) ? song.jacketImage : [];
        const lastJacket = jackets[jackets.length - 1] ?? '';
        const previewUrls = lastJacket ? getSongJacketUrls(songId, lastJacket, serverOrder, strictServer) : [];
        return {
            id: `jacket:${songId}`,
            category: 'jacket',
            categoryLabel: CATEGORY_LABELS.jacket,
            name: title,
            subLabel: `专辑 ${songId}${jackets.length > 1 ? ` (${jackets.length}张)` : ''}`,
            fetchCommand: `专辑 ${songId}`,
            previewUrls,
            layout: 'square',
        };
    });
}

function getDegreeServerCandidates(
    degree: any,
    serverOrder: Server[],
    strictServer: boolean,
): Server[] {
    const available = getAvailableServersFromArray(degree?.baseImageName);
    if (strictServer) {
        return serverOrder.filter(s => available.includes(s));
    }
    return dedupeServers([
        ...serverOrder.filter(s => available.includes(s)),
        ...available,
    ]);
}

async function fetchAnimatedDegreeFrame0Png(
    baseImageName: string,
    server: Server,
    deps?: ResourceFetchDeps,
): Promise<Buffer | null> {
    const fetchFile = deps?.downloadFileCache ?? downloadFileCache;
    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    const serverName = Server[server];
    const dirUrl = `${Bestdoriurl}/assets/${serverName}/${baseImageName}_rip`;
    const defaultBase = `assets-star-forassetbundle-startapp-thumbnail-animedegree-${baseImageName}-${baseImageName}`;

    const tryReadJson = async (url: string): Promise<any | null> => {
        try {
            const buf = await fetchFile(url, false);
            if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
            const text = buf.toString('utf8').trimStart();
            if (text.startsWith('<')) return null;
            return JSON.parse(text);
        } catch {
            return null;
        }
    };

    let script = await tryReadJson(`${dirUrl}/${defaultBase}.asset`);
    let texture = await fetchPngFromUrls([
        `${dirUrl}/${defaultBase}.png`,
        `${dirUrl}/${baseImageName}.png`,
    ], deps);

    if (!script || !texture) {
        try {
            const listing = await fetchApi(`${Bestdoriurl}/api/explorer/${serverName}/assets/${baseImageName}.json`, 600, 1, false, 1);
            if (Array.isArray(listing)) {
                const assetFile = listing.find((f): f is string => typeof f === 'string' && f.endsWith('.asset'));
                const pngFile = listing.find((f): f is string => typeof f === 'string' && f.endsWith('.png'));
                if (!script && assetFile) {
                    script = await tryReadJson(`${dirUrl}/${assetFile}`);
                }
                if (!texture && pngFile) {
                    texture = await fetchPngFromUrls([`${dirUrl}/${pngFile}`], deps);
                }
            }
        } catch {
            // ignore explorer fallback failure
        }
    }

    if (!script || !texture) return null;
    const sprites = script?.Base?.mSprites;
    if (!Array.isArray(sprites) || sprites.length === 0) return texture;

    const frame = sprites[0];
    const fx = Number(frame?.x ?? 0);
    const fy = Number(frame?.y ?? 0);
    const fw = Math.max(1, Math.round(Number(frame?.width ?? 230)));
    const fh = Math.max(1, Math.round(Number(frame?.height ?? 50)));
    try {
        const img = await loadImage(texture);
        const canvas = new Canvas(fw, fh);
        canvas.gpu = false;
        const ctx = canvas.getContext('2d');
        drawCrispImage(ctx, img, fx, fy, fw, fh, 0, 0, fw, fh);
        const out = await canvas.toBuffer('png');
        return isPngBuffer(out) ? out : null;
    } catch {
        return null;
    }
}

async function fetchDegreePngs(
    degreeId: number,
    degree: any,
    serverOrder: Server[],
    strictServer: boolean,
    rawFlag: boolean,
    deps?: ResourceFetchDeps,
): Promise<Buffer[]> {
    const candidates = getDegreeServerCandidates(degree, serverOrder, strictServer);
    for (const server of candidates) {
        const serverName = Server[server];
        const baseName: string | null = degree?.baseImageName?.[server];
        if (!baseName) continue;

        if (baseName.startsWith('ani_')) {
            const png = await fetchAnimatedDegreeFrame0Png(baseName, server, deps);
            if (png) return [png];
            continue;
        }

        const baseUrls = [
            `${Bestdoriurl}/assets/${serverName}/thumb/degree_rip/${baseName}.png`,
            `${Bestdoriurl}/assets/${serverName}/thumb/degree_rip/assets-star-forassetbundle-startapp-thumbnail-degree-${baseName}.png`,
        ];
        const degreeType = degree?.degreeType?.[server];
        const rank = degree?.rank?.[server];
        const iconName = degree?.iconImageName?.[server];

        const needExtra = degreeType !== 'normal' && degreeType != null && degreeId > 12;
        const needFrame = needExtra && Boolean(rank && rank !== 'none');
        const needIcon = needExtra && degreeType !== 'try_clear' && Boolean(iconName && iconName !== 'none');

        const basePng = await fetchPngFromUrls(baseUrls, deps);
        if (!basePng) continue;

        if (!needFrame && !needIcon) {
            return [basePng];
        }

        const framePng = needFrame
            ? await fetchPngFromUrls([`${Bestdoriurl}/assets/${serverName}/thumb/degree_rip/${degreeType}_${rank}.png`], deps)
            : null;
        const iconPng = needIcon
            ? await fetchPngFromUrls([`${Bestdoriurl}/assets/${serverName}/thumb/degree_rip/${iconName}_${rank}.png`], deps)
            : null;

        if (rawFlag) {
            return dedupeBuffers([basePng, ...(framePng ? [framePng] : []), ...(iconPng ? [iconPng] : [])]);
        }

        try {
            const canvas = new Canvas(230, 50);
            canvas.gpu = false;
            const ctx = canvas.getContext('2d');
            for (const layerBuf of [basePng, framePng, iconPng]) {
                if (!layerBuf) continue;
                const img = await loadImage(layerBuf);
                drawCrispImage(ctx, img, 0, 0, img.width, img.height);
            }
            const composed = await canvas.toBuffer('png');
            if (isPngBuffer(composed)) {
                return [composed];
            }
        } catch {
            return [basePng];
        }
    }
    return [];
}

function buildDegreeEntry(
    degreeId: number,
    degree: any,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): ResourceCatalogEntry {
    const candidates = getDegreeServerCandidates(degree, serverOrder, strictServer);
    const preferredServer = candidates[0] ?? Server.jp;
    const baseName = degree?.baseImageName?.[preferredServer] ?? '';
    const title = pickLocalizedString(degree?.degreeName, serverOrder, baseName || `degree_${degreeId}`);
    const isAnimated = typeof baseName === 'string' && baseName.startsWith('ani_');
    const previewUrls = !isAnimated && baseName
        ? candidates.flatMap(s => {
            const bn = degree?.baseImageName?.[s];
            return bn ? [
                `${Bestdoriurl}/assets/${Server[s]}/thumb/degree_rip/${bn}.png`,
                `${Bestdoriurl}/assets/${Server[s]}/thumb/degree_rip/assets-star-forassetbundle-startapp-thumbnail-degree-${bn}.png`,
            ] : [];
        })
        : [];
    return {
        id: `degree:${degreeId}`,
        category: 'degree',
        categoryLabel: CATEGORY_LABELS.degree,
        name: title,
        subLabel: `牌子 ${degreeId}${isAnimated ? ' (动态)' : ''}`,
        fetchCommand: `牌子 ${degreeId}`,
        previewUrls,
        layout: 'wide',
        serverTag: candidates.length > 0 && !candidates.includes(Server.jp) ? SERVER_SHORT_LABELS[preferredServer] : undefined,
        renderPng: async () => {
            const bufs = await fetchDegreePngs(degreeId, degree, serverOrder, strictServer, false, deps);
            return bufs[0] ?? null;
        },
    };
}

function findMatchingDegrees(
    query: string,
    deps?: ResourceFetchDeps,
): Array<{ degreeId: number; degree: any }> {
    const degrees = getMainSlice('degrees', deps);
    const q = query.trim();
    if (!q) {
        return Object.entries(degrees)
            .map(([id, degree]) => ({ degreeId: Number(id), degree }))
            .filter(item => Number.isSafeInteger(item.degreeId))
            .sort((a, b) => a.degreeId - b.degreeId);
    }

    if (/^\d+$/.test(q)) {
        const d = degrees[q];
        return d ? [{ degreeId: Number(q), degree: d }] : [];
    }

    const qLower = q.toLowerCase();
    const hits: Array<{ degreeId: number; degree: any }> = [];
    for (const [id, degree] of Object.entries(degrees)) {
        if (!degree || typeof degree !== 'object') continue;
        const names = Array.isArray(degree.degreeName) ? degree.degreeName : [];
        const bases = Array.isArray(degree.baseImageName) ? degree.baseImageName : [];
        const matched = names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower))
            || bases.some((b: any) => typeof b === 'string' && b.toLowerCase().includes(qLower));
        if (matched) {
            hits.push({ degreeId: Number(id), degree });
        }
    }
    return hits.sort((a, b) => a.degreeId - b.degreeId);
}

async function resolveEventIdToken(token: string, mainServer: Server, deps?: ResourceFetchDeps): Promise<number | null> {
    const events = getMainSlice('events', deps);
    const t = token.trim().toLowerCase();
    if (/^\d+$/.test(t)) {
        return events[t] ? Number(t) : null;
    }
    if (t === 'now' || t === 'n' || t === '现在' || t === 'latest') {
        return getCurrentEvent(mainServer)?.eventId ?? null;
    }
    const rel = t.match(/^([+-])(\d+)$/);
    if (rel) {
        const offset = rel[1] === '+' ? Number(rel[2]) : -Number(rel[2]);
        return offset === 0 ? (getCurrentEvent(mainServer)?.eventId ?? null) : (getEventIdBySchedule(mainServer, offset) ?? null);
    }
    if (t === 'next' || t === '下') return getEventIdBySchedule(mainServer, 1) ?? null;
    if (t === 'prev' || t === '上') return getEventIdBySchedule(mainServer, -1) ?? null;
    return null;
}

async function fetchEventDetailData(eventId: number, deps?: ResourceFetchDeps): Promise<any | null> {
    if (deps?.getEventDetail) {
        return deps.getEventDetail(eventId, true);
    }
    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    try {
        return await fetchApi(`${Bestdoriurl}/api/events/${eventId}.json`, 600, 2, false, 0);
    } catch {
        return null;
    }
}

async function handleDegreeSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const degrees = getMainSlice('degrees', deps);
    const rawFlag = Boolean(parsed.rawFlag);

    // Event reward degrees: `找资源 牌子 活动 330` or `找资源 牌子 活动 now`
    const eventMatch = parsed.query.match(/^活动\s+(\S+)$/i);
    if (eventMatch) {
        const mainServer = parsed.serverOverride ?? serverOrder[0] ?? globalDefaultServer[0];
        const eventId = await resolveEventIdToken(eventMatch[1], mainServer, deps);
        if (!eventId) {
            return { kind: 'error', text: '错误: 活动不存在或无法解析活动编号' };
        }
        const detail = await fetchEventDetailData(eventId, deps);
        if (!detail) {
            return { kind: 'error', text: `错误: 无法获取活动 ${eventId} 的详情` };
        }
        const rewardIds = new Set<number>();
        for (const s of serverOrder) {
            for (const list of [detail?.pointRewards?.[s], detail?.rankingRewards?.[s]]) {
                if (!Array.isArray(list)) continue;
                for (const reward of list) {
                    if (reward?.rewardType === 'degree' && reward?.rewardId != null) {
                        rewardIds.add(Number(reward.rewardId));
                    }
                }
            }
        }
        const ids = [...rewardIds].filter(id => Boolean(degrees[String(id)])).sort((a, b) => a - b);
        if (ids.length === 0) {
            return { kind: 'error', text: `没有找到活动 ${eventId} 的奖励牌子` };
        }
        if (ids.length === 1) {
            const bufs = await fetchDegreePngs(ids[0], degrees[String(ids[0])], serverOrder, strictServer, rawFlag, deps);
            return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 牌子图片下载失败' };
        }
        const entries = ids.map(id => buildDegreeEntry(id, degrees[String(id)], serverOrder, strictServer, deps));
        return { kind: 'list', entries, page: parsed.page, subtitle: `活动 ${eventId} 奖励牌子` };
    }

    const matched = findMatchingDegrees(parsed.query, deps);
    if (matched.length === 0) {
        // Fallback: user may have passed an ani_degree_* explorer dir directly
        if (/^ani_degree_/i.test(parsed.query)) {
            for (const s of serverOrder) {
                const png = await fetchAnimatedDegreeFrame0Png(parsed.query, s, deps);
                if (png) return { kind: 'images', buffers: [png] };
            }
        }
        return { kind: 'error', text: `没有找到符合条件的牌子「${parsed.query}」` };
    }
    if (matched.length === 1) {
        const only = matched[0];
        const bufs = await fetchDegreePngs(only.degreeId, only.degree, serverOrder, strictServer, rawFlag, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 牌子图片下载失败' };
    }
    return {
        kind: 'list',
        entries: matched.map(m => buildDegreeEntry(m.degreeId, m.degree, serverOrder, strictServer, deps)),
        page: parsed.page,
        subtitle: parsed.query ? `牌子搜索: ${parsed.query}` : '牌子列表',
    };
}

function getPinUrls(assetBundleName: string, serverOrder: Server[], strictServer: boolean): string[] {
    const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
    return servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/deco/pins_rip/${assetBundleName}.png`);
}

function findMatchingPins(query: string, deps?: ResourceFetchDeps): Array<{ pinId: number; pin: any }> {
    const deco = getMainSlice('deco', deps);
    const q = query.trim();
    if (!q) {
        return Object.entries(deco)
            .map(([id, pin]) => ({ pinId: Number(id), pin }))
            .filter(item => Number.isSafeInteger(item.pinId) && item.pin?.assetBundleName)
            .sort((a, b) => a.pinId - b.pinId);
    }
    if (/^\d+$/.test(q) && deco[q]) {
        return [{ pinId: Number(q), pin: deco[q] }];
    }
    const qLower = q.toLowerCase();
    return Object.entries(deco)
        .filter(([, pin]) => {
            if (!pin || typeof pin !== 'object') return false;
            const bundle = typeof pin.assetBundleName === 'string' ? pin.assetBundleName : '';
            const names = Array.isArray(pin.decoPinsName) ? pin.decoPinsName : [];
            return bundle.toLowerCase().includes(qLower)
                || names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower));
        })
        .map(([id, pin]) => ({ pinId: Number(id), pin }))
        .sort((a, b) => a.pinId - b.pinId);
}

async function handlePinSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const matched = findMatchingPins(parsed.query, deps);
    const entries: ResourceCatalogEntry[] = matched.map(({ pinId, pin }) => ({
        id: `pin:${pinId}`,
        category: 'pin',
        categoryLabel: CATEGORY_LABELS.pin,
        name: pickLocalizedString(pin.decoPinsName, serverOrder, pin.assetBundleName),
        subLabel: `别针 ${pinId}`,
        fetchCommand: `别针 ${pinId}`,
        previewUrls: getPinUrls(pin.assetBundleName, serverOrder, strictServer),
        layout: 'square',
    }));

    // Include deco frames / live2dbg / effects when searching or empty
    if (entries.length === 0 || /框|frame|bg|背景|live2d|effect|特效/i.test(parsed.query)) {
        const searchKey = /框|frame/i.test(parsed.query)
            ? 'frame'
            : /bg|背景|live2d/i.test(parsed.query)
                ? 'live2dbg'
                : /effect|特效/i.test(parsed.query)
                    ? 'effect'
                    : parsed.query;
        const primaryServer = serverOrder[0] ?? Server.jp;
        const leaves = await searchExplorerLeaves(
            primaryServer,
            searchKey,
            ['deco/frame', 'deco/live2dbg', 'deco/effect', 'thumb/deco'],
            deps,
            60,
        );
        for (const leaf of leaves) {
            const name = leaf.path.split('/').pop()!;
            entries.push({
                id: `exp:${leaf.path}`,
                category: 'pin',
                categoryLabel: CATEGORY_LABELS.pin,
                name,
                subLabel: leaf.path,
                fetchCommand: leaf.path,
                previewUrls: [buildExplorerAssetUrl(primaryServer, leaf.path, `${name}.png`)],
                layout: 'square',
                renderPng: async () => {
                    const files = await getExplorerDirFiles(primaryServer, leaf.path, deps);
                    if (!files || files.length === 0) return null;
                    return fetchPngFromUrls([buildExplorerAssetUrl(primaryServer, leaf.path, files[0])], deps);
                },
            });
        }
    }

    if (entries.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的装饰别针「${parsed.query}」` };
    }
    if (entries.length === 1) {
        const only = entries[0];
        const buf = only.renderPng ? await only.renderPng() : await fetchPngFromUrls(only.previewUrls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 别针图片下载失败' };
    }
    return {
        kind: 'list',
        entries,
        page: parsed.page,
        subtitle: parsed.query ? `别针搜索: ${parsed.query}` : '装饰别针列表',
    };
}

function getItemAssetCandidates(itemId: string, resourceId: number): Array<{ dir: string; file: string }> {
    for (const def of ITEM_TYPE_PREFIXES) {
        if (itemId.startsWith(def.prefix)) {
            return def.resolve(resourceId);
        }
    }
    return [];
}

function buildItemUrls(candidates: Array<{ dir: string; file: string }>, serverOrder: Server[], strictServer: boolean): string[] {
    const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
    const urls: string[] = [];
    for (const s of servers) {
        for (const c of candidates) {
            urls.push(buildExplorerAssetUrl(s, c.dir, c.file));
        }
    }
    return urls;
}

async function buildAllItemEntries(
    query: string,
    subType: string | undefined,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceCatalogEntry[]> {
    const items = getMainSlice('items', deps);
    const qLower = query.trim().toLowerCase();
    const entries: ResourceCatalogEntry[] = [];
    const seenFiles = new Set<string>();

    const matchesText = (fields: string[]) => {
        if (!qLower) return true;
        return fields.some(f => f.toLowerCase().includes(qLower));
    };

    if (!subType) {
        // 1. Curated named items
        for (const c of CURATED_ITEMS) {
            if (!matchesText([c.id, c.name, c.file, ...c.keywords])) continue;
            seenFiles.add(`${c.dir}/${c.file}`.toLowerCase());
            entries.push({
                id: `item:${c.id}`,
                category: 'item',
                categoryLabel: CATEGORY_LABELS.item,
                name: c.name,
                subLabel: c.file,
                fetchCommand: `${c.dir}/${c.file}`,
                previewUrls: buildItemUrls([{ dir: c.dir, file: c.file }], serverOrder, strictServer),
                layout: 'square',
            });
        }

        // 2. mainAPI.items entries
        for (const [itemId, item] of Object.entries(items)) {
            if (!item || typeof item !== 'object') continue;
            const resourceId = Number(item.resourceId);
            if (!Number.isFinite(resourceId)) continue;
            const names = Array.isArray(item.name) ? item.name.filter((n: any): n is string => typeof n === 'string') : [];
            const candidates = getItemAssetCandidates(itemId, resourceId);
            if (candidates.length === 0) continue;
            const fileNames = candidates.map(c => c.file);
            if (!matchesText([itemId, ...names, ...fileNames])) continue;
            const primaryKey = `${candidates[0].dir}/${candidates[0].file}`.toLowerCase();
            if (seenFiles.has(primaryKey)) continue;
            seenFiles.add(primaryKey);
            entries.push({
                id: `item:${itemId}`,
                category: 'item',
                categoryLabel: CATEGORY_LABELS.item,
                name: pickLocalizedString(item.name, serverOrder, itemId),
                subLabel: itemId,
                fetchCommand: `道具 ${itemId}`,
                previewUrls: buildItemUrls(candidates, serverOrder, strictServer),
                layout: 'square',
            });
        }
    }

    // 3. Dynamic explorer item/badge/limiteditem directories
    const targetDirs = subType === 'limiteditem'
        ? ['thumb/limiteditem']
        : subType === 'eventbadge'
            ? ['thumb/eventbadge']
            : subType === 'exchangeicon'
                ? ['thumb/exchangeicon']
                : ITEM_EXPLORER_DIRS;
    const explorerServers = strictServer ? serverOrder : dedupeServers([serverOrder[0], Server.jp, Server.cn]);
    for (const dir of targetDirs) {
        for (const s of explorerServers) {
            const files = await getExplorerDirFiles(s, dir, deps);
            if (!files) continue;
            for (const file of files) {
                const key = `${dir}/${file}`.toLowerCase();
                if (seenFiles.has(key)) continue;
                const stem = file.replace(/\.png$/i, '');
                if (!matchesText([stem, file, dir])) continue;
                seenFiles.add(key);
                entries.push({
                    id: `item-exp:${dir}/${file}`,
                    category: 'item',
                    categoryLabel: CATEGORY_LABELS.item,
                    name: stem,
                    subLabel: dir.replace(/^thumb\//, ''),
                    fetchCommand: `${dir}/${file}`,
                    previewUrls: strictServer
                        ? [buildExplorerAssetUrl(s, dir, file)]
                        : dedupeServers([s, Server.jp, Server.cn]).map(srv => buildExplorerAssetUrl(srv, dir, file)),
                    layout: 'square',
                    serverTag: s !== Server.jp && !strictServer ? SERVER_SHORT_LABELS[s] : undefined,
                });
            }
        }
    }

    return entries;
}

async function handleItemSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const entries = await buildAllItemEntries(parsed.query, parsed.subType, serverOrder, strictServer, deps);
    if (entries.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的道具或物件「${parsed.query}」` };
    }
    const qLower = parsed.query.toLowerCase();
    const exactMatches = qLower
        ? entries.filter(e =>
            e.id.toLowerCase() === `item:${qLower}`
            || e.name.toLowerCase() === qLower
            || e.subLabel.toLowerCase() === qLower,
        )
        : [];
    if (entries.length === 1 || exactMatches.length === 1) {
        const target = exactMatches.length === 1 ? exactMatches[0] : entries[0];
        const buf = await fetchPngFromUrls(target.previewUrls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 道具图片下载失败' };
    }
    return {
        kind: 'list',
        entries,
        page: parsed.page,
        subtitle: parsed.query ? `道具/物件搜索: ${parsed.query}` : '道具/物件列表',
    };
}

function getAreaItemUrls(id: number, serverOrder: Server[], strictServer: boolean): string[] {
    const file = `areaItemRes${formatNumber(id, 5)}.png`;
    const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
    return servers.map(s => buildExplorerAssetUrl(s, 'thumb/areaitem/group00000', file));
}

async function handleAreaItemSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const areaItems = getMainSlice('areaItems', deps);
    const q = parsed.query.trim();
    if (/^\d+$/.test(q)) {
        const id = Number(q);
        const buf = await fetchPngFromUrls(getAreaItemUrls(id, serverOrder, strictServer), deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: `没有找到区域道具「${q}」` };
    }
    const qLower = q.toLowerCase();
    const entries: ResourceCatalogEntry[] = [];
    const seenIds = new Set<number>();

    for (const [idStr, item] of Object.entries(areaItems)) {
        const id = Number(idStr);
        if (!Number.isSafeInteger(id) || !item || typeof item !== 'object') continue;
        const names = Array.isArray(item.areaItemName) ? item.areaItemName.filter((n: any): n is string => typeof n === 'string') : [];
        const matched = !qLower
            || idStr === q
            || `areaitemres${formatNumber(id, 5)}`.includes(qLower)
            || names.some(n => n.toLowerCase().includes(qLower));
        if (!matched) continue;
        seenIds.add(id);
        entries.push({
            id: `areaitem:${id}`,
            category: 'areaitem',
            categoryLabel: CATEGORY_LABELS.areaitem,
            name: pickLocalizedString(item.areaItemName, serverOrder, `区域道具 ${id}`),
            subLabel: `区域道具 ${id}`,
            fetchCommand: `区域道具 ${id}`,
            previewUrls: getAreaItemUrls(id, serverOrder, strictServer),
            layout: 'square',
        });
    }

    // Also include explorer PNGs not listed in mainAPI.areaItems
    const primaryServer = serverOrder[0] ?? Server.jp;
    const files = await getExplorerDirFiles(primaryServer, 'thumb/areaitem/group00000', deps);
    if (files) {
        for (const file of files) {
            const m = file.match(/^areaItemRes(\d+)\.png$/i);
            const id = m ? Number(m[1]) : NaN;
            if (Number.isSafeInteger(id) && seenIds.has(id)) continue;
            if (qLower && !file.toLowerCase().includes(qLower) && String(id) !== q) continue;
            entries.push({
                id: `areaitem-file:${file}`,
                category: 'areaitem',
                categoryLabel: CATEGORY_LABELS.areaitem,
                name: file.replace(/\.png$/i, ''),
                subLabel: '区域道具',
                fetchCommand: `thumb/areaitem/group00000/${file}`,
                previewUrls: getAreaItemUrls(Number.isSafeInteger(id) ? id : 0, serverOrder, strictServer),
                layout: 'square',
            });
        }
    }

    if (entries.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的区域道具「${parsed.query}」` };
    }
    if (entries.length === 1) {
        const buf = await fetchPngFromUrls(entries[0].previewUrls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 区域道具图片下载失败' };
    }
    return { kind: 'list', entries, page: parsed.page, subtitle: q ? `区域道具: ${q}` : '区域道具列表' };
}

function getComicUrls(assetBundleName: string, serverOrder: Server[], strictServer: boolean): string[] {
    const subDir = assetBundleName.startsWith('comic_fourframe_') ? 'comic_fourframe' : 'comic_singleframe';
    const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
    return servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/comic/${subDir}/${assetBundleName}_rip/${assetBundleName}.png`);
}

function findMatchingComics(
    query: string,
    subType: string | undefined,
    deps?: ResourceFetchDeps,
): Array<{ comicId: number; comic: any }> {
    const comics = getMainSlice('comics', deps);
    const q = query.trim();
    if (/^\d+$/.test(q)) {
        const comic = comics[q];
        if (comic && typeof comic === 'object' && comic.assetBundleName) {
            const isFour = String(comic.assetBundleName).startsWith('comic_fourframe_');
            if ((subType === 'fourframe' && !isFour) || (subType === 'singleframe' && isFour)) {
                return [];
            }
            return [{ comicId: Number(q), comic }];
        }
        return [];
    }
    const qLower = q.toLowerCase();
    return Object.entries(comics)
        .filter(([idStr, comic]) => {
            if (!comic || typeof comic !== 'object' || !comic.assetBundleName) return false;
            const isFour = String(comic.assetBundleName).startsWith('comic_fourframe_');
            if (subType === 'fourframe' && !isFour) return false;
            if (subType === 'singleframe' && isFour) return false;
            if (!qLower) return true;
            if (idStr === q) return true;
            const titles = Array.isArray(comic.title) ? comic.title : [];
            const subs = Array.isArray(comic.subTitle) ? comic.subTitle : [];
            return String(comic.assetBundleName).toLowerCase().includes(qLower)
                || titles.some((t: any) => typeof t === 'string' && t.toLowerCase().includes(qLower))
                || subs.some((t: any) => typeof t === 'string' && t.toLowerCase().includes(qLower));
        })
        .map(([id, comic]) => ({ comicId: Number(id), comic }))
        .sort((a, b) => a.comicId - b.comicId);
}

async function handleComicSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const matched = findMatchingComics(parsed.query, parsed.subType, deps);
    if (matched.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的漫画「${parsed.query}」` };
    }
    if (matched.length === 1) {
        const urls = getComicUrls(matched[0].comic.assetBundleName, serverOrder, strictServer);
        const buf = await fetchPngFromUrls(urls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 漫画图片下载失败' };
    }
    const entries: ResourceCatalogEntry[] = matched.map(({ comicId, comic }) => ({
        id: `comic:${comicId}`,
        category: 'comic',
        categoryLabel: CATEGORY_LABELS.comic,
        name: pickLocalizedString(comic.title, serverOrder, comic.assetBundleName),
        subLabel: `漫画 ${comicId}`,
        fetchCommand: `漫画 ${comicId}`,
        previewUrls: getComicUrls(comic.assetBundleName, serverOrder, strictServer),
        layout: 'tall',
    }));
    return { kind: 'list', entries, page: parsed.page, subtitle: parsed.query ? `漫画搜索: ${parsed.query}` : '漫画列表' };
}

function getCardRip(cardId: number): string {
    if (cardId > 90000) return '1800_rip';
    return `${formatNumber(Math.floor(cardId / 50), 4)}_rip`;
}

function getCardAssetUrls(
    cardId: number,
    card: any,
    kind: 'card' | 'trim' | 'icon',
    afterTraining: boolean,
    serverOrder: Server[],
    strictServer: boolean,
): string[] {
    const resName = card?.resourceSetName;
    if (!resName) return [];
    const trainingStr = afterTraining ? '_after_training' : '_normal';
    const available = getAvailableServersFromArray(card?.releasedAt);
    const servers = strictServer
        ? serverOrder
        : dedupeServers([...available, ...serverOrder, ...serverList]);
    if (kind === 'icon') {
        const rip = getCardRip(cardId);
        return servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/thumb/chara/card0${rip}/${resName}${trainingStr}.png`);
    }
    const prefix = kind === 'trim' ? 'trim' : 'card';
    return servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/characters/resourceset/${resName}_rip/${prefix}${trainingStr}.png`);
}

function canCardTrain(cardId: number, card: any): boolean {
    if (cardId === 947) return false;
    const rarity = Number(card?.rarity ?? 0);
    return rarity >= 3;
}

async function handleCardSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const cards = getMainSlice('cards', deps);
    const assetKind: 'card' | 'trim' | 'icon' = parsed.subType === 'trim'
        ? 'trim'
        : parsed.subType === 'icon'
            ? 'icon'
            : 'card';
    let trainingFilter: boolean | null = null;
    let q = parsed.query;
    if (/花前|开花前/.test(q)) {
        trainingFilter = false;
        q = q.replace(/开花前|花前/g, '').trim();
    } else if (/花后|开花后/.test(q)) {
        trainingFilter = true;
        q = q.replace(/开花后|花后/g, '').trim();
    }

    let matchedIds: number[] = [];
    if (/^\d+$/.test(q)) {
        if (cards[q]) matchedIds = [Number(q)];
    } else if (q) {
        const qLower = q.toLowerCase();
        for (const [idStr, card] of Object.entries(cards)) {
            if (!card || typeof card !== 'object') continue;
            const prefixes = Array.isArray(card.prefix) ? card.prefix : [];
            const res = typeof card.resourceSetName === 'string' ? card.resourceSetName : '';
            if (res.toLowerCase().includes(qLower) || prefixes.some((p: any) => typeof p === 'string' && p.toLowerCase().includes(qLower))) {
                matchedIds.push(Number(idStr));
            }
        }
        if (matchedIds.length === 0) {
            try {
                const fuzzy = fuzzySearch(q);
                const bandSet = fuzzy.bandId ? new Set(fuzzy.bandId.map(Number)) : null;
                const charSet = fuzzy.characterId ? new Set(fuzzy.characterId.map(Number)) : null;
                const attrSet = fuzzy.attribute ? new Set(fuzzy.attribute.map(String)) : null;
                const raritySet = fuzzy.rarity ? new Set(fuzzy.rarity.map(Number)) : null;
                if (bandSet || charSet || attrSet || raritySet) {
                    const characters = getMainSlice('characters', deps);
                    for (const [idStr, card] of Object.entries(cards)) {
                        if (!card || typeof card !== 'object') continue;
                        if (charSet && !charSet.has(Number(card.characterId))) continue;
                        if (bandSet) {
                            const charBand = characters[String(card.characterId)]?.bandId;
                            if (!bandSet.has(Number(charBand))) continue;
                        }
                        if (attrSet && !attrSet.has(String(card.attribute))) continue;
                        if (raritySet && !raritySet.has(Number(card.rarity))) continue;
                        matchedIds.push(Number(idStr));
                    }
                }
            } catch {
                // ignore fuzzy search errors
            }
        }
    } else {
        matchedIds = Object.keys(cards).map(Number).filter(Number.isSafeInteger).sort((a, b) => b - a).slice(0, 120);
    }

    matchedIds.sort((a, b) => a - b);
    if (matchedIds.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的卡牌「${parsed.query}」` };
    }

    if (matchedIds.length === 1) {
        const cardId = matchedIds[0];
        const card = cards[String(cardId)];
        const trainable = canCardTrain(cardId, card);
        const states: boolean[] = trainingFilter === false
            ? [false]
            : trainingFilter === true
                ? [trainable]
                : trainable
                    ? [false, true]
                    : [false];
        const buffers: Buffer[] = [];
        for (const st of states) {
            const urls = getCardAssetUrls(cardId, card, assetKind, st, serverOrder, strictServer);
            const buf = await fetchPngFromUrls(urls, deps);
            if (buf) buffers.push(buf);
        }
        return buffers.length > 0 ? { kind: 'images', buffers: dedupeBuffers(buffers) } : { kind: 'error', text: '错误: 卡牌图片下载失败' };
    }

    const cmdWord = assetKind === 'trim' ? '去背' : assetKind === 'icon' ? '卡头' : '卡面';
    const entries: ResourceCatalogEntry[] = matchedIds.map(cardId => {
        const card = cards[String(cardId)];
        const after = trainingFilter === null ? canCardTrain(cardId, card) : (trainingFilter && canCardTrain(cardId, card));
        return {
            id: `card:${assetKind}:${cardId}`,
            category: 'card',
            categoryLabel: CATEGORY_LABELS.card,
            name: pickLocalizedString(card?.prefix, serverOrder, card?.resourceSetName ?? `card_${cardId}`),
            subLabel: `${cmdWord} ${cardId}`,
            fetchCommand: `${cmdWord} ${cardId}${trainingFilter === false ? ' 花前' : trainingFilter === true ? ' 花后' : ''}`,
            previewUrls: getCardAssetUrls(cardId, card, assetKind, after, serverOrder, strictServer),
            layout: assetKind === 'icon' ? 'square' : assetKind === 'trim' ? 'tall' : 'wide',
        };
    });
    return { kind: 'list', entries, page: parsed.page, subtitle: `${cmdWord}搜索: ${q || '最新卡牌'}` };
}

async function fetchCostumeDetailData(costumeId: number, deps?: ResourceFetchDeps): Promise<any | null> {
    if (deps?.getCostumeDetail) {
        return deps.getCostumeDetail(costumeId);
    }
    const fetchApi = deps?.callAPIAndCacheResponse ?? callAPIAndCacheResponse;
    try {
        return await fetchApi(`${Bestdoriurl}/api/costumes/${costumeId}.json`, 600, 2, false, 0);
    } catch {
        return null;
    }
}

async function fetchCostumePngs(
    costumeId: number,
    costume: any,
    mode: 'both' | 'sd' | 'thumb',
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<Buffer[]> {
    const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
    const out: Buffer[] = [];
    if (mode === 'both' || mode === 'thumb') {
        const group = Math.floor(costumeId / 50);
        const urls = servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/thumb/costume/group${group}_rip/${costume.assetBundleName}.png`);
        const thumb = await fetchPngFromUrls(urls, deps);
        if (thumb) out.push(thumb);
    }
    if (mode === 'both' || mode === 'sd') {
        const detail = await fetchCostumeDetailData(costumeId, deps);
        const sdNames: string[] = [];
        if (typeof detail?.sdResourceName === 'string' && detail.sdResourceName.trim()) {
            sdNames.push(detail.sdResourceName.trim());
        }
        const cards = getMainSlice('cards', deps);
        if (Array.isArray(detail?.cards)) {
            for (const cid of detail.cards) {
                const resName = cards[String(cid)]?.resourceSetName;
                if (typeof resName === 'string' && resName.startsWith('res')) {
                    sdNames.push(resName.replace(/^res/, 'sd'));
                }
            }
        }
        if (sdNames.length > 0) {
            const urls = servers.flatMap(s =>
                sdNames.map(sd => `${Bestdoriurl}/assets/${Server[s]}/characters/livesd/${sd}_rip/sdchara.png`),
            );
            const sdBuf = await fetchPngFromUrls(urls, deps);
            if (sdBuf) out.push(sdBuf);
        }
    }
    return dedupeBuffers(out);
}

async function handleCostumeSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const costumes = getMainSlice('costumes', deps);
    const mode: 'both' | 'sd' | 'thumb' = parsed.subType === 'sd' ? 'sd' : /图标|缩略/.test(parsed.query) ? 'thumb' : 'both';
    const q = parsed.query.replace(/图标|缩略图?/g, '').trim();
    const qLower = q.toLowerCase();

    const matched: Array<{ costumeId: number; costume: any }> = [];
    if (/^\d+$/.test(q)) {
        const exact = costumes[q];
        if (exact && typeof exact === 'object' && exact.assetBundleName) {
            matched.push({ costumeId: Number(q), costume: exact });
        }
    } else {
        for (const [idStr, costume] of Object.entries(costumes)) {
            if (!costume || typeof costume !== 'object' || !costume.assetBundleName) continue;
            const descs = Array.isArray(costume.description) ? costume.description : [];
            const match = !qLower
                || String(costume.assetBundleName).toLowerCase().includes(qLower)
                || descs.some((d: any) => typeof d === 'string' && d.toLowerCase().includes(qLower));
            if (match) matched.push({ costumeId: Number(idStr), costume });
        }
        matched.sort((a, b) => a.costumeId - b.costumeId);
    }

    if (matched.length === 1) {
        const bufs = await fetchCostumePngs(matched[0].costumeId, matched[0].costume, mode, serverOrder, strictServer, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 服装图片下载失败' };
    }

    const entries: ResourceCatalogEntry[] = matched.map(({ costumeId, costume }) => {
        const group = Math.floor(costumeId / 50);
        const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
        return {
            id: `costume:${costumeId}`,
            category: 'costume',
            categoryLabel: CATEGORY_LABELS.costume,
            name: pickLocalizedString(costume.description, serverOrder, costume.assetBundleName),
            subLabel: `${mode === 'sd' ? '小人' : '服装'} ${costumeId}`,
            fetchCommand: `${mode === 'sd' ? '小人' : '服装'} ${costumeId}`,
            previewUrls: servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/thumb/costume/group${group}_rip/${costume.assetBundleName}.png`),
            layout: 'square',
        };
    });

    // Also include 3D costume explorer bundles when requested or no direct costume hits
    if (parsed.subType === '3d' || entries.length === 0) {
        const primaryServer = serverOrder[0] ?? Server.jp;
        const leaves = await searchExplorerLeaves(
            primaryServer,
            q,
            ['thumb/costume3ddress', 'thumb/costume3dhairstyle', 'button_costume3d_', 'bili_bottun_costume3d_'],
            deps,
            60,
        );
        for (const leaf of leaves) {
            entries.push({
                id: `costume-exp:${leaf.path}`,
                category: 'costume',
                categoryLabel: CATEGORY_LABELS.costume,
                name: leaf.path.split('/').pop()!,
                subLabel: leaf.path,
                fetchCommand: leaf.path,
                previewUrls: [],
                layout: 'square',
                renderPng: async () => {
                    const files = await getExplorerDirFiles(primaryServer, leaf.path, deps);
                    if (!files?.length) return null;
                    return fetchPngFromUrls([buildExplorerAssetUrl(primaryServer, leaf.path, files[0])], deps);
                },
            });
        }
    }

    if (entries.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的服装「${parsed.query}」` };
    }
    return { kind: 'list', entries, page: parsed.page, subtitle: q ? `服装/SD搜索: ${q}` : '服装列表' };
}

function getCharacterUrls(characterId: number): { icon: string; kv: string; name: string } {
    return {
        icon: `${Bestdoriurl}/res/icon/chara_icon_${characterId}.png`,
        kv: `${Bestdoriurl}/assets/jp/ui/character_kv_image/${formatNumber(characterId, 3)}_rip/image.png`,
        name: `${Bestdoriurl}/assets/jp/character_name_rip/name_top_chr${formatNumber(characterId, 2)}.png`,
    };
}

function findMatchingCharacters(query: string, deps?: ResourceFetchDeps): Array<{ charId: number; char: any }> {
    const characters = getMainSlice('characters', deps);
    const q = query.trim();
    if (/^\d+$/.test(q)) {
        const exact = characters[q];
        return exact && typeof exact === 'object' ? [{ charId: Number(q), char: exact }] : [];
    }
    const qLower = q.toLowerCase();
    const matched: Array<{ charId: number; char: any }> = [];

    for (const [idStr, char] of Object.entries(characters)) {
        if (!char || typeof char !== 'object') continue;
        const id = Number(idStr);
        const names = Array.isArray(char.characterName) ? char.characterName : [];
        const nicknames = Array.isArray(char.nickname) ? char.nickname : [];
        const romaji = BIRTHDAY_ROMAJI_MAP[id];
        const hit = !qLower
            || idStr === q
            || names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower))
            || nicknames.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower))
            || (romaji && (romaji.romaji.includes(qLower) || romaji.aliases.some(a => a.toLowerCase().includes(qLower))));
        if (hit) matched.push({ charId: id, char });
    }
    return matched.sort((a, b) => a.charId - b.charId);
}

async function handleCharacterSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    let sub = parsed.subType;
    let q = parsed.query;
    if (!sub) {
        if (/\b(icon|头像)\b/i.test(q)) { sub = 'icon'; q = q.replace(/\b(icon|头像)\b/gi, '').trim(); }
        else if (/\b(kv|立绘)\b/i.test(q)) { sub = 'kv'; q = q.replace(/\b(kv|立绘)\b/gi, '').trim(); }
        else if (/\b(name|名牌)\b/i.test(q)) { sub = 'name'; q = q.replace(/\b(name|名牌)\b/gi, '').trim(); }
    }
    const matched = findMatchingCharacters(q, deps);
    if (matched.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的角色「${q}」` };
    }
    if (matched.length === 1) {
        const urls = getCharacterUrls(matched[0].charId);
        const targetUrls = sub === 'icon'
            ? [urls.icon]
            : sub === 'kv'
                ? [urls.kv]
                : sub === 'name'
                    ? [urls.name]
                    : [urls.icon, urls.kv, urls.name];
        const bufs: Buffer[] = [];
        for (const u of targetUrls) {
            const b = await fetchPngFromUrls([u], deps);
            if (b) bufs.push(b);
        }
        return bufs.length > 0 ? { kind: 'images', buffers: dedupeBuffers(bufs) } : { kind: 'error', text: '错误: 角色资源下载失败' };
    }
    const entries: ResourceCatalogEntry[] = matched.map(({ charId, char }) => {
        const urls = getCharacterUrls(charId);
        const cmdSuffix = sub ? ` ${sub}` : '';
        return {
            id: `char:${charId}`,
            category: 'character',
            categoryLabel: CATEGORY_LABELS.character,
            name: pickLocalizedString(char.characterName, serverOrder, `角色 ${charId}`),
            subLabel: `角色 ${charId}`,
            fetchCommand: `角色 ${charId}${cmdSuffix}`,
            previewUrls: [sub === 'kv' ? urls.kv : sub === 'name' ? urls.name : urls.icon],
            layout: sub === 'kv' ? 'tall' : 'square',
        };
    });
    return { kind: 'list', entries, page: parsed.page, subtitle: q ? `角色搜索: ${q}` : '角色列表' };
}

function findMatchingBands(query: string, deps?: ResourceFetchDeps): Array<{ bandId: number; band: any }> {
    const bands = getMainSlice('bands', deps);
    const singer = getMainSlice('singer', deps);
    const merged: Record<string, any> = { ...singer, ...bands };
    const q = query.trim();
    if (/^\d+$/.test(q)) {
        const exact = merged[q];
        return exact && typeof exact === 'object' ? [{ bandId: Number(q), band: exact }] : [];
    }
    const qLower = q.toLowerCase();
    const matched: Array<{ bandId: number; band: any }> = [];
    for (const [idStr, band] of Object.entries(merged)) {
        if (!band || typeof band !== 'object') continue;
        const names = Array.isArray(band.bandName) ? band.bandName : [];
        const hit = !qLower
            || idStr === q
            || names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower));
        if (hit) matched.push({ bandId: Number(idStr), band });
    }
    return matched.sort((a, b) => a.bandId - b.bandId);
}

async function fetchBandPngs(
    bandId: number,
    sub: string | undefined,
    serverOrder: Server[],
    deps?: ResourceFetchDeps,
): Promise<Buffer[]> {
    const pad3 = formatNumber(bandId, 3);
    const primaryServer = serverOrder[0] ?? Server.jp;
    const bufs: Buffer[] = [];
    const wantIcon = !sub || sub === 'icon' || sub === 'all';
    const wantLogo = !sub || sub === 'logo' || sub === 'all';
    const wantDir = (kind: string) => sub === kind || sub === 'all';

    if (wantLogo) {
        const logoL = await fetchPngFromUrls([`${Bestdoriurl}/assets/jp/band/logo/${pad3}_rip/logoL.png`], deps);
        const logoS = await fetchPngFromUrls([`${Bestdoriurl}/assets/jp/band/logo/${pad3}_rip/logoS.png`], deps);
        if (logoL) bufs.push(logoL);
        if (logoS) bufs.push(logoS);
    }
    if (wantIcon) {
        if (bandId === AVE_MUJICA_BAND_ID) {
            try {
                const localBuf = await fs.promises.readFile(AVE_MUJICA_ICON_PATH);
                const png = await ensurePngBuffer(localBuf);
                if (png) bufs.push(png);
            } catch {
                // fallback to remote SVG if any
            }
        } else {
            const iconPng = await fetchPngFromUrls([`${Bestdoriurl}/res/icon/band_${bandId}.svg`], deps);
            if (iconPng) bufs.push(iconPng);
        }
    }
    const dirMap: Array<[string, string]> = [
        ['bg', `band/background/${pad3}`],
        ['catchcopy', `band/catchcopy/${pad3}`],
        ['intro', `band/introduction/${pad3}`],
        ['chapter', `band/chapterimage/${pad3}`],
    ];
    for (const [key, dir] of dirMap) {
        if (!wantDir(key)) continue;
        const files = await getExplorerDirFiles(primaryServer, dir, deps);
        if (files) {
            for (const f of files.slice(0, 8)) {
                const b = await fetchPngFromUrls([buildExplorerAssetUrl(primaryServer, dir, f)], deps);
                if (b) bufs.push(b);
            }
        }
    }
    return dedupeBuffers(bufs);
}

async function handleBandSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    let sub = parsed.subType;
    let q = parsed.query;
    const subRe = /\b(logo|icon|bg|catchcopy|intro|chapter|all)\b|图标|背景|标语|简介|章节|全部/i;
    const m = q.match(subRe);
    if (!sub && m) {
        const w = m[0].toLowerCase();
        sub = w === '图标' ? 'icon'
            : w === '背景' ? 'bg'
                : w === '标语' ? 'catchcopy'
                    : w === '简介' ? 'intro'
                        : w === '章节' ? 'chapter'
                            : w === '全部' ? 'all'
                                : w;
        q = q.replace(m[0], '').trim();
    }

    const matched = findMatchingBands(q, deps);
    if (matched.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的乐队「${q}」` };
    }
    if (matched.length === 1) {
        const bufs = await fetchBandPngs(matched[0].bandId, sub, serverOrder, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 乐队资源下载失败' };
    }
    const entries: ResourceCatalogEntry[] = matched.map(({ bandId, band }) => ({
        id: `band:${bandId}`,
        category: 'band',
        categoryLabel: CATEGORY_LABELS.band,
        name: pickLocalizedString(band.bandName, serverOrder, `乐队 ${bandId}`),
        subLabel: `乐队 ${bandId}`,
        fetchCommand: `乐队 ${bandId}${sub ? ` ${sub}` : ''}`,
        previewUrls: [`${Bestdoriurl}/assets/jp/band/logo/${formatNumber(bandId, 3)}_rip/logoL.png`],
        layout: 'wide',
    }));
    return { kind: 'list', entries, page: parsed.page, subtitle: q ? `乐队搜索: ${q}` : '乐队列表' };
}

async function fetchEventPngs(
    eventId: number,
    event: any,
    sub: string | undefined,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<Buffer[]> {
    const bundle = event?.assetBundleName;
    if (!bundle) return [];
    const available = getAvailableServersFromArray(event?.startAt);
    const servers = strictServer
        ? serverOrder
        : dedupeServers([...serverOrder.filter(s => available.includes(s)), ...available, ...serverOrder, ...serverList]);
    const bufs: Buffer[] = [];
    const want = (part: string) => !sub || sub === 'all' || sub === part;

    if (want('banner')) {
        const urls = servers.flatMap(s => [
            `${Bestdoriurl}/assets/${Server[s]}/event/${bundle}/images_rip/banner.png`,
            ...(event?.bannerAssetBundleName ? [`${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${event.bannerAssetBundleName}.png`] : []),
        ]);
        const b = await fetchPngFromUrls(urls, deps);
        if (b) bufs.push(b);
    }
    if (want('logo')) {
        const b = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/event/${bundle}/images_rip/logo.png`), deps);
        if (b) bufs.push(b);
    }
    if (want('bg')) {
        const b = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/event/${bundle}/topscreen_rip/bg_eventtop.png`), deps);
        if (b) bufs.push(b);
    }
    if (want('trim')) {
        const b = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/event/${bundle}/topscreen_rip/trim_eventtop.png`), deps);
        if (b) bufs.push(b);
    }
    if (sub === 'slide' || sub === 'all') {
        let slideFound = false;
        for (const s of servers) {
            const files = await getExplorerDirFiles(s, `event/${bundle}/slide`, deps);
            if (files && files.length > 0) {
                for (const f of files.slice(0, 10)) {
                    const b = await fetchPngFromUrls([buildExplorerAssetUrl(s, `event/${bundle}/slide`, f)], deps);
                    if (b) { bufs.push(b); slideFound = true; }
                }
                if (slideFound) break;
            }
        }
        if (!slideFound && sub === 'slide') {
            for (let i = 1; i <= 10; i++) {
                const b = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/event/${bundle}/slide_rip/rule${i}.png`), deps);
                if (!b) break;
                bufs.push(b);
            }
        }
    }
    if (sub === 'team' || !sub || sub === 'all') {
        const detail = await fetchEventDetailData(eventId, deps);
        const entries = detail?.teamList?.entries;
        if (Array.isArray(entries)) {
            for (const entry of entries) {
                const iconName = entry?.iconFileName;
                if (typeof iconName === 'string' && iconName.trim()) {
                    const b = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/event/${bundle}/images_rip/${iconName}.png`), deps);
                    if (b) bufs.push(b);
                }
            }
        }
    }
    return dedupeBuffers(bufs);
}

async function handleEventSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const events = getMainSlice('events', deps);
    let sub = parsed.subType;
    let q = parsed.query;
    const subMatch = q.match(/\b(banner|logo|bg|trim|slide|team|all)\b|横幅|背景|立绘|规则|队标|全部/i);
    if (!sub && subMatch) {
        const w = subMatch[0].toLowerCase();
        sub = w === '横幅' ? 'banner'
            : w === '背景' ? 'bg'
                : w === '立绘' ? 'trim'
                    : w === '规则' ? 'slide'
                        : w === '队标' ? 'team'
                            : w === '全部' ? 'all'
                                : w;
        q = q.replace(subMatch[0], '').trim();
    }

    const mainServer = parsed.serverOverride ?? serverOrder[0] ?? globalDefaultServer[0];
    const resolvedId = q ? await resolveEventIdToken(q, mainServer, deps) : null;
    if (resolvedId !== null && events[String(resolvedId)]) {
        const bufs = await fetchEventPngs(resolvedId, events[String(resolvedId)], sub, serverOrder, strictServer, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 活动资源下载失败' };
    }

    const qLower = q.toLowerCase();
    const matched = Object.entries(events)
        .filter(([idStr, ev]) => {
            if (!ev || typeof ev !== 'object') return false;
            if (!qLower) return true;
            if (idStr === q) return true;
            const names = Array.isArray(ev.eventName) ? ev.eventName : [];
            return String(ev.assetBundleName ?? '').toLowerCase().includes(qLower)
                || names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower))
                || (typeof ev.nickname === 'string' && ev.nickname.toLowerCase().includes(qLower));
        })
        .map(([id, ev]) => ({ eventId: Number(id), ev }))
        .sort((a, b) => b.eventId - a.eventId);

    if (matched.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的活动「${q}」` };
    }
    if (matched.length === 1) {
        const bufs = await fetchEventPngs(matched[0].eventId, matched[0].ev, sub, serverOrder, strictServer, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 活动资源下载失败' };
    }
    const entries: ResourceCatalogEntry[] = matched.map(({ eventId, ev }) => ({
        id: `event:${eventId}`,
        category: 'event',
        categoryLabel: CATEGORY_LABELS.event,
        name: pickLocalizedString(ev.eventName, serverOrder, `活动 ${eventId}`),
        subLabel: `活动 ${eventId}`,
        fetchCommand: `活动 ${eventId}${sub ? ` ${sub}` : ''}`,
        previewUrls: serverOrder.flatMap(s => [
            `${Bestdoriurl}/assets/${Server[s]}/event/${ev.assetBundleName}/images_rip/banner.png`,
            ...(ev.bannerAssetBundleName ? [`${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${ev.bannerAssetBundleName}.png`] : []),
        ]),
        layout: 'wide',
    }));
    return { kind: 'list', entries, page: parsed.page, subtitle: q ? `活动搜索: ${q}` : '活动列表' };
}

async function fetchGachaPngs(
    gacha: any,
    sub: string | undefined,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<Buffer[]> {
    const resName = gacha?.resourceName;
    const available = getAvailableServersFromArray(gacha?.publishedAt);
    const servers = strictServer
        ? serverOrder
        : dedupeServers([...serverOrder.filter(s => available.includes(s)), ...available, ...serverOrder, ...serverList]);
    const bufs: Buffer[] = [];
    const want = (part: string) => !sub || sub === 'all' || sub === part;

    if (want('banner') && gacha?.bannerAssetBundleName) {
        const b = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${gacha.bannerAssetBundleName}.png`), deps);
        if (b) bufs.push(b);
    }
    if (resName && (want('logo') || want('bg'))) {
        if (!sub || sub === 'all') {
            let loadedAny = false;
            for (const s of servers) {
                const files = await getExplorerDirFiles(s, `gacha/screen/${resName}`, deps);
                if (files && files.length > 0) {
                    for (const f of files.slice(0, 8)) {
                        const b = await fetchPngFromUrls([buildExplorerAssetUrl(s, `gacha/screen/${resName}`, f)], deps);
                        if (b) { bufs.push(b); loadedAny = true; }
                    }
                    if (loadedAny) break;
                }
            }
            if (!loadedAny) {
                const logo = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${resName}_rip/logo.png`), deps);
                const bg = await fetchPngFromUrls(servers.flatMap(s => [
                    `${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${resName}_rip/bg.png`,
                    `${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${resName}_rip/bg1.png`,
                ]), deps);
                if (logo) bufs.push(logo);
                if (bg) bufs.push(bg);
            }
        } else {
            if (want('logo')) {
                const logo = await fetchPngFromUrls(servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${resName}_rip/logo.png`), deps);
                if (logo) bufs.push(logo);
            }
            if (want('bg')) {
                const bg = await fetchPngFromUrls(servers.flatMap(s => [
                    `${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${resName}_rip/bg.png`,
                    `${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${resName}_rip/bg1.png`,
                ]), deps);
                if (bg) bufs.push(bg);
            }
        }
    }
    return dedupeBuffers(bufs);
}

async function handleGachaSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const gachas = getMainSlice('gacha', deps);
    let sub = parsed.subType;
    let q = parsed.query;
    const subMatch = q.match(/\b(banner|logo|bg|all)\b|横幅|背景|全部/i);
    if (!sub && subMatch) {
        const w = subMatch[0].toLowerCase();
        sub = w === '横幅' ? 'banner' : w === '背景' ? 'bg' : w === '全部' ? 'all' : w;
        q = q.replace(subMatch[0], '').trim();
    }
    if (/^\d+$/.test(q) && gachas[q] && typeof gachas[q] === 'object') {
        const bufs = await fetchGachaPngs(gachas[q], sub, serverOrder, strictServer, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 卡池资源下载失败' };
    }
    const qLower = q.toLowerCase();
    const matched = Object.entries(gachas)
        .filter(([idStr, g]) => {
            if (!g || typeof g !== 'object') return false;
            if (!qLower) return true;
            if (idStr === q) return true;
            const names = Array.isArray(g.gachaName) ? g.gachaName : [];
            return String(g.resourceName ?? '').toLowerCase().includes(qLower)
                || String(g.bannerAssetBundleName ?? '').toLowerCase().includes(qLower)
                || names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower));
        })
        .map(([id, g]) => ({ gachaId: Number(id), g }))
        .sort((a, b) => b.gachaId - a.gachaId);

    if (matched.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的卡池「${q}」` };
    }
    if (matched.length === 1) {
        const bufs = await fetchGachaPngs(matched[0].g, sub, serverOrder, strictServer, deps);
        return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 卡池资源下载失败' };
    }
    const entries: ResourceCatalogEntry[] = matched.map(({ gachaId, g }) => ({
        id: `gacha:${gachaId}`,
        category: 'gacha',
        categoryLabel: CATEGORY_LABELS.gacha,
        name: pickLocalizedString(g.gachaName, serverOrder, g.resourceName ?? `卡池 ${gachaId}`),
        subLabel: `卡池 ${gachaId}`,
        fetchCommand: `卡池 ${gachaId}${sub ? ` ${sub}` : ''}`,
        previewUrls: serverOrder.flatMap(s => [
            ...(g.bannerAssetBundleName ? [`${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${g.bannerAssetBundleName}.png`] : []),
            ...(g.resourceName ? [`${Bestdoriurl}/assets/${Server[s]}/gacha/screen/${g.resourceName}_rip/logo.png`] : []),
        ]),
        layout: 'wide',
    }));
    return { kind: 'list', entries, page: parsed.page, subtitle: q ? `卡池搜索: ${q}` : '卡池列表' };
}

function expandBirthdayKeyword(query: string): string {
    const qLower = query.trim().toLowerCase();
    for (const info of Object.values(BIRTHDAY_ROMAJI_MAP)) {
        if (info.aliases.some(a => a.toLowerCase() === qLower)) {
            return info.romaji;
        }
    }
    return query;
}

async function handleExplorerPath(
    explorerPath: string,
    page: number,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const sanitized = sanitizeExplorerPath(explorerPath);
    if (sanitized.ok === false) {
        return { kind: 'error', text: sanitized.error };
    }
    const excl = isExcludedExplorerPath(sanitized.path);
    if (excl.excluded) {
        return { kind: 'excluded', reason: excl.reason, text: formatExclusionMessage(excl.reason) };
    }
    const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, Server.jp, Server.cn, ...serverList]);

    // Specific PNG file requested
    if (sanitized.fileName) {
        if (!/\.png$/i.test(sanitized.fileName)) {
            return { kind: 'error', text: `错误: 「找资源」仅支持 PNG 图片资源，不支持 ${sanitized.fileName}` };
        }
        const urls = servers.map(s => buildExplorerAssetUrl(s, sanitized.dirPath, sanitized.fileName!));
        const buf = await fetchPngFromUrls(urls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: `没有找到资源文件「${sanitized.path}」` };
    }

    // Browse directory or leaf
    for (const s of servers) {
        const node = await inspectExplorerNode(s, sanitized.dirPath, deps);
        if (node.kind === 'missing') continue;

        if (node.kind === 'dir') {
            const pageSize = 40;
            const totalPages = Math.max(1, Math.ceil(node.children.length / pageSize));
            if (page > totalPages) {
                return { kind: 'error', text: `错误: 页码超出范围（共 ${totalPages} 页）` };
            }
            const slice = node.children.slice((page - 1) * pageSize, page * pageSize);
            const title = node.path ? `资源目录: ${node.path}（${Server[s].toUpperCase()}）` : `资源根目录（${Server[s].toUpperCase()}）`;
            const lines = [
                `【${title}】共 ${node.children.length} 项（第 ${page}/${totalPages} 页）：`,
                ...slice.map(ch =>
                    ch.kind === 'dir'
                        ? `📁 ${ch.name}/（${ch.leafCount} 个资源包）`
                        : `🖼️ ${ch.name}（${ch.fileCount ?? 0} 个文件）`,
                ),
                `提示: 发送「找资源 浏览 <完整路径>」继续浏览，或「找资源 <路径/文件名.png>」直接下载。${totalPages > 1 ? ` 翻页：-p ${Math.min(page + 1, totalPages)}` : ''}`,
            ];
            return { kind: 'directory', text: lines.join('\n') };
        }

        if (node.kind === 'leaf') {
            if (node.files.length === 0) {
                return { kind: 'error', text: `没有在「${node.path}」找到可用的 PNG 图片` };
            }
            if (node.files.length <= 6) {
                const bufs: Buffer[] = [];
                for (const file of node.files) {
                    const b = await fetchPngFromUrls([buildExplorerAssetUrl(s, node.path, file)], deps);
                    if (b) bufs.push(b);
                }
                return bufs.length > 0 ? { kind: 'images', buffers: dedupeBuffers(bufs) } : { kind: 'error', text: `错误: 资源「${node.path}」下载失败` };
            }
            const entries: ResourceCatalogEntry[] = node.files.map(file => ({
                id: `leaf:${node.path}/${file}`,
                category: 'explorer',
                categoryLabel: CATEGORY_LABELS.explorer,
                name: file.replace(/\.png$/i, ''),
                subLabel: node.path,
                fetchCommand: `${node.path}/${file}`,
                previewUrls: [buildExplorerAssetUrl(s, node.path, file)],
                layout: /banner|logo|bg|title|degree/i.test(node.path) ? 'wide' : 'square',
                serverTag: Server[s].toUpperCase(),
            }));
            return { kind: 'list', entries, page, subtitle: `${node.path} (${Server[s].toUpperCase()})` };
        }
    }

    return { kind: 'error', text: `没有找到资源目录「${sanitized.path}」` };
}

async function handleExplorerCategorySearch(
    category: ResourceCategory,
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const primaryServer = serverOrder[0] ?? Server.jp;
    let q = parsed.query.trim();
    if (category === 'birthday' && q) {
        q = expandBirthdayKeyword(q);
    }

    // Curated UI icons & card frames
    if (category === 'ui') {
        const qLower = q.toLowerCase();
        const curatedHits = CURATED_UI_RES.filter(item => {
            if (parsed.subType && item.group !== parsed.subType) return false;
            if (!qLower) return true;
            return item.id.toLowerCase().includes(qLower)
                || item.name.toLowerCase().includes(qLower)
                || item.keywords.some(k => k.toLowerCase().includes(qLower));
        });
        if (parsed.subType === 'attribute' || parsed.subType === 'server' || parsed.subType === 'frame') {
            if (curatedHits.length === 0) return { kind: 'error', text: `没有找到符合条件的图标「${q}」` };
            if (curatedHits.length === 1) {
                const buf = await fetchPngFromUrls([curatedHits[0].url], deps);
                return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 图标下载失败' };
            }
            return {
                kind: 'list',
                entries: curatedHits.map(item => ({
                    id: `ui:${item.id}`,
                    category: 'ui',
                    categoryLabel: CATEGORY_LABELS.ui,
                    name: item.name,
                    subLabel: item.id,
                    fetchCommand: `图标 ${item.id}`,
                    previewUrls: [item.url],
                    layout: 'square',
                })),
                page: parsed.page,
                subtitle: CATEGORY_LABELS.ui,
            };
        }
        if (curatedHits.length === 1 && qLower) {
            const buf = await fetchPngFromUrls([curatedHits[0].url], deps);
            if (buf) return { kind: 'images', buffers: [buf] };
        }
    }

    // Login campaigns text match inside banner category
    const entries: ResourceCatalogEntry[] = [];
    if (category === 'ui' && !parsed.subType) {
        const qLower = q.toLowerCase();
        for (const item of CURATED_UI_RES) {
            if (qLower && !item.id.toLowerCase().includes(qLower) && !item.name.toLowerCase().includes(qLower) && !item.keywords.some(k => k.toLowerCase().includes(qLower))) {
                continue;
            }
            entries.push({
                id: `ui:${item.id}`,
                category: 'ui',
                categoryLabel: CATEGORY_LABELS.ui,
                name: item.name,
                subLabel: item.id,
                fetchCommand: `图标 ${item.id}`,
                previewUrls: [item.url],
                layout: 'square',
            });
        }
    }

    if (category === 'banner' && parsed.subType === 'login') {
        const campaigns = getMainSlice('loginCampaigns', deps);
        if (/^\d+$/.test(q)) {
            const camp = campaigns[q];
            const bundles = Array.isArray(camp?.assetBundleName) ? camp.assetBundleName.filter(Boolean) : [];
            if (bundles.length > 0) {
                const servers = strictServer ? serverOrder : dedupeServers([...serverOrder, ...serverList]);
                const urls = bundles.flatMap((bundle: any) =>
                    servers.map(s => `${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${String(bundle)}.png`),
                );
                const buf = await fetchPngFromUrls(urls, deps);
                return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: `错误: 登录活动 ${q} 横幅下载失败` };
            }
        }
        const qLower = q.toLowerCase();
        for (const [idStr, camp] of Object.entries(campaigns)) {
            if (!camp || typeof camp !== 'object') continue;
            const bundles = Array.isArray(camp.assetBundleName) ? camp.assetBundleName.filter(Boolean) : [];
            if (bundles.length === 0) continue;
            const captions = Array.isArray(camp.caption) ? camp.caption : [];
            const hit = !qLower
                || idStr === q
                || bundles.some((b: any) => typeof b === 'string' && b.toLowerCase().includes(qLower))
                || captions.some((c: any) => typeof c === 'string' && c.toLowerCase().includes(qLower));
            if (!hit) continue;
            const bundle = String(bundles[0]);
            entries.push({
                id: `login:${idStr}`,
                category: 'banner',
                categoryLabel: CATEGORY_LABELS.banner,
                name: pickLocalizedString(captions, serverOrder, bundle),
                subLabel: `登录活动 ${idStr}`,
                fetchCommand: `homebanner/${bundle}.png`,
                previewUrls: serverOrder.map(s => `${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${bundle}.png`),
                layout: 'wide',
            });
        }
    }

    if (category === 'explorer' && !q) {
        return handleExplorerPath('', parsed.page, serverOrder, strictServer, deps);
    }

    const prefixes = EXPLORER_CATEGORY_PREFIXES[category];
    const leaves = await searchExplorerLeaves(primaryServer, q, prefixes, deps, 120);
    for (const leaf of leaves) {
        const name = leaf.path.split('/').pop()!;
        entries.push({
            id: `exp:${leaf.path}`,
            category,
            categoryLabel: CATEGORY_LABELS[category],
            name,
            subLabel: leaf.path,
            fetchCommand: leaf.path,
            previewUrls: [],
            layout: CATEGORY_LAYOUTS[category],
            renderPng: async () => {
                const files = await getExplorerDirFiles(primaryServer, leaf.path, deps);
                if (!files?.length) return null;
                const preferred = files.find(f => /logo|banner|title_bg|image\.png/i.test(f)) ?? files[0];
                return fetchPngFromUrls([buildExplorerAssetUrl(primaryServer, leaf.path, preferred)], deps);
            },
        });
    }

    if (entries.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的${CATEGORY_LABELS[category]}「${parsed.query}」` };
    }
    if (entries.length === 1) {
        const only = entries[0];
        if (only.id.startsWith('exp:')) {
            return handleExplorerPath(only.fetchCommand, 1, serverOrder, strictServer, deps);
        }
        const buf = only.renderPng ? await only.renderPng() : await fetchPngFromUrls(only.previewUrls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 资源下载失败' };
    }
    return {
        kind: 'list',
        entries,
        page: parsed.page,
        subtitle: q ? `${CATEGORY_LABELS[category]}: ${q}` : CATEGORY_LABELS[category],
    };
}

async function handleGlobalSearch(
    parsed: Extract<ParsedResourceQuery, { kind: 'search' }>,
    serverOrder: Server[],
    strictServer: boolean,
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const q = parsed.query.trim();
    if (!q) {
        return { kind: 'guide', text: RESOURCE_GUIDE_TEXT };
    }
    const qLower = q.toLowerCase();

    // 1. Exact asset filename/prefix shortcuts
    if (/^ani_degree_/i.test(q)) {
        const degs = findMatchingDegrees(q, deps);
        if (degs.length === 1) {
            const bufs = await fetchDegreePngs(degs[0].degreeId, degs[0].degree, serverOrder, strictServer, false, deps);
            if (bufs.length > 0) return { kind: 'images', buffers: bufs };
        }
        for (const s of serverOrder) {
            const png = await fetchAnimatedDegreeFrame0Png(q, s, deps);
            if (png) return { kind: 'images', buffers: [png] };
        }
    }
    if (/^degree\d+/i.test(q)) {
        const degs = findMatchingDegrees(q, deps);
        if (degs.length === 1) {
            const bufs = await fetchDegreePngs(degs[0].degreeId, degs[0].degree, serverOrder, strictServer, false, deps);
            if (bufs.length > 0) return { kind: 'images', buffers: bufs };
        }
    }
    if (/^deco_pins/i.test(q)) {
        const pins = findMatchingPins(q, deps);
        if (pins.length === 1) {
            const buf = await fetchPngFromUrls(getPinUrls(pins[0].pin.assetBundleName, serverOrder, strictServer), deps);
            if (buf) return { kind: 'images', buffers: [buf] };
        }
    }
    if (/^comic_/i.test(q)) {
        const comics = findMatchingComics(q, undefined, deps);
        if (comics.length === 1) {
            const buf = await fetchPngFromUrls(getComicUrls(comics[0].comic.assetBundleName, serverOrder, strictServer), deps);
            if (buf) return { kind: 'images', buffers: [buf] };
        }
    }
    if (/^areaItemRes/i.test(q)) {
        const res = await handleAreaItemSearch({ ...parsed, category: 'areaitem' }, serverOrder, strictServer, deps);
        if (res.kind !== 'error') return res;
    }
    if (/^(?:boostdrink_|material\d|gachaTicket|skillticket_|practiceTicket|miracleTicket|icon_eventbadge_)/i.test(q)) {
        const res = await handleItemSearch({ ...parsed, category: 'item' }, serverOrder, strictServer, deps);
        if (res.kind !== 'error') return res;
    }
    if (/^name_top_chr\d+/i.test(q)) {
        const fname = q.endsWith('.png') ? q : `${q}.png`;
        const buf = await fetchPngFromUrls([`${Bestdoriurl}/assets/jp/character_name_rip/${fname}`], deps);
        if (buf) return { kind: 'images', buffers: [buf] };
    }

    // 2. Cross-category aggregation (cap 18 per category so every matching category is visible)
    const PER_CATEGORY_CAP = 18;
    const allEntries: ResourceCatalogEntry[] = [];
    const pushCapped = (items: ResourceCatalogEntry[]) => {
        allEntries.push(...items.slice(0, PER_CATEGORY_CAP));
    };

    // Songs
    const songs = findMatchingSongs(q, deps);
    if (songs.length > 0) {
        pushCapped(buildSongEntries(songs, serverOrder, strictServer));
    }

    // Degrees
    const degs = findMatchingDegrees(q, deps);
    if (degs.length > 0) {
        pushCapped(degs.slice(0, PER_CATEGORY_CAP).map(m => buildDegreeEntry(m.degreeId, m.degree, serverOrder, strictServer, deps)));
    }

    // Pins
    const pins = findMatchingPins(q, deps);
    if (pins.length > 0) {
        pushCapped(pins.slice(0, PER_CATEGORY_CAP).map(({ pinId, pin }) => ({
            id: `pin:${pinId}`,
            category: 'pin',
            categoryLabel: CATEGORY_LABELS.pin,
            name: pickLocalizedString(pin.decoPinsName, serverOrder, pin.assetBundleName),
            subLabel: `别针 ${pinId}`,
            fetchCommand: `别针 ${pinId}`,
            previewUrls: getPinUrls(pin.assetBundleName, serverOrder, strictServer),
            layout: 'square',
        })));
    }

    // Items (structured + curated + explorer)
    const itemEntries = await buildAllItemEntries(q, undefined, serverOrder, strictServer, deps);
    if (itemEntries.length > 0) {
        pushCapped(itemEntries);
    }

    // AreaItems
    const areaItems = getMainSlice('areaItems', deps);
    const aiEntries: ResourceCatalogEntry[] = [];
    for (const [idStr, item] of Object.entries(areaItems)) {
        if (!item || typeof item !== 'object') continue;
        const names = Array.isArray(item.areaItemName) ? item.areaItemName : [];
        if (idStr === q || names.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower))) {
            const id = Number(idStr);
            aiEntries.push({
                id: `areaitem:${id}`,
                category: 'areaitem',
                categoryLabel: CATEGORY_LABELS.areaitem,
                name: pickLocalizedString(item.areaItemName, serverOrder, `区域道具 ${id}`),
                subLabel: `区域道具 ${id}`,
                fetchCommand: `区域道具 ${id}`,
                previewUrls: getAreaItemUrls(id, serverOrder, strictServer),
                layout: 'square',
            });
        }
    }
    pushCapped(aiEntries);

    // Comics
    const comics = findMatchingComics(q, undefined, deps);
    if (comics.length > 0) {
        pushCapped(comics.slice(0, PER_CATEGORY_CAP).map(({ comicId, comic }) => ({
            id: `comic:${comicId}`,
            category: 'comic',
            categoryLabel: CATEGORY_LABELS.comic,
            name: pickLocalizedString(comic.title, serverOrder, comic.assetBundleName),
            subLabel: `漫画 ${comicId}`,
            fetchCommand: `漫画 ${comicId}`,
            previewUrls: getComicUrls(comic.assetBundleName, serverOrder, strictServer),
            layout: 'tall',
        })));
    }

    // Characters & Bands
    const chars = findMatchingCharacters(q, deps);
    if (chars.length > 0) {
        pushCapped(chars.slice(0, PER_CATEGORY_CAP).map(({ charId, char }) => ({
            id: `char:${charId}`,
            category: 'character',
            categoryLabel: CATEGORY_LABELS.character,
            name: pickLocalizedString(char.characterName, serverOrder, `角色 ${charId}`),
            subLabel: `角色 ${charId}`,
            fetchCommand: `角色 ${charId}`,
            previewUrls: [getCharacterUrls(charId).icon],
            layout: 'square',
        })));
    }
    const bands = findMatchingBands(q, deps);
    if (bands.length > 0) {
        pushCapped(bands.slice(0, PER_CATEGORY_CAP).map(({ bandId, band }) => ({
            id: `band:${bandId}`,
            category: 'band',
            categoryLabel: CATEGORY_LABELS.band,
            name: pickLocalizedString(band.bandName, serverOrder, `乐队 ${bandId}`),
            subLabel: `乐队 ${bandId}`,
            fetchCommand: `乐队 ${bandId}`,
            previewUrls: [`${Bestdoriurl}/assets/jp/band/logo/${formatNumber(bandId, 3)}_rip/logoL.png`],
            layout: 'wide',
        })));
    }

    // Curated UI icons
    const uiHits = CURATED_UI_RES.filter(item =>
        item.id.toLowerCase().includes(qLower)
        || item.name.toLowerCase().includes(qLower)
        || item.keywords.some(k => k.toLowerCase().includes(qLower)),
    );
    pushCapped(uiHits.map(item => ({
        id: `ui:${item.id}`,
        category: 'ui',
        categoryLabel: CATEGORY_LABELS.ui,
        name: item.name,
        subLabel: item.id,
        fetchCommand: `图标 ${item.id}`,
        previewUrls: [item.url],
        layout: 'square',
    })));

    // Events & Gachas
    const events = getMainSlice('events', deps);
    const evHits = Object.entries(events)
        .filter(([idStr, ev]) => ev && typeof ev === 'object' && (idStr === q || (Array.isArray(ev.eventName) && ev.eventName.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower)))))
        .slice(0, PER_CATEGORY_CAP);
    pushCapped(evHits.map(([idStr, ev]) => ({
        id: `event:${idStr}`,
        category: 'event',
        categoryLabel: CATEGORY_LABELS.event,
        name: pickLocalizedString(ev.eventName, serverOrder, `活动 ${idStr}`),
        subLabel: `活动 ${idStr}`,
        fetchCommand: `活动 ${idStr}`,
        previewUrls: serverOrder.map(s => `${Bestdoriurl}/assets/${Server[s]}/event/${ev.assetBundleName}/images_rip/banner.png`),
        layout: 'wide',
    })));

    const gachas = getMainSlice('gacha', deps);
    const gachaHits = Object.entries(gachas)
        .filter(([idStr, g]) => g && typeof g === 'object' && (idStr === q || (Array.isArray(g.gachaName) && g.gachaName.some((n: any) => typeof n === 'string' && n.toLowerCase().includes(qLower)))))
        .slice(0, PER_CATEGORY_CAP);
    pushCapped(gachaHits.map(([idStr, g]) => ({
        id: `gacha:${idStr}`,
        category: 'gacha',
        categoryLabel: CATEGORY_LABELS.gacha,
        name: pickLocalizedString(g.gachaName, serverOrder, `卡池 ${idStr}`),
        subLabel: `卡池 ${idStr}`,
        fetchCommand: `卡池 ${idStr}`,
        previewUrls: g.bannerAssetBundleName
            ? serverOrder.map(s => `${Bestdoriurl}/assets/${Server[s]}/homebanner_rip/${g.bannerAssetBundleName}.png`)
            : [],
        layout: 'wide',
    })));

    // Explorer leaves fallback (if query looks ASCII or few structured hits)
    if (allEntries.length < 10) {
        const primaryServer = serverOrder[0] ?? Server.jp;
        const leaves = await searchExplorerLeaves(primaryServer, q, undefined, deps, 20);
        for (const leaf of leaves) {
            const name = leaf.path.split('/').pop()!;
            allEntries.push({
                id: `exp:${leaf.path}`,
                category: 'explorer',
                categoryLabel: CATEGORY_LABELS.explorer,
                name,
                subLabel: leaf.path,
                fetchCommand: leaf.path,
                previewUrls: [],
                layout: 'square',
                renderPng: async () => {
                    const files = await getExplorerDirFiles(primaryServer, leaf.path, deps);
                    if (!files?.length) return null;
                    return fetchPngFromUrls([buildExplorerAssetUrl(primaryServer, leaf.path, files[0])], deps);
                },
            });
        }
    }

    if (allEntries.length === 0) {
        return { kind: 'error', text: `没有找到符合条件的资源「${q}」\n可发送「找资源」查看所有分类或「找资源 目录」浏览全站资源` };
    }

    // Single hit -> return PNG directly!
    if (allEntries.length === 1) {
        const only = allEntries[0];
        if (only.category === 'jacket') {
            const id = Number(only.id.split(':')[1]);
            const song = getMainSlice('songs', deps)[String(id)];
            const bufs = await fetchSongJacketBuffers(id, song, serverOrder, strictServer, deps);
            return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 专辑封面下载失败' };
        }
        if (only.category === 'degree') {
            const id = Number(only.id.split(':')[1]);
            const degree = getMainSlice('degrees', deps)[String(id)];
            const bufs = await fetchDegreePngs(id, degree, serverOrder, strictServer, false, deps);
            return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 牌子图片下载失败' };
        }
        if (only.category === 'character') {
            const id = Number(only.id.split(':')[1]);
            const urls = getCharacterUrls(id);
            const bufs: Buffer[] = [];
            for (const u of [urls.icon, urls.kv, urls.name]) {
                const b = await fetchPngFromUrls([u], deps);
                if (b) bufs.push(b);
            }
            return bufs.length > 0 ? { kind: 'images', buffers: dedupeBuffers(bufs) } : { kind: 'error', text: '错误: 角色资源下载失败' };
        }
        if (only.category === 'band') {
            const id = Number(only.id.split(':')[1]);
            const bufs = await fetchBandPngs(id, undefined, serverOrder, deps);
            return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 乐队资源下载失败' };
        }
        if (only.category === 'event') {
            const id = Number(only.id.split(':')[1]);
            const bufs = await fetchEventPngs(id, events[String(id)], undefined, serverOrder, strictServer, deps);
            return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 活动资源下载失败' };
        }
        if (only.category === 'gacha') {
            const id = Number(only.id.split(':')[1]);
            const bufs = await fetchGachaPngs(gachas[String(id)], undefined, serverOrder, strictServer, deps);
            return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 卡池资源下载失败' };
        }
        if (only.id.startsWith('exp:')) {
            return handleExplorerPath(only.fetchCommand, 1, serverOrder, strictServer, deps);
        }
        const buf = only.renderPng ? await only.renderPng() : await fetchPngFromUrls(only.previewUrls, deps);
        return buf ? { kind: 'images', buffers: [buf] } : { kind: 'error', text: '错误: 资源下载失败' };
    }

    return {
        kind: 'list',
        entries: allEntries,
        page: parsed.page,
        subtitle: `资源搜索: ${q}`,
    };
}

export async function resolveResourceQuery(
    rawText: string,
    options: {
        mainServer?: Server;
        displayedServerList?: Server[];
        explicitServer?: Server;
        explicitPage?: number;
    } = {},
    deps?: ResourceFetchDeps,
): Promise<ResourceResolveResult> {
    const parsed = parseResourceQuery(rawText, options.explicitServer, options.explicitPage);
    if (parsed.kind === 'guide') {
        return { kind: 'guide', text: RESOURCE_GUIDE_TEXT };
    }
    if (parsed.kind === 'excluded' || parsed.kind === 'error') {
        return parsed;
    }

    const strictServer = parsed.serverOverride !== undefined;
    const serverOrder = buildServerOrder(options.mainServer, options.displayedServerList, parsed.serverOverride);

    if (parsed.explorerPath !== undefined) {
        return handleExplorerPath(parsed.explorerPath, parsed.page, serverOrder, strictServer, deps);
    }

    switch (parsed.category) {
        case 'jacket': {
            const matched = findMatchingSongs(parsed.query, deps);
            if (matched.length === 0) {
                return { kind: 'error', text: `没有找到符合条件的歌曲「${parsed.query}」` };
            }
            if (matched.length === 1) {
                const bufs = await fetchSongJacketBuffers(matched[0].songId, matched[0].song, serverOrder, strictServer, deps);
                return bufs.length > 0 ? { kind: 'images', buffers: bufs } : { kind: 'error', text: '错误: 专辑封面下载失败' };
            }
            return {
                kind: 'list',
                entries: buildSongEntries(matched, serverOrder, strictServer),
                page: parsed.page,
                subtitle: parsed.query ? `专辑封面: ${parsed.query}` : '歌曲专辑封面列表',
            };
        }
        case 'degree':
            return handleDegreeSearch(parsed, serverOrder, strictServer, deps);
        case 'pin':
            return handlePinSearch(parsed, serverOrder, strictServer, deps);
        case 'item':
            return handleItemSearch(parsed, serverOrder, strictServer, deps);
        case 'areaitem':
            return handleAreaItemSearch(parsed, serverOrder, strictServer, deps);
        case 'comic':
            return handleComicSearch(parsed, serverOrder, strictServer, deps);
        case 'card':
            return handleCardSearch(parsed, serverOrder, strictServer, deps);
        case 'costume':
            return handleCostumeSearch(parsed, serverOrder, strictServer, deps);
        case 'character':
            return handleCharacterSearch(parsed, serverOrder, deps);
        case 'band':
            return handleBandSearch(parsed, serverOrder, deps);
        case 'event':
            return handleEventSearch(parsed, serverOrder, strictServer, deps);
        case 'gacha':
            return handleGachaSearch(parsed, serverOrder, strictServer, deps);
        case 'bg':
        case 'title':
        case 'skin':
        case 'banner':
        case 'loading':
        case 'birthday':
        case 'map':
        case 'ui':
        case 'explorer':
            return handleExplorerCategorySearch(parsed.category, parsed, serverOrder, strictServer, deps);
        default:
            return handleGlobalSearch(parsed, serverOrder, strictServer, deps);
    }
}

export async function prefetchResourcePreview(
    entry: ResourceCatalogEntry,
    deps?: ResourceFetchDeps,
): Promise<Buffer | null> {
    if (entry.renderPng) {
        return entry.renderPng();
    }
    return fetchPngFromUrls(entry.previewUrls, deps);
}

export { pLimit };
