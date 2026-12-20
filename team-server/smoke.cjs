// Run with Node 18+ against a running team server, from either checkout directory.
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const base = (process.env.TEAM_SERVER_URL || 'http://127.0.0.1:3100').replace(/\/+$/, '')
const token = process.env.TEAM_SERVER_TOKEN?.trim()
const api = mode => base + '/v1/' + mode + '/from-data'
const fixture = name => JSON.parse(readFileSync(join(__dirname,
    '../bangdream-optimize-portTsugu/benchmarks/real-cards', name, 'payload.json'), 'utf8'))

async function post(mode, payload) {
    const response = await fetch(api(mode), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(payload.options?.hitTiming ? 600000 : 90000),
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
        body: JSON.stringify(payload),
    })
    const result = await response.json()
    assert.equal(response.status, 200, result.message)
    assert.equal(result.status, 'ok')
    return result.data
}

async function main() {
    const health = await (await fetch(base + '/health')).json()
    assert.equal(health.status, 'ok')
    if (token) {
        const unauthenticated = await fetch(api('maximize'), { method: 'POST', body: '{}' })
        assert.equal(unauthenticated.status, 401)
    }

    if (process.argv.includes('--deadline')) {
        const large = fixture('medley-fixed-155')
        large.options = { solverPreference: 'strictExact', hitTiming: false }
        const expired = await fetch(api('maximize'), {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
            body: JSON.stringify({ ...large, timeLimitMs: 0 }),
        })
        assert.equal(expired.status, 504)
        assert.equal((await expired.json()).status, 'error')
        const partial = await post('maximize', { ...large, timeLimitMs: 3000 })
        assert.equal(partial.timedOut, true)
        assert.equal(partial.timeoutStage, 'selection')
        assert.equal(partial.metrics.medley.solverQuality, 'approximate')
        assert.equal(partial.metrics.cardCount, 155)
        assert.equal(partial.songs.length, 3)
        assert.equal(partial.totalScore, partial.songs.reduce((sum, s) => sum + s.score, 0))
        assert.equal(new Set(partial.songs.flatMap(s => s.teamCardIds)).size, 15)
        for (const song of partial.songs) {
            assert.equal(new Set(song.teamCardIds.map(id => large.cards[id].characterId)).size, 5)
            assert.equal(song.teamOrder.recommendedTeamCardIds[2], song.captainCardId)
        }
        assert.equal((await (await fetch(base + '/health')).json()).available, health.available)
        console.log({ timedOut: partial.timedOut, best: partial.totalScore })
    }

    const single = fixture('single-jp-40')
    single.options = { solverPreference: 'auto' }
    const result = await post('maximize', single)
    assert.equal(result.totalScore, 1951151)
    const song = result.songs[0]
    assert.equal(song.teamOrder.recommendedTeamCardIds[2], song.captainCardId)
    const request = { eventType: single.event.eventType, liveVariant: 'solo',
        songs: single.player.eventSongs[single.eventId] }
    const pt = await post('pt-maximize', { ...single, request })
    const timedPt = await post('pt-maximize', { ...single, request, timeLimitMs: 60000 })
    assert.deepEqual(timedPt.team, pt.team)
    assert.deepEqual(timedPt.scenario, pt.scenario)
    if (process.argv.includes('--deadline')) {
        const expired = await fetch(api('pt-maximize'), {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
            body: JSON.stringify({ ...single, request, timeLimitMs: 0 }),
        })
        assert.equal(expired.status, 504)
        assert.equal((await expired.json()).status, 'error')
        assert.equal((await (await fetch(base + '/health')).json()).available, health.available)
    }
    const evaluation = await post('pt-evaluate', { ...single, request: {
        ...request, items: pt.team.items,
        teams: [{ cardIds: pt.team.evaluation.recommendedTeamCardIds, captainCardId: pt.team.captainCardId }],
    } })
    assert.deepEqual(evaluation.team.evaluation.averagePt, pt.team.evaluation.averagePt)

    const chart = single.charts[0]
    const playLevel = single.songs[String(chart.songId)].difficulty[String(chart.difficulty)].playLevel
    const metaResponse = await fetch(base + '/v1/score-range/chart-meta', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
        body: JSON.stringify({ charts: [{ songId: chart.songId, difficulty: chart.difficulty, playLevel, data: chart.data }] }),
    })
    const metaBody = await metaResponse.json()
    assert.equal(metaResponse.status, 200, metaBody.message)
    assert.equal(metaBody.status, 'ok')
    const scoreRangeChartMeta = {
        schemaVersion: metaBody.data.schemaVersion,
        durationsMillis: metaBody.data.durationsMillis,
        charts: metaBody.data.charts,
    }
    const rangeBase = {
        ...single,
        charts: [],
        scoreRangeChartMeta,
        nowMillis: Date.now(),
    }
    const range75 = await post('score-range', {
        ...rangeBase,
        request: { eventType: single.event.eventType, currentPt: 0, targetTotalPt: 1000, autoBaseMultiplier: 0.75, maxResults: 3 },
    })
    assert.ok(Array.isArray(range75))
    const range50 = await post('score-range', {
        ...rangeBase,
        request: { eventType: single.event.eventType, currentPt: 0, targetTotalPt: 1000, autoBaseMultiplier: 0.5, maxResults: 3 },
    })
    assert.ok(Array.isArray(range50))

    const medley = fixture('medley-24')
    medley.options = { solverPreference: 'auto' }
    medley.player.cardList = Object.fromEntries(Object.entries(medley.player.cardList).slice(0, 15))
    const triple = await post('maximize', medley)
    assert.equal(triple.totalScore, 6054673)
    assert.equal(new Set(triple.songs.flatMap(song => song.teamCardIds)).size, 15)
    medley.options.solverPreference = 'scalar'
    const scalar = await post('maximize', medley)
    assert.deepEqual(scalar.songs, triple.songs)
    assert.equal(scalar.totalScore, triple.totalScore)
    if (process.argv.includes('--timing')) {
        medley.options = { solverPreference: 'auto', hitTiming: true }
        const timed = await post('maximize', medley)
        assert.equal(timed.totalScore, 6117616)
        assert.equal(timed.hitTiming.complete, true)
        assert.equal(timed.hitTiming.songs.length, 3)
        assert.equal(timed.baselineRevision, 'standard-v1')
        assert.deepEqual(timed.songs.map(s => s.baselineScore), [1789944, 1997856, 2264373])
        assert.equal(new Set(timed.songs.flatMap(song => song.teamCardIds)).size, 15)
        console.log({ timing: timed.totalScore, solver: timed.solver })
    }
    console.log({ health, single: result.totalScore, medley: triple.totalScore,
        solver: triple.solver, reference: scalar.solver, averagePt: pt.team.evaluation.averagePt })
}

main().catch(error => { console.error(error); process.exitCode = 1 })
