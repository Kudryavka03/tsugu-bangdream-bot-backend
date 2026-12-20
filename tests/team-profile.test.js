require('ts-node/register')
require('tsconfig-paths/register')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { importMainBand, TeamProfileError } = require('@/teamBuilder/profile')

const stat = value => ({ performance: value, technique: value, visual: value })

test('main band import uses actual level stats and separates illustration, training, episodes and master rank', async () => {
    const entry = {
        situationId: 10, trainingStatus: 'done', illust: 'normal', skillLevel: 3, limitBreakRank: 2, level: 55,
        userAppendParameter: {
            ...stat(1150), // 400 training, 500 master, 250 first episode
            characterPotentialPerformance: 180, characterBonusTechnique: 600,
        },
    }
    const card = {
        isExist: true, cardId: 10, characterId: 7, rarity: 5,
        stat: { 60: stat(12000), training: stat(400), episodes: [stat(250), stat(600)] },
        async initFull() { this.stat[55] = stat(8850) },
    }
    const profile = {
        mainDeckUserSituations: { entries: [entry] }, cardList: [card],
        enabledUserAreaItems: { entries: [{ areaItemCategory: 59, level: 4, userId: 'private' }] },
    }
    const result = await importMainBand(profile)
    assert.deepEqual(result.cards, [{
        id: 10, level: 55, training: true, illustTrainingStatus: false, episodes: [true, false],
        skillLevel: 3, limitBreakRank: 2,
    }])
    assert.equal(result.bonuses[0].potential.performance, 0.018)
    assert.equal(result.bonuses[0].characterTask.technique, 0.06)
    assert.deepEqual(result.areaItems, [{ id: 59, level: 4 }])

    entry.trainingStatus = 'not_doing'
    entry.userAppendParameter = stat(500)
    assert.deepEqual((await importMainBand(profile)).cards[0].episodes, [false, false])
    delete entry.userAppendParameter
    const hidden = await importMainBand(profile)
    assert.deepEqual(hidden.cards[0].episodes, [true, true])
    assert.deepEqual(hidden.bonuses, [])
    card.isExist = false
    await assert.rejects(importMainBand(profile), TeamProfileError)
})

function stub(name, exports) {
    const id = require.resolve(name)
    require.cache[id] = { id, filename: id, loaded: true, exports }
}
const main = {
    songs: { 2: { difficulty: { 3: {} } }, 4: { difficulty: { 2: {} } }, 6: { difficulty: { 3: {} } },
        801: { difficulty: { 2: {}, 3: {} } } },
    meta: {}, characters: { 1: { bandId: 1 }, 6: { bandId: 2 } }, events: {},
    skills: { 1: { duration: [3, 4, 5, 6, 7] } },
    cards: Object.fromEntries([
        [11, 1, 'powerful', 4], [12, 6, 'cool', 4], [13, 1, 'cool', 3],
        [2164, 1, 'cool', 4], [2165, 1, 'cool', 5], [2168, 1, 'happy', 4], [2171, 1, 'cool', 5],
    ].map(([id, characterId, attribute, rarity]) => [id, {
        characterId, attribute, rarity, skillId: 1, stat: { 60: stat(11000) },
        releasedAt: ['1'], prefix: [id === 11 ? 'Sunset melody' : ''],
    }])),
}
stub('@/types/_Main', { __esModule: true, default: main })
stub('@/WorkerPool', { piscina: null })
const { Event } = require('@/types/Event')
const { PlayerDB } = require('@/database/playerDB')

function mockDatabase(player) {
    const db = Object.create(PlayerDB.prototype)
    const writes = []
    db.getPlayer = async () => player
    db.getCollection = () => ({ updateOne: async (_, update) => writes.push(update) })
    return { db, writes }
}

test('updating a legacy string player ID does not create a second numeric profile', async () => {
    const db = Object.create(PlayerDB.prototype)
    let writtenId
    db.getCollection = () => ({
        async findOne(filter) {
            assert.deepEqual(filter._id.$in, [123, '123'])
            return { _id: '123', currentEvent: '287', cardList: { 1: { skillLevel: 5 } } }
        },
        async updateOne(filter, update) {
            assert.equal(update.$setOnInsert, undefined)
            writtenId = filter._id
        },
    })
    const player = await db.getPlayer(123)
    assert.equal(player.currentEvent, 287)
    await db.delCard(123, [1])
    assert.equal(writtenId, '123')
})

test('presets respect seq, regional fallback, saved songs and single vs medley counts', async t => {
    const event = { characters: [{ characterId: 1 }], attributes: [], startAt: [], endAt: [] }
    main.events = {
        12: { ...event, eventType: 'medley' }, 13: { ...event, eventType: 'challenge' },
        14: { ...event, eventType: 'versus' },
    }
    t.mock.method(Event.prototype, 'initFull', async function () {
        this.musics = [[{ musicId: 6, seq: 3 }, { musicId: 4, seq: 2 }, { musicId: 2, seq: 1 }]]
    })
    const custom = { songId: 6, difficulty: 3 }
    const { db, writes } = mockDatabase({ eventSongs: { 14: [custom, custom] } })
    const player = await db.updCurrentEvent(1, 3, 12)
    assert.deepEqual(player.eventSongs[12], [
        { songId: 2, difficulty: 3 }, { songId: 4, difficulty: 2 }, custom,
    ])
    await db.updateSong(1, 5, 4, 2)
    assert.deepEqual(Object.keys(writes.at(-1).$set), ['eventSongs.12.0', 'eventSongs.12.2'])
    await db.updCurrentEvent(1, 3, 13)
    assert.deepEqual(player.eventSongs[13], [{ songId: 2, difficulty: 3 }])
    await db.updCurrentEvent(1, 3, 14)
    assert.deepEqual(player.eventSongs[14], [custom])
    await assert.rejects(db.updateSong(1, 4, 2, 3), TeamProfileError)
    await assert.rejects(db.updateSong(1, 1, 2, 4), TeamProfileError)
    await db.updCurrentEvent(1, 3, undefined, true)
    assert.deepEqual(player.eventSongs[14], [{ songId: 2, difficulty: 3 }])
})

test('PT-only events work in the read-only menu, use the editor fallback and retain a saved song', async t => {
    main.songs[306] = { difficulty: { 3: {} } }
    t.mock.method(Event.prototype, 'initFull', async function () { this.musics = [] })
    const { db, writes } = mockDatabase({ eventSongs: { 42: [{ songId: 4, difficulty: 2 }] } })
    for (const [eventId, eventType] of [[41, 'mission_live'], [42, 'live_try'], [43, 'festival']]) {
        main.events[eventId] = { eventType }
        const count = writes.length
        assert.deepEqual(await db.calculationContext(1, 3, eventId), { eventId, eventType })
        assert.equal(writes.length, count)
        const player = await db.updCurrentEvent(1, 3, eventId)
        assert.deepEqual(player.eventSongs[eventId], [eventId === 42 ? { songId: 4, difficulty: 2 } : { songId: 306, difficulty: 3 }])
        await db.updateSong(1, undefined, 6, 3)
        assert.deepEqual(writes.at(-1).$set[`eventSongs.${eventId}.0`], { songId: 6, difficulty: 3 })
    }
    main.events[44] = { eventType: 'story' }
    await assert.rejects(db.calculationContext(1, 3, 44), /不支持/)
})

test('profile updates write only supplied fields and normalize incoming area IDs to canonical IDs', async () => {
    const { db, writes } = mockDatabase({})
    await db.updateProfile(1, {
        cards: [{ id: 10, training: false, episodes: [true, false], skillLevel: 2 }],
        areaItems: [{ id: 59, level: 4 }, { id: 72, level: 5 }, { id: 68, level: 1 }],
    })
    assert.deepEqual(writes, [{ $set: {
        'cardList.10.training': false, 'cardList.10.episodes': [true, false], 'cardList.10.skillLevel': 2,
        'areaItem.59': { level: 4 }, 'areaItem.72': { level: 5 }, 'areaItem.68': { level: 1 },
    }, $unset: { 'areaItem.61': '', 'areaItem.62': '', 'areaItem.71': '' } }])

    await db.updateProfile(1, {
        areaItems: [{ id: 61, level: 2 }, { id: 62, level: 3 }, { id: 71, level: 4 }],
    })
    assert.deepEqual(writes.at(-1), { $set: {
        'areaItem.59': { level: 2 }, 'areaItem.72': { level: 3 }, 'areaItem.68': { level: 4 },
    }, $unset: { 'areaItem.61': '', 'areaItem.62': '', 'areaItem.71': '' } })
})

test('card writes narrow IDs and reject unknown conditions instead of silently broadening filters', () => {
    const { matchTeamCards } = require('@/teamBuilder/cardFilter')
    const ids = text => matchTeamCards(text, 3).map(card => card.cardId)
    assert.deepEqual(ids(''), [])
    assert.deepEqual(ids('无效关键词'), [])
    assert.deepEqual(ids('11'), [11])
    assert.deepEqual(ids('2164 2165 2168'), [2164, 2165, 2168])
    assert.deepEqual(ids('2164,2165，2168'), [2164, 2165, 2168])
    assert.deepEqual(ids('蓝 ppp 4x 5x <2171'), [2164, 2165])
    assert.deepEqual(ids('蓝ppp4x5x&lt;2171'), [2164, 2165])
    assert.deepEqual(ids('>2163 <2166'), [2164, 2165])
    assert.deepEqual(ids('Poppin Party'), ids('ppp'))
    assert.deepEqual(ids('11 >0'), [11])
    assert.deepEqual(ids('蓝 11'), [])
    assert.deepEqual(ids('Sunset melody'), [11])
    for (const text of ['错词 >0', '错词&gt;0', '错词 蓝', '未知 11', '国服 >0']) {
        assert.throws(() => ids(text), TeamProfileError)
    }
})

test('team HTTP routes preserve old card inputs and song masks and accept explicit growth and slot', async t => {
    const express = require('express')
    const { once } = require('node:events')
    const event = { characters: [{ characterId: 1 }], attributes: [], startAt: [], endAt: [] }
    main.events = {
        12: { ...event, eventType: 'medley' }, 13: { ...event, eventType: 'challenge' },
        332: { ...event, eventType: 'versus' },
    }
    const player = { currentEvent: 12, eventSongs: { 12: [{}, {}, {}], 13: [{}], 332: [{}] } }
    const { db, writes } = mockDatabase(player)
    stub('@/database/playerDB', { PlayerDB: class { constructor() { return db } } })
    stub('@/view/teamBuildDetail', { drawTeamBuildDetail: async (_player, _server, _bg, _compress, page) =>
        [page === 1 ? 'ok' : String(page)] })
    stub('@/routers/searchTextInfo', { resolveSongsForQuery: async (_, name) => ({
        ok: true, songs: (name === '唯一歌曲' ? [4] : [2, 6]).map(songId => ({ songId })),
    }) })
    const { teamBuildDetailRouter } = require('@/routers/teamBuildDetail')
    const server = express().use(express.json(), teamBuildDetailRouter).listen(0, '127.0.0.1')
    t.after(() => server.close())
    await once(server, 'listening')
    const post = (path, data) => fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ playerId: 1, mainServer: 3, useEasyBG: true, ...data }),
    })

    const base = { text: '11', skill_level: 3, break_rank: 1 }
    assert.deepEqual(await (await post('addCard', base)).json(), [{ type: 'string', string: 'ok' }])
    assert.equal(writes.at(-1).$set['cardList.11.skillLevel'], 3)
    assert.ok(!('cardList.11.level' in writes.at(-1).$set))
    await post('addCard', { ...base, level: 44, training: false, episodes: [true, false] })
    assert.equal(writes.at(-1).$set['cardList.11.training'], false)
    assert.deepEqual(writes.at(-1).$set['cardList.11.episodes'], [true, false])
    assert.equal((await post('addCard', { ...base, skill_level: 0 })).status, 400)

    const beforeInvalid = writes.length
    for (const route of ['delCard', 'addCard']) {
        assert.equal((await post(route, { ...base, text: '  ' })).status, 400)
        const error = await (await post(route, { ...base, text: '错词 >0' })).json()
        assert.match(error[0].string, /未修改卡牌/)
    }
    assert.equal(writes.length, beforeInvalid)
    await post('delCard', { text: '11 999999' })
    assert.deepEqual(writes.at(-1), { $unset: { 'cardList.11': '', 'cardList.999999': '' } })
    for (const text of ['all', 'ALL', '>0']) {
        const before = writes.length
        await post('delCard', { text })
        assert.equal(writes.length, before + 1)
        assert.deepEqual(writes.at(-1), { $set: { cardList: {} } })
    }

    const beforeMissingSlot = writes.length
    const missingSlot = await (await post('updateSong', { songId: 801, difficulty: 3 })).json()
    assert.match(missingSlot[0].string, /组曲需要指定曲位/)
    assert.equal(writes.length, beforeMissingSlot)
    player.currentEvent = 332
    const single = await (await post('updateSong', { songId: 801, difficulty: 3 })).json()
    assert.equal(single[0].string, 'ok')
    assert.deepEqual(writes.at(-1).$set, { 'eventSongs.332.0': { songId: 801, difficulty: 3 } })
    await post('updateSong', { id: 1, songId: 801, difficulty: 2 })
    assert.deepEqual(writes.at(-1).$set, { 'eventSongs.332.0': { songId: 801, difficulty: 2 } })
    player.currentEvent = 13
    await post('updateSong', { songName: '唯一歌曲', difficulty: 2 })
    assert.deepEqual(writes.at(-1).$set, { 'eventSongs.13.0': { songId: 4, difficulty: 2 } })
    player.currentEvent = 12
    await post('updateSong', { id: 0, songId: 2, difficulty: 3 })
    assert.deepEqual(Object.keys(writes.at(-1).$set), ['eventSongs.12.0'])
    await post('updateSong', { slot: 2, songId: 2, difficulty: 3 })
    assert.deepEqual(Object.keys(writes.at(-1).$set), ['eventSongs.12.2'])
    await post('updateSong', { id: 3, songId: 2, difficulty: 3 })
    assert.deepEqual(Object.keys(writes.at(-1).$set), ['eventSongs.12.0', 'eventSongs.12.1'])
    await post('updateSong', { id: -1, songId: 2, difficulty: 3 })
    assert.deepEqual(Object.keys(writes.at(-1).$set), ['eventSongs.12.0', 'eventSongs.12.1', 'eventSongs.12.2'])
    assert.equal((await post('updateSong', { id: -2, songId: 2, difficulty: 3 })).status, 400)
    await post('updateSong', { id: 7, songName: '唯一歌曲', difficulty: 2 })
    assert.deepEqual(writes.at(-1).$set['eventSongs.12.2'], { songId: 4, difficulty: 2 })
    const count = writes.length
    const choices = await (await post('updateSong', { id: 1, songName: '同名', difficulty: 3 })).json()
    assert.match(choices[0].string, /2、6.*未修改/)
    assert.equal(writes.length, count)
    assert.equal((await post('updateSong', { id: 1, songName: '同名', songId: 2, difficulty: 3 })).status, 400)
    assert.deepEqual(await (await post('', { page: 2 })).json(), [{ type: 'string', string: '2' }])
    assert.equal((await post('', { page: 0 })).status, 400)

    const beforeAuth = writes.length
    process.env.TEAM_BUILDER_TOKEN = 'test-only'
    t.after(() => { delete process.env.TEAM_BUILDER_TOKEN })
    assert.equal((await post('delCard', { text: 'all' })).status, 401)
    assert.equal(writes.length, beforeAuth)
    const authorized = await fetch(`http://127.0.0.1:${server.address().port}/`, {
        method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer test-only' },
        body: JSON.stringify({ playerId: 1, mainServer: 3, useEasyBG: true }),
    })
    assert.equal(authorized.status, 200)
})
