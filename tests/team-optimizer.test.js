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
    async existLocalCache() { return false },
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
const { adaptPtResult, missionSupport, ptMaximizeRequest } = require('@/teamBuilder/ptMaximize')
const { adaptScoreRange } = require('@/teamBuilder/scoreRange')

const fixturePlayerId = 4242

function example() {
    const player = new playerDetail(fixturePlayerId)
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

const uniform = { expectedStat: 301000, leaderScoreUp: 1.25, leaderSkillDuration: 6.5 }

test('PT event variants and leader defaults match the editor but teammate values must come from the caller', async t => {
    const domain = '../bangdream-optimize-portTsugu/apps/web/src/domain/player-settings.js'
    if (!require('node:fs').existsSync(require('node:path').join(__dirname, domain))) return t.skip('需要组队内核子模块')
    const web = await import(domain)
    const defaults = web.createDefaultPtMaximizeConfig()
    const songs = [{ songId: 1, difficulty: 3 }]
    for (const [eventType, expected] of Object.entries(defaults.liveVariantByEventType)) {
        const input = expected === 'cooperative' ? { cooperative: { teammates: uniform } } : {}
        const request = ptMaximizeRequest(eventType, songs, input, 300000)
        assert.equal(request.liveVariant, expected)
        assert.equal(request.missionSupportPtBonus, eventType === 'mission_live' ? defaults.missionSupportPtBonus : undefined)
        assert.deepEqual(require('@/teamBuilder/types').ptLiveVariants.get(eventType), web.allowedLiveVariants(eventType, 'ptMaximize'))
        if (expected === 'cooperative') {
            assert.equal(request.minimumPersonalStat, defaults.minimumPersonalStat)
            assert.deepEqual(request.cooperative.teammates, uniform)
            assert.throws(() => ptMaximizeRequest(eventType, songs, {}, 300000), /队友参数/)
            assert.deepEqual(request.cooperative.leaderSelection, { mode: defaults.cooperativeLeaderMode })
        } else assert.equal(request.minimumPersonalStat, undefined)
        if (expected === 'versus') assert.deepEqual(request.versus, { teamRank: defaults.versusTeamRank })
        if (expected === 'festival') assert.deepEqual(request.festival, { teamRank: defaults.festivalTeamRank, won: defaults.festivalWon })
    }
    const opts = { missionSupportPtBonus: 0, minimumPersonalStat: 0, eventType: 'versus', songs: [], cooperative: { teammates: uniform } }
    const coop = ptMaximizeRequest('mission_live', songs, opts)
    assert.equal(coop.minimumPersonalStat, 0)
    assert.equal(coop.missionSupportPtBonus, 0)
    assert.equal(coop.eventType, 'mission_live')
    assert.deepEqual(coop.songs, songs)
    assert.deepEqual(ptMaximizeRequest('festival', songs, { festival: { won: false } }).festival, { teamRank: 0, won: false })
    assert.throws(() => ptMaximizeRequest('medley', songs, { liveVariant: 'solo' }), /组曲/)
    assert.throws(() => ptMaximizeRequest('versus', songs, { minimumPersonalStat: 0 }), /协力/)
})

test('cooperative PT requires one complete uniform object or exactly four complete teammates', () => {
    const request = teammates => ptMaximizeRequest('live_try', [], { cooperative: { teammates } })
    for (const invalid of [null, undefined, {}, [], [uniform], [uniform, uniform], [uniform, uniform, uniform, {}],
        { ...uniform, expectedStat: -1 }, { ...uniform, leaderScoreUp: NaN }, { ...uniform, leaderSkillDuration: '7' }]) {
        assert.throws(() => request(invalid), /队友参数/)
    }
    const four = [1,2,3,4].map(i => ({ ...uniform, expectedStat: 290000 + i }))
    assert.deepEqual(request(four).cooperative.teammates, four)
    assert.equal(ptMaximizeRequest('challenge', [], { liveVariant: 'challenge_cp' }).cooperative, undefined)
    assert.equal(ptMaximizeRequest('live_try', [], { liveVariant: 'solo' }).cooperative, undefined)
})

test('mission support is explicit, floors raw band power once, and preserves a legacy PT bonus', () => {
    for (const variant of ['solo', 'cooperative']) {
        const request = (support, bonus) => ptMaximizeRequest('mission_live', [], { liveVariant: variant, missionSupportPtBonus: bonus,
            ...(variant === 'cooperative' && { cooperative: { teammates: uniform } }) }, support)
        assert.throws(() => request(), /支援乐队综合力.*--support/)
        for (const [power, pt] of [[0, 0], [2999, 0], [3000, 1], [282999, 94], [285000, 95]]) {
            assert.equal(request(power).missionSupportPtBonus, pt)
            assert.equal(request(power, pt).missionSupportPtBonus, pt)
            assert.equal(request(undefined, pt).missionSupportPtBonus, pt)
        }
        assert.throws(() => request(282999, 95), /不一致/)
        for (const invalid of [-1, 1.2, null, '100', 10000001]) assert.throws(() => request(invalid), /支援乐队综合力/)
    }
    assert.equal(missionSupport('challenge', 300000, 100), undefined)
})

function ptResult(liveVariant = 'medley') {
    const medley = liveVariant === 'medley'
    const { songs, items } = result()
    const teams = songs.map(s => ({
        items: { ...items }, teamCardIds: s.teamCardIds, captainCardId: s.captainCardId, totalStat: s.stat,
        recommendedTeamCardIds: [...s.teamCardIds].reverse(),
        scoreDistribution: { scoreSum: 2001, sampleCount: 2, minScore: 1000, maxScore: 1001 },
    }))
    const summary = { averagePt: { ptSum: 2101, sampleCount: 8 }, minPt: 262, maxPt: 263 }
    const { recommendedTeamCardIds, scoreDistribution, ...team } = teams[0]
    return {
        eventId: medley ? 287 : 317, eventType: medley ? 'medley' : 'challenge', liveVariant,
        songs: songs.slice(0, medley ? 3 : 1).map(({ songId, difficulty }) => ({ songId, difficulty })),
        scenario: { includesFever: liveVariant === 'cooperative' },
        ...(medley ? { medley: { ...summary, teams, totalStat: 301, totalScoreSum: 24012, sampleCount: 8 } }
            : { team: { ...team, pointBonusBasisPoints: 12500, evaluation: { ...summary, recommendedTeamCardIds, scoreDistribution } } }),
    }
}

test('PT display uses joint medley PT, actual placement and gear, and rejects mismatched lineups', async () => {
    const p = await preparePayload(example(), 3, {}, 'pt-maximize')
    const display = adaptPtResult(p, 'medley', ptResult())
    assert.equal(display.averagePt, 262.625)
    assert.equal(display.averageScore, 3002)
    assert.deepEqual(display.rewards.map(r => r.pt), [788, 3939, 7879, 11818])
    assert.deepEqual(display.team.map(cards => cards.map(c => c.card.cardId)), [[5,4,3,2,1],[10,9,8,7,6],[15,14,13,12,11]])
    assert.equal(display.team[0][4].training, false)
    for (const invalidate of [
        r => r.liveVariant = 'solo', r => r.songs.pop(), r => r.medley.averagePt.sampleCount = 0,
        r => r.medley.teams[1].items.band = '99', r => r.medley.teams[0].teamCardIds[0] = 11,
        r => r.medley.teams[0].recommendedTeamCardIds[2] = 4,
    ]) {
        const invalid = ptResult()
        invalidate(invalid)
        assert.throws(() => adaptPtResult(p, 'medley', invalid), /方案与本次配置不符/)
    }
})

test('fixed PT reports preserve submitted positions, gear and score mode for all three songs', async () => {
    const payload = await preparePayload(example(), 3, {}, 'pt-evaluate')
    const data = ptResult()
    const request = { teams: data.medley.teams.map(t => ({ cardIds: [...t.teamCardIds], captainCardId: t.captainCardId })),
        items: { ...data.medley.teams[0].items }, scoreMode: { mode: 'auto', baseMultiplier: 0.5 } }
    data.scoreMode = { ...request.scoreMode }
    const render = () => adaptPtResult(payload, 'medley', data, undefined, request)
    const display = render()
    assert.deepEqual(display.team.map(team => team.map(c => c.card.cardId)), request.teams.map(t => t.cardIds))
    assert.deepEqual(display.scoreMode, request.scoreMode)
    for (const change of [r => r.items.band = '10', r => r.teams[2].cardIds.reverse(), r => r.scoreMode.baseMultiplier = 0.75]) {
        const invalid = structuredClone(request)
        change(invalid)
        assert.throws(() => adaptPtResult(payload, 'medley', data, undefined, invalid), /方案与本次配置不符/)
    }
})

function rangePlan() {
    return { eventType: 'challenge', targetDeltaPt: 425, teamCardIds: [3, 5, 2, 1, 4], items: result().items,
        totalStat: 250000, pointBonusBasisPoints: 0, playCount: 1, totalFireCost: 1,
        plays: [{ songId: 10, difficulty: 3, fireMultiplier: 5, pt: 425, score: 1000000, count: 1 }] }
}

test('Auto plans preserve the exact order, sum repeated plays and reject incorrect songs, points and fire', async () => {
    const payload = await preparePayload(example(), 3, {}, 'score-range')
    const request = { currentPt: 100, targetTotalPt: 620 }
    const plan = { ...rangePlan(), eventType: 'medley', targetDeltaPt: 520, playCount: 3, totalFireCost: 4,
        plays: [{ songId: 10, difficulty: 3, fireMultiplier: 10, pt: 220, score: 1000000, count: 2 },
            { songId: 11, difficulty: 3, fireMultiplier: 1, pt: 80, score: 850000, count: 1 }] }
    const display = adaptScoreRange(payload, request, [plan, plan, plan, plan])
    assert.equal(display.plans.length, 3)
    assert.deepEqual(display.plans[0].team.map(c => c.card.cardId), plan.teamCardIds)
    assert.deepEqual(display.plans[0].plays.map(p => p.cost), [2, 0])
    assert.deepEqual(adaptScoreRange(payload, request, []).plans, [])
    for (const change of [p => p.plays[0].songId = 12, p => p.plays[0].pt++, p => p.plays[1].fireMultiplier = 4,
        p => p.teamCardIds[0] = 2, p => p.totalFireCost++, p => p.playCount++]) {
        const invalid = structuredClone(plan)
        change(invalid)
        assert.throws(() => adaptScoreRange(payload, request, [invalid]), /方案与本次配置不符/)
    }
})

test('PT and Auto endpoints solve once per image without writing a score run and keep raw JSON by default', async t => {
    const express = require('express')
    api.events[317] = { ...event, eventType: 'challenge' }
    api.events[336] = { ...event, eventType: 'mission_live' }
    const client = require('@/teamBuilder/client')
    const solve = t.mock.method(client, 'requestCalculation', async (p, mode, deadline) => {
        assert.equal(p.options.hitTiming, false)
        assert.equal(p.player.playerId, 0)
        assert.equal(Object.keys(p.player.cardList).length, 70)
        assert.deepEqual(p.request.songs, [{ songId: 10, difficulty: 3 }])
        if (mode === 'score-range') return [rangePlan()]
        const result = ptResult(p.request.liveVariant)
        if (mode === 'pt-evaluate') {
            delete result.team.evaluation.recommendedTeamCardIds
            return { ...result, scoreMode: { mode: 'manual' } }
        }
        assert.equal(mode, 'pt-maximize')
        if (p.eventId === 336) {
            assert.equal(p.request.missionSupportPtBonus, 94)
            assert.equal(p.request.supportBand, undefined)
            assert.equal(p.supportBand, undefined)
            result.eventId = 336
            result.eventType = 'mission_live'
            result.scenario.missionSupportPtBonus = 94
        }
        if (p.request.liveVariant === 'cooperative') {
            assert.ok(deadline > performance.now())
            assert.equal(p.request.minimumPersonalStat, 0)
            delete result.team.evaluation.recommendedTeamCardIds
            result.team.evaluation.averageCpGain = { ptSum: 71, sampleCount: 5 }
        }
        return result
    })
    const draw = t.mock.fn(async () => [Buffer.from('rendered')])
    const drawRange = t.mock.fn(async () => [Buffer.from('rendered')])
    stub('@/view/calcResult', { drawPtResult: draw, drawScoreRange: drawRange })
    stub('@/view/hitTiming', {})
    stub('@/database/compositionResultDB', { compositionResultDB: class {} })
    stub('@/database/playerDB', { PlayerDB: class { async getPlayer() { return example() } } })
    const { calcResultRouter } = require('@/routers/calcResult')
    const server = express().use(express.json()).use('/calcResult', calcResultRouter).listen(0, '127.0.0.1')
    t.after(() => { server.close(); server.closeAllConnections() })
    await once(server, 'listening')
    const post = async (path, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/calcResult/${path}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.TEAM_BUILDER_TOKEN ?? ''}` },
            body: JSON.stringify({ playerId: fixturePlayerId, mainServer: 3, eventId: 317, songs: [{ songId: 10, difficulty: 3 }], ...body }),
        })
        return response.json()
    }
    const body = { mode: 'pt-maximize', request: { minimumPersonalStat: 0, cooperative: { teammates: uniform } }, budgetSeconds: 20 }
    for (const [path, opts] of [['team', { mode: 'pt-maximize' }], ['pt-maximize', {}], ['pt-maximize', { image: true }]]) {
        assert.match((await post(path, { ...opts, request: { liveVariant: 'cooperative' } })).message, /队友参数/)
    }
    assert.equal(solve.mock.callCount(), 0)
    const image = await post('team', body)
    assert.equal(image.data.items[0].type, 'base64')
    assert.equal(image.data.calculationId, undefined)
    assert.equal(draw.mock.calls[0].arguments[0].rewards[3].cp, 213)
    const text = await post('team', { ...body, text: true })
    assert.equal(text.data.result.liveVariant, 'cooperative')
    assert.equal(text.data.result.rewards[0].pt, 263)
    assert.equal(text.data.calculationId, undefined)
    const legacy = await post('pt-maximize', { image: true, useEasyBG: false, compress: false, request: { liveVariant: 'challenge_cp' } })
    assert.deepEqual(legacy.data.items, image.data.items)
    assert.deepEqual(draw.mock.calls[1].arguments[0].rewards.map(r => r.pt), [263, 525, 1051, 2101])
    assert.deepEqual(draw.mock.calls[1].arguments.slice(1), [false, false])
    const raw = await post('pt-maximize', {})
    assert.deepEqual(raw.data, ptResult('solo'))
    for (const conflict of [{ save: true }, { hitTiming: true }, { solverPreference: 'fastApproximate' }]) {
        assert.equal((await post('team', { ...body, ...conflict })).status, 'error')
    }
    assert.equal(draw.mock.callCount(), 2)
    assert.equal(solve.mock.callCount(), 4)
    const evaluation = { teams: [{ cardIds: [1, 2, 3, 4, 5], captainCardId: 3 }], items: result().items }
    const fixed = await post('pt-evaluate', { image: true, request: evaluation })
    assert.deepEqual(fixed.data.items, image.data.items)
    assert.equal(draw.mock.calls.at(-1).arguments[0].scoreMode.mode, 'manual')
    assert.equal((await post('pt-evaluate', { request: evaluation })).data.team.captainCardId, 3)
    const range = { currentPt: 99575, targetTotalPt: 100000 }
    const plans = await post('score-range', { image: true, useEasyBG: false, compress: false, request: range })
    assert.deepEqual(plans.data.items, image.data.items)
    assert.equal(drawRange.mock.calls[0].arguments[0].delta, 425)
    assert.deepEqual(drawRange.mock.calls[0].arguments.slice(1), [false, false])
    assert.deepEqual((await post('score-range', { request: range })).data, [rangePlan()])
    assert.equal(solve.mock.callCount(), 8)
    for (const [path, opts] of [['team', body], ['pt-maximize', { image: true }]]) {
        const request = { ...opts, eventId: 336 }
        const before = solve.mock.callCount()
        assert.match((await post(path, request)).message, /支援乐队综合力/)
        assert.equal(solve.mock.callCount(), before)
        const response = await post(path, { ...request, supportBand: 282999 })
        assert.deepEqual(response.data.items, image.data.items)
        const display = draw.mock.calls.at(-1).arguments[0]
        assert.equal(display.supportBand, 282999)
        assert.equal(display.scenario.missionSupportPtBonus, 94)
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
        if (payload.expired) {
            assert.ok(payload.timeLimitMs > 0 && payload.timeLimitMs < 5000)
            res.writeHead(504, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify({ status: 'error', message: '组曲计算超时，尚未得到完整方案。' }))
        }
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
    await assert.rejects(requestCalculation({ expired: true, event: { eventType: 'medley' } }),
        { status: 504, message: /尚未得到完整方案/ })
    await assert.rejects(requestCalculation({ expired: true }, 'pt-maximize', performance.now() + 4000), { status: 504 })
    await assert.rejects(requestCalculation({ event: { eventType: 'medley' } }, 'maximize', performance.now() - 1),
        { status: 504 })
    const out = await dataPrepare(example(), 3, { solverPreference: 'strictExact' })
    assert.equal(out.totalScore, 3000)
})

test('timing refreshes the player-status deck and actual stats, never exposes the profile or falls back to stale data', async t => {
    const lookup = require('@/api/getApi')
    const original = lookup.callAPIAndCacheResponse
    const { loadMainDeck } = require('@/teamBuilder/mainDeck')
    const requests = []
    const entries = [1, 2, 3, 4, 5].map(id => ({
        situationId: id, level: 60, skillLevel: id, limitBreakRank: 2, trainingStatus: 'done', illust: 'normal',
        userAppendParameter: { performance: 201, technique: 202, visual: 203,
            characterPotentialPerformance: 5, characterBonusPerformance: 4 },
    }))
    const profile = {
        userId: '753159', userName: 'PRIVATE_NAME', userProfileSituation: {}, publishTotalDeckPowerFlg: true,
        mainDeckUserSituations: { entries },
        mainUserDeck: { deckName: 'PRIVATE_TEAM', leader: 4, member1: 2, member2: 3, member3: 5, member4: 1 },
        enabledUserAreaItems: { entries: [{ areaItemCategory: 61, level: 2 }, { areaItemCategory: 62, level: 0 }] },
    }
    const before = entries.map(e => api.cards[e.situationId].stat[60])
    entries.forEach(({ situationId: id }) => {
        api.cards[id].stat[60] = { performance: 10000 + id, technique: 11000, visual: 12000 }
    })
    let response = { result: true, data: { profile } }
    lookup.callAPIAndCacheResponse = async (...args) => {
        if (!args[0].includes('/player/')) return original(...args)
        requests.push(args)
        if (response instanceof Error) throw response
        return structuredClone(response)
    }
    t.after(() => {
        lookup.callAPIAndCacheResponse = original
        entries.forEach(({ situationId: id }, i) => { api.cards[id].stat[60] = before[i] })
    })
    const player = await loadMainDeck(3, 753159)
    player.currentEvent = 287
    const p = await preparePayload(player, 3, { hitTiming: true }, 'maximize',
        [10, 10, 11].map(songId => ({ songId, difficulty: 3 })))
    assert.deepEqual(p.mainDeck.cardIds, [5, 2, 4, 3, 1])
    assert.deepEqual(p.mainDeck.memberStats[4], [10214, 11202, 12203])
    assert.deepEqual(Object.keys(p.player.cardList), ['1', '2', '3', '4', '5'])
    assert.equal(p.player.cardList[4].skillLevel, 4)
    assert.deepEqual(p.player.areaItem, { 59: { level: 2 } })
    assert.equal(p.player.playerId, 0)
    assert.doesNotMatch(JSON.stringify([p, player]), /753159|PRIVATE_NAME|PRIVATE_TEAM/)
    const fixed = result()
    Object.assign(fixed, { solver: 'fixedMainDeck', mainDeck: { slot: 1, cardIds: p.mainDeck.cardIds }, hitTiming: { complete: true },
        items: { band: null, attribute: null, magazine: null } })
    fixed.songs = fixed.songs.map(s => ({ ...s, captainCardId: 4, teamCardIds: p.mainDeck.cardIds,
        originalPlacement: { score: s.score, maxScorePathCount: 5, totalPathCount: 1024 },
        teamOrder: { ...s.teamOrder, recommendedTeamCardIds: p.mainDeck.cardIds, skillOrderCardIds: [1, 5, 4, 3, 2] } }))
    assert.deepEqual(adaptResult(p, fixed).capital.map(c => c.card.cardId), [4, 4, 4])
    // Only the explicit live normal mode may reuse this five-card profile
    // for three ordinary charts. Never drop the equipped gear or actual stats.
    const live = await preparePayload(player, 3, { normalMainDeck: true }, 'maximize', p.player.eventSongs[287])
    assert.equal(p.normalMainDeck, undefined)
    assert.equal(live.normalMainDeck, true)
    assert.equal(live.options.hitTiming, false)
    assert.deepEqual(live.mainDeck, p.mainDeck)
    assert.deepEqual(live.player, p.player)
    const regular = { ...fixed, solver: 'normalMainDeck', hitTiming: undefined }
    assert.equal(adaptResult(live, regular).hitTiming, false)
    assert.throws(() => adaptResult(live, fixed), /方案与本次配置不符/)
    assert.throws(() => adaptResult(p, regular), /方案与本次配置不符/)
    await assert.rejects(preparePayload(player, 3, { normalMainDeck: true, hitTiming: true }), /有效的玩家主队/)
    await assert.rejects(preparePayload(example(), 3, { normalMainDeck: true }), /有效的玩家主队/)
    fixed.songs[0].teamOrder.recommendedTeamCardIds = [2, 5, 4, 3, 1]
    // Equivalent layouts use the same canonical representative across inputs.
    assert.doesNotThrow(() => adaptResult(p, fixed))
    fixed.songs[0].teamOrder.maxScorePathCount = 12
    fixed.songs[1].teamOrder.recommendedTeamCardIds = [5, 2, 3, 4, 1]
    fixed.songs[1].captainCardId = 3
    fixed.songs[1].originalPlacement = { score: 999, maxScorePathCount: 20, totalPathCount: 1024 }
    const recommended = adaptResult(p, fixed)
    assert.deepEqual(recommended.capital.map(c => c.card.cardId), [4, 3, 4])
    assert.deepEqual(recommended.orders[0].recommendedTeamCardIds, [2, 5, 4, 3, 1])
    assert.deepEqual(recommended.team[0].map(m => m.card.cardId), [1, 5, 4, 3, 2])
    assert.deepEqual(p.mainDeck.cardIds, [5, 2, 4, 3, 1])
    for (const breakOrder of [
        s => { s.teamOrder.maxScorePathCount = 4 },
        s => { s.originalPlacement.score++ },
        s => { delete s.originalPlacement },
        s => { s.teamOrder.recommendedTeamCardIds[1] = 6 },
        s => { s.captainCardId = 3 },
    ]) {
        const invalid = structuredClone(fixed)
        breakOrder(invalid.songs[0])
        assert.throws(() => adaptResult(p, invalid), /方案与本次配置不符/)
    }

    profile.mainUserDeck = undefined
    entries[3].userAppendParameter.performance += 17
    const changed = await loadMainDeck(3, 753159)
    assert.deepEqual(changed.mainDeck.cardIds, [4, 2, 1, 3, 5])
    assert.equal(changed.mainDeck.memberStats[4][0], 10231)
    assert.equal(requests.length, 2)
    assert(requests.every(([url, age, , forceCache]) => url.includes('/player/cn/') && age === 0 && !forceCache))
    profile.publishTotalDeckPowerFlg = false
    await assert.rejects(loadMainDeck(3, 753159), /公开综合力/)
    profile.publishTotalDeckPowerFlg = true
    for (const invalid of [{ result: true, data: { profile, cache: true } },
        { result: true, data: { profile: { ...profile, userId: '333999' } } }, new Error('PRIVATE_NAME 753159')]) {
        response = invalid
        await assert.rejects(loadMainDeck(3, 753159), error =>
            /最新状态/.test(error.message) && !/PRIVATE|753159|333999/.test(error.message))
    }
})

test('each team mode runs once with timing off and saves only the selected cards for detail', async t => {
    const { calculateTeamRun, selectedPayload } = require('@/teamBuilder/teamRun')
    const client = require('@/teamBuilder/client')
    const original = client.requestCalculation
    t.after(() => { client.requestCalculation = original })
    for (const solverPreference of ['auto', 'fastApproximate', 'strictExact']) {
        const calls = []
        client.requestCalculation = async p => { calls.push(p); return result() }
        const payload = await preparePayload(example(), 3, { solverPreference })
        const run = await calculateTeamRun(payload)
        assert.equal(calls.length, 1)
        assert.deepEqual(calls[0].options, { solverPreference, hitTiming: false })
        assert.equal(run.plan, undefined)
        const chosen = selectedPayload(payload, run.result)
        assert.equal(Object.keys(payload.player.cardList).length, 70)
        assert.equal(Object.keys(chosen.cards).length, 15)
        assert.equal(Object.keys(chosen.player.cardList).length, 15)
        assert.deepEqual(chosen.charts.map(c => c.songId), [10, 10, 11])
    }
})

test('timing can improve positions but cannot move cards between songs or substitute gear', async t => {
    const { timeSelectedTeams, selectedPayload, matchesSelection } = require('@/teamBuilder/teamRun')
    const client = require('@/teamBuilder/client')
    const original = client.requestCalculation
    t.after(() => { client.requestCalculation = original })
    const selection = result()
    const payload = selectedPayload(await preparePayload(example(), 3), selection)
    const replay = { ...result(), solver: 'timingSelectedTeams', placementRevision: 'canonical-v1', baselineRevision: 'standard-v1' }
    for (const song of replay.songs) song.baselineScore = song.score
    assert.equal(matchesSelection(selection, replay), true)
    assert.equal(matchesSelection(selection, { ...replay, baselineRevision: undefined }), false)
    const missing = structuredClone(replay)
    delete missing.songs[1].baselineScore
    assert.equal(matchesSelection(selection, missing), false)
    replay.songs[0].teamOrder.recommendedTeamCardIds = [2, 1, 3, 4, 5]
    assert.equal(matchesSelection(selection, replay), true)
    for (const mismatch of ['band', 'teams', 'solver', 'version', 'captain']) {
        const calls = []
        client.requestCalculation = async p => {
            calls.push(p)
            const output = structuredClone(replay)
            if (mismatch === 'band') output.items.band = '1000'
            if (mismatch === 'teams') [output.songs[0], output.songs[1]] = [output.songs[1], output.songs[0]]
            if (mismatch === 'solver') output.solver = 'timingExact'
            if (mismatch === 'version') delete output.placementRevision
            if (mismatch === 'captain') output.songs[0].captainCardId = 2
            return output
        }
        await assert.rejects(timeSelectedTeams(payload, selection), /击打优化的队伍、道具或站位算法/)
        assert.equal(calls.length, 1)
        assert.deepEqual(calls[0].timingTeams, {
            teams: selection.songs.map(s => s.teamOrder.recommendedTeamCardIds),
            items: selection.items,
        })
        assert.equal(calls[0].mainDeck, undefined)
        assert.equal(calls[0].options.hitTiming, true)
        assert.equal(calls[0].charts.length, 3)
    }
})

test('all --timing modes use the exact same replay step regardless of pool size', async t => {
    const { calculateTeamRun, selectedPayload } = require('@/teamBuilder/teamRun')
    const client = require('@/teamBuilder/client')
    const original = client.requestCalculation
    t.after(() => { client.requestCalculation = original })
    let previous
    for (const solverPreference of ['auto', 'fastApproximate', 'strictExact']) {
        const calls = []
        client.requestCalculation = async p => {
            calls.push(p)
            if (p.options.hitTiming) throw new Error('reached replay')
            return result()
        }
        const payload = await preparePayload(example(), 3, { hitTiming: true, solverPreference })
        const input = solverPreference === 'fastApproximate' ? selectedPayload(payload, result()) : payload
        await assert.rejects(calculateTeamRun(input), /reached replay/)
        assert.equal(calls.length, 2)
        assert.deepEqual(calls[0].options, { hitTiming: false, solverPreference })
        assert.equal(calls[1].options.hitTiming, true)
        assert.ok(calls[1].timingTeams)
        if (previous) assert.deepEqual(calls[1], previous)
        previous = calls[1]
    }
})

test('selection timeout returns only a complete lineup, with a regular replay even if timing was requested', async t => {
    const { calculateTeamRun, selectedPayload, teamTextResult } = require('@/teamBuilder/teamRun')
    const client = require('@/teamBuilder/client')
    const p = await preparePayload(example(), 3, { hitTiming: true, solverPreference: 'strictExact' })
    const partial = { ...result(), timedOut: true, timeoutStage: 'selection' }
    const call = t.mock.method(client, 'requestCalculation', async () => partial)
    const run = await calculateTeamRun(p)
    assert.equal(call.mock.callCount(), 1)
    assert.equal(run.plan, undefined)
    assert.equal(run.composition.timedOut, true)
    assert.equal(run.composition.approximate, true)
    assert.equal(teamTextResult(run.result).timeoutStage, 'selection')
    const saved = selectedPayload(p, run.result)
    assert.equal(saved.options.hitTiming, false)
    assert.equal(p.options.hitTiming, true)
    assert.equal(Object.keys(saved.cards).length, 15)
    assert.equal(adaptResult(saved, run.result).totalScore, 3000)
    partial.songs.pop()
    await assert.rejects(calculateTeamRun(p), /方案与本次配置不符/)
})

test('medley shares one deadline and falls back only on a timing timeout', async t => {
    const { calculateTeamRun, selectedPayload } = require('@/teamBuilder/teamRun')
    const client = require('@/teamBuilder/client')
    const p = await preparePayload(example(), 3, { hitTiming: true })
    const complete = { ...result(), metrics: { medley: { solverQuality: 'exact' } } }
    const deadlines = []
    let status = 504
    t.mock.method(client, 'requestCalculation', async (payload, mode, deadline) => {
        deadlines.push(deadline)
        if (payload.timingTeams) throw new client.CalculationError('timing failed', status)
        return complete
    })
    const run = await calculateTeamRun(p)
    assert.equal(deadlines.length, 2)
    assert.ok(deadlines[0] > performance.now() && deadlines[0] <= performance.now() + 180000)
    assert.equal(deadlines[0], deadlines[1])
    assert.equal(run.composition.timeoutStage, 'timing')
    assert.equal(run.composition.approximate, false)
    assert.equal(run.plan, undefined)
    assert.equal(run.result.totalScore, complete.totalScore)
    assert.equal(run.result.timedOut, true)
    assert.equal(selectedPayload(p, run.result).options.hitTiming, false)
    status = 502
    await assert.rejects(calculateTeamRun(p), /timing failed/)
})

test('a per-run budget covers both requests, accepts 20–300 seconds and defaults to 180', async t => {
    const { calculateTeamRun } = require('@/teamBuilder/teamRun')
    const client = require('@/teamBuilder/client')
    const p = await preparePayload(example(), 3, { hitTiming: true })
    const previous = process.env.TEAM_SERVER_TIMEOUT_MS
    t.after(() => {
        if (previous === undefined) delete process.env.TEAM_SERVER_TIMEOUT_MS
        else process.env.TEAM_SERVER_TIMEOUT_MS = previous
    })
    process.env.TEAM_SERVER_TIMEOUT_MS = '600000'
    const calls = []
    t.mock.method(client, 'requestCalculation', async (input, mode, deadline) => {
        calls.push(deadline)
        if (input.timingTeams) throw new client.CalculationError('timeout', 504)
        return result()
    })
    for (const invalid of [0, 19, 301, 20.5, null, '90', [90]]) {
        await assert.rejects(calculateTeamRun(p, invalid), /20 至 300/)
    }
    assert.equal(calls.length, 0)
    for (const seconds of [undefined, 20, 90, 240, 300]) {
        const start = performance.now()
        const run = await calculateTeamRun(p, seconds)
        const ms = (seconds ?? 180) * 1000
        assert.ok(calls[0] >= start + ms && calls[0] <= performance.now() + ms)
        assert.deepEqual(calls, [calls[0], calls[0]])
        assert.equal(run.result.timeoutStage, 'timing')
        calls.length = 0
    }
})
