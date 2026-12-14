const { test } = require('node:test')
const assert = require('node:assert/strict')
const { formatTeamResult } = require('../lib/commands/teamResults')

const items = { band: '1,2,3', attribute: 'cool', magazine: 'performance' }
const song = { songId: 684, difficulty: 4 }
const team = { teamCardIds: [2, 1, 3, 5, 4], captainCardId: 3, totalStat: 302324, items }
const stats = { minScore: 1593012, maxScore: 1608954 }
const averagePt = { ptSum: 233798, sampleCount: 1024 }
const recommendedTeamCardIds = [1, 2, 3, 4, 5]

test('highest score shows display slots, six skill activations and distinct timing weights', () => {
    const result = {
        eventId: 317, totalScore: 1951151, totalStat: 302324, items,
        songs: [{ ...song, ...team, score: 1951151, teamOrder: {
            recommendedTeamCardIds, skillOrderCardIds: [2, 4, 5, 3, 1], maxScorePathCount: 19, totalPathCount: 1024,
        } }],
    }
    const out = formatTeamResult('maximize', result)
    assert.match(out, /最高总分 1951151/)
    assert.match(out, /#684 SP .*队长 3/)
    assert.match(out, /2→4→5→3→1→3/)
    assert.match(out, /最高分概率 1\.86%/)
    assert.match(out, /--cards 1,2,3,4,5 --items 1,2,3\/cool\/performance/)
    assert.match(formatTeamResult('maximize', { ...result, hitTiming: { complete: true } }), /顺序权重/)
    const skillEvents = [{ kind: 'request', frame: 1790 }, { kind: 'start', firstInputFrame: 1791 }]
    const hitTiming = { fps: 120, complete: true, songs: [{ result: { skillEvents } }] }
    assert.match(formatTeamResult('maximize', { ...result, hitTiming }), /技能生效（秒） 14.93/)
    const approximate = formatTeamResult('maximize', { ...result, metrics: { medley: { solverQuality: 'approximate' } } })
    assert.match(approximate, /未确认全局最优/)
    assert.doesNotMatch(approximate, /最高总分/)
    const queued = formatTeamResult('maximize', { ...result, skillQueueNotices: [{ searchMayBeSuboptimal: true }] })
    assert.match(queued, /技能连锁排队/)
})

test('PT output uses expected base PT, measured bonus and the correct recommendation or supplied layout', () => {
    const evaluation = {
        recommendedTeamCardIds, averagePt, minPt: 227, maxPt: 229, scoreDistribution: stats,
        averageCpGain: { ptSum: 12288, sampleCount: 1024 },
    }
    const result = { eventId: 317, liveVariant: 'solo', songs: [song], team: { ...team, evaluation, pointBonusBasisPoints: 12500 } }
    const out = formatTeamResult('pt-maximize', result)
    assert.match(out, /基础 PT 期望 228\.32（227–229）/)
    assert.match(out, /12 CP/)
    assert.match(out, /\+125%/)
    assert.match(out, /--cards 1,2,3,4,5 /)
    const specified = formatTeamResult('pt-evaluate', { ...result, scoreMode: { mode: 'auto', baseMultiplier: 0.75 } })
    assert.match(specified, /指定队伍.*Auto/)
    assert.match(specified, /--cards 2,1,3,5,4 /)
    assert.match(specified, /1593012–1608954/)
})

test('cooperative places the captain centrally, while a festival uses one-based rank and explicit loss', () => {
    const result = {
        eventId: 10, liveVariant: 'cooperative', songs: [song], team: {
            ...team, captainCardId: 2,
            evaluation: { averagePt, minPt: 227, maxPt: 229, scoreDistribution: stats },
        },
    }
    assert.match(formatTeamResult('pt-maximize', result), /--cards 1,3,2,5,4 /)
    const festival = { ...result, liveVariant: 'festival', scenario: { festival: { won: false, teamRank: 0 } } }
    assert.match(formatTeamResult('pt-maximize', festival), /5v5 · 负 · 第 1 名/)
})

test('three-song PT displays the joint expectation once and shares the item selection', () => {
    const teams = [0, 5, 10].map(offset => ({
        ...team, scoreDistribution: stats, teamCardIds: team.teamCardIds.map(id => id + offset),
        captainCardId: 3 + offset, recommendedTeamCardIds: recommendedTeamCardIds.map(id => id + offset),
    }))
    const result = {
        eventId: 287, eventType: 'medley', liveVariant: 'medley',
        songs: [song, { songId: 130, difficulty: 3 }, { songId: 1, difficulty: 0 }],
        medley: { teams, averagePt, minPt: 227, maxPt: 229, totalStat: 906973 },
    }
    const out = formatTeamResult('pt-maximize', result)
    assert.match(out, /总综合力 906973/)
    assert.match(out, /#1 EZ .*队长 13/)
    assert.equal(out.match(/期望/g).length, 1)
    assert.match(out, /--cards 1,2,3,4,5\|6,7,8,9,10\|11,12,13,14,15 --items 1,2,3\/cool\/performance/)
    for (const t of teams) delete t.recommendedTeamCardIds
    assert.match(formatTeamResult('pt-evaluate', result), /--cards 2,1,3,5,4\|7,6,8,10,9\|12,11,13,15,14/)
})

test('Auto target plans keep their card order, convert fire multipliers and limit chat to three plans', () => {
    const plan = {
        ...team, targetDeltaPt: 3100, playCount: 4, totalFireCost: 6,
        plays: [1, 5, 10, 15].map(m => ({ ...song, fireMultiplier: m, count: 1, pt: 100 * m })),
    }
    const out = formatTeamResult('score-range', [plan, plan, plan, plan])
    assert.match(out, /还需 3100 PT/)
    assert.match(out, /卡牌 2,1,3,5,4/)
    assert.match(out, /每局 0 火、100 PT × 1 局/)
    assert.match(out, /每局 3 火、1500 PT × 1 局/)
    assert.equal(out.match(/方案 \d/g).length, 3)
    assert.match(formatTeamResult('score-range', []), /没有可用/)
})

test('malformed payloads never emit an unusable team, NaN or an undefined field', () => {
    for (const mode of ['maximize', 'pt-maximize', 'pt-evaluate', 'score-range']) {
        for (const input of [null, {}, [null], { songs: [song], eventId: 1 }]) {
            assert.match(formatTeamResult(mode, input), /结果不完整/)
        }
    }
})
