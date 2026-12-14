import type { PlayerCard } from '@/teamBuilder/types'
import type { Card } from '@/types/Card'
import { getPlayerCardCharacterBonuses, type PlayerCardCharacterBonuses } from '@/types/CharacterBonuses'
import type { Player } from '@/types/Player'

export class TeamProfileError extends Error {}

export interface TeamProfileUpdate {
    cards?: Array<{ id: number } & PlayerCard>
    bonuses?: PlayerCardCharacterBonuses[]
    areaItems?: Array<{ id: number, level: number }>
}

type MainBandEntry = Player['profile']['mainDeckUserSituations']['entries'][number]

// Public profiles expose the sum of training, master rank and story bonuses.
// Match all three stats, using the optimizer's defaults when the sum is hidden.
function inferEpisodes(card: Card, entry: MainBandEntry): [boolean, boolean] {
    const append = entry.userAppendParameter
    const episodes = card.stat['episodes']
    if (!append || !episodes) return [true, true]

    const training = entry.trainingStatus === 'done' ? card.stat['training'] : undefined
    const master = card.rarity * (entry.limitBreakRank ?? 0) * 50
    const keys = ['performance', 'technique', 'visual'] as const
    for (const count of [2, 1, 0]) {
        const matches = keys.every(key => {
            const first = count > 0 ? episodes[0]?.[key] ?? 0 : 0
            const second = count > 1 ? episodes[1]?.[key] ?? 0 : 0
            return Number(append[key]) === (training?.[key] ?? 0) + master + first + second
        })
        if (matches) return [count > 0, count > 1]
    }
    return [true, true]
}

export async function importMainBand(profile: Player['profile']): Promise<TeamProfileUpdate> {
    const entries = profile.mainDeckUserSituations?.entries
    if (!entries?.length) throw new TeamProfileError('玩家主乐队没有卡牌数据')

    const members = await Promise.all(entries.map(async (entry, index) => {
        // Player.initFull creates these cards in mainDeckUserSituations order.
        const card = profile.cardList[index]
        if (!card?.isExist) throw new TeamProfileError(`卡牌 ${entry.situationId} 的数据尚未收录`)
        const level = Number(entry.level) || card.getMaxLevel()
        if (!card.stat[level]) {
            // all.5 only contains level 1 and max-level stats for most cards.
            await card.initFull().catch(() => { throw new TeamProfileError(`无法获取卡牌 ${card.cardId} 的等级资料`) })
            if (!card.stat[level]) throw new TeamProfileError(`缺少卡牌 ${card.cardId} 的 ${level} 级属性`)
        }
        const growth: PlayerCard = {
            level,
            training: entry.trainingStatus === 'done',
            illustTrainingStatus: entry.illust === 'after_training',
            episodes: inferEpisodes(card, entry),
            limitBreakRank: Number(entry.limitBreakRank ?? 0),
            skillLevel: Number(entry.skillLevel ?? 1),
        }
        return {
            card: { id: card.cardId, ...growth },
            bonus: getPlayerCardCharacterBonuses(card, { level, userAppendParameter: entry.userAppendParameter }),
        }
    }))
    return {
        cards: members.map(member => member.card),
        bonuses: members.flatMap(member => member.bonus ? [member.bonus] : []),
        areaItems: profile.enabledUserAreaItems?.entries?.map(item => ({
            id: Number(item.areaItemCategory),
            level: Number(item.level ?? 0),
        })),
    }
}
