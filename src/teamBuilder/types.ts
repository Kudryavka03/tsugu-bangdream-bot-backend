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
    itemBonuses?: Record<AreaItemType, Stat>
    orders?: Array<TeamOrder | null>
    skillQueueNotices?: SkillQueueNotice[]
    approximate?: boolean
    timedOut?: boolean
    timeoutStage?: 'selection' | 'timing'
    hitTiming?: boolean
    solver?: string
    scoringRevision?: string
}

// Legacy Tsugu areaItemFix used 61/62/71 for shell, coffee and bonsai. Normalize
// to bangdream-optimize-portTsugu canonical IDs (59/72/68) while still reading legacy profiles.
const legacyToCanonicalAreaItemIds: Record<number, number> = { 61: 59, 72: 72, 62: 72, 71: 68 }
const canonicalToLegacyAreaItemIds: Record<number, number> = { 59: 61, 72: 62, 68: 71 }
export function kernelAreaItemId(id: number): number {
    return legacyToCanonicalAreaItemIds[id] ?? id
}
export function localAreaItemId(id: number): number {
    return kernelAreaItemId(id)
}
export function legacyAreaItemId(id: number): number | undefined {
    return canonicalToLegacyAreaItemIds[kernelAreaItemId(id)]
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
            this.areaItem[kernelAreaItemId(Number(id))] = { level: 0 }
        }
        for (const [id, item] of Object.entries(data?.areaItem ?? {})) {
            const canonical = kernelAreaItemId(Number(id))
            this.areaItem[canonical] = { level: Math.max(this.areaItem[canonical]?.level ?? 0, item?.level ?? 0) }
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
        const levels = new Map<number, number>()
        for (const [key, item] of Object.entries(this.areaItem)) {
            const rawId = Number(key)
            if (!Number.isInteger(rawId) || rawId <= 0) continue
            const id = kernelAreaItemId(rawId)
            const level = Number(item?.level ?? 0)
            const normalized = Number.isFinite(level) && level > 0 ? level : 0
            levels.set(id, Math.max(levels.get(id) ?? 0, normalized))
        }
        const shellLevel = levels.get(59) ?? 0
        const coffeeLevel = levels.get(72) ?? 0
        const skip = shellLevel > 0 && coffeeLevel > 0 ? (shellLevel < coffeeLevel ? 59 : 72) : undefined
        for (const [id, level] of levels) {
            if (id === skip) continue
            const item = new AreaItem(id)
            if (!item.isExist) continue
            const type = item.getType()
            const target = type === AreaItemType.band
                ? (item.targetBandIds.length === 1 ? item.targetBandIds[0] : 1000)
                : type === AreaItemType.attribute
                    ? (item.targetAttributes.length === 1 ? item.targetAttributes[0] : '~all')
                    : ['performance', 'technique', 'visual'][id - 80]
            if (target === undefined) continue
            const group = groups[type][target] ??= { stat: emptyStat() }
            if (Number.isFinite(level) && level > 0) {
                addStat(group.stat, item.getPercent(level, server))
            }
        }
        return groups
    }
}
