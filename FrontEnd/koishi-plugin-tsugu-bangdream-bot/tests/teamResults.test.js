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
    assert.match(out, /本次为正常击打出分，不包含击打优化。/)
    assert.match(out, /#684 SP .*队长 3/)
    assert.match(out, /2→4→5→3→1→3/)
    assert.match(out, /最高分概率 1\.86%/)
    assert.match(out, /--cards 1,2,3,4,5 --items 1,2,3\/cool\/performance/)
    assert.match(formatTeamResult('maximize', { ...result, hitTiming: { complete: true } }), /技能位 2>4>5>3>1>3 · 最高分概率 19\/1024（1\.86%）/)
    const skillEvents = [{ kind: 'request', frame: 1790 }, { kind: 'start', firstInputFrame: 1791 }]
    const hitTiming = { fps: 120, complete: true, songs: [{ result: { skillEvents } }] }
    assert.match(formatTeamResult('maximize', { ...result, hitTiming }), /技能生效（秒） 14.93/)
    const approximate = formatTeamResult('maximize', { ...result, metrics: { medley: { solverQuality: 'approximate' } } })
    assert.match(approximate, /未确认全局最优/)
    assert.doesNotMatch(approximate, /最高总分/)
    const queued = formatTeamResult('maximize', { ...result, skillQueueNotices: [{ searchMayBeSuboptimal: true }] })
    assert.match(queued, /技能连锁排队/)
})

test('timing reuses selected teams and only warns about approximation when the search reports it', () => {
    const result = {
        solver: 'timingSelectedTeams', eventId: 323, eventType: 'medley', totalScore: 6000, totalStat: 302324,
        items, hitTiming: { complete: true },
        songs: [1, 2, 3].map(n => {
            const ids = recommendedTeamCardIds.map(id => id + n * 10)
            return { ...song, songId: n, teamCardIds: ids, captainCardId: ids[2], score: n * 1000,
                teamOrder: { recommendedTeamCardIds: ids, skillOrderCardIds: ids, maxScorePathCount: 34, totalPathCount: 1024 } }
        }),
    }
    const out = formatTeamResult('maximize', result)
    assert.match(out, /击打优化 · 方案总分 6000/)
    assert.doesNotMatch(out, /正常击打出分|最高总分|未确认全局最优|快速微操|完整微操/)
    const approx = formatTeamResult('maximize', { ...result, metrics: { medley: { solverQuality: 'approximate' } } })
    assert.match(approx, /击打优化 · 方案总分 6000/)
    assert.match(approx, /未确认全局最优/)
    assert.deepEqual(out.match(/累计 \d+/g), ['累计 1000', '累计 3000', '累计 6000'])
    assert.equal(out.match(/34\/1024（3\.32%）/g).length, 3)
    assert.match(out, /--cards 11,12,13,14,15\|21,22,23,24,25\|31,32,33,34,35/)
})

test('fixed main deck timing can reuse slots in a medley with unequipped items', () => {
    const result = {
        solver: 'fixedMainDeck', eventId: 323, eventType: 'medley', totalScore: 3000000, totalStat: 302324,
        playerId: 912345678, userName: '昵称测试', deckName: '队名测试',
        items: { band: null, attribute: 'cool', magazine: null }, hitTiming: { complete: true },
        songs: [1, 2, 3].map(songId => ({ ...song, songId, ...team, score: 1000000, teamOrder: {
            recommendedTeamCardIds, skillOrderCardIds: [2, 4, 5, 3, 1], maxScorePathCount: 19, totalPathCount: 1024,
        } })),
    }
    const out = formatTeamResult('maximize', result)
    assert.match(out, /站位.*1、2、3、4、5/)
    assert.equal(out.match(/技能位 2>4>5>3>1>3/g).length, 3)
    assert.match(out, /未装备\/cool\/未装备/)
    assert.doesNotMatch(out, /--cards|--items|912345678|昵称测试|队名测试|绑定|主队|非最优|建议/)
    assert.match(formatTeamResult('maximize', { ...result, solver: 'timingExact' }), /结果不完整/)
})

test('timing compares each recommendation to the profile, not to skill order or another chart', () => {
    const original = [1, 2, 3, 4, 5]
    const makeSong = (songId, positions, paths) => ({
        ...song, songId, teamCardIds: original, captainCardId: positions[2], score: 1000000,
        originalPlacement: { score: 1000000, maxScorePathCount: 34, totalPathCount: 1024 },
        teamOrder: { recommendedTeamCardIds: positions, skillOrderCardIds: [2, 4, 5, 3, 1],
            maxScorePathCount: paths, totalPathCount: 1024 },
    })
    const result = {
        solver: 'fixedMainDeck', eventId: 323, eventType: 'medley', totalScore: 3000000, totalStat: 302324,
        items, hitTiming: { complete: true }, mainDeck: { cardIds: original, deckName: '队名测试' },
        playerId: 912345678, userName: '昵称测试',
        songs: [
            makeSong(11, [1, 2, 5, 4, 3], 66),
            makeSong(12, original, 34),
            makeSong(13, [2, 1, 3, 4, 5], 128),
        ],
    }
    const out = formatTeamResult('maximize', result)
    assert.doesNotMatch(out, /--cards|--items|912345678|昵称测试|队名测试/)
    const [first, second, third] = out.split('#').slice(1)
    assert.doesNotMatch(out, /最优概率|顺序权重/)
    assert.equal(out.match(/最高分概率/g).length, 3)
    assert.equal(out.match(/%/g).length, 3)
    assert.match(first, /队长 5\n技能位 2>4>3>5>1>3 · 最高分概率 66\/1024（6\.45%）\n推荐站位（从左到右） 1、2、5、4、3/)
    assert.match(first, /^您资料卡中的站位非最优，建议按照上述卡牌顺序摆放。$/m)
    assert.match(second, /最高分概率 34\/1024（3\.32%）/)
    assert.match(second, /推荐站位（从左到右） 1、2、3、4、5/)
    assert.doesNotMatch(second, /非最优|建议/)
    assert.match(third, /队长 3\n技能位 1>4>5>3>2>3 · 最高分概率 128\/1024（12\.50%）\n推荐站位（从左到右） 2、1、3、4、5/)
    assert.match(third, /^您资料卡中的站位非最优，建议按照上述卡牌顺序摆放。$/m)
    const ties = structuredClone(result)
    for (const entry of ties.songs) entry.originalPlacement.maxScorePathCount = entry.teamOrder.maxScorePathCount
    assert.doesNotMatch(formatTeamResult('maximize', ties), /非最优|建议|结果不完整/)
    ties.songs[0].originalPlacement.score--
    ties.songs[0].originalPlacement.maxScorePathCount = 128
    assert.equal(formatTeamResult('maximize', ties).match(/站位非最优/g).length, 1)
    delete ties.songs[0].originalPlacement
    assert.doesNotMatch(formatTeamResult('maximize', ties), /非最优|建议|结果不完整/)
    assert.doesNotMatch(formatTeamResult('maximize', { ...result, mainDeck: undefined }), /非最优|建议|结果不完整/)
    assert.match(formatTeamResult('maximize', { ...result, mainDeck: { cardIds: [1, 2, 3, 4, 6] } }), /结果不完整/)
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
    const out = formatTeamResult('score-range', [plan, plan, plan, plan], undefined, 0.75)
    assert.match(out, /Auto 控分（×0\.75） · 还需 3100 PT/)
    assert.match(out, /卡牌 2,1,3,5,4/)
    assert.match(out, /每局 0 火、100 PT × 1 局/)
    assert.match(out, /每局 3 火、1500 PT × 1 局/)
    assert.equal(out.match(/方案 \d/g).length, 3)
    assert.doesNotMatch(out, /活动 PT 加成/)
    assert.match(formatTeamResult('score-range', [{ ...plan, pointBonusBasisPoints: 1250 }]), /综合力 302324 · 活动 PT 加成 \+12\.5%/)
    assert.match(formatTeamResult('score-range', []), /当前活动和卡池没有可用/)
})

test('malformed payloads never emit an unusable team, NaN or an undefined field', () => {
    for (const mode of ['maximize', 'pt-maximize', 'pt-evaluate', 'score-range']) {
        for (const input of [null, {}, [null], { songs: [song], eventId: 1 }]) {
            assert.match(formatTeamResult(mode, input), /结果不完整/)
        }
    }
})
