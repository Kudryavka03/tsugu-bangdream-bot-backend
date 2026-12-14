require('ts-node/register')
require('tsconfig-paths/register')

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')

function stub(name, exports) {
    const id = require.resolve(name)
    require.cache[id] = { id, filename: id, loaded: true, exports }
}

const ids = Array.from({ length: 70 }, (_, i) => i + 1)
const song = { difficulty: { 3: { playLevel: 27 } }, publishedAt: ['1', null, null, '1'] }
const event = {
    eventType: 'medley', characters: [{ characterId: 1 }], attributes: [{ attribute: 'happy', percent: 20 }],
    startAt: [], endAt: [], members: [{ situationId: 1, percent: 10 }],
    limitBreaks: [{ rarity: 5, rank: 1, percent: 2 }],
}
const chart = [{ type: 'BPM', beat: 0, bpm: 180 }, { type: 'Single', beat: 1.2345678901234567, skill: true }]
const api = {
    cards: Object.fromEntries(ids.map(id => [id, { characterId: id, skillId: 1, rarity: 5, releasedAt: [], stat: { 60: {} } }])),
    characters: Object.fromEntries(ids.map(id => [id, { bandId: 1 }])),
    areaItems: { 61: {}, 62: {}, 71: {} },
    skills: { 1: { duration: [3, 4, 5, 6, 7], onceEffect: { onceEffectValue: [20] } } },
    songs: { 10: song, 11: song }, events: { 287: event }, meta: {},
}
const bonus = { performance: 0, technique: 50, visual: 0 }
stub('@/types/_Main', { __esModule: true, default: api, eventCharacterParameterBonusFix: { 287: bonus } })
stub('@/WorkerPool', { piscina: null })
stub('@/api/getApi', {
    async callAPIAndCacheResponse(url) {
        if (url.includes('/events/')) return event
        if (url.includes('/cards/')) return { stat: { 42: { performance: 8452 } } }
        if (url.includes('/charts/')) return chart
        throw new Error(url)
    }
})
const { playerDetail } = require('@/teamBuilder/types')
const { preparePayload, adaptResult, dataPrepare } = require('@/teamBuilder/dataPrepare')
const { requestCalculation } = require('@/teamBuilder/client')

function example() {
    const player = new playerDetail(32478)
    player.init({
        currentEvent: 287,
        eventSongs: { 287: [10, 10, 11].map(songId => ({ songId, difficulty: 3 })), 999: [] },
        cardList: Object.fromEntries(ids.map(id => [id, { skillLevel: 4, limitBreakRank: 1, illustTrainingStatus: false }])),
        areaItem: { 61: { level: 2 }, 59: { level: 4 }, 62: { level: 3 }, 71: { level: null } },
    })
    Object.assign(player.cardList[1], { training: false, level: 42, episodes: [true, false] })
    return player
}

function result() {
    return {
        eventId: 287, eventType: 'medley', totalScore: 3000, totalStat: 301,
        items: { band: '1,2,3', attribute: 'cool,pure', magazine: 'visual' },
        songs: [10, 10, 11].map((songId, i) => {
            const five = ids.slice(i * 5, i * 5 + 5)
            return {
                songId, difficulty: 3, score: 1000, stat: 100, teamCardIds: five, captainCardId: five[2],
                teamOrder: { recommendedTeamCardIds: five, skillOrderCardIds: [...five].reverse(),
                    maxScorePathCount: 5, totalPathCount: 1024 },
            }
        }),
        skillQueueNotices: [{ songId: 10, difficulty: 3, kind: 'chain', searchMayBeSuboptimal: true }],
        metrics: { medley: { solverQuality: 'approximate' } },
    }
}

test('old profiles, arbitrary card levels and raw charts go to the kernel without the old 31-card limit', async () => {
    const p = await preparePayload(example(), 3)
    assert.equal(p.server, 'cn')
    assert.equal(p.player.playerId, 0)
    assert.deepEqual(Object.keys(p.player.eventSongs), ['287'])
    assert.equal(Object.keys(p.cards).length, 70)
    assert.equal(p.cards[1].stat[42].performance, 8452)
    assert.equal(p.player.cardList[1].training, false)
    assert.equal(p.player.cardList[2].training, true)
    assert.equal(p.player.cardList[2].illustTrainingStatus, false)
    assert.deepEqual(p.player.cardList[2].episodes, [true, true])
    assert.equal(p.player.characterBouns[70].potential.performance, 0)
    assert.deepEqual(p.player.areaItem, { 59: { level: 4 }, 72: { level: 3 }, 68: { level: 0 } })
    assert.deepEqual(p.event.limitBreaks, event.limitBreaks)
    assert.deepEqual(p.event.eventCharacterParameterBonus, bonus)
    assert.deepEqual(p.charts[2].data, chart)
    assert.equal(p.skills[1].onceEffect.onceEffectValue[0], 20)
    assert.equal(p.options.hitTiming, false)
    assert.equal(p.options.solverPreference, 'auto')
})

test('result preserves rounded total, skill order, positions and warnings and rejects broken compositions', async () => {
    const payload = await preparePayload(example(), 0)
    const out = adaptResult(payload, result())
    assert.equal(out.totalStat, 301)
    assert.equal(out.approximate, true)
    assert.equal(out.skillQueueNotices[0].kind, 'chain')
    assert.deepEqual(out.team[0].map(x => x.card.cardId), [5, 4, 3, 2, 1])
    assert.equal(out.capital[1].card.cardId, 8)
    assert.equal(out.orders[1].recommendedTeamCardIds[2], 8)
    assert.equal(out.item[1], 'cool,pure')
    for (const breakResult of [
        a => a.eventId++, a => a.songs.pop(), a => a.songs[0].songId++,
        a => a.songs[1].teamCardIds[0] = 1, a => a.songs[0].captainCardId = 90,
        a => a.songs[0].teamOrder.skillOrderCardIds.pop(), a => a.totalScore++,
    ]) {
        const invalid = result()
        breakResult(invalid)
        assert.throws(() => adaptResult(payload, invalid), /方案与本次配置不符/)
    }
})

test('network boundary keeps bot replies and handles busy, bad credentials, timeouts and recovery', async t => {
    const service = http.createServer(async (req, res) => {
        let body = ''
        for await (const chunk of req) body += chunk
        const payload = JSON.parse(body)
        if (req.headers.authorization !== 'Bearer example') return res.writeHead(401).end()
        if (payload.busy) return res.writeHead(429).end()
        if (payload.slow) return
        assert.equal(req.url, '/v1/maximize/from-data')
        assert.equal(payload.server, 'cn')
        assert.equal(payload.options.solverPreference, 'strictExact')
        res.end(JSON.stringify({ status: 'ok', data: result() }))
    })
    service.listen(0, '127.0.0.1')
    await once(service, 'listening')
    t.after(() => { service.close(); service.closeAllConnections() })
    process.env.TEAM_SERVER_URL = 'http://127.0.0.1:' + service.address().port + '/'
    process.env.TEAM_SERVER_TOKEN = 'wrong'
    await assert.rejects(requestCalculation({}), /鉴权失败/)
    process.env.TEAM_SERVER_TOKEN = 'example'
    await assert.rejects(requestCalculation({ busy: true }), /其他任务/)
    process.env.TEAM_SERVER_TIMEOUT_MS = '50'
    await assert.rejects(requestCalculation({ slow: true }), /超时/)
    process.env.TEAM_SERVER_TIMEOUT_MS = '5000'
    const out = await dataPrepare(example(), 3, { solverPreference: 'strictExact' })
    assert.equal(out.totalScore, 3000)
})
