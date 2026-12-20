import pLimit from 'p-limit'
import { Card } from '@/types/Card'
import { Event } from '@/types/Event'
import { getServerByName, Server } from '@/types/Server'
import { Song } from '@/types/Song'
import { getPreviewChart } from '@/api/songChart'
import { supportsTiming } from './microChartData'
import { AreaItemType } from '@/types/AreaItem'
import { emptyStat, type Stat } from '@/types/Card'
import mainAPI, { areaItemFix, eventCharacterParameterBonusFix } from '@/types/_Main'
import { buildResult, eventTypeList, kernelAreaItemId, legacyAreaItemId, playerDetail, PlayerCard, ptLiveVariants, SongSelection } from './types'
import { CalculationError, CalculationMode, CalculationOptions, OptimizerResult, requestCalculation } from './client'
import { prepareScoreRangeCatalog } from './scoreRangeCharts'

export function checkCard(player: playerDetail, eventType: string, rangeOnly = false): string {
    const ids = Object.keys(player.cardList)
    if (!ids.length) return '还没有添加卡牌呢，使用 导入配置 或者 添加卡牌 来添加吧'
    const missing = ids.find(id => !mainAPI['cards']?.[id])
    if (missing) return `缺少卡牌 ${missing} 的数据，请更新卡牌资料`
    if (!player.checkComposeTeam(eventType === 'medley' && !rangeOnly ? 3 : 1)) {
        return '当前卡牌过少，无法进行组队，使用 导入配置 或者 添加卡牌 来添加吧'
    }
    return ''
}

const fetchDetail = pLimit(4)

async function cardData(id: number, growth: PlayerCard) {
    const { characterId, rarity, attribute, skillId, stat } = mainAPI['cards'][id]
    const level = Number(growth.level ?? 0)
    let values = stat
    // all.5 only contains level one and max-level stats for most cards.
    if (level && !stat?.[level]) {
        const detail = await fetchDetail(() => new Card(id).getData(false))
            .catch(() => { throw new CalculationError(`无法获取卡牌 ${id} 的等级资料`) })
        values = { ...stat, ...detail?.['stat'] }
        if (!values[level]) throw new CalculationError(`缺少卡牌 ${id} 的 ${level} 级属性`)
    }
    return { characterId, rarity, attribute, skillId, stat: values }
}

async function chartData({ songId, difficulty }: SongSelection, micro: boolean) {
    const song = new Song(songId)
    const playLevel = song.difficulty?.[difficulty]?.playLevel
    if (!playLevel) throw new CalculationError(`歌曲 ${songId} 没有难度 ${difficulty}，请重新选曲`)
    const data = micro
        ? await getPreviewChart(song, difficulty, chart => supportsTiming(chart, song.notes?.[difficulty]))
        : await song.getSongChart(difficulty)
    if (!Array.isArray(data) || !data.length) throw new CalculationError(`无法获取歌曲 ${songId} 难度 ${difficulty} 的谱面`)
    return { songId, difficulty, data, playLevel }
}

export async function preparePayload(
    player: playerDetail, server: Server, options: CalculationOptions = {},
    mode: CalculationMode = 'maximize', selectedSongs?: SongSelection[],
    event = new Event(player.currentEvent),
) {
    const eventId = player.currentEvent
    if (event.eventId !== eventId) throw new CalculationError('活动与选曲不匹配，请重新选曲。')
    if (!event.isExist) throw new CalculationError('活动不存在')
    if (!ptLiveVariants.has(event.eventType)) throw new CalculationError(`活动 ${eventId} 不支持该计算模式`)
    if (mode === 'maximize' && !eventTypeList.includes(event.eventType)) {
        throw new CalculationError(`活动 ${eventId} 不支持最高分组队，请用「开始计算 pt」。`)
    }
    if (options.normalMainDeck && (mode !== 'maximize' || options.hitTiming || !player.mainDeck)) {
        throw new CalculationError('正常击打计算需要有效的玩家主队。')
    }
    const mainDeck = mode === 'maximize' && (options.hitTiming || options.normalMainDeck) ? player.mainDeck : undefined
    const message = checkCard(player, event.eventType, mode === 'score-range' || !!mainDeck)
    if (message) throw new CalculationError(message)

    const fullScoreRange = mode === 'score-range' && !selectedSongs
    const selections = fullScoreRange
        ? []
        : (selectedSongs ?? player.eventSongs[eventId])?.map(({ songId, difficulty }) =>
            ({ songId: Number(songId), difficulty: Number(difficulty) }))
    const expected = event.eventType === 'medley' ? 3 : 1
    if (!fullScoreRange) {
        if (!selections?.length) throw new CalculationError('请先选择歌曲和难度')
        if (mode !== 'score-range' && selections.length !== expected) {
            throw new CalculationError(`该活动需要 ${expected} 首歌曲，请重置选曲`)
        }
    }

    const cardList: Record<number, PlayerCard> = {}
    const cardRequests = Object.entries(player.cardList).map(async ([key, growth]) => {
        const id = Number(key)
        cardList[id] = {
            skillLevel: Number(growth.skillLevel ?? 1),
            limitBreakRank: Number(growth.limitBreakRank ?? 0),
            level: Number(growth.level ?? 0),
            training: growth.training ?? true,
            illustTrainingStatus: growth.illustTrainingStatus ?? true,
            episodes: growth.episodes ?? [true, true],
        }
        return [id, await cardData(id, cardList[id])] as const
    })
    // The raw limitBreaks rows and chart beats are required by the Rust adapter.
    const micro = mode === 'maximize' && !!(options.hitTiming || options.normalMainDeck)
    const [detail, catalog, charts, cards] = await Promise.all([
        event.getData().catch(() => { throw new CalculationError(`无法获取活动 ${eventId} 详情`) }),
        fullScoreRange ? prepareScoreRangeCatalog(server) : Promise.resolve(undefined),
        fullScoreRange ? Promise.resolve([]) : Promise.all(selections.map(s => fetchDetail(() => chartData(s, micro)))),
        Promise.all(cardRequests),
    ])
    const songs: Record<number, { difficulty: Song['difficulty'], publishedAt: string[], closedAt: string[] }> = {}
    if (!catalog) {
        for (const { songId, difficulty, playLevel } of charts) {
            const record = mainAPI['songs'][songId]
            songs[songId] ??= { difficulty: {}, publishedAt: record.publishedAt, closedAt: record.closedAt }
            const diffPublishedAt = record.difficulty[difficulty]?.publishedAt
            songs[songId].difficulty[difficulty] = {
                playLevel,
                ...(Array.isArray(diffPublishedAt) && { publishedAt: diffPublishedAt }),
            }
        }
    }
    const areaItems: Record<number, {
        targetAttributes: unknown
        targetBandIds: unknown
        performance: unknown
        technique: unknown
        visual: unknown
    }> = {}
    const areaItem: Record<number, { level: number }> = {}
    for (const [key, item] of Object.entries(player.areaItem)) {
        const level = Number(item?.level ?? 0)
        if (!Number.isFinite(level) || level <= 0) continue
        const id = kernelAreaItemId(Number(key))
        areaItem[id] = { level: Math.max(areaItem[id]?.level ?? 0, level) }
        const entry = mainAPI['areaItems']?.[id] ?? areaItemFix?.[id]
        if (!entry && (id === 59 || id === 68 || id === 72)) continue
        if (!entry) throw new CalculationError(`缺少区域道具 ${id} 的数据`)
        const { targetAttributes, targetBandIds, performance, technique, visual } = entry
        if (performance && technique && visual) {
            areaItems[id] = { targetAttributes, targetBandIds, performance, technique, visual }
        }
    }

    // The service does not need MongoDB identifiers, profile metadata or other events.
    return {
        server: Server[server],
        eventId,
        ...(mainDeck && { mainDeck }),
        ...(options.normalMainDeck && { normalMainDeck: true }),
        options: { solverPreference: options.solverPreference ?? 'auto', hitTiming: options.hitTiming ?? false },
        player: {
            playerId: 0, currentEvent: eventId, eventSongs: fullScoreRange ? {} : { [eventId]: selections },
            cardList, areaItem, characterBouns: player.characterBouns,
        },
        cards: Object.fromEntries(cards),
        characters: Object.fromEntries(Object.keys(mainAPI['characters']).map(id =>
            [id, { bandId: mainAPI['characters'][id].bandId }])),
        skills: Object.fromEntries(Object.keys(mainAPI['skills']).map(id => {
            const { activationEffect, onceEffect, duration } = mainAPI['skills'][id]
            return [id, { activationEffect, onceEffect, duration }]
        })),
        areaItems,
        event: {
            eventType: event.eventType,
            preferredBandId: event.bandId[0] || 1000,
            attributes: detail['attributes'] ?? event.attributes,
            characters: detail['characters'] ?? event.characters,
            members: detail['members'],
            limitBreaks: detail['limitBreaks'],
            eventCharacterParameterBonus: detail['eventCharacterParameterBonus'] ?? eventCharacterParameterBonusFix?.[eventId],
            eventAttributeAndCharacterBonus: detail['eventAttributeAndCharacterBonus'],
        },
        songs: catalog ? catalog.songs : songs,
        charts: charts.map(({ songId, difficulty, data }) => ({ songId, difficulty, data })),
        ...(catalog && { scoreRangeChartMeta: catalog.scoreRangeChartMeta, nowMillis: catalog.nowMillis }),
    }
}

export function verify(valid: unknown): asserts valid {
    if (!valid) throw new CalculationError('组队计算服务返回的方案与本次配置不符，请检查服务版本')
}

export function selectedAreaItemBonuses(
    payload: Pick<Awaited<ReturnType<typeof preparePayload>>, 'areaItems' | 'player' | 'server'>,
    items: OptimizerResult['items'],
): Record<AreaItemType, Stat> {
    const serverIndex = getServerByName(payload.server) ?? 3
    const sums: Record<AreaItemType, Map<string, Stat>> = {
        [AreaItemType.band]: new Map(),
        [AreaItemType.attribute]: new Map(),
        [AreaItemType.magazine]: new Map(),
    }
    const configured = (payload.player?.areaItem ?? {}) as Record<string, { level?: number }>
    const shell = configured[59]?.level
    const coffee = configured[72]?.level
    const unusedAlternative = shell != null && coffee != null ? (shell < coffee ? 59 : 72) : undefined

    const axisRate = (values?: Array<number | string | null>) => {
        if (!Array.isArray(values)) return 0
        const raw = values[serverIndex] ?? values.find(value => value != null)
        const num = Number(raw ?? 0)
        return Number.isFinite(num) ? num : 0
    }

    for (const [idStr, config] of Object.entries(configured)) {
        const id = Number(idStr)
        const level = Number(config?.level ?? 0)
        if (!Number.isInteger(id) || !Number.isFinite(level) || level <= 0 || id === unusedAlternative) continue
        const legacy = legacyAreaItemId(id)
        const def = (payload.areaItems as Record<number, any>)?.[id]
            ?? areaItemFix?.[id]
            ?? mainAPI['areaItems']?.[id]
            ?? (legacy !== undefined ? (areaItemFix?.[legacy] ?? mainAPI['areaItems']?.[legacy]) : undefined)
        if (!def) continue

        const targetBandIds: number[] = Array.isArray(def.targetBandIds)
            ? [...new Set<number>(def.targetBandIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
            : []
        const targetAttributes: string[] = Array.isArray(def.targetAttributes)
            ? [...new Set<string>(def.targetAttributes.map(String))].sort()
            : []

        let kind: AreaItemType
        let key: string | undefined
        if (targetBandIds.length === 1) {
            kind = AreaItemType.band
            key = String(targetBandIds[0])
        } else if (targetAttributes.length === 1) {
            kind = AreaItemType.attribute
            key = targetAttributes[0]
        } else if (id >= 80) {
            kind = AreaItemType.magazine
            key = ({ 80: 'performance', 81: 'technique', 82: 'visual' } as Record<number, string>)[id]
        } else if (id >= 73) {
            kind = AreaItemType.band
            key = targetBandIds.length ? targetBandIds.join(',') : '1000'
        } else {
            kind = AreaItemType.attribute
            key = targetAttributes.length ? targetAttributes.join(',') : '~all'
        }
        if (!key) continue

        const current = sums[kind].get(key) ?? emptyStat()
        current.performance += axisRate(def.performance?.[level])
        current.technique += axisRate(def.technique?.[level])
        current.visual += axisRate(def.visual?.[level])
        sums[kind].set(key, current)
    }

    const round = (value: number) => Math.round(value * 100) / 100
    const lookup = (kind: AreaItemType, key: string | null): Stat => {
        if (!key) return emptyStat()
        const stat = sums[kind].get(key)
        if (!stat) return emptyStat()
        return {
            performance: round(stat.performance),
            technique: round(stat.technique),
            visual: round(stat.visual),
        }
    }

    return {
        [AreaItemType.band]: lookup(AreaItemType.band, items?.band ?? null),
        [AreaItemType.attribute]: lookup(AreaItemType.attribute, items?.attribute ?? null),
        [AreaItemType.magazine]: lookup(AreaItemType.magazine, items?.magazine ?? null),
    }
}

export function checkedItems(items: OptimizerResult['items'], optional = false) {
    verify(items && ((optional && items.band === null) ||
        (typeof items.band === 'string' && /^\d+(,\d+)*$/.test(items.band))))
    verify((optional && items.attribute === null) || (typeof items.attribute === 'string' &&
        (items.attribute === '~all' || items.attribute.split(',').every(a => ['cool', 'happy', 'powerful', 'pure'].includes(a)))))
    verify((optional && items.magazine === null) || ['performance', 'technique', 'visual'].includes(items.magazine))
    return { [AreaItemType.band]: items.band, [AreaItemType.attribute]: items.attribute, [AreaItemType.magazine]: items.magazine }
}

export function verifyLineup(payload: Awaited<ReturnType<typeof preparePayload>>, ids: number[], used = new Set<number>()) {
    const deck = payload.mainDeck
    verify(Array.isArray(ids) && ids.length === 5 && new Set(ids).size === 5)
    verify(ids.every(id => Number.isSafeInteger(id) && payload.player.cardList[id] &&
        (deck ? deck.cardIds.includes(id) : !used.has(id))))
    verify(new Set(ids.map(id => payload.cards[id].characterId)).size === 5)
    ids.forEach(id => used.add(id))
}

export function lineupCards(cardList: Record<number, PlayerCard>, ids: number[]) {
    return ids.map(id => ({ card: new Card(id), ...cardList[id] }))
}

export function adaptResult(payload: Awaited<ReturnType<typeof preparePayload>>, result: OptimizerResult): buildResult {
    const { player, eventId } = payload
    const selections = player.eventSongs[eventId]
    verify(result?.eventId === eventId && result.eventType === payload.event.eventType &&
        Array.isArray(result.songs) && result.songs.length === selections.length)
    const deck = payload.mainDeck
    if (deck) {
        const solver = payload.normalMainDeck ? 'normalMainDeck' : 'fixedMainDeck'
        verify(result.solver === solver && result.mainDeck?.slot === deck.slot &&
            deck.cardIds.length === 5 && result.mainDeck.cardIds?.length === 5 &&
            deck.cardIds.every((id, i) => id === result.mainDeck.cardIds[i]))
    }
    const item = checkedItems(result.items, !!deck)
    const itemBonuses = selectedAreaItemBonuses(payload, result.items)

    const used = new Set<number>()
    const team = result.songs.map((song, index) => {
        verify(song?.songId === selections[index].songId && song.difficulty === selections[index].difficulty &&
            Number.isSafeInteger(song.score) && song.score >= 0 && Number.isSafeInteger(song.stat) && song.stat >= 0)
        const ids = song.teamCardIds
        verifyLineup(payload, ids, used)
        verify(ids.includes(song.captainCardId))
        const order = song.teamOrder
        if (order) {
            for (const sequence of [order.recommendedTeamCardIds, order.skillOrderCardIds]) {
                verify(Array.isArray(sequence) && sequence.length === 5 && ids.every(id => sequence.includes(id)))
            }
            verify(order.recommendedTeamCardIds[2] === song.captainCardId &&
                Number.isSafeInteger(order.totalPathCount) && Number.isSafeInteger(order.maxScorePathCount) &&
                order.maxScorePathCount > 0 && order.maxScorePathCount <= order.totalPathCount)
        }
        if (deck || result.solver === 'timingSelectedTeams') {
            // Both entry points use the same deterministic tie break. A
            // different card order may be equally good, never worse.
            const original = song.originalPlacement
            verify(order && original && Number.isSafeInteger(original.score) && original.score >= 0 &&
                original.totalPathCount === order.totalPathCount &&
                Number.isSafeInteger(original.maxScorePathCount) && original.maxScorePathCount > 0 &&
                original.maxScorePathCount <= original.totalPathCount)
            const unchanged = deck?.cardIds.every((id, i) => order.recommendedTeamCardIds[i] === id)
            // If the original lineup's ceiling is lower, it has zero paths
            // to the new high score, regardless of its own path count.
            verify(unchanged
                ? song.score === original.score && order.maxScorePathCount === original.maxScorePathCount
                : song.score > original.score ||
                    (song.score === original.score && order.maxScorePathCount >= original.maxScorePathCount))
        }
        return lineupCards(player.cardList, order?.skillOrderCardIds ?? ids)
    })
    const score = result.songs.map(song => song.score)
    const stat = result.songs.map(song => song.stat)
    // In a medley the kernel sums unrounded powers before truncating the total.
    verify(result.totalScore === score.reduce((a, b) => a + b, 0) &&
        Number.isSafeInteger(result.totalStat) && result.totalStat >= 0 &&
        Math.abs(result.totalStat - stat.reduce((a, b) => a + b, 0)) <= (stat.length === 1 ? 0 : 3))
    const notices = result.skillQueueNotices ?? []
    verify(Array.isArray(notices) && notices.every(n => n && typeof n.kind === 'string' &&
        selections.some(s => s.songId === n.songId && s.difficulty === n.difficulty)))
    verify(!!result.hitTiming === payload.options.hitTiming)
    return {
        songList: selections,
        totalScore: result.totalScore,
        totalStat: result.totalStat,
        score, stat, team,
        capital: team.map((members, i) => members.find(m => m.card.cardId === result.songs[i].captainCardId)),
        item,
        itemBonuses,
        orders: result.songs.map(song => song.teamOrder ?? null),
        skillQueueNotices: notices,
        ...(result.timedOut && { timedOut: true, timeoutStage: result.timeoutStage }),
        approximate: result.timeoutStage === 'selection' || result.metrics?.medley?.solverQuality === 'approximate' || result.hitTiming?.complete === false ||
            result.solver === 'seed' || result.solver?.startsWith('randomBucket') ||
            (selections.length === 3 && !result.hitTiming && payload.options.solverPreference === 'fastApproximate'),
        hitTiming: !!result.hitTiming,
        solver: result.solver,
        scoringRevision: result.scoringRevision,
    }
}

export async function dataPrepare(player: playerDetail, server: Server, options?: CalculationOptions): Promise<buildResult> {
    const payload = await preparePayload(player, server, options)
    return adaptResult(payload, await requestCalculation(payload))
}
