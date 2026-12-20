import { TeamError } from '../api/teamBuilder'
import { Server } from '../types/Server'

export function integer(value: unknown, name: string, min = 1, max = 2147483647): number {
    const n = Number(value)
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min || n > max) {
        const range = max === 2147483647 ? (min ? '正整数' : '非负整数') : `${min} 至 ${max} 之间的整数`
        throw new TeamError(`${name}应为${range}。`)
    }
    return n
}

const difficulties = [
    ['ez', 'easy', '简单', '简', '0'], ['nm', 'normal', '普通', '普', '1'],
    ['hd', 'hard', '困难', '困', '2'], ['ex', 'expert', '专家', '专', '3'],
    ['sp', 'special', '特殊', '特', '4'],
]

export function difficultyId(name: string): number {
    return difficulties.findIndex(list => list.includes(name.toLowerCase()))
}

export function songMask(input: string): number {
    if (/^(all|全部|全)$/i.test(input)) return 7
    if (!/^[123]{1,3}$/.test(input) || new Set(input).size !== input.length) {
        throw new TeamError('曲位请填 1、2、3 或组合，如 13、123、all。')
    }
    return [...input].reduce((mask, digit) => mask | (1 << (Number(digit) - 1)), 0)
}

export function temporarySongs(text?: string, source?: string) {
    if ((source?.match(/(?:^|\s)(?:-s|--songs?)(?=\s|=|$)/g)?.length ?? 0) > 1) {
        throw new TeamError('临时选曲请只填写一次，多首歌用逗号分隔，例如 -s 232ex,86sp,669hd。')
    }
    if (text === undefined) return undefined
    const parts = text.split(/[,，、]/)
    if (parts.length > 16) throw new TeamError('一次最多指定 16 张谱面。')
    return parts.map(part => {
        const match = /^(\d+)(?:[:：/](\d+)|[:：/]?([^\d\s]+))$/.exec(part.trim())
        const difficulty = match ? difficultyId(match[2] ?? match[3]) : -1
        if (difficulty < 0) throw new TeamError('临时曲目请写成 -s 232ex 或 -s 232ex,86sp,669hd。')
        return { songId: integer(match[1], '歌曲 ID'), difficulty }
    })
}

function toggle(value: string, name: string) {
    if (/^(1|on|true|是|开|已特训|后)$/i.test(value)) return true
    if (/^(0|off|false|否|关|未特训|前)$/i.test(value)) return false
    throw new TeamError(`${name}请填 1 或 0。`)
}

export interface GrowthOptions {
    skill_level?: number
    break_rank?: number
    level?: number
    training?: string
    illust?: string
    episodes?: string
}

export function cardGrowth(options: GrowthOptions) {
    const { training, illust, episodes, level } = options
    if (episodes !== undefined && !/^[01]{2}$/.test(episodes)) {
        throw new TeamError('剧情请用两个 0 或 1 表示，如 --episodes 10 表示只读第一段。')
    }
    return {
        skill_level: integer(options.skill_level ?? 5, '技能等级', 1, 5),
        break_rank: integer(options.break_rank ?? 4, '突破等级', 0, 4),
        level: level === undefined ? undefined : integer(level, '卡牌等级', 0, 255),
        training: training === undefined ? undefined : toggle(training, '特训状态'),
        illustTrainingStatus: illust === undefined ? undefined : toggle(illust, '特训插画'),
        episodes: episodes?.split('').map(bit => bit === '1'),
    }
}

export function solverPreference(value = 'auto') {
    switch (value.toLowerCase()) {
        case 'auto': case '自动': case '自动模式': return 'auto'
        case 'full': case 'exact': case 'strictexact': case '精确': case '完整': case '完整模式': return 'strictExact'
        case 'fast': case 'fastapproximate': case '快速': case '快速模式': return 'fastApproximate'
        default: throw new TeamError('求解方式请填 auto、fast 或 full，例如「开始计算 fast」。')
    }
}

export interface PtOptions {
    mode?: string
    support?: number
    rank?: number
    outcome?: string
    mates?: string
    leader?: string
    minStat?: number
    cards?: string
    items?: string
    autoPlay?: boolean
}

// Accept the same 支援282999 shorthand as 控分, without treating a bare event ID as power.
export function supportArguments(input: string[], option?: number, source?: string) {
    const args: string[] = []
    let support = option
    const duplicate = '请只填写一次支援乐队综合力。'
    if ((source?.match(/(?:^|\s)(?:-b|--support)(?=\s|=|$)/g)?.length ?? 0) > 1) throw new TeamError(duplicate)
    if ((source?.match(/(?:^|\s)(?:-u|--mates?)(?=\s|=|$)/g)?.length ?? 0) > 1) {
        throw new TeamError('队友参数请只填写一次。分别填写时用 | 分隔四组，或省略 -u 使用向导。')
    }
    for (let i = 0; i < input.length; i++) {
        const match = /^支援(?:乐队|队)?(?:综合力)?[=:：]?(.*)$/.exec(input[i])
        if (!match) {
            args.push(input[i])
            continue
        }
        if (support !== undefined) throw new TeamError(duplicate)
        support = integer(match[1] || input[++i], '支援乐队综合力', 0, 10000000)
    }
    return { args, support }
}

export function supportBonus(value?: number) {
    return value === undefined ? undefined : Math.floor(integer(value, '支援乐队综合力', 0, 10000000) / 3000)
}

export function teammate(text: string) {
    const match = /^(\d+)\/(\d+(?:\.\d+)?)%?\/(\d+(?:\.\d+)?)$/.exec(text)
    if (!match || !Number.isFinite(Number(match[2])) || !Number.isFinite(Number(match[3]))) {
        throw new TeamError('队友参数请填「综合力/队长加分百分比/秒数」，例如 290000/130/7。')
    }
    return { expectedStat: integer(match[1], '队友综合力', 0), leaderScoreUp: Number(match[2]) / 100, leaderSkillDuration: Number(match[3]) }
}

function teammates(text?: string) {
    const parts = text?.split(/[|｜]/) ?? []
    if (parts.length === 1) return teammate(parts[0])
    if (parts.length === 4) return parts.map(teammate)
    throw new TeamError('协力必须填写队友参数：四人统一用 -u 290000/130/7，分别填写请用 | 分隔四组。')
}

function specifiedTeam(cards?: string, items?: string) {
    if (!cards || !items) throw new TeamError('请指定站位和道具，例「队伍PT --cards 1,5,9,13,17 --items 1/cool/performance」。第 3 张为队长。')
    const teams = cards.split(/[|｜]/).map(ids => {
        const cardIds = ids.split(/[,，、]/).map(id => integer(id, '卡牌 ID'))
        if (cardIds.length !== 5) throw new TeamError('每队正好 5 张卡，按站位从左到右填写，第 3 张为队长。')
        return { cardIds, captainCardId: cardIds[2] }
    })
    if (![1, 3].includes(teams.length)) throw new TeamError('单曲需要 1 队，组曲需要 3 队，用 | 分隔。')
    if (new Set(teams.flatMap(team => team.cardIds)).size !== teams.length * 5) {
        throw new TeamError('同一张卡不能重复上场。')
    }
    const fields = items.toLowerCase().replace(/[，、]/g, ',').split('/')
    const [band, attribute, magazine] = fields
    if (fields.length !== 3 || !/^\d+(,\d+)*$/.test(band) ||
        !(attribute === '~all' || attribute.split(',').every(a => ['powerful', 'cool', 'happy', 'pure'].includes(a))) ||
        !['performance', 'technique', 'visual'].includes(magazine)) {
        throw new TeamError('道具请按 乐队/颜色/杂志 填写，可复制「组队PT --text」给出的 --items 参数。')
    }
    return { teams, items: { band, attribute, magazine } }
}

const liveModes = new Map([
    ['solo', 'solo'], ['自由', 'solo'], ['单人', 'solo'],
    ['medley', 'medley'], ['组曲', 'medley'],
    ['cp', 'challenge_cp'], ['挑战', 'challenge_cp'], ['challenge_cp', 'challenge_cp'],
    ['对邦', 'versus'], ['versus', 'versus'],
    ['协力', 'cooperative'], ['coop', 'cooperative'], ['cooperative', 'cooperative'],
    ['5v5', 'festival'], ['festival', 'festival'],
])

function cooperativeLeader(value: string) {
    if (/^(最大综合力|最高综合力|max|max_stat)$/i.test(value)) return { mode: 'max_stat' }
    if (/^(随机|random)$/i.test(value)) return { mode: 'random' }
    if (/^(自己|self|[0-4])$/i.test(value)) return { mode: 'specified', playerIndex: Number(value) || 0 }
    throw new TeamError('协力队长请填 最大综合力、随机、自己 或队友序号 1–4。')
}

export function ptVariant(options: PtOptions, evaluate = false, teamDefaults = false) {
    const { rank, outcome, mates, leader, minStat, autoPlay } = options
    const mode = options.mode === undefined ? (mates != null || leader != null ? 'cooperative' : undefined) : liveModes.get(options.mode.toLowerCase())
    if (options.mode !== undefined && !mode) throw new TeamError('演出模式支持自由、组曲、CP、对邦、协力和 5v5。')
    if (evaluate && (mode === 'festival' || mode === 'cooperative')) throw new TeamError('协力和 5v5 仅支持「组队PT」。')
    if (autoPlay && mode && mode !== 'solo' && mode !== 'medley') throw new TeamError('自动演出仅支持自由和组曲。')
    if ((mates !== undefined || leader !== undefined) && mode !== 'cooperative') throw new TeamError('队友或队长参数需要 --mode 协力。')
    if (teamDefaults && minStat !== undefined && mode && mode !== 'cooperative') throw new TeamError('最低综合力仅适用于协力演出。')
    if (outcome !== undefined && mode && mode !== 'festival') throw new TeamError('胜负参数需要 -v 5v5。')
    if (rank !== undefined && (mode || evaluate) && mode !== 'festival' && mode !== 'versus') throw new TeamError('名次参数仅适用于对邦和 5v5。')
    if (rank != null) integer(rank, '名次', 1, 5)
    if (outcome != null && !/^(胜|负|赢|输|win|lose)$/i.test(outcome)) throw new TeamError('5v5 请用 -o 胜 或 -o 负 指定胜负。')
    if (leader != null) cooperativeLeader(leader)
    if (minStat != null) integer(minStat, '最低综合力', 0)
    if (mates != null) teammates(mates)
    supportBonus(options.support)
    return mode
}

export function ptRequest(options: PtOptions, server: Server, evaluate: boolean, teamDefaults = false) {
    const { rank, outcome, mates, leader, support, minStat, autoPlay } = options
    const mode = ptVariant(options, evaluate, teamDefaults)
    const request: Record<string, unknown> = { missionSupportPtBonus: supportBonus(support) }
    // Omit the variant for automatic selection by the event-aware backend.
    if (mode) request.liveVariant = mode
    if (minStat !== undefined) request.minimumPersonalStat = integer(minStat, '最低综合力', 0)
    if (mode === 'cooperative') request.cooperative = {
        teammates: teammates(mates),
        ...(leader !== undefined && { leaderSelection: cooperativeLeader(leader) }),
    }
    if (mode === 'versus' || mode === 'festival') {
        const teamRank = rank === undefined && teamDefaults ? undefined : integer(rank, '名次 --rank', 1, 5) - 1
        if (mode === 'versus') request.versus = { teamRank }
        else {
            if (!teamDefaults && outcome === undefined) throw new TeamError('5v5 请用 -o 胜 或 -o 负 指定胜负。')
            request.festival = { teamRank, won: outcome === undefined ? undefined : /^(胜|赢|win)$/i.test(outcome) }
        }
    }
    if (evaluate) {
        Object.assign(request, specifiedTeam(options.cards, options.items))
        request.scoreMode = autoPlay ? { mode: 'auto', baseMultiplier: server === Server.jp ? 0.75 : 0.5 } : { mode: 'manual' }
    }
    return request
}

export function autoMultiplier(value: unknown): 0.5 | 0.75 {
    const normalized = String(value ?? '').trim().replace(/^[x×]/i, '')
    if (normalized === '0.5' || normalized === '0.50') return 0.5
    if (normalized === '0.75') return 0.75
    throw new TeamError('Auto 倍率仅支持 0.5 或 0.75。')
}

export function scoreRangeArguments(
    input: string[],
    options: { eventId?: number, auto?: string, support?: number },
    source?: string,
) {
    if ((source?.match(/(?:^|\s)(?:-a|--auto|--multiplier)(?=\s|=|$)/g)?.length ?? 0) > 1) {
        throw new TeamError('请只填写一次 Auto 倍率。')
    }
    if ((source?.match(/(?:^|\s)(?:-e|--event)(?=\s|=|$)/g)?.length ?? 0) > 1) {
        throw new TeamError('请只指定一个活动 ID。')
    }
    const { args: afterSupport, support } = supportArguments(input, options.support, source)
    const args: string[] = []
    let eventId = options.eventId
    let autoBaseMultiplier = options.auto === undefined ? undefined : autoMultiplier(options.auto)
    for (let i = 0; i < afterSupport.length; i++) {
        const token = afterSupport[i]
        const multMatch = /^(?:auto)?(?:基础)?倍率[=:：]?(.*)$/i.exec(token)
            ?? /^(?:auto|×|x)[=:：]?(\d+(?:\.\d+)?)$/i.exec(token)
        if (multMatch) {
            if (autoBaseMultiplier !== undefined) throw new TeamError('请只填写一次 Auto 倍率。')
            const raw = multMatch[1] || afterSupport[++i]
            if (!raw) throw new TeamError('Auto 倍率仅支持 0.5 或 0.75。')
            autoBaseMultiplier = autoMultiplier(raw)
            continue
        }
        const eventMatch = /^活动(?:id|序号)?[=:：]?(.*)$/i.exec(token)
        if (eventMatch) {
            if (eventId !== undefined) throw new TeamError('请只指定一个活动 ID。')
            const raw = eventMatch[1] || afterSupport[++i]
            eventId = integer(raw, '活动 ID')
            continue
        }
        args.push(token)
    }
    return { args, eventId, autoBaseMultiplier, support }
}
