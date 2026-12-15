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

    const single = fixture('single-jp-40')
    single.options = { solverPreference: 'auto' }
    const result = await post('maximize', single)
    assert.equal(result.totalScore, 1951151)
    const song = result.songs[0]
    assert.equal(song.teamOrder.recommendedTeamCardIds[2], song.captainCardId)
    const request = { eventType: single.event.eventType, liveVariant: 'solo',
        songs: single.player.eventSongs[single.eventId] }
    const pt = await post('pt-maximize', { ...single, request })
    const evaluation = await post('pt-evaluate', { ...single, request: {
        ...request, items: pt.team.items,
        teams: [{ cardIds: pt.team.evaluation.recommendedTeamCardIds, captainCardId: pt.team.captainCardId }],
    } })
    assert.deepEqual(evaluation.team.evaluation.averagePt, pt.team.evaluation.averagePt)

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
        assert.deepEqual(timed.songs.map(s => s.baselineScore), [1781497, 1995069, 2257206])
        assert.equal(new Set(timed.songs.flatMap(song => song.teamCardIds)).size, 15)
        console.log({ timing: timed.totalScore, solver: timed.solver })
    }
    console.log({ health, single: result.totalScore, medley: triple.totalScore,
        solver: triple.solver, reference: scalar.solver, averagePt: pt.team.evaluation.averagePt })
}

main().catch(error => { console.error(error); process.exitCode = 1 })
