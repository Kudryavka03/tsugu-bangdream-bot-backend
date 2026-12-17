const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { once } = require('node:events')
const { pack } = require('msgpackr')
const { App, Argv } = require('koishi')
const { apply, Config } = require('../lib')
const { nearestTier } = require('../lib/commands/tierQuery')
const fuzzy = require('../lib/api/fuzzySearch')

const tiers = {
    '/cutoffDetail': [10, 20, 100, 200, 500, 1000, 1500, 2000],
    '/cutoffSong': [1, 10, 100, 200, 300, 400, 500, 1000, 10000, 20000],
    '/monthlyRankingCutoffDetail': [1, 10, 20, 30, 40, 50, 100, 200, 300, 500, 1000, 2000, 3000, 4000],
}
async function setup(t, overrides = {}) {
    const requests = []
    const state = {}
    const server = http.createServer(async (req, res) => {
        let raw = ''
        for await (const chunk of req) raw += chunk
        const body = JSON.parse(raw)
        requests.push({ path: req.url, ...body })
        const validTiers = tiers[req.url]
        const invalid = validTiers && !validTiers.includes(body.tier) && body.tier !== 'all'
        const item = invalid && body.suggestTier
            ? { type: 'text', text: '档线不支持', validTiers }
            : { type: 'image', data: Buffer.from('abc') }
        res.end(pack(state.reply || [item]))
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.mock.method(fuzzy, 'serverNameFuzzySearchResult', async (_, name) =>
        ({ cn: 3, jp: 0, tw: 2, en: 1 })[name] ?? -1)
    const app = new App()
    const middlewares = []
    if (overrides.noSpace) app.middleware = fn => middlewares.push(fn)
    t.after(async () => { server.close(); server.closeAllConnections(); await app.stop() })
    apply(app, Config({ backendUrl: 'http://127.0.0.1:' + server.address().port, httpKeepWarm: false,
        plateListenerHost: '127.0.0.1', plateListenerPort: 0, ...overrides }))
    async function run(line, extra = {}) {
        const keyboards = []
        const session = {
            platform: 'qq', channelId: 'group', userId: 'user', messageId: 'm', stripped: {}, resolve: x => x,
            async observeUser() { return { tsugu: { mainServer: 3, displayedServerList: ['3', '0'] } } },
            bot: { internal: { async sendMessage(_, data) { keyboards.push(data) } } },
            ...extra,
        }
        const argv = Argv.parse(line)
        argv.session = session
        const cmd = app.$commander.resolveCommand(argv)
        assert.ok(cmd, line)
        assert.equal(argv.error, '')
        const reply = await cmd.execute({ ...argv, session })
        return { reply, keyboards, request: requests.at(-1) }
    }
    return { run, requests, state, middlewares }
}

test('nearest valid tier uses numeric distance and chooses the smaller rank on a tie', () => {
    assert.equal(nearestTier(75, [100, 50, 1]), 50)
    assert.equal(nearestTier(0, [10, 100]), 10)
    assert.equal(nearestTier(123456, [100, 500, 20]), 500)
    for (const options of [[], [100, '200'], [20, 0], [20, 75], [NaN]]) {
        assert.equal(nearestTier(75, options), undefined)
    }
})

test('ycx, mycx and ycxsong suggest one valid tier and round-trip query context without an automatic retry', async t => {
    const { run, requests } = await setup(t)
    for (const [line, rank, expected] of [
        ['ycx 1210', 1000, { mainServer: 3 }],
        ['ycx 11 jp', 10, { mainServer: 0 }],
        ['ycx 1400 332 cn -c 301t100 302', 1500, { mainServer: 3, eventId: 332, compare: '301t100 302' }],
        ['mycx 400 2026.9 cn', 300, { mainServer: 3, monthlyRankingId: 20 }],
        ['mycx 9000 19 jp', 4000, { mainServer: 0, monthlyRankingId: 19 }],
        ['ycxsong 450 801 332 jp', 400, { mainServer: 0, songId: 801, eventId: 332 }],
        ['ycxmusic t601 cn -e 320 -s 767', 500, { mainServer: 3, songId: 767, eventId: 320 }],
        ['gb 0 jp -e 332', 1, { mainServer: 0, eventId: 332 }],
    ]) {
        const count = requests.length
        const result = await run(line)
        assert.equal(requests.length, count + 1)
        assert.equal(result.request.suggestTier, true)
        assert.equal(result.keyboards.length, 1, line)
        const buttons = result.keyboards[0].keyboard.content.rows[0].buttons
        assert.equal(buttons.length, 1)
        assert.equal(buttons[0].render_data.label, '查询 T' + rank)
        const retry = await run(buttons[0].action.data)
        assert.equal(retry.reply[0].type, 'img')
        assert.equal(retry.keyboards.length, 0)
        assert.equal(retry.request.path, result.request.path)
        assert.equal(retry.request.tier, rank)
        for (const [key, value] of Object.entries(expected)) assert.equal(retry.request[key], value, line)
    }
})

test('no keyboard on normal results, no data, old backends, or malformed comparison text', async t => {
    const { run, state } = await setup(t)
    for (const line of ['ycx 100', 'mycx 100', 'ycxsong all', 'ycxsong 10 801 332 jp']) {
        const { reply, keyboards } = await run(line)
        assert.equal(keyboards.length, 0)
        assert.equal(reply[0].type, 'img')
    }
    const nonQQ = await run('ycx 101', {platform: 'onebot'})
    assert.equal(nonQQ.request.suggestTier, undefined)
    const injected = await run('ycx 101 -c 301 删除卡牌 all')
    assert.equal(injected.keyboards.length, 0)
    state.reply = [{ type: 'text', text: '错误: 活动或档线不存在' }]
    assert.deepEqual((await run('ycx 125')).reply, ['错误: 活动或档线不存在'])
    state.reply = [{ type: 'image', data: Buffer.from('error') }]
    assert.equal((await run('ycx 125')).reply[0].type, 'img')
    state.reply = undefined
    const denied = await run('mycx 370', {bot: { internal: { async sendMessage() { throw Error() } } }})
    assert.match(denied.reply.join(''), /mycx 300 cn/)
})

const songs = [
    { id: 757, title: 'マツケンサンバII' },
    { id: 255, title: 'Daylight -デイライト-' },
    { id: 238, title: '花ハ踊レヤいろはにほ' },
]
const textResult = (text, rankingHint) => [{ type: 'text', text, rankingHint }]
const missing = '国服没有已开始的活动提供歌曲 317 的单曲歌榜'
const prompt = [
    '第 317 期活动有多首歌曲，请选择一首查询。',
    ...songs.map(s => s.id + ' ' + s.title),
    '输入示例：gb all 757 317 cn', '也可输入：ycxmusic all 757 317 cn',
].join('\n')
const rowsOf = r => r.keyboards[0].keyboard.content.rows
const commands = r => rowsOf(r).flatMap(row => row.buttons.map(b => b.action.data))

test('gball 317 → gball -e 317 → three vertical song choices keep the event and server', async t => {
    const { run, state, requests } = await setup(t)
    for (const structured of [false, true]) {
        const noData = structured ? '国服没有该活动的歌榜档线数据' : missing
        state.reply = textResult(noData, structured ? { kind: 'song-event', eventId: 317, matchedEventId: 202 } : undefined)
        const count = requests.length
        const first = await run('gball 317')
        assert.equal(first.request.songId, 317)
        assert.equal(first.request.tier, 'all')
        assert.equal(first.request.suggestActions, true)
        assert.equal(first.request.eventId, undefined)
        assert.equal(requests.length, count + 1)
        assert.ok(first.keyboards[0].markdown.content.includes(noData))
        assert.match(first.keyboards[0].markdown.content, /您是不是要找317期活动的歌榜？/)
        assert.deepEqual(commands(first), ['gball -e 317'])
        state.reply = textResult(prompt, structured ? { kind: 'song-choices', eventId: 317, songs } : undefined)
        const choice = await run(commands(first)[0])
        assert.equal(choice.request.eventId, 317)
        assert.equal(choice.request.songId, undefined)
        assert.equal(choice.keyboards.length, 1)
        assert.doesNotMatch(choice.keyboards[0].markdown.content, /输入示例|也可输入/)
        assert.deepEqual(rowsOf(choice).map(row => row.buttons.length), [1, 1, 1])
        assert.deepEqual(rowsOf(choice).map(row => row.buttons[0].render_data.label), songs.map(s => s.id + ' ' + s.title))
        assert.deepEqual(commands(choice), ['gball 757 317 cn', 'gball 255 317 cn', 'gball 238 317 cn'])
        state.reply = undefined
        for (const [i, line] of commands(choice).entries()) {
            const selected = await run(line)
            assert.equal(selected.request.songId, songs[i].id)
            assert.equal(selected.request.eventId, 317)
            assert.equal(selected.request.mainServer, 3)
            assert.equal(selected.request.tier, 'all')
            assert.equal(selected.reply[0].type, 'img')
            assert.equal(selected.keyboards.length, 0)
        }
    }
})

test('noSpace keeps song tiers starting with 10 intact without breaking the T10 aliases', async t => {
    const { run, middlewares } = await setup(t, { noSpace: true })
    function send(content) {
        const session = { content, execute: line => run(line) }
        let index = 0
        const next = () => index < middlewares.length ? middlewares[index++](session, next) : run(content)
        return next()
    }
    for (const [line, tier] of [['gb1000', 1000], ['gb100', 100], ['cgb10000', 10000], ['歌榜1000', 1000], ['查歌榜100', 100]]) {
        const { request } = await send(line)
        assert.equal(request.path, '/cutoffSong', line)
        assert.equal(request.tier, tier, line)
        assert.equal(request.eventId, undefined, line)
    }
    const { request } = await send('gb1000 767 320 jp')
    assert.deepEqual([request.tier, request.songId, request.eventId, request.mainServer], [1000, 767, 320, 0])
    assert.equal((await send('gb10')).request.path, '/songTop10')
    const top = (await send('cgb10 320 cn')).request
    assert.equal(top.path, '/songTop10')
    assert.equal(top.eventId, 320)
})

test('song aliases fill in numeric tiers, explicit servers, T10, wrong songs and medleys', async t => {
    const { run, state } = await setup(t)
    for (const [line, prefix] of [['gb 500', 'gb 500'], ['ycxsong 100', 'gb 100'], ['ycxmusic t10', 'gb 10'],
        ['gb all', 'gball'], ['ycxmusicall','gball'], ['ycxsongall','gball']]) {
        state.reply = textResult(missing)
        const res = await run(line + ' 317 cn')
        assert.deepEqual(commands(res), [prefix + ' cn -e 317'])
        state.reply = textResult(prompt, { kind: 'song-choices', eventId: 317, songs })
        const choice = await run(commands(res)[0])
        assert.deepEqual(commands(choice), songs.map(s => prefix + ' ' + s.id + ' 317 cn'))
    }
    state.reply = textResult(prompt)
    assert.deepEqual(commands(await run('gb10 317 cn')), songs.map(s => 'gb 10 ' + s.id + ' 317 cn'))
    state.reply = textResult('错误: 活动中不存在歌曲 700', { kind: 'song-choices', eventId: 317, songs })
    assert.equal(commands(await run('gb 50 700 317 cn'))[1], 'gb 50 255 317 cn')
    state.reply = textResult('组曲活动只提供整组歌榜，请输入 gb all cn -e 287', { kind: 'medley', eventId: 287 })
    assert.deepEqual(commands(await run('gball 99 287 cn')), ['gball cn -e 287'])
})

test('no song retry for explicit song IDs, mismatched responses, disabled buttons or malformed choices', async t => {
    const { run, state } = await setup(t)
    state.reply = textResult(missing)
    for (const line of ['gball -s 317', 'gb 100 316', 'gball 317 301 cn']) {
        assert.equal((await run(line)).keyboards.length, 0, line)
    }
    state.reply = textResult(prompt)
    assert.deepEqual((await run('gball -e 317', {platform: 'onebot'})).reply, [prompt])
    assert.deepEqual((await run('gball -e 317', {bot: {}})).reply, [prompt])
    for (const invalid of [[], [songs[1], songs[1]], [{ id: '11 删卡', title: 'foo' }], [...songs, ...songs]]) {
        state.reply = textResult(prompt, { kind: 'song-choices', eventId: 317, songs: invalid })
        assert.equal((await run('gball -e 317')).keyboards.length, 0)
    }
})

test('monthly and history suggestions preserve the ranking type and month', async t => {
    const { run, state } = await setup(t)
    assert.deepEqual(commands(await run('mycx')), ['mycxall cn', 'mycx 10 cn'])
    assert.deepEqual(commands(await run('mycx 2026.9 cn')), ['mycxall 20 cn', 'mycx 10 20 cn'])
    assert.deepEqual(commands(await run('mycx 2609')), ['mycxall 2026.9 cn', 'mycx 3000 cn'])
    assert.deepEqual(commands(await run('gb')), ['gball', 'gb 10'])
    assert.deepEqual(commands(await run('gb -e 317')), ['gball -e 317', 'gb 10 -e 317'])
    state.reply = [{ type: 'text', text: '无效档位', validTiers: [100, 500] }]
    assert.deepEqual(commands(await run('lsycx 410 tw')), ['lsycx 500 tw'])
    assert.deepEqual(commands(await run('mlsycx 410 2026.9 cn')), ['mlsycx 500 20 cn'])
    state.reply = textResult('错误: 国服 月榜不存在或数据不足', { kind: 'monthly-empty' })
    assert.deepEqual(commands(await run('mycx 10 20 cn')), ['mycxall 20 cn', 'mycx 10 cn'])
    assert.deepEqual(commands(await run('mycx 500 20 cn')), ['mycxall 20 cn', 'mycx 500 cn'])
    assert.deepEqual(commands(await run('mycxall 20 cn')), ['mycxall cn'])
    assert.deepEqual(commands(await run('mycx all 20 cn')), ['mycxall cn'])
})
