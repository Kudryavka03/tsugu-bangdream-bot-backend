import type { Card, Stat } from '@/types/Card'

interface PlayerCardBonusData {
    level?: number
    userAppendParameter?: Partial<Stat> & {
        characterPotentialPerformance?: number
        characterPotentialTechnique?: number
        characterPotentialVisual?: number
        characterBonusPerformance?: number
        characterBonusTechnique?: number
        characterBonusVisual?: number
    }
}

export interface PlayerCardCharacterBonuses {
    characterId: number
    potential: Stat
    characterTask: Stat
}

export function getObservedCharacterBonusPermille(amount: number | undefined, base: number): number {
    if (amount == null || !Number.isFinite(amount) || amount <= 0 || !Number.isFinite(base) || base <= 0) return 0
    return Math.ceil(1000 * amount / base)
}

function recoverRate(amount: number | undefined, base: number): number {
    return getObservedCharacterBonusPermille(amount, base) / 1000
}

export function getPlayerCardCharacterBonuses(
    card: Pick<Card, 'characterId' | 'stat' | 'getMaxLevel'>,
    cardData: PlayerCardBonusData
): PlayerCardCharacterBonuses | undefined {
    const append = cardData.userAppendParameter
    if (!append || !card.stat) return undefined

    const level = cardData.level ?? card.getMaxLevel()
    const levelStats: Stat | undefined = card.stat[level.toString()]
    if (!levelStats) return undefined

    const performance = levelStats.performance + (append.performance ?? 0)
    const technique = levelStats.technique + (append.technique ?? 0)
    const visual = levelStats.visual + (append.visual ?? 0)
    return {
        characterId: card.characterId,
        potential: {
            performance: recoverRate(append.characterPotentialPerformance, performance),
            technique: recoverRate(append.characterPotentialTechnique, technique),
            visual: recoverRate(append.characterPotentialVisual, visual)
        },
        characterTask: {
            performance: recoverRate(append.characterBonusPerformance, performance),
            technique: recoverRate(append.characterBonusTechnique, technique),
            visual: recoverRate(append.characterBonusVisual, visual)
        }
    }
}
