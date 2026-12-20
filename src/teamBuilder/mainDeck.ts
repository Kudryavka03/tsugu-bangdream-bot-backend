import { Player } from '@/types/Player'
import type { Server } from '@/types/Server'
import { importMainBand, TeamProfileError } from './profile'
import { kernelAreaItemId, playerDetail, type MainDeck } from './types'

type Profile = Player['profile']
const unavailable = '暂时无法获取最新状态，请稍后重试。'

// Use the same fresh request as 玩家状态. Never use the display endpoint's
// error response (it may include a player ID) or its stale fallback.
export async function loadMainDeck(server: Server, playerId: number) {
    if (!Number.isSafeInteger(playerId) || playerId < 1) throw new TeamProfileError('请先绑定玩家。')
    const status = new Player(playerId, server)
    try {
        await status.initFull(false, 3)
    } catch {
        throw new TeamProfileError(unavailable)
    }
    if (!status.isExist || status.initError || status.cache || !status.profile ||
        (Number(status.profile.userId) > 0 && Number(status.profile.userId) !== playerId)) {
        throw new TeamProfileError(unavailable)
    }
    return mainDeckPlayer(status.profile)
}

export async function mainDeckPlayer(profile: Profile) {
    const entries = profile.mainDeckUserSituations?.entries
    if (!Array.isArray(entries) || entries.length !== 5) throw new TeamProfileError('队伍数据不完整，请稍后重试。')
    if (profile.publishTotalDeckPowerFlg === false || !Array.isArray(profile.enabledUserAreaItems?.entries)) {
        throw new TeamProfileError('综合力或区域道具未公开，请在游戏中公开综合力后重试。')
    }
    // Growth entries are leader-first. Use the explicit layout when present.
    const deck = profile.mainUserDeck
    const cardIds = deck
        ? [deck.member3, deck.member1, deck.leader, deck.member2, deck.member4].map(Number)
        : [3, 1, 0, 2, 4].map(i => Number(entries[i].situationId))
    const ids = new Set(entries.map(entry => Number(entry.situationId)))
    if (ids.size !== 5 || new Set(cardIds).size !== 5 ||
        !cardIds.every(id => Number.isSafeInteger(id) && id > 0 && ids.has(id))) {
        throw new TeamProfileError('队伍站位与卡牌数据不一致，请稍后重试。')
    }

    // Keep the status response out of the renderer, replay cache and Rust
    // request. Only the five members and equipped items are needed.
    const imported = await importMainBand(profile)
    const player = new playerDetail(0)
    player.init()
    const memberStats: MainDeck['memberStats'] = {}
    for (const [index, entry] of entries.entries()) {
        const card = profile.cardList[index]
        if (card.cardId !== Number(entry.situationId) || !entry.userAppendParameter) {
            throw new TeamProfileError('卡牌属性不完整，请稍后重试。')
        }
        // Match the status screen's per-card integer stats exactly. Area and
        // event bonuses are added once by the native scoring engine.
        const stat = await card.calcStat(entry)
        const values: [number, number, number] = [stat.performance, stat.technique, stat.visual]
        if (values.some(n => !Number.isSafeInteger(n) || n <= 0)) throw new TeamProfileError('卡牌属性异常，请稍后重试。')
        memberStats[card.cardId] = values
    }
    player.mainDeck = { cardIds, slot: 1, memberStats }
    for (const { id, ...growth } of imported.cards) player.cardList[id] = growth
    for (const { characterId, ...bonus } of imported.bonuses) player.characterBouns[characterId] = bonus
    player.areaItem = {}
    for (const { id, level } of imported.areaItems) {
        if (!Number.isInteger(id) || id < 1 || !Number.isInteger(level) || level < 0) {
            throw new TeamProfileError('区域道具数据不完整，请稍后重试。')
        }
        if (level > 0) player.areaItem[kernelAreaItemId(id)] = { level }
    }
    return player
}
