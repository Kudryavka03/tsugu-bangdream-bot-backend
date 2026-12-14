const assert = require('node:assert/strict')
const { test } = require('node:test')
const http = require('node:http')
const { once } = require('node:events')
const { App } = require('koishi')
const { apply, Config } = require('../lib')
const { ptRequest, songMask, temporarySongs } = require('../lib/commands/teamInput')

const player = {
    mainServer: 3, displayedServerList: ['3', '0'], userPlayerIndex: 2,
    userPlayerList: [{ playerId: 111, server: 3 }, { playerId: 222, server: 0 }, { playerId: 333, server: 3 }],
}
const picture = [{ type: 'string', string: 'ok' }, { type: 'base64', string: '/9j/4AAQ' }]

async function setup(t, overrides = {}) {
    const requests = [], cleanup = [], middleware = []
    const state = { reply: picture, status: 200, remote: { status: 'success', data: player } }
    const server = http.createServer(async (req, res) => {
        let raw = ''
        for await (const chunk of req) raw += chunk
        requests.push({ path: req.url, body: JSON.parse(raw), port: req.socket.remotePort, authorization: req.headers.authorization })
        const remote = req.url === '/user/getUserData'
        res.writeHead(remote ? 200 : state.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(remote ? state.remote : state.reply))
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port
    const app = new App()
    t.after(async () => {
        for (const f of cleanup) f()
        server.close()
        server.closeAllConnections()
        await app.stop()
    })
    apply({
        command: app.command.bind(app), model: { extend() {} },
        middleware(handler) { middleware.push(handler) }, before() {},
        on(event, callback) { if (event === 'dispose') cleanup.push(callback) },
    }, Config({
        backendUrl: url + '/', useEasyBG: true, compress: false, noSpace: true,
        RemoteDBUrl: url, plateListenerHost: '127.0.0.1', plateListenerPort: 0,
        ...overrides, ...(overrides.calcBackendUrl && { calcBackendUrl: url + '/compute/' }),
    }))
    async function run(name, input = '', user = player, authority = 1) {
        const session = { user: { tsugu: user, authority }, platform: 'test', userId: 'mock',
            text: key => key, observeUser: async () => ({ tsugu: user }) }
        const command = app.$commander.resolve(name)
        assert.ok(command, name)
        const argv = command.parse(input)
        assert.equal(argv.error, '')
        return command.execute({ ...argv, session })
    }
    return { run, state, requests, app, middleware }
}

test('all original commands use the bound account, numeric servers and legacy JSON images', async t => {
    const { run, requests } = await setup(t)
    const result = await run('组队计算', '287 -p 2')
    assert.equal(result[0], 'ok')
    assert.equal(result[1].type, 'img')
    assert.deepEqual(requests[0].body, { playerId: 333, mainServer: 3, useEasyBG: true, compress: false, eventId: 287, page: 2 })
    for (const [cmd, path] of [['导入配置','importPlayerData'],['重置歌曲','resetSong'],['一键升级','levelUp'],['重置等级','levelReset']]) {
        await run(cmd)
        assert.equal(requests.at(-1).path, '/teamBuildDetail/' + path)
    }
    await run('选择歌曲', '13 232 ex')
    assert.deepEqual(requests.at(-1).body, { playerId: 333, mainServer: 3, useEasyBG: true, compress: false, songId: 232, id: 5, difficulty: 3 })
    await run('选择歌曲', 'all FIRE BIRD 特殊')
    assert.equal(requests.at(-1).body.songName, 'FIRE BIRD')
    assert.equal(requests.at(-1).body.difficulty, 4)
    assert.equal(requests.at(-1).body.id, 7)
    await run('添加卡牌', '-s 1 -b 0 蓝 ppp 4x 5x <2171')
    assert.deepEqual(requests.at(-1).body, { playerId: 333, mainServer: 3, useEasyBG: true, compress: false,
        text: '蓝 ppp 4x 5x <2171', skill_level: 1, break_rank: 0 })
    await run('添加卡牌', '2164 2165 -l 45 --training 0 --illust 1 --episodes 01')
    assert.deepEqual(requests.at(-1).body, { playerId: 333, mainServer: 3, useEasyBG: true, compress: false,
        text: '2164 2165', skill_level: 5, break_rank: 4, level: 45, training: false, illustTrainingStatus: true, episodes: [false, true] })
    await run('删除卡牌', 'all')
    assert.equal(requests.at(-1).path, '/teamBuildDetail/delCard')
    assert.equal(requests.at(-1).body.text, 'all')
    await run('开始计算')
    assert.equal(requests.at(-1).path, '/calcResult')
    assert.equal(requests.at(-1).body.save, false)
    await run('查组队', '287 2', { mainServer: 0, userPlayerList: [] })
    assert.equal(requests.at(-1).path, '/searchComposition')
    assert.deepEqual(requests.at(-1).body, { eventId: 287, id: 2, mainServer: 0, useEasyBG: true, compress: false })
})

test('single-song selection omits the position, preserves numeric IDs and multiword song names, and keeps legacy masks', async t => {
    const { run, requests } = await setup(t)
    for (const input of ['801 ex', '1 ex', '13 ex', '123 ex']) {
        await run('选择歌曲', input)
        const { body, path } = requests.at(-1)
        assert.equal(path, '/teamBuildDetail/updateSong')
        assert.deepEqual(body, { playerId: 333, mainServer: 3, useEasyBG: true, compress: false,
            songId: Number(input.split(' ')[0]), difficulty: 3 })
    }
    for (const title of ['Amore', 'FIRE BIRD', '1000 Crying Skies']) {
        await run('组队选歌', title + ' 困难 -i 2')
        assert.deepEqual(requests.at(-1).body, { playerId: 222, mainServer: 0, useEasyBG: true,
            compress: false, songName: title, difficulty: 2 })
    }
    await run('选择歌曲', '1 801 ex')
    assert.equal(requests.at(-1).body.id, 1)
    assert.equal(requests.at(-1).body.songId, 801)
    await run('选择歌曲', '3 FIRE BIRD sp')
    assert.equal(requests.at(-1).body.id, 4)
    assert.equal(requests.at(-1).body.songName, 'FIRE BIRD')
    const count = requests.length
    assert.match(await run('选择歌曲', '801'), /选择歌曲 801 ex/)
    assert.equal(requests.length, count)
})

test('scope, authorities, old calcBackendUrl and new solver options are respected', async t => {
    const { run, requests } = await setup(t, { calcBackendUrl: true })
    await run('组队计算', '--server 日服')
    assert.equal(requests.at(-1).body.playerId, 222)
    assert.equal(requests.at(-1).body.mainServer, 0)
    await run('导入配置', '-i 1')
    assert.equal(requests.at(-1).body.playerId, 111)
    await run('组队计算', '', { ...player, userPlayerIndex: 99 })
    assert.equal(requests.at(-1).body.playerId, 111)
    await run('开始计算', '-e 287 --timing --solver exact -s 测试 备注', player, 5)
    assert.equal(requests.at(-1).path, '/compute/calcResult')
    assert.deepEqual(requests.at(-1).body, {
        playerId: 333, mainServer: 3, eventId: 287, useEasyBG: true, compress: false,
        solverPreference: 'strictExact', hitTiming: true, save: true, description: '测试 备注',
    })
    await run('开始计算', '-s', player, 5)
    assert.equal(requests.at(-1).body.save, true)
    assert.ok(!('description' in requests.at(-1).body))
    const denied = await run('开始计算', '-s 请保存', player, 4)
    assert.match(denied[0], /仅计算/)
    assert.equal(requests.at(-1).body.save, false)
    assert.ok(!('description' in requests.at(-1).body))
})

test('remote binding failures never write a local fallback profile, requests share HTTP pool', async t => {
    const { run, requests, state } = await setup(t, { RemoteDBSwitch: true, teamBuilderToken: 'test-only' })
    await run('添加卡牌', '2164', { ...player, userPlayerIndex: 0 })
    assert.equal(requests[0].path, '/user/getUserData')
    assert.equal(requests[1].body.playerId, 333)
    assert.equal(requests[0].authorization, undefined)
    assert.equal(requests[1].authorization, 'Bearer test-only')
    assert.equal(requests[0].port, requests[1].port)
    state.remote = { status: 'fail', data: 'unavailable' }
    assert.match(await run('删除卡牌', 'all'), /读取玩家绑定失败/)
    assert.equal(requests.length, 3)
})

test('invalid input fails before writing player data', async t => {
    const { run, requests } = await setup(t)
    assert.match(await run('组队计算', '', { mainServer: 3, userPlayerList: [] }), /绑定玩家/)
    for (const [name, arg, expected] of [
        ['删除卡牌', '', /卡牌 ID/], ['删除卡牌', 'all --server jp -i 3', /序号/],
        ['添加卡牌', '-s 6 100', /技能等级/], ['添加卡牌', '-b 5 100', /突破/],
        ['添加卡牌', '2164 --episodes 21', /剧情/], ['选择歌曲', '10 900 ex', /曲位/],
        ['组队控分', '100 99', /高于/], ['组队PT', '--mode 对邦', /名次/],
        ['队伍PT', '--cards 1,2,3,4,1 --items 1/pure/visual', /重复/],
        ['开始计算', '--songs 30x', /临时曲目/], ['开始计算', '--solver nope', /求解方式/],
    ]) assert.match(await run(name, arg), expected)
    assert.deepEqual(requests, [])
})

test('temporary songs and PT parameters reach JSON routes, including Auto and all four server modes', async t => {
    const { run, state, requests } = await setup(t)
    state.reply = { status: 'ok', data: [] }
    await run('开始计算', '--songs 232ex,86sp,669hd --solver fast')
    assert.equal(requests.at(-1).path, '/calcResult/maximize')
    assert.equal(requests.at(-1).body.solverPreference, 'fastApproximate')
    assert.deepEqual(requests.at(-1).body.songs.map(x => x.difficulty), [3, 4, 2])
    await run('组队PT', '329 --songs 1ex --mode 协力 --mates 300000/130/7 --min-stat 200000')
    assert.equal(requests.at(-1).path, '/calcResult/pt-maximize')
    assert.deepEqual(requests.at(-1).body.request, { liveVariant: 'cooperative', minimumPersonalStat: 200000,
        cooperative: { teammates: { expectedStat: 300000, leaderScoreUp: 1.3, leaderSkillDuration: 7 } } })
    await run('队伍PT', '-i 2 --cards 1,2,3,4,5|6,7,8,9,10|11,12,13,14,15 --items 1,2/cool,happy/visual --auto')
    assert.equal(requests.at(-1).path, '/calcResult/pt-evaluate')
    const data = requests.at(-1).body.request
    assert.equal(data.scoreMode.baseMultiplier, 0.75)
    assert.equal(data.items.band, '1,2')
    assert.deepEqual(data.teams.map(team => team.captainCardId), [3, 8, 13])
    assert.match(await run('组队控分', '99575 100000 --songs 20ex --support 282000'), /没有可用/)
    assert.equal(requests.at(-1).path, '/calcResult/score-range')
    assert.deepEqual(requests.at(-1).body.request, { currentPt: 99575, targetTotalPt: 100000, maxResults: 3, missionSupportPtBonus: 94 })
    assert.deepEqual(ptRequest({ mode: '5v5', rank: 1, outcome: '负' }, 3, false).festival, { teamRank: 0, won: false })
    assert.equal(ptRequest({ mode: '对邦', rank: 5 }, 3, false).versus.teamRank, 4)
    assert.equal(ptRequest({ mode: 'CP' }, 3, false).liveVariant, 'challenge_cp')
    assert.equal(songMask('123'), 7)
    assert.equal(temporarySongs('1:0,2nm')[0].difficulty, 0)
})

test('noSpace, help, opt-out and backend failures work independently of the original control-score command', async t => {
    const { app, run, state, requests, middleware } = await setup(t)
    assert.ok(app.$commander.resolve('控分'))
    assert.match(await run('组队帮助'), /选择歌曲/)
    assert.deepEqual(requests, [])
    const commands = []
    for (const content of ['组队计算287','添加卡牌2164','组队PT329','组队控分425']) {
        for (const fn of middleware) {
            await fn({ content, execute: s => commands.push(s) }, () => {})
            if (commands.length && commands.at(-1).replace(' ', '') === content) break
        }
    }
    assert.deepEqual(commands, ['组队计算 287', '添加卡牌 2164', '组队PT 329', '组队控分 425'])
    state.status = 429
    assert.match(await run('开始计算'), /正忙/)
    state.status = 400
    state.reply = { status: 'error', message: '活动缺少支援加成' }
    assert.match(await run('组队PT'), /支援加成/)
    state.status = 200
    assert.match(await run('导入配置'), /图文格式/)
    const disabled = await setup(t, { teamBuilderEnabled: false })
    assert.equal(disabled.app.$commander.resolve('组队计算'), undefined)
    assert.ok(disabled.app.$commander.resolve('控分'))
})
