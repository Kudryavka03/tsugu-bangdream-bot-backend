require('ts-node/register')
require('tsconfig-paths/register')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { test } = require('node:test')
const { drawMicroChart } = require('@/components/microChart')
const { mirrorChart } = require('@/components/previewChart')
const { timingText } = require('@/teamBuilder/timingText')

const raw = [
    { type: 'BPM', beat: 0, bpm: 60 },
    { type: 'Single', beat: 1, lane: 1, charge: true },
    {
        type: 'Slide',
        connections: [{ beat: 2.5, lane: 0 }, { beat: 3.5, lane: 4, hidden: true },
            { beat: 4.5, lane: 2, flick: true, direction: 'Right', width: 3 }],
        curveControls: [{ beat: 3, lane: 4 }, { beat: 4, lane: 4 }],
    },
    { type: 'Directional', beat: 8, lane: 3, direction: 'Left', width: 2 },
]
const page = {
    song: 1, songCount: 1, songId: 650, songName: 'TARINAI', difficulty: 'SPECIAL', eventId: 332,
    skills: [], connections: [{ before: 2, after: 3 }], early: 1, late: 2, score: 1000, fps: 120,
    allRows: [
        { number: 1, time: 1, lane: 2, visualType: 'tap', kind: '单键', offset: 2, judgement: 'perfect' },
        { number: 2, time: 2.5, lane: 1, visualType: 'hold', kind: '绿条头', offset: 0 },
        { number: 3, time: 4.5, lane: 3, visualType: 'directional', direction: 'Right', width: 3,
            kind: '绿条定向尾滑 · 右滑 ×3', offset: -2, judgement: 'perfect' },
        { number: 4, time: 8, lane: 4, visualType: 'directional', direction: 'Left', width: 2,
            kind: '左滑 ×2', offset: 1, judgement: 'great' },
    ],
}
const result = {
    eventId: 332, items: {},
    songs: [{ songId: 650, difficulty: 4, captainCardId: 3, stat: 100, baselineScore: 900,
        teamOrder: { recommendedTeamCardIds: [1, 2, 3, 4, 5], skillOrderCardIds: [2, 1, 3, 4, 5],
            maxScorePathCount: 1, totalPathCount: 10 } }],
}

test('mirror text reflects one-based lanes and directions while preserving timing and team order', () => {
    for (const fps of [60, 120]) {
        const view = { ...page, fps, allRows: page.allRows.map(row => ({ ...row, offset: row.offset * fps / 120 })) }
        const original = timingText(view, result)
        const mirrored = timingText(view, result, true)
        assert.match(mirrored, /镜像谱面/)
        assert.match(mirrored, /6轨单键/)
        assert.match(mirrored, /5轨绿条定向尾滑 · 左滑 ×3/)
        assert.match(mirrored, /4轨右滑 ×2/)
        assert.equal(mirrored.replace(' · 镜像谱面', '').replace('6轨单键', '2轨单键')
            .replace('5轨绿条定向尾滑 · 左滑', '3轨绿条定向尾滑 · 右滑').replace('4轨右滑', '4轨左滑'), original)
        assert.equal(timingText(view, result, false), original)
    }
    assert.match(timingText({ ...page, normal: true }, result, true), /^正常击打计算 · 镜像谱面/)
})

test('mirrored micro geometry matches a reflected source chart with charge, arrows, curves and frame labels', async () => {
    const before = structuredClone({ raw, page })
    const render = async (view, chart, mirror) => (await drawMicroChart(view, [], 1305, chart, mirror)).toBuffer('png')
    const reflected = { ...page, allRows: page.allRows.map((row, i) => ({
        ...row, lane: [6, 7, 5, 4][i], direction: [undefined, undefined, 'Left', 'Right'][i],
    })) }
    const mirrored = await render(page, raw, true)
    const reference = await render(reflected, mirrorChart(raw))
    assert.ok(mirrored.equals(reference))
    assert.ok(!mirrored.equals(await render(page, raw, false)))
    // Older snapshots have no raw chart. Their ribbon endpoints are replay rows.
    assert.ok((await render(page, [], true)).equals(await render(reflected, [])))
    assert.deepEqual({ raw, page }, before)
})

test('live, saved and legacy micro requests pass mirror only to display, including explicit false', async t => {
    const stub = (name, exports) => {
        const id = require.resolve(name)
        require.cache[id] = { id, filename: id, loaded: true, exports }
    }
    const payload = { charts: [{ data: raw }], options: { hitTiming: true }, player: {} }
    const plan = { payload, result: { ...result, hitTiming: { songs: [{ input: { skills: Array(6) } }] } } }
    const prepare = t.mock.fn(async () => payload)
    const solve = t.mock.fn(async () => plan.result)
    const render = t.mock.fn(async data => data.mirror ? 'mirrored' : 'original')
    stub('@/types/Song', { Song: class {} })
    stub('@/types/Event', {})
    stub('@/teamBuilder/authorization', { authorizeTeamClient: (_, __, next) => next() })
    stub('@/teamBuilder/profile', { TeamProfileError: class extends Error {} })
    stub('@/teamBuilder/client', { requestCalculation: solve, calculationModes: [], CalculationError: class extends Error {} })
    stub('@/teamBuilder/dataPrepare', { preparePayload: prepare, adaptResult: () => ({ orders: [{}], songList: [{}] }) })
    // PT optimization loads the live catalog, which these routes do not use.
    stub('@/teamBuilder/ptMaximize', {})
    stub('@/teamBuilder/scoreRange', {})
    stub('@/teamBuilder/types', {})
    stub('@/teamBuilder/timingPlan', { createTimingPlan: async () => plan, timingPage: async () => ({ ...page }) })
    stub('@/teamBuilder/regularChart', { regularPage: () => ({ ...page, normal: true }) })
    stub('@/teamBuilder/mainDeck', { loadMainDeck: async () => ({}) })
    stub('@/teamBuilder/microSongs', {
        selectMicroSongs: async () => ({ event: { eventId: 332 }, songs: [{}], slot: 1 }), microSongName: () => 'TARINAI',
    })
    stub('@/database/playerDB', { PlayerDB: class {
        async updCurrentEvent() { return { currentEvent: 332 } }
        teamRuns = { findById: async id => ({ id, run: { result, payload } }) }
    } })
    stub('@/database/compositionResultDB', { compositionResultDB: class {} })
    stub('@/view/calcResult', {})
    stub('@/view/hitTiming', { drawHitTiming: render })
    stub('@/routers/utils', { listToBase64Old: items => items })
    const express = require('express')
    const { calcResultRouter } = require('@/routers/calcResult')
    const server = express().use(express.json()).use('/calcResult', calcResultRouter).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => { server.close(); server.closeAllConnections() })
    const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/calcResult${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mainServer: 3, playerId: 1, ...body }),
    })
    assert.equal((await post('/micro', { mirror: 'invalid' })).status, 400)
    assert.equal(solve.mock.callCount(), 0)
    assert.deepEqual((await (await post('/micro', { mirror: true })).json()).data.items, ['mirrored'])
    assert.deepEqual(prepare.mock.calls[0].arguments[2], { hitTiming: true })
    assert.equal(solve.mock.calls[0].arguments[0], payload)
    assert.deepEqual((await (await post('/micro', { mirror: false, normal: true })).json()).data.items, ['original'])
    assert.deepEqual(prepare.mock.calls[1].arguments[2], { normalMainDeck: true })
    assert.deepEqual((await (await post('/detail', { mirror: true, calculationId: 'T0123456789ab' })).json()).data.items, ['mirrored'])
    assert.equal(solve.mock.callCount(), 2)
    assert.deepEqual(await (await post('', { mirror: true, hitTiming: true, useEasyBG: true })).json(), ['mirrored'])
    assert.deepEqual(payload.charts, [{ data: raw }])
})
