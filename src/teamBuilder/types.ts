import { Card, Stat, addStat, emptyStat } from '@/types/Card'
import { AreaItem, AreaItemType } from '@/types/AreaItem'
import mainAPI from '@/types/_Main'

// Only the profile preview is limited. The solver accepts card pools beyond 32/64 cards.
export const previewLimit = 60
export const eventTypeList = ['medley', 'versus', 'challenge']
// As in the optimizer's player-settings.js, the first live variant is the default.
export const ptLiveVariants = new Map([
    ['medley', ['medley']],
    ['versus', ['versus', 'solo']],
    ['challenge', ['cooperative', 'challenge_cp', 'solo']],
    ['mission_live', ['cooperative', 'solo']],
    ['live_try', ['cooperative', 'solo']],
    ['festival', ['festival', 'solo']],
])

export interface PlayerCard {
    level?: number
    training?: boolean
    episodes?: [boolean, boolean]
    illustTrainingStatus: boolean
    limitBreakRank: number
    skillLevel: number
}

export interface SongSelection {
    songId: number
    difficulty: number
}

export interface MainDeck {
    cardIds: number[]
    slot: number
    memberStats?: Record<number, [number, number, number]>
}

export interface cardInfo extends PlayerCard {
    card: Card
}

export interface TeamOrder {
    recommendedTeamCardIds: number[]
    skillOrderCardIds: number[]
    maxScorePathCount: number
    totalPathCount: number
}

export interface SkillQueueNotice extends SongSelection {
    kind: string
    searchMayBeSuboptimal: boolean
}

// Keep the MongoDB layout used by /searchComposition. New fields are optional for old saves.
export interface buildResult {
    songList: SongSelection[]
    description?: string
    totalScore: number
    totalStat: number
    score: number[]
    stat: number[]
    team: cardInfo[][]
    capital: cardInfo[]
    item: Record<AreaItemType, string | null>
    orders?: Array<TeamOrder | null>
    skillQueueNotices?: SkillQueueNotice[]
    approximate?: boolean
    timedOut?: boolean
    timeoutStage?: 'selection' | 'timing'
    hitTiming?: boolean
    solver?: string
    scoringRevision?: string
}

// Tsugu's areaItemFix uses different catalog IDs for the shell, coffee and bonsai.
const localIds: Record<number, number> = { 59: 61, 72: 62, 68: 71 }
const kernelIds = new Map(Object.entries(localIds).map(([id, local]) => [local, Number(id)]))
export function localAreaItemId(id: number): number {
    return localIds[id] ?? id
}
export function kernelAreaItemId(id: number): number {
    return kernelIds.get(id) ?? id
}

export class playerDetail {
    // Transient. Never restored from the optimizer's editable card pool.
    mainDeck?: MainDeck
    // Legacy clients could store a numeric player ID as a MongoDB string.
    _id?: number | string
    eventSongs: Record<number, SongSelection[]> = {}
    currentEvent: number
    cardList: Record<number, PlayerCard> = {}
    areaItem: Record<number, { level: number }> = {}
    characterBouns: Record<number, { potential: Stat, characterTask: Stat }> = {}

    constructor(public playerId: number) {}

    init(data?: playerDetail) {
        this.eventSongs = data?.eventSongs ?? {}
        this.cardList = data?.cardList ?? {}
        this.currentEvent = data?.currentEvent ? Number(data.currentEvent) : undefined
        this.areaItem = {}
        for (const id in mainAPI['areaItems']) {
            this.areaItem[localAreaItemId(Number(id))] = { level: 0 }
        }
        for (const [id, item] of Object.entries(data?.areaItem ?? {})) {
            const local = localAreaItemId(Number(id))
            this.areaItem[local] = { level: Math.max(this.areaItem[local]?.level ?? 0, item?.level ?? 0) }
        }
        this.characterBouns = { ...data?.characterBouns }
        for (const id in mainAPI['characters']) {
            this.characterBouns[id] ??= { potential: emptyStat(), characterTask: emptyStat() }
        }
    }

    checkComposeTeam(count: number) {
        const counts = new Map<number, number>()
        for (const id in this.cardList) {
            const characterId = mainAPI['cards'][id]?.characterId
            if (characterId != null) counts.set(characterId, (counts.get(characterId) ?? 0) + 1)
        }
        let available = 0
        for (const n of counts.values()) available += Math.min(count, n)
        return available >= 5 * count
    }

    // Profile preview only. Scoring and equipment selection take place in Rust.
    getAreaItemPercent(server: number = 0) {
        const groups: Array<Record<string, { stat: Stat, disabled?: boolean }>> = [{}, {}, {}]
        const skip = (this.areaItem[61]?.level ?? 0) < (this.areaItem[62]?.level ?? 0) ? 61 : 62
        for (const [key, { level }] of Object.entries(this.areaItem)) {
            const id = Number(key)
            if (id === skip) continue
            const item = new AreaItem(id)
            if (!item.isExist) continue
            const type = item.getType()
            const target = type === AreaItemType.band
                ? (item.targetBandIds.length === 1 ? item.targetBandIds[0] : 1000)
                : type === AreaItemType.attribute
                    ? (item.targetAttributes.length === 1 ? item.targetAttributes[0] : '~all')
                    : ['performance', 'technique', 'visual'][id - 80]
            const group = groups[type][target] ??= { stat: emptyStat() }
            if (level === 0 && id !== 61 && id !== 62) group.disabled = true
            if (group.disabled) group.stat = emptyStat()
            else if (level) addStat(group.stat, item.getPercent(level, server))
        }
        return groups
    }
}
