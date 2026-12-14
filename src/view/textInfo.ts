import { globalDefaultServer, serverNameFullList } from '@/config';
import {
    GetProbablyTimeDifference,
    canEstimateEventStart,
    changeTimefomant,
    changeTimefomantMonthDay,
    formatPredictedDate,
    formatSeconds,
} from '@/components/list/time';
import { Band } from '@/types/Band';
import { Card } from '@/types/Card';
import { Character } from '@/types/Character';
import { Event, sortEventList } from '@/types/Event';
import { getPredictedCardReleaseTimes, getPredictedSongReleaseTimes } from '@/types/EventCalendar';
import { Server, getServerByPriority, serverList } from '@/types/Server';
import { Skill } from '@/types/Skill';
import { Song } from '@/types/Song';

const ATTRIBUTE_LABELS: Record<string, string> = {
    powerful: 'Powerful（红）',
    cool: 'Cool（蓝）',
    pure: 'Pure（绿）',
    happy: 'Happy（橙）',
};

const ATTRIBUTE_SHORT_LABELS: Record<string, string> = {
    powerful: '红',
    cool: '蓝',
    pure: '绿',
    happy: '橙',
};

const DIFFICULTY_SHORT_LABELS: Record<string, string> = {
    '0': 'EZ',
    '1': 'NM',
    '2': 'HD',
    '3': 'EX',
    '4': 'SP',
};

const PART_LABELS: Record<string, string> = {
    vocal: '主唱 (Vocal)',
    guitar: '吉他 (Guitar)',
    guitar_vocal: '吉他&主唱 (Guitar & Vocal)',
    bass: '贝斯 (Bass)',
    drums: '鼓手 (Drums)',
    keyboard: '键盘 (Keyboard)',
    dj: 'DJ',
    violin: '小提琴 (Violin)',
};

const CONSTELLATION_LABELS: Record<string, string> = {
    capricorn: '摩羯座',
    aquarius: '水瓶座',
    pisces: '双鱼座',
    aries: '白羊座',
    taurus: '金牛座',
    gemini: '双子座',
    cancer: '巨蟹座',
    leo: '狮子座',
    virgo: '处女座',
    libra: '天秤座',
    scorpio: '天蝎座',
    sagittarius: '射手座',
};

export function getOrderedServers(displayedServerList?: Server[], mainServer?: Server): Server[] {
    const result: Server[] = [];
    const seen = new Set<Server>();
    for (const s of [mainServer, ...(displayedServerList ?? []), ...globalDefaultServer]) {
        if (s !== undefined && !seen.has(s)) {
            seen.add(s);
            result.push(s);
        }
    }
    return result.length > 0 ? result : [...globalDefaultServer];
}

export function pickPrimaryServerText(
    values: Array<string | null | undefined> | undefined,
    servers: Server[],
): string {
    if (!Array.isArray(values)) return '';
    for (const server of [...servers, ...serverList]) {
        const val = values[server];
        if (typeof val === 'string' && val.trim()) {
            return val.trim();
        }
    }
    return '';
}

function groupServerStrings(
    values: Array<string | null | undefined> | undefined,
    servers: Server[],
): Array<{ text: string; matchedServers: Server[] }> {
    if (!Array.isArray(values)) return [];
    const grouped = new Map<string, Server[]>();
    for (const server of servers) {
        const raw = values[server];
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const list = grouped.get(trimmed);
        if (list) {
            list.push(server);
        } else {
            grouped.set(trimmed, [server]);
        }
    }
    if (grouped.size === 0) {
        const fallback = getServerByPriority(values, servers);
        const raw = values[fallback];
        if (typeof raw === 'string' && raw.trim()) {
            return [{ text: raw.trim(), matchedServers: [fallback] }];
        }
        return [];
    }
    return [...grouped.entries()].map(([text, matchedServers]) => ({ text, matchedServers }));
}

export function formatServerTextLines(
    values: Array<string | null | undefined> | undefined,
    servers: Server[],
    label: string,
): string {
    const entries = groupServerStrings(values, servers);
    if (entries.length === 0) return '';
    if (entries.length === 1) {
        const only = entries[0];
        if (only.matchedServers.length === servers.length) {
            return `${label}: ${only.text}`;
        }
        const srvLabels = only.matchedServers.map(s => serverNameFullList[s]).join('/');
        return `${label}: [${srvLabels}] ${only.text}`;
    }
    const lines = [`${label}:`];
    for (const entry of entries) {
        const srvLabels = entry.matchedServers.map(s => serverNameFullList[s]).join('/');
        lines.push(`  [${srvLabels}] ${entry.text}`);
    }
    return lines.join('\n');
}

function formatDifficultyLevels(song: Song): string {
    const entries = Object.entries(song.difficulty ?? {})
        .sort(([a], [b]) => Number(a) - Number(b))
        .filter(([, chart]) => chart && chart.playLevel != null);
    if (entries.length === 0) return '';
    return entries
        .map(([diffId, chart]) => `${DIFFICULTY_SHORT_LABELS[diffId] ?? diffId} ${chart.playLevel}`)
        .join(' / ');
}

function formatSongBpm(song: Song): string {
    const bpmList = Object.values(song.bpm ?? {})
        .flatMap(segments => (Array.isArray(segments) ? segments : []).map(seg => seg?.bpm))
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (bpmList.length === 0) return '';
    const min = Math.min(...bpmList);
    const max = Math.max(...bpmList);
    return min === max ? String(min) : `${min} ~ ${max}`;
}

export async function formatSongBasicText(
    song: Song,
    displayedServerList?: Server[],
    mainServer?: Server,
): Promise<string> {
    if (!song.isExist) {
        return '错误: 歌曲不存在';
    }
    try {
        await song.initFull();
    } catch {
        // Fall back to summary fields if song detail JSON cannot be fetched.
    }

    const servers = getOrderedServers(displayedServerList, mainServer);
    const lines: string[] = [`歌曲 #${song.songId}`];

    const titleLine = formatServerTextLines(song.musicTitle, servers, '曲名');
    if (titleLine) lines.push(titleLine);

    const band = new Band(song.bandId);
    const bandName = band.isExist ? pickPrimaryServerText(band.bandName, servers) : '';
    if (bandName) lines.push(`乐队: ${bandName}`);

    const tagName = song.getTagName();
    if (tagName) lines.push(`类型: ${tagName}`);

    const levels = formatDifficultyLevels(song);
    if (levels) lines.push(`难度: ${levels}`);

    if (typeof song.length === 'number' && song.length > 0) {
        lines.push(`时长: ${formatSeconds(song.length)}`);
    }

    const bpm = formatSongBpm(song);
    if (bpm) lines.push(`BPM: ${bpm}`);

    if (song.detail) {
        const lyricistLine = formatServerTextLines(song.detail.lyricist, servers, '作词');
        if (lyricistLine) lines.push(lyricistLine);
        const composerLine = formatServerTextLines(song.detail.composer, servers, '作曲');
        if (composerLine) lines.push(composerLine);
        const arrangerLine = formatServerTextLines(song.detail.arranger, servers, '编曲');
        if (arrangerLine) lines.push(arrangerLine);
    }

    const predictedTimes = getPredictedSongReleaseTimes(song.songId, servers);
    const releaseStrings = serverList.map(server => {
        const publishedAt = song.publishedAt?.[server];
        if (publishedAt != null && Number.isFinite(publishedAt)) {
            return changeTimefomant(publishedAt, server);
        }
        const predicted = predictedTimes?.[server];
        if (predicted != null && Number.isFinite(predicted)) {
            return formatPredictedDate(predicted, server);
        }
        return null;
    });
    const releaseLine = formatServerTextLines(releaseStrings, servers, '发布时间');
    if (releaseLine) lines.push(releaseLine);

    return lines.join('\n');
}

export function formatSongListText(
    songs: Song[],
    displayedServerList?: Server[],
    mainServer?: Server,
    commandHint = '查曲名',
    limit = 25,
): string {
    if (songs.length === 0) {
        return '没有搜索到符合条件的歌曲';
    }
    const servers = getOrderedServers(displayedServerList, mainServer);
    const header = `共找到 ${songs.length} 首歌曲（使用「${commandHint} <ID>」查看详情）：`;
    const shown = songs.slice(0, limit);
    const rows = shown.map(song => {
        const title = pickPrimaryServerText(song.musicTitle, servers) || `歌曲 ${song.songId}`;
        const band = new Band(song.bandId);
        const bandName = band.isExist ? pickPrimaryServerText(band.bandName, servers) : '';
        const levels = formatDifficultyLevels(song);
        return [
            `#${song.songId} ${title}`,
            bandName,
            levels,
        ].filter(Boolean).join('｜');
    });
    if (songs.length > limit) {
        rows.push(`… 还有 ${songs.length - limit} 首歌曲未列出，请添加关键词缩小范围`);
    }
    return [header, ...rows].join('\n');
}

export async function formatEventBasicText(
    event: Event,
    displayedServerList?: Server[],
    mainServer?: Server,
): Promise<string> {
    if (!event.isExist) {
        return '错误: 活动不存在';
    }
    const summaryStartAt = [...(event.startAt ?? [])];
    const summaryEndAt = [...(event.endAt ?? [])];
    const nowMs = Date.now();
    const hasAnySchedule = summaryEndAt.some(t => t != null && Number.isFinite(Number(t)));
    const isAllEnded = Boolean(hasAnySchedule && summaryEndAt.every(t => t == null || Number(t) < nowMs));
    try {
        await event.initFull(!isAllEnded);
        for (const [server, startAt] of summaryStartAt.entries()) {
            event.startAt[server] ??= startAt;
            event.endAt[server] ??= summaryEndAt[server];
        }
    } catch {
        // Fall back to summary fields if detail fetch fails offline.
    }

    const servers = getOrderedServers(displayedServerList, mainServer);
    const lines: string[] = [`活动 #${event.eventId}`];

    const nameLine = formatServerTextLines(event.eventName, servers, '活动名');
    if (nameLine) lines.push(nameLine);

    const typeName = event.getTypeName();
    if (typeName) lines.push(`类型: ${typeName}`);

    const timeStrings = serverList.map(server => {
        const start = event.startAt?.[server];
        const end = event.endAt?.[server];
        if (start != null && Number.isFinite(start)) {
            const startText = changeTimefomant(start, server);
            const endText = end != null && Number.isFinite(end) ? changeTimefomant(end, server) : '?';
            return `${startText} ~ ${endText}`;
        }
        if (canEstimateEventStart(server)) {
            const currentEvent = Event ? undefined : undefined;
            void currentEvent;
        }
        return null;
    });
    // Estimate start time for unscheduled CN/TW/EN servers when a current event exists.
    for (const server of servers) {
        if (timeStrings[server] == null && canEstimateEventStart(server)) {
            const estimated = estimateEventStartSafe(event.eventId, server);
            if (estimated != null && Number.isFinite(estimated)) {
                timeStrings[server] = `${changeTimefomant(estimated, server)} (预计开放)`;
            }
        }
    }
    const timeLine = formatServerTextLines(timeStrings, servers, '活动时间');
    if (timeLine) lines.push(timeLine);

    if (Array.isArray(event.attributes) && event.attributes.length > 0) {
        const attrParts = event.attributes.map(a => `${ATTRIBUTE_LABELS[a.attribute] ?? a.attribute} +${a.percent}%`);
        lines.push(`加成属性: ${attrParts.join(' / ')}`);
    }

    const charGroups = event.getCharacterList();
    const charBonusEntries = Object.entries(charGroups);
    if (charBonusEntries.length > 0) {
        const parts: string[] = [];
        for (const [percent, chars] of charBonusEntries) {
            const names = (chars ?? [])
                .map(c => pickPrimaryServerText(c.characterName, servers) || `角色${c.characterId}`)
                .filter(Boolean);
            if (names.length > 0) {
                parts.push(`${names.join('、')} (+${percent}%)`);
            }
        }
        if (parts.length > 0) {
            lines.push(`加成角色: ${parts.join('；')}`);
        }
    }

    if (Array.isArray(event.rewardCards) && event.rewardCards.length > 0) {
        const cardParts = event.rewardCards.map(cardId => {
            const card = new Card(cardId);
            if (!card.isExist) return `#${cardId}`;
            const ch = new Character(card.characterId);
            const chName = ch.isExist ? pickPrimaryServerText(ch.characterName, servers) : `角色${card.characterId}`;
            return `#${cardId} ${chName} (★${card.rarity})`;
        });
        lines.push(`奖励卡牌: ${cardParts.join('、')}`);
    }

    return lines.join('\n');
}

function estimateEventStartSafe(eventId: number, server: Server): number | null {
    try {
        const { getPresentEvent } = require('@/types/Event') as typeof import('@/types/Event');
        const currentEvent = getPresentEvent(server);
        if (!currentEvent) return null;
        const estimated = GetProbablyTimeDifference(eventId, currentEvent, server);
        return Number.isFinite(estimated) ? estimated : null;
    } catch {
        return null;
    }
}

export function formatEventListText(
    events: Event[],
    displayedServerList?: Server[],
    mainServer?: Server,
    limit = 25,
): string {
    if (events.length === 0) {
        return '没有搜索到符合条件的活动';
    }
    const servers = getOrderedServers(displayedServerList, mainServer);
    const sorted = [...events];
    sortEventList(sorted, servers);
    const header = `共找到 ${sorted.length} 个活动（使用「查活动名 <ID>」查看详情）：`;
    const shown = sorted.slice(0, limit);
    const rows = shown.map(event => {
        const name = pickPrimaryServerText(event.eventName, servers) || `活动 ${event.eventId}`;
        const primaryServer = servers.find(s => event.startAt?.[s] != null) ?? servers[0];
        const start = event.startAt?.[primaryServer];
        const dateText = start != null && Number.isFinite(start) ? changeTimefomant(start, primaryServer) : '未开启';
        return `#${event.eventId} ${name}｜${event.getTypeName()}｜${dateText}`;
    });
    if (sorted.length > limit) {
        rows.push(`… 还有 ${sorted.length - limit} 个活动未列出，请添加关键词缩小范围`);
    }
    return [header, ...rows].join('\n');
}

export async function formatCardBasicText(
    card: Card,
    displayedServerList?: Server[],
    mainServer?: Server,
): Promise<string> {
    if (!card.isExist) {
        return '错误: 卡牌不存在';
    }
    try {
        await card.initFull();
    } catch {
        // Fall back to summary fields when detail fetch fails offline.
    }

    const servers = getOrderedServers(displayedServerList, mainServer);
    const lines: string[] = [`卡牌 #${card.cardId}`];

    const prefixLine = formatServerTextLines(card.prefix, servers, '卡名');
    if (prefixLine) lines.push(prefixLine);

    const ch = new Character(card.characterId);
    const chName = ch.isExist ? pickPrimaryServerText(ch.characterName, servers) : `角色 ${card.characterId}`;
    const band = new Band(card.bandId);
    const bandName = band.isExist ? pickPrimaryServerText(band.bandName, servers) : '';
    lines.push(bandName ? `角色: ${chName}（${bandName}）` : `角色: ${chName}`);

    lines.push(`稀有度: ★${card.rarity}`);
    lines.push(`属性: ${ATTRIBUTE_LABELS[card.attribute] ?? card.attribute}`);

    const typeName = card.getTypeName();
    if (typeName) lines.push(`类型: ${typeName}`);

    const skill = new Skill(card.skillId);
    const skillNameText = pickPrimaryServerText(card.skillName, servers);
    const skillDescText = skill.isExist ? pickPrimaryServerText(skill.getSkillDescription(), servers) : '';
    if (skillNameText || skillDescText) {
        const combinedSkill = [skillNameText, skillDescText].filter(Boolean).join(' - ');
        lines.push(`技能: ${combinedSkill}`);
    }

    try {
        const stat = await card.calcStat();
        if (stat && Number.isFinite(stat.performance + stat.technique + stat.visual)) {
            const total = stat.performance + stat.technique + stat.visual;
            lines.push(`满级综合力: ${total}（演 ${stat.performance} / 技 ${stat.technique} / 视 ${stat.visual}）`);
        }
    } catch {
        // Ignore stat calc failure if level data is incomplete.
    }

    const predictedTimes = getPredictedCardReleaseTimes(card.cardId, servers);
    const releaseStrings = serverList.map(server => {
        const releasedAt = card.releasedAt?.[server];
        if (releasedAt != null && Number.isFinite(releasedAt)) {
            return changeTimefomant(releasedAt, server);
        }
        const predicted = predictedTimes?.[server];
        if (predicted != null && Number.isFinite(predicted)) {
            return formatPredictedDate(predicted, server);
        }
        return null;
    });
    const releaseLine = formatServerTextLines(releaseStrings, servers, '发布时间');
    if (releaseLine) lines.push(releaseLine);

    return lines.join('\n');
}

export function formatCardListText(
    cards: Card[],
    displayedServerList?: Server[],
    mainServer?: Server,
    limit = 25,
): string {
    if (cards.length === 0) {
        return '没有搜索到符合条件的卡牌';
    }
    const servers = getOrderedServers(displayedServerList, mainServer);
    const sorted = [...cards].sort((a, b) => {
        if (b.rarity !== a.rarity) return b.rarity - a.rarity;
        return b.cardId - a.cardId;
    });
    const header = `共找到 ${sorted.length} 张卡牌（使用「查卡名 <ID>」查看详情）：`;
    const shown = sorted.slice(0, limit);
    const rows = shown.map(card => {
        const prefix = pickPrimaryServerText(card.prefix, servers) || `卡牌 ${card.cardId}`;
        const ch = new Character(card.characterId);
        const chName = ch.isExist ? pickPrimaryServerText(ch.characterName, servers) : `角色${card.characterId}`;
        const attrShort = ATTRIBUTE_SHORT_LABELS[card.attribute] ?? card.attribute;
        return `#${card.cardId} ★${card.rarity} ${attrShort} ${chName} - ${prefix}（${card.getTypeName()}）`;
    });
    if (sorted.length > limit) {
        rows.push(`… 还有 ${sorted.length - limit} 张卡牌未列出，请添加关键词缩小范围`);
    }
    return [header, ...rows].join('\n');
}

export async function formatCharacterBasicText(
    character: Character,
    displayedServerList?: Server[],
    mainServer?: Server,
): Promise<string> {
    if (!character.isExist) {
        return '错误: 角色不存在';
    }
    try {
        await character.initFull();
    } catch {
        // Fall back to summary fields if detail fetch fails offline.
    }

    const servers = getOrderedServers(displayedServerList, mainServer);
    const lines: string[] = [`角色 #${character.characterId}`];

    const nameLine = formatServerTextLines(character.characterName, servers, '角色名');
    if (nameLine) lines.push(nameLine);

    const band = new Band(character.bandId);
    const bandName = band.isExist ? pickPrimaryServerText(band.bandName, servers) : '';
    if (bandName) lines.push(`乐队: ${bandName}`);

    if (character.profile) {
        const cvLine = formatServerTextLines(character.profile.characterVoice, servers, '声优');
        if (cvLine) lines.push(cvLine);

        if (character.profile.part) {
            lines.push(`位置: ${PART_LABELS[character.profile.part] ?? character.profile.part}`);
        }

        const birthdayNum = Number(character.profile.birthday);
        const birthdayText = Number.isFinite(birthdayNum) && birthdayNum !== 0
            ? changeTimefomantMonthDay(birthdayNum)
            : '';
        const constellationText = character.profile.constellation
            ? (CONSTELLATION_LABELS[character.profile.constellation] ?? character.profile.constellation)
            : '';
        if (birthdayText || constellationText) {
            lines.push(`生日: ${[birthdayText, constellationText ? `(${constellationText})` : ''].filter(Boolean).join(' ')}`);
        }

        if (character.profile.height != null) {
            lines.push(`身高: ${character.profile.height}cm`);
        }

        const schoolStrings = serverList.map(server => {
            const school = character.profile.school?.[server];
            if (!school) return null;
            const year = character.profile.schoolYear?.[server];
            const cls = character.profile.schoolCls?.[server];
            const extra = [year, cls].filter(Boolean).join(' ');
            return extra ? `${school} (${extra})` : school;
        });
        const schoolLine = formatServerTextLines(schoolStrings, servers, '学校');
        if (schoolLine) lines.push(schoolLine);
    }

    if (character.colorCode) {
        lines.push(`应援色: ${character.colorCode}`);
    }

    return lines.join('\n');
}

export function formatCharacterListText(
    characters: Character[],
    displayedServerList?: Server[],
    mainServer?: Server,
    limit = 40,
): string {
    if (characters.length === 0) {
        return '没有搜索到符合条件的角色';
    }
    const servers = getOrderedServers(displayedServerList, mainServer);
    const header = `共找到 ${characters.length} 名角色（使用「查角色名 <ID>」查看详情）：`;
    const shown = characters.slice(0, limit);
    const rows = shown.map(ch => {
        const name = pickPrimaryServerText(ch.characterName, servers) || `角色 ${ch.characterId}`;
        const band = new Band(ch.bandId);
        const bandName = band.isExist ? pickPrimaryServerText(band.bandName, servers) : '';
        return bandName ? `#${ch.characterId} ${name}（${bandName}）` : `#${ch.characterId} ${name}`;
    });
    if (characters.length > limit) {
        rows.push(`… 还有 ${characters.length - limit} 名角色未列出，请添加关键词缩小范围`);
    }
    return [header, ...rows].join('\n');
}
