import { Card, Stat, addStat, limitBreakRankStat, mulStat, statSum } from '@/types/Card'
import { getReferenceCharacterBonusCaps } from '@/types/CharacterBonusReference'
import type { Server } from '@/types/Server'
import mainAPI, { areaItemFix } from '@/types/_Main'

type RegionalPercent = Record<number, (number | string | null)[]>

interface AreaItemPowerData {
    level: (number | null)[]
    targetAttributes: string[]
    targetBandIds: number[]
    performance: RegionalPercent
    technique: RegionalPercent
    visual: RegionalPercent
}

// Bestdori exposes item levels and coverage but omits their placement. IDs in
// each group compete for one slot, including band-specific and universal items.
const areaItemSlots = [
    [1, 2, 3, 4, 5, 73, 83, 90, 97],        // Studio front
    [6, 7, 8, 9, 10, 74, 84, 91, 98],       // Studio right
    [11, 12, 13, 14, 15, 75, 85, 93, 99],   // Studio left
    [16, 17, 18, 19, 20, 76, 86, 92, 101],  // Studio back left
    [21, 22, 23, 24, 25, 77, 87, 94, 100],  // Studio back right
    [26, 27, 28, 29, 30, 78, 88, 95, 102],  // Poster
    [31, 32, 33, 34, 35, 79, 89, 96, 103],  // Flyer
    [56, 57, 58, 60, 61, 62],               // Recommended menu
    [66, 67, 69, 70, 71],                   // Center space
    [80, 81, 82]                           // Magazine rack
] as const

const maxMasterRank = 4
const bonusScale = 10_000

function withCharacterBonuses(stat: number, potential: number, mission: number): number {
    return stat + Math.floor(stat * potential / 1000) + Math.floor(stat * mission / 1000)
}

export async function getMaxEventTeamPower(cards: readonly Card[], server: Server): Promise<number> {
    const { potential, mission } = getReferenceCharacterBonusCaps(server)
    const rankedCards = await Promise.all(cards.map(async card => {
        const base = await card.calcStat()
        const rankIncrease = limitBreakRankStat(card.rarity)
        const maxRankStat: Stat = { ...base }
        addStat(maxRankStat, {
            performance: rankIncrease.performance * maxMasterRank,
            technique: rankIncrease.technique * maxMasterRank,
            visual: rankIncrease.visual * maxMasterRank
        })
        return {
            card,
            stat: {
                performance: withCharacterBonuses(maxRankStat.performance, potential, mission),
                technique: withCharacterBonuses(maxRankStat.technique, potential, mission),
                visual: withCharacterBonuses(maxRankStat.visual, potential, mission)
            }
        }
    }))

    const mixedBand = new Set(cards.map(card => card.bandId)).size > 1
    const itemData: Record<number, AreaItemPowerData> = mainAPI['areaItems'] ?? {}
    let totalAreaBonus = 0
    for (const slot of areaItemSlots) {
        let bestBonus = 0
        for (const id of slot) {
            const item: AreaItemPowerData | undefined = areaItemFix?.[id] ?? itemData[id]
            const level = item?.level[server]
            if (!level) continue

            const coveredCards = rankedCards.filter(({ card }) =>
                item.targetAttributes.includes(card.attribute) && item.targetBandIds.includes(card.bandId)
            )
            if (mixedBand && coveredCards.length !== rankedCards.length) continue

            // Work in hundredths of a percentage point and floor only the final total.
            const rate = {
                performance: Math.round(Number(item.performance[level]?.[server] ?? 0) * 100),
                technique: Math.round(Number(item.technique[level]?.[server] ?? 0) * 100),
                visual: Math.round(Number(item.visual[level]?.[server] ?? 0) * 100)
            }
            const bonus = coveredCards.reduce((sum, { stat }) => sum + statSum(mulStat(stat, rate)), 0)
            bestBonus = Math.max(bestBonus, bonus)
        }
        totalAreaBonus += bestBonus
    }

    const basePower = rankedCards.reduce((sum, { stat }) => sum + statSum(stat), 0)
    return Math.floor(basePower + totalAreaBonus / bonusScale)
}
