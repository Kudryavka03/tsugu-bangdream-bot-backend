require('ts-node/register')
require('tsconfig-paths/register')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { existsSync } = require('node:fs')
const client = require('@/teamBuilder/client')
const { createTimingPlan, timingPage, editTimingPlan } = require('@/teamBuilder/timingPlan')
const { maxScoreProbability, placementAdvice, timingText } = require('@/teamBuilder/timingText')
const { TimingPlanDB } = require('@/database/timingPlanDB')

const web = { skip: !existsSync('bangdream-optimize-portTsugu/apps/web/src/domain/timing-plan.js') && '需要组队内核子模块' }

// Two simultaneous notes are dispatched in reverse order. An ordinary
// sub-frame rounding error must not be presented as a deliberate shift.
async function sample() {
    const { TIMING_REVISION, TIMING_PREPARATION_REVISION } = await require('../src/teamBuilder/timingWeb.cjs')()
    const scoringRevision = 'cn-9.4.4-f32-v5-cn-area-source'
    const notes = Array.from({ length: 17 }, (_, i) => ({ time: i < 2 ? 1 : i + 0.002, trigger: i === 2 ? 0 : null }))
    const targets = notes.map((_, i) => ({ button: i % 7 }))
    const raw = [{ type: 'BPM', bpm: 60, beat: 0 }, ...notes.map((n, i) => ({
        type: 'Single', beat: n.time, lane: i % 7, skill: n.trigger === 0, flick: i === 1,
    }))]
    const charts = [11, 12, 13].map(songId => ({ songId, difficulty: 3, data: raw }))
    const payload = { event: { eventType: 'medley' }, eventId: 321, charts, options: { hitTiming: true } }
    const songs = charts.map(({ songId, difficulty }) => ({
        songId, difficulty, score: 1700, baselineScore: 1600, stat: 400, captainCardId: 3,
        teamOrder: { recommendedTeamCardIds: [1, 2, 3, 4, 5], skillOrderCardIds: [2, 1, 5, 3, 4],
            maxScorePathCount: 34, totalPathCount: 1024 },
    }))
    const witnesses = songs.map(({ songId, difficulty }, songIndex) => {
        const hitOrder = [1, 0, ...notes.slice(2).map((_, i) => i + 2)]
        const hitFrames = notes.map((n, i) => Math.round(n.time * 120) + (i === 0 ? 1 : i === 1 ? -2 : 0))
        const initialCombo = songIndex * notes.length
        return {
            songId, difficulty,
            input: { notes, fps: 120, nativeTimeRouting: { targets }, constraints: [], power: 400,
                initialCombo, medleyCombo: true, hitFrames, hitOrder },
            result: {
                fps: 120, scoringPower: 400, scoringRevision, timingRevision: TIMING_REVISION, hitFrames, hitOrder, total: 1700,
                skillEvents: [{ kind: 'start', index: 0, firstInputFrame: 241 }, { kind: 'end', index: 0, lastInputFrame: 480 }],
                trace: hitOrder.map((noteIndex, rank) => ({ noteIndex, frame: hitFrames[noteIndex], score: 100,
                    combo: initialCombo + rank + 1, judgement: 'perfect', raw: 'perfect' })),
            },
        }
    })
    return createTimingPlan(payload, {
        eventId: 321, eventType: 'medley', scoringRevision, baselineRevision: 'standard-v1', songs, totalScore: 5100,
        items: { band: '1', attribute: 'cool', magazine: 'visual' },
        hitTiming: { complete: true, model: 'chartTimeVisibleNodes', fps: 120, offsetFrames: 0,
            probabilitySemantics: 'perOrderOptimized', timingRevision: TIMING_REVISION,
            preparationRevision: TIMING_PREPARATION_REVISION, songs: witnesses },
    })
}

test('one-based keys follow chart order, with the same reference frame in 60 and 120 FPS views', web, async () => {
    const plan = await sample()
    const p = await timingPage(plan, { song: 3, fps: 60 })
    assert.deepEqual([p.initialCombo, p.endCombo, p.scoreBefore, p.scoreAfter, p.totalScore], [34, 51, 3400, 5100, 5100])
    assert.deepEqual(p.rows.map(row => row.combo), [36, 35])
    p.calculationId = 'T0123456789ab'
    assert.deepEqual(p.rows.map(row => [row.number, row.offset, row.kind, row.lane]), [[1, 0.5, '单键', 1], [2, -1, '滑键', 2]])
    assert.equal(p.skills[0].note, 3)
    assert.equal(p.windows[0].grade, 'perfect')
    const message = timingText(p, plan.result)
    assert.match(message, /击打优化详情.*第 3 首/)
    assert.match(message, /计算 ID T0123456789ab/)
    assert.match(message, /连击 34→51 · 入场分 3400 · 本曲得分 1700 · 累计分 5100 · 组曲总分 5100/)
    assert.match(message, /提升 \+100/)
    assert.match(message, /2>1>5>3>4>3/)
    assert.match(message, /\+0\.5f\(p\)/)
    assert.doesNotMatch(message, /设置偏移|击打方案|移除偏移/)
    const last = await timingPage(plan, { note: 17 })
    assert.equal(last.page, 2)
    assert.equal(last.focus.offset, 0)
    assert.equal((await timingPage(plan, { filter: 'limits' })).focus, undefined)
    await assert.rejects(timingPage(plan, { song: 4 }), /曲位/)
    await assert.rejects(timingPage(plan, { page: 2 }), /页/)
    await assert.rejects(timingPage(plan, { note: 0 }), /按键编号/)
    plan.result.hitTiming.songs[2].result.trace.pop()
    await assert.rejects(createTimingPlan(plan.payload, plan.result), /击打记录/)
})

test('highest score probability always shows separately from the conditional placement notice', web, async () => {
    const plan = await sample()
    const { result } = plan
    assert.equal(placementAdvice(result, 0), undefined)
    result.mainDeck = { cardIds: [1, 2, 3, 4, 5] }
    const same = timingText(await timingPage(plan, { song: 1 }), result)
    assert.doesNotMatch(same, /资料卡|建议按照|最优概率/)
    assert.match(same, /最高分概率 34\/1024（3\.32%）/)
    result.songs[1].teamOrder.recommendedTeamCardIds = [2, 1, 3, 5, 4]
    result.songs[1].teamOrder.maxScorePathCount = 66
    const changed = timingText(await timingPage(plan, { song: 2 }), result)
    assert.match(changed, /最高分概率 66\/1024（6\.45%） · 技能 1>2>4>3>5>3/)
    assert.match(changed, /站位 2,1,3,5,4 · 队长 3/)
    assert.equal(placementAdvice(result, 1), '您资料卡中的站位非最优，建议按照上述卡牌顺序摆放。')
    assert.doesNotMatch(changed, /最优概率/)
    assert.equal(changed.match(/6\.45%/g).length, 1)
    assert.equal(maxScoreProbability({ maxScorePathCount: 1024, totalPathCount: 1024 }), '1024/1024（100.00%）')
    assert.ok(changed.includes(placementAdvice(result, 1)))
    assert.equal(placementAdvice(result, 2), undefined)
    result.songs[1].originalPlacement = { score: 1700, maxScorePathCount: 66, totalPathCount: 1024 }
    assert.equal(placementAdvice(result, 1), undefined)
    result.songs[1].originalPlacement.maxScorePathCount = 22
    assert.match(placementAdvice(result, 1), /非最优/)
})

test('edits carry the verified reference for all three songs, preserve other limits, and support undo/redo', web, async t => {
    const plan = await sample()
    const calls = []
    const original = client.requestCalculation
    t.after(() => { client.requestCalculation = original })
    client.requestCalculation = async payload => {
        calls.push(payload)
        const output = structuredClone(plan.result)
        output.hitTiming.rangeRestrictions = payload.options.hitTimingRanges
        return output
    }
    const step1 = await editTimingPlan(plan, { action: 'set', song: 2, fps: 60, changes: [
        { note: 2, firstOffset: -1, lastOffset: 0 }, { note: 1, firstOffset: -1.5, lastOffset: 0.5 },
    ] })
    const limits = calls[0].options.hitTimingRanges
    assert.equal(limits.revision, 'global-relative-ranges-120-v2')
    assert.deepEqual(limits.songs.map(s => s.reference), plan.result.hitTiming.songs.map(s => s.input))
    assert.deepEqual(limits.songs[1].ranges, [
        { noteIndex: 0, firstOffset: -3, lastOffset: 1 }, { noteIndex: 1, firstOffset: -2, lastOffset: 0 },
    ])
    const p = await timingPage(step1.next, step1.view)
    assert.equal(p.focus.number, 2)
    assert.deepEqual(p.focus.range, [-1, 0])
    assert.equal(plan.history.length, 0)
    const step2 = await editTimingPlan(step1.next, { action: 'set', song: 3, note: 17, firstOffset: 0, lastOffset: 0 })
    const step3 = await editTimingPlan(step2.next, { action: 'remove', song: 2, note: 1 })
    const step4 = await editTimingPlan(step3.next, { action: 'clear', song: 3 })
    const step5 = await editTimingPlan(step4.next, { action: 'undo' })
    assert.equal(step5.view.song, 3)
    await editTimingPlan(step5.next, { action: 'redo' })
    assert.deepEqual(calls.map(p => p.options.hitTimingRanges.songs.map(s => s.ranges.length)),
        [[0, 2, 0], [0, 2, 1], [0, 1, 1], [0, 1, 0], [0, 1, 1], [0, 1, 0]])
    // This response falsely claims a locked key is still shifted. The web
    // verifier must reject it without consuming history or altering the plan.
    await assert.rejects(editTimingPlan(plan, { action: 'set', note: 1, firstOffset: 0, lastOffset: 0 }), /不一致/)
    assert.equal(plan.result.hitTiming.rangeRestrictions, undefined)
})

test('invalid ranges never enter the optimizer', web, async t => {
    const plan = await sample()
    const original = client.requestCalculation
    let calls = 0
    t.after(() => { client.requestCalculation = original })
    client.requestCalculation = async () => { calls++ }
    for (const args of [
        { firstOffset: 1 }, { lastOffset: -1 }, { firstOffset: -20 }, { lastOffset: null },
        { fps: 60, firstOffset: -0.25 }, { firstOffset: -0.5 }, { note: 18 }, { song: 0 },
    ]) await assert.rejects(editTimingPlan(plan, { action: 'set', note: 1, firstOffset: -1, lastOffset: 1, ...args }))
    const change = { note: 3, firstOffset: 0, lastOffset: 0 }
    await assert.rejects(editTimingPlan(plan, { action: 'set', changes: [change, change] }), /重复/)
    await assert.rejects(editTimingPlan(plan, { action: 'set', changes: Array(101).fill(change) }), /100/)
    await assert.rejects(editTimingPlan(plan, { action: 'undo' }), /撤销/)
    assert.equal(calls, 0)
})

test('medley cache checks all solver inputs, server, account, expiration and kernel revision', web, async () => {
    const records = new Map()
    const db = new TimingPlanDB({ collection: () => ({
        createIndex(keys, options) {
            assert.deepEqual(keys, { expiresAt: 1 })
            assert.equal(options.expireAfterSeconds, 0)
            return Promise.resolve('ttl')
        },
        findOne(query) {
            const row = records.get(query._id)
            return row?.expiresAt > query.expiresAt.$gt && row.inputHash === query.inputHash ? row : null
        },
        replaceOne(filter, row) { records.set(filter._id, row) },
    }) })
    const plan = await sample()
    await db.save(0, 7, plan)
    const { payload } = plan
    assert.deepEqual((await db.match(0, 7, payload)).result, plan.result)
    const old = structuredClone(plan)
    delete old.result.baselineRevision
    const stored = records.get('0:7')
    await db.save(0, 7, old)
    assert.equal(records.get('0:7'), stored, 'do not write zero-offset baselines')
    stored.replay = new (require('mongodb').Binary)(require('node:zlib').gzipSync(JSON.stringify(old.result)))
    assert.equal(await db.match(0, 7, payload), undefined, 'old baselines must miss even when the timing revision matches')
    await db.save(0, 7, plan)
    records.get('0:7').inputHash = require('node:crypto').createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    assert.equal(await db.match(0, 7, payload), undefined, 'a pre-optimization replay must miss')
    await db.save(0, 7, plan)
    assert.equal(await db.match(3, 7, payload), undefined)
    assert.equal(await db.match(0, 8, payload), undefined)
    assert.equal(await db.match(0, 7, { ...payload, eventId: 6 }), undefined)
    assert.equal(await db.match(0, 7, { ...payload, charts: payload.charts.slice().reverse() }), undefined)
    plan.result.hitTiming.timingRevision = 'old'
    await db.save(0, 7, plan)
    assert.equal(await db.match(0, 7, payload), undefined)
    await db.save(0, 7, await sample())
    records.get('0:7').expiresAt = new Date(0)
    assert.equal(await db.match(0, 7, payload), undefined)
})

function stub(id, exports) {
    const filename = require.resolve(id)
    require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

const eventData = {
    332: { eventType: 'versus', jp: [801] },
    329: { eventType: 'challenge', cn: [789, 448, 570], jp: [187] },
    323: { eventType: 'medley', cn: [3, 2, 1] },
    333: { eventType: 'mission_live' },
}
class Event {
    constructor(id) {
        this.eventId = id
        this.isExist = !!eventData[id]
        this.eventType = eventData[id]?.eventType
    }
    async getData() {
        return this.eventId === 323
            ? { musics: { 3: [{ musicId: 3, seq: 3 }, { musicId: 1, seq: 1 }, { musicId: 2, seq: 2 }] } }
            : {}
    }
    getSongIds(server) { return eventData[this.eventId][server === 3 ? 'cn' : 'jp'] || [] }
}
class Song {
    constructor(songId) {
        this.isExist = songId < 900
        this.songId = songId
        this.musicTitle = [songId === 801 ? 'Amore' : 'Title ' + songId, null, null, '国服' + songId]
        this.difficulty = { 0: { playLevel: 7 }, 3: { playLevel: 24 } }
        if (songId === 2) this.meta = { 0: { 7: [] }, 3: { 7: [] } }
    }
    getMaxMetaDiffId(fever) { assert.equal(fever, false); return 0 }
}
stub('@/types/Event', { Event, getLatestSongRankingEventId: () => 329,
    getDefaultCutoffEvent: server => new Event(server === 0 ? 333 : 332),
    hasSongRanking: type => ['medley', 'versus', 'challenge'].includes(type) })
stub('@/types/Song', { Song, defaultSongMetaSkill: { duration: 7 } })
stub('@/types/Server', { Server: { jp: 0, cn: 3 }, isServer: s => s === 0 || s === 3 })
stub('@/routers/searchTextInfo', { resolveSongsForQuery: async (_, input) => ({
    ok: true, songs: input === 'Amore' ? [new Song(801)] : [new Song(3), new Song(4)],
}) })
const { selectMicroSongs } = require('@/teamBuilder/microSongs')

test('micro defaults to the current ranking, falls back to JP songs, and prompts on ambiguous choices', async () => {
    assert.deepEqual((await selectMicroSongs(3, {})).songs, [{ songId: 801, difficulty: 3 }])
    assert.equal((await selectMicroSongs(0, {})).event.eventId, 329)
    const choices = await selectMicroSongs(3, { eventId: 329, difficulty: 0 })
    assert.deepEqual(choices.choices.map(c => [c.songId, c.difficulty]), [[789, 0], [448, 0], [570, 0]])
    assert.equal(choices.choices[0].name, '国服789')
    assert.deepEqual((await selectMicroSongs(3, { songName: 'Amore', difficulty: 0 })).songs, [{ songId: 801, difficulty: 0 }])
    assert.equal((await selectMicroSongs(3, { songName: 'Title' })).choices.length, 2)
    await assert.rejects(selectMicroSongs(3, { eventId: 333 }), /没有歌榜/)
    await assert.rejects(selectMicroSongs(3, { songId: 801, difficulty: 4 }), /没有 SP/)
    await assert.rejects(selectMicroSongs(3, { songId: 999 }), /未收录/)
    await assert.rejects(selectMicroSongs(3, { songId: 801, slot: 3 }), /组曲/)
})

test('medley confirms in seq order, uses no-fever defaults and replaces only the displayed slot', async () => {
    const menu = await selectMicroSongs(3, { eventId: 323 })
    assert.deepEqual(menu.choices.map(c => [c.songId, c.slot, c.difficulty]), [[1, 1, 3], [2, 2, 0], [3, 3, 3]])
    const placed = await selectMicroSongs(3, { eventId: 323, songId: 3, difficulty: 0 })
    assert.equal(placed.slot, 3)
    assert.deepEqual(placed.songs.map(s => s.difficulty), [3, 0, 0])
    const replaced = await selectMicroSongs(3, { eventId: 323, songId: 801, slot: 2 })
    assert.deepEqual(replaced.songs.map(s => s.songId), [1, 801, 3])
    assert.equal((await selectMicroSongs(3, { eventId: 323, songId: 801 })).slot, 1)
    assert.equal((await selectMicroSongs(3, { eventId: 323, slot: 3 })).slot, 3)
})

function regularRun() {
    const note = (beat, skill = false) => ({ type: 'Single', lane: 2, beat, skill })
    const data = [
        { type: 'BPM', beat: 0, bpm: 60 }, note(1), note(1, true), note(1.5, true), note(2.8), note(2.81),
        note(7, true), note(13, true), note(19, true), note(25, true),
        { type: 'BPM', beat: 26, bpm: 120 },
        { type: 'Slide', connections: [
            { beat: 26, lane: 0 }, { beat: 27, lane: 1.5, hidden: true }, { beat: 28, lane: 3, flick: true },
        ] },
    ]
    const charts = [1, 2, 3].map(() => ({ songId: 801, difficulty: 3, data }))
    const cards = {}, cardList = {}
    const songs = charts.map(({ songId, difficulty }, i) => {
        const ids = Array.from({ length: 5 }, (_, j) => i * 5 + j + 1)
        for (const id of ids) {
            cards[id] = { skillId: 1 }
            cardList[id] = { skillLevel: 2 }
        }
        return {
            songId, difficulty, score: 1000 + i, stat: 300000, captainCardId: ids[2],
            teamOrder: { recommendedTeamCardIds: ids, skillOrderCardIds: [...ids].reverse(),
                maxScorePathCount: 22, totalPathCount: 1024 },
        }
    })
    return {
        fps: 120,
        payload: { charts, cards, player: { cardList }, options: { hitTiming: false }, skills: { 1: { duration: [0.5, 1] } } },
        result: { eventId: 323, songs, totalScore: 3003, items: { band: '1', attribute: 'cool', magazine: 'visual' } },
    }
}

test('skill chords show numbered advice in normal mode and a short baseline explanation in timing mode', () => {
    const { regularPage } = require('@/teamBuilder/regularChart')
    const { skillChordHint } = require('@/teamBuilder/timingText')
    const run = regularRun()
    const page = regularPage(run, 1, 'EXIST')
    assert.equal(skillChordHint(page), undefined)
    page.allRows[1].lane = 6
    assert.match(timingText(page, run.result), /技能双押.*第 1 次.*先按技能键，再按另一键/)
    assert.doesNotMatch(timingText(page, run.result), /基线分/)
    const rows = [
        { time: 1, lane: 1, hitTime: 1.03, trigger: 1 },
        { time: 1, lane: 5, hitTime: 1.04 },
        { time: 2, lane: 4, hitTime: 2, trigger: 2 },
        { time: 2.04, lane: 3, hitTime: 2 },
        { time: 3, lane: 6, hitTime: 3.02 },
        { time: 3, lane: 2, hitTime: 3.01, trigger: 3 },
    ]
    assert.match(skillChordHint({ ...page, allRows: rows }).instruction, /第 1、3 次技能触发时，先按技能键，再按另一键/)
    assert.equal(skillChordHint({ ...page, allRows: rows.slice(2, 4) }), undefined)
    for (const fps of [60, 120]) {
        const timed = { ...page, normal: false, allRows: rows, fps }
        assert.equal(skillChordHint({ ...timed, allRows: rows.slice(2, 4) }), undefined)
        for (const view of [timed, { ...timed, normal: undefined }]) {
            const text = timingText(view, run.result, true)
            assert.match(text, /基线分按「双押时先按技能键」计算。/)
            assert.doesNotMatch(text, /技能双押|次技能触发时|再按另一键/)
        }
    }
})

test('regular details use the recorded score, slots and probability, with no optimized offsets', () => {
    const { regularPage } = require('@/teamBuilder/regularChart')
    const run = regularRun()
    const page = regularPage(run, 2, 'Amore', 'T0123456789ab')
    assert.equal(page.normal, true)
    assert.deepEqual([page.scoreBefore, page.score, page.scoreAfter, page.totalScore], [1000, 1001, 2001, 3003])
    assert.deepEqual([page.initialCombo, page.endCombo], [11, 22])
    assert.equal(page.allRows[0].trigger, 1)
    assert.equal(page.allRows[0].skill, undefined)
    assert.equal(page.allRows[1].skill, 1)
    assert.equal(page.allRows[3].skill, undefined)
    assert.equal(page.allRows[4].skill, 2)
    assert.deepEqual(page.skills[1], { index: 2, start: 2.8, end: 229 / 60, note: 3 })
    assert.equal(page.allRows.at(-1).time, 27)
    assert.equal(page.allRows.at(-1).visualType, 'flick')
    assert(page.allRows.every(row => !('offset' in row)))
    const body = timingText(page, run.result)
    assert.match(body, /本次为正常击打出分，不包含击打优化。/)
    assert.match(body, /最佳站位 6,7,8,9,10 · 队长 8/)
    assert.match(body, /22\/1024（2.15%） · 技能 5>4>3>2>1>3/)
    assert.doesNotMatch(body, /基线分|提升|优化键数|提前|延后|帧\/秒/)
    run.result.hitTiming = { complete: true }
    assert.throws(() => regularPage(run, 2, 'Amore'), /正常击打/)
})

test('team requests retain access logs without logging profiles, share codes or invalid input', async t => {
    const express = require('express')
    const { once } = require('node:events')
    const { body } = require('express-validator')
    const { middleware, jsonRequestBodyMiddleware } = require('@/routers/middleware')
    const logs = []
    t.mock.method(console, 'log', (...args) => logs.push(JSON.stringify(args)))
    const router = express.Router().post('/detail', body('playerId').isInt(), middleware,
        (req, res) => res.json(req.body))
    const server = express().use(jsonRequestBodyMiddleware).use('/calcResult', router)
        .use('/teamBuildDetail', router).listen(0, '127.0.0.1')
    t.after(() => server.close())
    await once(server, 'listening')
    const send = (path, data) => fetch(`http://127.0.0.1:${server.address().port}/${path}/detail`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    const data = { playerId: 4242, binding: { userId: 'private-user' }, description: 'private-note', calculationId: 'T0123456789ab' }
    assert.deepEqual(await (await send('calcResult', data)).json(), data)
    const invalid = await send('TeamBuildDetail', { playerId: 'private-id' })
    assert.equal(invalid.status, 400)
    assert.equal((await invalid.json()).error[0].value, 'private-id')
    const output = logs.join('\n')
    assert.match(output, /\[Response\]/)
    assert.match(output, /\[Validation Failed\]/)
    assert.doesNotMatch(output, /\[Request Body\]|private-|T0123456789ab/)
})

test('live normal mode identifies the calculation, shows advice only for a strict improvement and never lists offsets', () => {
    const { regularPage } = require('@/teamBuilder/regularChart')
    const run = regularRun()
    const page = regularPage(run, 1, 'Amore')
    run.result.mainDeck = { cardIds: [2, 1, 3, 4, 5] }
    run.result.songs[0].originalPlacement = { score: 1000, maxScorePathCount: 12, totalPathCount: 1024 }
    const body = timingText(page, run.result)
    assert.match(body, /^正常击打计算/)
    assert.match(body, /本次为正常击打出分，不包含击打优化。/)
    assert.match(body, /站位非最优/)
    assert.doesNotMatch(body, /计算 ID|基线分|提前|延后|帧按|优化键数/)
    run.result.songs[0].originalPlacement.maxScorePathCount = 22
    assert.doesNotMatch(timingText(page, run.result), /站位非最优/)
})

test('confirmation and disabled editing both return before touching the player or solver', async t => {
    const express = require('express')
    const { once } = require('node:events')
    stub('@/database/playerDB', { PlayerDB: class {
        teamRuns = {
            findById: async id => ({
                id, server: 3, run: regularRun(),
                replay: { hitTiming: { complete: true }, totalScore: 9999999 },
            }),
        }
    } })
    stub('@/database/compositionResultDB', { compositionResultDB: class {} })
    for (const id of ['@/view/calcResult', '@/view/hitTiming', '@/teamBuilder/dataPrepare', '@/teamBuilder/ptMaximize', '@/teamBuilder/scoreRange', '@/teamBuilder/types', '@/teamBuilder/profile', '@/teamBuilder/mainDeck']) stub(id, {})
    const load = t.mock.fn(async () => ({ mainDeck: { cardIds: [1, 2, 3, 4, 5] } }))
    stub('@/teamBuilder/mainDeck', { loadMainDeck: load })
    const prepare = t.mock.fn(async () => regularRun().payload)
    stub('@/teamBuilder/dataPrepare', { adaptResult: () => ({}), preparePayload: prepare })
    stub('@/routers/utils', { listToBase64Old: values => values.map(string => ({ type: 'string', string })) })
    stub('@/routers/middleware', { middleware: (_, __, next) => next() })
    process.env.TEAM_BUILDER_TOKEN = 'micro-test'
    const { calcResultRouter } = require('@/routers/calcResult')
    const server = express().use(express.json()).use('/calcResult', calcResultRouter).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => { server.close(); server.closeAllConnections() })
    const post = (mode, payload) => fetch('http://127.0.0.1:' + server.address().port + '/calcResult/' + mode, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer micro-test' },
        body: JSON.stringify({ playerId: 100, mainServer: 3, ...payload }),
    })
    const multi = await (await post('micro', { eventId: 329 })).json()
    assert.equal(multi.data.choices.length, 3)
    const solver = t.mock.method(client, 'requestCalculation', async () => { throw new Error('unexpected solver call') })
    const body = { calculationId: 'T0123456789ab', playerId: undefined, mainServer: undefined, text: true, hitTiming: true }
    const menu = await (await post('detail', body)).json()
    assert.equal(menu.data.hitTiming, false)
    assert.equal(menu.data.choices.length, 3)
    const detail = await (await post('detail', { ...body, slot: 2 })).json()
    assert.equal(detail.data.hitTiming, false)
    assert.match(detail.data.items[0].string, /正常击打出分，不包含击打优化。/)
    assert.match(detail.data.items[0].string, /本曲得分 1001/)
    assert.doesNotMatch(detail.data.items[0].string, /9999999|提前|延后/)
    assert.equal(solver.mock.callCount(), 0)
    const pending = await (await post('micro', { eventId: 323, normal: true })).json()
    assert.equal(pending.data.choices.length, 3)
    assert.equal(load.mock.callCount(), 0)
    solver.mock.mockImplementation(async () => regularRun().result)
    const live = await (await post('micro', { eventId: 323, slot: 2, normal: true, text: true })).json()
    assert.equal(load.mock.callCount(), 1)
    assert.deepEqual(load.mock.calls[0].arguments, [3, 100])
    assert.deepEqual(prepare.mock.calls[0].arguments[2], { normalMainDeck: true })
    assert.equal(solver.mock.callCount(), 1)
    assert.match(live.data.items[0].string, /^正常击打计算.*第 2 首/)
    assert.match(live.data.items[0].string, /本曲得分 1001/)
    assert.doesNotMatch(live.data.items[0].string, /计算 ID|基线分|提前|延后/)
    for (const action of ['set', 'remove', 'clear', 'undo', 'redo']) {
        const response = await post('timing', { action })
        assert.equal(response.status, 410)
        assert.match((await response.json()).message, /编辑暂时关闭/)
    }
})
test('shared codes resolve exactly one unexpired run and latest lookup remains scoped to player and server', web, async () => {
    const { newCalculationId, TeamRunDB } = require('@/database/teamRunDB')
    const rows = []
    const match = (q, row) => (q._id ? q._id === row._id : q.playerId === row.playerId && q.server === row.server) &&
        (!q.eventId || q.eventId === row.eventId) &&
        row.expiresAt > q.expiresAt.$gt
    const runs = new TeamRunDB({ collection: name => {
        assert.equal(name, 'teamCalculationRuns')
        return {
            createIndexes: async keys => assert.equal(keys[0].expireAfterSeconds, 0),
            insertOne: async row => rows.unshift(row),
            findOne: async (q, opts) => {
                assert.deepEqual(opts.sort, { createdAt: -1 })
                return rows.find(row => match(q, row))
            },
            updateOne: async (q, update) => {
                const row = rows.find(r => match(q, r))
                if (row && !row.replay) Object.assign(row, update.$set)
            },
        }
    } })
    const first = newCalculationId(), second = newCalculationId()
    assert.match(first, /^T[0-9a-f]{12}$/)
    assert.notEqual(first, second)
    const { payload, result } = await sample()
    const plain = { ...result, totalScore: 4800 }
    delete plain.hitTiming
    await runs.save(3, 10, first, { payload: { ...payload, options: { hitTiming: false } }, result: plain, fps: 60 })
    await runs.save(3, 10, second, { payload, result, fps: 120 })
    assert.equal((await runs.findLatest(3, 10, 321)).id, second)
    const original = await runs.findById(first)
    assert.equal(original.run.fps, 60)
    assert.equal(original.replay, undefined)
    await runs.cacheReplay(first, original.size, result)
    assert.equal((await runs.findById(first)).run.result.totalScore, 4800)
    assert.equal((await runs.findById(first)).replay, undefined)
    await runs.cacheReplay(second, (await runs.findById(second)).size, result)
    assert.equal((await runs.findById(second)).replay.totalScore, 5100)
    assert.equal((await runs.findLatest(3, 10)).id, second)
    assert.equal(original.server, 3)
    assert.equal(original.playerId, undefined)
    await assert.rejects(runs.findLatest(0, 10), /没有对应/)
    await assert.rejects(runs.findLatest(3, 11), /没有对应/)
    await assert.rejects(runs.findById(first, 999), /不存在或已过期/)
    assert.throws(() => runs.findById(''), /格式无效/)
    rows[0].expiresAt = new Date(0)
    await assert.rejects(runs.findById(second), /不存在或已过期/)
    assert.equal((await runs.findLatest(3, 10)).id, first)
})
