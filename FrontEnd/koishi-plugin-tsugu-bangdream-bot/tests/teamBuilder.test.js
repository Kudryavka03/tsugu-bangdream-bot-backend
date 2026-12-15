const assert = require('node:assert/strict')
const { test } = require('node:test')
const http = require('node:http')
const { once } = require('node:events')
const { App, h } = require('koishi')
const { apply, Config } = require('../lib')
const { ptRequest, songMask, temporarySongs } = require('../lib/commands/teamInput')

const player = {
    mainServer: 3, displayedServerList: ['3', '0'], userPlayerIndex: 2,
    userPlayerList: [{ playerId: 111, server: 3 }, { playerId: 222, server: 0 }, { playerId: 333, server: 3 }],
}
const picture = [{ type: 'string', string: 'ok' }, { type: 'base64', string: '/9j/4AAQ' }]
const calculationId = 'T0123456789ab'
const runInfo = { eventId: 287, songCount: 3, calculationId }

async function setup(t, overrides = {}) {
    const requests = [], cleanup = [], middleware = []
    const state = { reply: picture, status: 200, remote: { status: 'success', data: player } }
    const server = http.createServer(async (req, res) => {
        let raw = ''
        for await (const chunk of req) raw += chunk
        requests.push({ path: req.url, body: JSON.parse(raw), port: req.socket.remotePort, authorization: req.headers.authorization })
        const remote = req.url === '/user/getUserData'
        res.writeHead(remote ? 200 : state.status, { 'Content-Type': 'application/json' })
        let reply = remote ? state.remote : state.reply
        if (reply === picture && req.url.endsWith('/calcResult/context')) {
            reply = { status: 'ok', data: { eventId: 287, eventType: 'medley' } }
        }
        if (reply === picture && req.url.endsWith('/calcResult/team')) {
            reply = { status: 'ok', data: { ...runInfo, items: picture } }
        }
        res.end(JSON.stringify(reply))
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = 'http://127.0.0.1:' + server.address().port
    const app = new App()
    let beforeSend, lastSource
    t.after(async () => {
        for (const f of cleanup) f()
        server.close()
        server.closeAllConnections()
        await app.stop()
    })
    apply({
        command: app.command.bind(app), model: { extend() {} },
        middleware(handler) { middleware.push(handler) },
        before(name, hook) { if (name === 'send') beforeSend = hook },
        on(event, callback) { if (event === 'dispose') cleanup.push(callback) },
    }, Config({
        backendUrl: url + '/', useEasyBG: true, compress: false, noSpace: true,
        RemoteDBUrl: url, plateListenerHost: '127.0.0.1', plateListenerPort: 0,
        ...overrides, ...(overrides.calcBackendUrl && { calcBackendUrl: url + '/compute/' }),
    }))
    async function run(name, input = '', user = player, authority = 1, extra = {}) {
        const session = { user: { tsugu: user, authority }, platform: 'test', userId: 'mock',
            text: key => key, observeUser: async () => ({ tsugu: user }), ...extra }
        lastSource = session
        const command = app.$commander.resolve(name)
        assert.ok(command, name)
        const argv = command.parse(input)
        assert.equal(argv.error, '')
        return command.execute({ ...argv, session })
    }
    return { run, state, requests, app, middleware, beforeSend, source: () => lastSource }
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
    await run('开始计算', 'auto')
    assert.equal(requests.at(-1).path, '/calcResult/team')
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
    assert.equal(requests.at(-1).path, '/compute/calcResult/team')
    assert.deepEqual(requests.at(-1).body, {
        playerId: 333, mainServer: 3, eventId: 287, useEasyBG: true, compress: false,
        solverPreference: 'strictExact', budgetSeconds: 180, hitTiming: true, text: false, save: true, description: '测试 备注',
    })
    await run('开始计算', '-s', player, 5)
    assert.equal(requests.at(-1).body.save, true)
    assert.ok(!('description' in requests.at(-1).body))
    await run('开始计算', 'fast -60 -t -s -120 说明', player, 5)
    assert.equal(requests.at(-1).body.fps, 60)
    assert.equal(requests.at(-1).body.description, '-120 说明')
    const denied = await run('开始计算', '-s 请保存', player, 4)
    assert.match(denied[0], /仅计算/)
    assert.equal(requests.at(-1).body.save, false)
    assert.ok(!('description' in requests.at(-1).body))
})

test('modes are only available under 开始计算 and never become standalone commands', async t => {
    const { run, requests, app } = await setup(t)
    for (const name of ['自动模式', '快速模式', '完整模式', '自动微操', '快速微操', '完整微操', '组队模式', '计算模式', 'auto', 'fast', 'full']) {
        assert.equal(app.$commander.resolve(name), undefined)
    }
    const menu = (await run('开始计算')).join('')
    for (const key of ['auto', 'fast', 'full']) assert.ok(menu.includes('开始计算 ' + key))
    assert.doesNotMatch(menu, /自动微操|快速微操|完整微操|--timing/)
    assert.doesNotMatch(menu, /击打详情/)
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context'])
    assert.deepEqual(requests[0].body, { playerId: 333, mainServer: 3 })
    for (const [key, preference] of [['auto', 'auto'], ['fast', 'fastApproximate'], ['full', 'strictExact']]) {
        for (const input of [key + ' 287', '287 ' + key]) {
            await run('开始计算', input)
            const { path, body } = requests.at(-1)
            assert.equal(path, '/calcResult/team')
            assert.equal(body.eventId, 287)
            assert.equal(body.solverPreference, preference)
            assert.equal(body.save, false)
        }
    }
    await run('开始计算', 'full -s 备注', player, 4)
    assert.equal(requests.at(-1).body.save, false)
    await run('开始计算', 'fast -e 332 -s 自动模式 备注', player, 5)
    assert.equal(requests.at(-1).body.description, '自动模式 备注')
    assert.equal(requests.at(-1).body.solverPreference, 'fastApproximate')
    await run('开始计算', '-s full 方案', player, 5)
    assert.equal(requests.at(-1).body.description, 'full 方案')
    assert.equal(requests.at(-1).body.solverPreference, 'auto')
    const count = requests.length
    assert.match(await run('开始计算', 'fast full'), /只选择一种/)
    assert.match(await run('开始计算', 'fast --solver exact'), /只选择一种/)
    assert.match(await run('开始计算', 'speed'), /auto\|fast\|full/)
    assert.equal(requests.length, count)
})

function qqSession() {
    const sent = [], native = []
    return {
        sent, native, platform: 'qq', messageId: 'msg', userId: 'user', channelId: 'group',
        bot: { checkPermission: () => false, internal: { sendMessage: async (_, data) => { native.push(data); return { id: 'reply' } } } },
        send: async els => { sent.push(els); return ['image'] },
    }
}

test('a command budget survives the menu, account selection, FPS and mirror settings', async t => {
    const { run, requests } = await setup(t, { teamBuilderBudgetSeconds: 75, teamBuilderMaxBudgetSeconds: 120 })
    const qq = qqSession()
    await run('开始计算', '-d 90 --mirror -60 --server jp -i 2', player, 1, qq)
    assert.equal(qq.sent.length, 0)
    assert.match(qq.native[0].markdown.content, /1 分 30 秒/)
    const buttons = qq.native[0].keyboard.content.rows[0].buttons
    for (const b of buttons) assert.match(b.action.data, /-60 -d 90 -m --server jp -i 2/)
    await run('开始计算', buttons[0].action.data.slice('开始计算 '.length), player, 1, qq)
    assert.equal(qq.sent[0], '开始计算（最大 1 分 30 秒），请稍等。')
    assert.equal(requests.at(-1).body.budgetSeconds, 90)
    assert.equal(requests.at(-1).body.playerId, 222)
    assert.equal(requests.at(-1).body.fps, 60)
    assert.match(qq.native.at(-1).keyboard.content.rows[0].buttons[0].action.data, / -m$/)
    await run('开始计算', 'auto -m --server cn 287', player, 1, qq)
    assert.equal(requests.at(-1).body.eventId, 287)
    assert.equal(requests.at(-1).body.budgetSeconds, 75)
    assert.equal(qq.sent[2], '开始计算（最大 1 分 15 秒），请稍等。')
    await run('开始计算', 'full --duration=120 -t -m -s 说明 90', player, 5)
    assert.equal(requests.at(-1).body.budgetSeconds, 120)
    assert.equal(requests.at(-1).body.description, '说明 90')
    assert.equal(requests.at(-1).body.hitTiming, true)
    assert.equal(requests.at(-1).body.save, true)
    await run('开始计算', 'auto -m 287 --duration 60', player, 1)
    assert.equal(requests.at(-1).body.eventId, 287)
    assert.equal(requests.at(-1).body.budgetSeconds, 60)
    assert.match(await run('开始计算', 'fast -d 121'), /20 至 120/)
})

test('budgets accept whole seconds only and reject invalid jobs before announcing them', async t => {
    const { run, requests } = await setup(t)
    const qq = qqSession()
    for (const arg of ['-d 19', '-d 301', '-d 20.5', '-d=0', '--duration nope', '-d 20 --duration=60']) {
        assert.match(await run('开始计算', 'auto ' + arg, player, 1, qq), /计算时限/)
    }
    assert.equal(requests.length + qq.sent.length + qq.native.length, 0)
    for (const [seconds, label] of [[20, '20 秒'], [300, '5 分钟']]) {
        await run('开始计算', `auto -d ${seconds} --timing`, player, 1, qq)
        assert.equal(requests.at(-1).body.budgetSeconds, seconds)
        assert.equal(qq.sent.at(-2), `开始计算（最大 ${label}），请稍等。`)
    }
})

test('the administrator cap also bounds the default budget', async t => {
    const { run, requests } = await setup(t, { teamBuilderMaxBudgetSeconds: 45 })
    await run('开始计算', 'auto')
    assert.equal(requests.at(-1).body.budgetSeconds, 45)
    assert.match(await run('组队帮助'), /默认 45 秒.*20 至 45 秒/)
})

test('unbound team commands offer one personal binding card before any menu, calculation or write', async t => {
    const { run, requests } = await setup(t, { qqButtons: 'team' })
    const unbound = { mainServer: 3, userPlayerList: [] }
    for (const [command, args, user] of [
        ['组队计算', '', unbound],
        ['组队计算', '332 --server 日服', unbound],
        ['开始计算', '', unbound],
        ['击打详情', '', unbound],
        ['击打计算', '801 ex', unbound],
        ['击打计算', '-60 --server tw', player],
        ['打击优化', '-120 -i 1', unbound],
        ['开始计算', '--timing --text', unbound],
        ['开始计算', 'fast --server tw', player],
        ['开始计算', 'full -i 1', unbound],
        ['添加卡牌', '2164', unbound],
        ['组队PT', '', { ...player, mainServer: 2 }],
        ['组队计算', '', { userPlayerList: [] }],
    ]) {
        const qq = qqSession()
        await run(command, args, user, 1, qq)
        assert.equal(qq.sent.length, 0)
        assert.equal(qq.native.length, 1)
        const card = qq.native[0]
        assert.match(card.markdown.content, /\*\*请先绑定玩家\*\*\n[\s\S]*验证码[\s\S]*个人签名[\s\S]*只发送数字玩家 ID/)
        assert.equal(card.markdown.content.includes('qqbot-at-user'), !['击打计算', '击打详情', '打击优化'].includes(command))
        const rows = card.keyboard.content.rows.map(row => row.buttons)
        assert.deepEqual(rows.map(row => row.map(b => b.action.data)), [['绑定玩家 jp', '绑定玩家 en'], ['绑定玩家 cn']])
        for (const button of rows.flat()) {
            assert.deepEqual(button.action.permission, { type: 0, specify_user_ids: ['user'] })
        }
    }
    const qq = qqSession()
    assert.match(await run('开始计算', '-i 99', player, 1, qq), /序号/)
    assert.match(await run('组队计算', '--server jp -i 1', player, 1, qq), /序号/)
    assert.equal(qq.native.length, 0)
    assert.deepEqual(requests, [])
})

test('binding prompts respect remote data, server overrides and disabled buttons', async t => {
    const { run, requests, state } = await setup(t, { RemoteDBSwitch: true, qqButtons: 'off' })
    const qq = qqSession()
    state.remote = { status: 'success', data: { mainServer: 3, userPlayerList: [] } }
    const help = await run('开始计算', 'auto --server jp', player, 1, qq)
    assert.match(help, /^请先绑定玩家\n[\s\S]*发送「绑定玩家 jp」[\s\S]*验证码/)
    state.remote = { status: 'fail', data: 'unavailable' }
    assert.match(await run('组队计算', '', player, 1, qq), /读取玩家绑定失败/)
    assert.deepEqual(requests.map(r => r.path), ['/user/getUserData', '/user/getUserData'])
    assert.equal(qq.native.length + qq.sent.length, 0)
})

test('QQ offers medley details only after progress and the result image', async t => {
    const { run, requests } = await setup(t)
    const qq = qqSession()
    for (const [cmd, args] of [['组队计算','287 -i 2'], ['导入配置',''], ['添加卡牌','2164 -s 3'],
        ['选择歌曲','801 ex'], ['一键升级','']]) {
        const reply = await run(cmd, args, player, 1, qq)
        assert.equal(reply[1].type, 'img')
    }
    assert.equal(qq.native.length + qq.sent.length, 0)
    const count = requests.length
    await run('开始计算', '', player, 1, qq)
    await run('开始计算', '287 -i 2 --server jp -60', player, 1, qq)
    assert.deepEqual(requests.slice(count).map(r => r.path), ['/calcResult/context', '/calcResult/context'])
    assert.deepEqual(requests.at(-1).body, { mainServer: 0, playerId: 222, eventId: 287 })
    assert.equal(qq.native.length, 2)
    assert.deepEqual(qq.native[0].keyboard.content.rows[0].buttons.map(b => b.action.data),
        ['开始计算 auto 287 --server cn', '开始计算 fast 287 --server cn', '开始计算 full 287 --server cn'])
    const menu = qq.native[1]
    assert.equal(menu.markdown.content.split('\n').length, 4)
    const rows = menu.keyboard.content.rows.map(row => row.buttons)
    assert.deepEqual(rows.map(row => row.map(b => b.render_data.label)), [['自动模式', '快速模式', '完整模式']])
    assert.doesNotMatch(menu.markdown.content, /击打详情/)
    assert.match(menu.markdown.content, /^<qqbot-at-user id="user" \/>/)
    assert.equal(qq.sent.length, 0)
    for (const [i, button] of rows[0].entries()) {
        assert.deepEqual(button.action.permission, { type: 0, specify_user_ids: ['user'] })
        const [name, ...args] = button.action.data.split(' ')
        await run(name, args.join(' '))
        assert.equal(requests.at(-1).body.solverPreference, ['auto', 'fastApproximate', 'strictExact'][i])
        assert.equal(requests.at(-1).body.hitTiming, false)
        assert.equal(requests.at(-1).body.fps, 60)
        assert.equal(requests.at(-1).body.playerId, 222)
        assert.equal(requests.at(-1).body.mainServer, 0)
        assert.equal(requests.at(-1).body.eventId, 287)
    }
    await run('开始计算', '--timing 287 --server jp -i 2', player, 1, { ...qq, stripped: { prefix: '/' } })
    assert.equal(requests.at(-1).body.hitTiming, true)
    assert.equal(qq.sent.length, 2)
    assert.equal(qq.sent[0], '开始计算（最大 3 分钟），请稍等。')
    assert.equal(qq.sent[1][1].type, 'img')
    assert.equal(qq.native.length, 3)
    assert.match(qq.native[2].markdown.content, /本次已启用击打优化。/)
    assert.match(qq.native[2].markdown.content, /^\*\*击打详情/)
    assert.equal(qq.native[2].msg_seq, 3)
    const follow = qq.native[2].keyboard.content.rows[0].buttons
    assert.deepEqual(follow.map(b => b.action.data), [1, 2, 3].map(slot => `/击打详情 ${calculationId} ${slot}`))
    assert.ok(follow.every(b => b.action.permission.type === 2))
    assert.doesNotMatch(qq.native[2].markdown.content, /222|主队|绑定|玩家|昵称/)
})

test('single-song menus for both event types expose regular and timing, then detail after calculation', async t => {
    const { run, requests, state } = await setup(t)
    for (const eventType of ['versus', 'challenge']) {
        const qq = qqSession()
        state.reply = { status: 'ok', data: { eventId: 332, eventType } }
        await run('开始计算', '332', player, 1, qq)
        const menu = qq.native[0]
        const rows = menu.keyboard.content.rows.map(row => row.buttons)
        assert.equal(menu.markdown.content.split('\n').length, 4)
        assert.doesNotMatch(menu.markdown.content, /自动模式|快速模式|完整模式|击打计算|击打详情/)
        assert.deepEqual(rows.map(row => row.map(b => b.render_data.label)), [['常规模式', '击打优化']])
        assert.deepEqual(rows.flat().map(b => b.action.data), [
            '开始计算 auto 332 --server cn', '开始计算 auto 332 --timing --server cn',
        ])
        state.reply = { status: 'ok', data: { eventId: 332, songCount: 1, calculationId, items: picture } }
        await run('开始计算', 'auto 332 --timing --server cn', player, 1, qq)
        assert.equal(requests.at(-1).body.hitTiming, true)
        const [follow] = qq.native[1].keyboard.content.rows
        assert.deepEqual(follow.buttons.map(b => b.action.data), [`击打详情 ${calculationId}`])
        assert.deepEqual(follow.buttons[0].action.permission, { type: 2 })
    }
    state.reply = { status: 'ok', data: { eventId: 332, eventType: 'unknown' } }
    assert.match(await run('开始计算'), /活动类型/)
})

test('micro command defaults to active ranking songs and accepts temporary song names, IDs and difficulties', async t => {
    const { run, requests, state, app } = await setup(t, { calcBackendUrl: true, teamBuilderToken: 'test-only' })
    state.reply = { status: 'ok', data: { items: picture } }
    for (const [cmd, arg, expected] of [
        ['击打计算', '', {}],
        ['微操计算', '801 ex', { songId: 801, difficulty: 3 }],
        ['微操计算', '--normal', { normal: true }],
        ['微操计算', '-n', { normal: true }],
        ['微操计算', 'Amore ex -n', { songName: 'Amore', difficulty: 3, normal: true }],
        ['击打计算', '-n 801 normal', { songId: 801, difficulty: 1, normal: true }],
        ['击打计算', '801 ex --normal -120', { songId: 801, difficulty: 3, normal: true }],
        ['击打计算', '801 normal', { songId: 801, difficulty: 1 }],
        ['打击优化', '--normal 801 normal', { songId: 801, difficulty: 1, normal: true }],
        ['击打优化', 'FIRE BIRD sp -60 --normal --slot 2 --text', { songName: 'FIRE BIRD', difficulty: 4, fps: 60, normal: true, text: true, slot: 2 }],
        ['打击优化', '', {}],
        ['击打优化', '801 ex', { songId: 801, difficulty: 3 }],
        ['击打方案', '801 ex', { songId: 801, difficulty: 3 }],
        ['微操方案', '801ex', { songId: 801, difficulty: 3 }],
        ['击打计算', '1', { songId: 1 }],
        ['击打计算', '2 0', { songId: 2, difficulty: 0 }],
        ['击打计算', 'Amore', { songName: 'Amore' }],
        ['击打计算', 'FIRE BIRD sp', { songName: 'FIRE BIRD', difficulty: 4 }],
        ['击打计算', '1000 Crying Skies 困难', { songName: '1000 Crying Skies', difficulty: 2 }],
        ['击打计算', '1000 Crying Skies', { songName: '1000 Crying Skies' }],
        ['击打计算', '--slot 2', { slot: 2 }],
        ['击打计算', 'Amore hard --slot 3', { songName: 'Amore', difficulty: 2, slot: 3 }],
        ['击打计算', 'ex', { difficulty: 3 }],
        ['击打计算', '普通', { difficulty: 1 }],
        ['击打计算', '-d easy -e 332', { difficulty: 0, eventId: 332 }],
        ['击打计算', '801 -d sp --server jp -i 2 -60', { songId: 801, difficulty: 4, mainServer: 0, playerId: 222, fps: 60 }],
        ['击打计算', '-60', { fps: 60 }],
        ['击打计算', '-120', { fps: 120 }],
        ['击打计算', '-60 Amore ex', { fps: 60, songName: 'Amore', difficulty: 3 }],
        ['击打计算', '801ex -120', { fps: 120, songId: 801, difficulty: 3 }],
        ['击打计算', 'FIRE BIRD -60 sp', { fps: 60, songName: 'FIRE BIRD', difficulty: 4 }],
    ]) {
        const response = await run(cmd, arg)
        assert.equal(response[1].type, 'img', arg)
        const req = requests.at(-1)
        assert.equal(req.path, '/compute/calcResult/micro')
        assert.equal(req.authorization, 'Bearer test-only')
        assert.deepEqual(req.body, { playerId: 333, mainServer: 3, useEasyBG: true, compress: false, fps: 120, ...expected })
    }
    for (const name of ['组队', '设置偏移', '修改偏移', '删除偏移', '移除偏移', '清空偏移', '撤销偏移', '重做偏移']) {
        assert.equal(app.$commander.resolve(name), undefined)
    }
    assert.doesNotMatch(await run('组队帮助'), /设置偏移|编辑|击打方案|主队|已记录|先发「玩家状态」/)
    const { microHelp } = require('../lib/commands/teamTiming')
    assert.doesNotMatch(microHelp, /主队|已绑定|已记录|玩家状态|玩家 ID|昵称/)
    assert.match(microHelp, /--normal/)
})

const choices = [
    { songId: 801, name: 'Amore', difficulty: 3 },
    { songId: 187, name: 'FIRE BIRD', difficulty: 4, slot: 2 },
]

test('micro mirror options toggle the viewer preference for normal, optimized and shared charts', async t => {
    const { run, requests, state } = await setup(t)
    const mirrored = { ...player, defaultMirrorChart: true }
    state.reply = { status: 'ok', data: { items: picture } }
    for (const flag of ['-m', '--mirror', '镜像', '反转', 'mirror', 'MIRRORED']) {
        await run('微操计算', `650 sp ${flag} -n -60 --text`)
        assert.deepEqual(requests.at(-1).body, {
            mainServer: 3, playerId: 333, useEasyBG: true, compress: false,
            normal: true, songId: 650, difficulty: 4, fps: 60, text: true, mirror: true,
        })
    }
    await run('击打优化', 'FIRE BIRD sp', mirrored)
    assert.equal(requests.at(-1).body.mirror, true)
    assert.equal(requests.at(-1).body.songName, 'FIRE BIRD')
    assert.equal('defaultMirrorChart' in requests.at(-1).body, false)
    const original = await run('击打计算', '-m 650sp', mirrored)
    assert.equal(requests.at(-1).body.mirror, false)
    assert.match(original[0], /非镜像/)
    assert.equal(mirrored.defaultMirrorChart, true)

    state.reply = { status: 'ok', data: { ...runInfo, slot: 2, items: picture } }
    await run('微操详情', `${calculationId} 2 镜像`, { userPlayerList: [] })
    assert.deepEqual(requests.at(-1).body, { calculationId, slot: 2, mirror: true, useEasyBG: true, compress: false })
    await run('击打计算', `反转 ${calculationId} --slot 2`, mirrored)
    assert.equal(requests.at(-1).body.mirror, false)
    await run('击打详情', '--slot 2', mirrored)
    assert.equal(requests.at(-1).body.mirror, true)
})

test('mirror survives song selection, medley slots and public links without duplicate user lookups', async t => {
    const { run, requests, state } = await setup(t, { RemoteDBSwitch: true })
    const qq = qqSession()
    const buttons = () => qq.native.at(-1).keyboard.content.rows.flatMap(r => r.buttons.map(b => b.action.data))
    await run('开始计算', '-m', player, 1, qq)
    assert.ok(buttons().every(cmd => cmd.includes(' -m')))
    await run('开始计算', 'auto --timing -m', player, 1, qq)
    assert.equal('mirror' in requests.at(-1).body, false)
    assert.equal(buttons()[1], `击打详情 ${calculationId} 2 -m`)

    state.remote = { status: 'success', data: { ...player, defaultMirrorChart: true } }
    state.reply = { status: 'ok', data: { eventId: 332, choices } }
    await run('微操计算', '镜像 -n -60 --text', player, 1, qq)
    const select = buttons()[1]
    assert.equal(select, '击打计算 187 sp -e 332 --slot 2 -n -m -60 --text --server cn')
    state.reply = { status: 'ok', data: { items: picture } }
    await run('击打计算', select.slice('击打计算 '.length), player, 1, qq)
    assert.equal(requests.at(-1).body.mirror, false)
    assert.equal(requests.at(-1).body.slot, 2)

    state.reply = { status: 'ok', data: { ...runInfo, choices: [1, 2, 3].map(slot => ({ ...choices[0], slot })) } }
    await run('击打详情', '--text', player, 1, qq)
    const follow = buttons()[2]
    assert.equal(follow, `击打详情 ${calculationId} 3 -m --text`)
    const count = requests.length
    state.reply = { status: 'ok', data: { ...runInfo, slot: 3, items: picture } }
    await run('击打详情', follow.slice('击打详情 '.length), player, 1, qq)
    assert.deepEqual(requests.slice(count).map(r => r.path), ['/calcResult/detail'])
    assert.deepEqual(requests.at(-1).body, { calculationId, slot: 3, text: true, mirror: true, useEasyBG: true, compress: false })
})

test('ordinary results and public detail selectors preserve their mode, including repeated charts', async t => {
    const { run, requests, state } = await setup(t)
    const normal = '本次为正常击打出分，不包含击打优化。'
    for (const songCount of [1, 3]) {
        const qq = qqSession()
        state.reply = { status: 'ok', data: { ...runInfo, songCount, hitTiming: false, items: picture } }
        await run('开始计算', 'auto', player, 1, qq)
        assert.equal(requests.at(-1).body.hitTiming, false)
        const panel = qq.native[0]
        assert.ok(panel.markdown.content.includes(normal))
        assert.doesNotMatch(panel.markdown.content, /微操|偏移|已启用|qqbot-at-user/)
        const buttons = panel.keyboard.content.rows[0].buttons
        assert.equal(buttons.length, songCount)
        assert.ok(buttons.every(b => b.action.permission.type === 2))
        assert.ok(buttons.every(b => b.action.data.startsWith('击打详情 ')))
        if (songCount === 1) assert.equal(buttons[0].render_data.label, '击打详情')
    }
    for (const hitTiming of [false, true, undefined]) {
        const qq = qqSession()
        state.reply = { status: 'ok', data: {
            ...runInfo, hitTiming, choices: [1, 2, 3].map(slot => ({ ...choices[0], slot })),
        } }
        await run('击打详情', calculationId, { userPlayerList: [] }, 1, qq)
        const text = qq.native[0].markdown.content
        assert.equal(text.includes(normal), hitTiming === false)
        assert.equal(text.includes('本次已启用击打优化。'), hitTiming === true)
        assert.doesNotMatch(text, /微操|qqbot-at-user/)
        assert.equal(requests.at(-1).path, '/calcResult/detail')
        assert.deepEqual(requests.at(-1).body, { calculationId, useEasyBG: true, compress: false })
    }
})

test('details pin one run across repeated charts, account selection, text output and the micro command', async t => {
    const { run, requests, state } = await setup(t, { calcBackendUrl: true, teamBuilderToken: 'test-only' })
    const qq = qqSession()
    const sameSong = [3, 1, 2].map(slot => ({ ...choices[0], slot }))
    state.reply = { status: 'ok', data: { ...runInfo, choices: sameSong } }
    await run('击打详情', '--text -i 2 -e 287', player, 1, qq)
    assert.equal(requests[0].path, '/compute/calcResult/detail')
    assert.equal(requests[0].authorization, 'Bearer test-only')
    assert.deepEqual(requests[0].body, { playerId: 222, mainServer: 0, useEasyBG: true, compress: false, eventId: 287, text: true })
    const buttons = qq.native[0].keyboard.content.rows.flatMap(row => row.buttons)
    assert.deepEqual(buttons.map(b => b.render_data.label), ['1. Amore EX', '2. Amore EX', '3. Amore EX'])
    assert.deepEqual(buttons.map(b => b.action.data), [1, 2, 3].map(slot => `击打详情 ${calculationId} ${slot} --text`))
    assert.ok(buttons.every(b => b.action.permission.type === 2))
    assert.doesNotMatch(qq.native[0].markdown.content, /qqbot-at-user/)
    state.reply = { status: 'ok', data: { ...runInfo, slot: 2, items: [{ type: 'string', string: '回放' }] } }
    const [name, ...args] = buttons[1].action.data.split(' ')
    for (const [command, input] of [[name, args.join(' ')], ['击打计算', 't0123456789AB --slot 2 --text -i 2']]) {
        assert.deepEqual(await run(command, input), ['回放'])
        assert.equal(requests.at(-1).path, '/compute/calcResult/detail')
        assert.deepEqual(requests.at(-1).body, {
            useEasyBG: true, compress: false, calculationId, slot: 2, text: true,
        })
    }
    const count = requests.length
    for (const [command, input, expected] of [
        ['击打详情', '801', /计算 ID/],
        ['击打详情', calculationId + ' 0', /曲位/],
        ['击打详情', calculationId + ' 4', /曲位/],
        ['击打详情', calculationId + ' 2 --slot 3', /曲位/],
        ['击打计算', calculationId + ' 2 -d ex', /击打详情/],
        ['微操计算', calculationId + ' --normal', /沿用原计算模式/],
        ['微操计算', '-n ' + calculationId, /沿用原计算模式/],
        ['击打计算', '--normal ' + calculationId + ' 2', /沿用原计算模式/],
        ['开始计算', 'auto -90', /帧率/],
        ['开始计算', 'auto --timing -120 -60', /帧率/],
    ]) assert.match(await run(command, input), expected)
    assert.equal(requests.length, count)
})

test('run links remain usable without keyboards and mismatched, missing or unsafe runs never switch to live calculation', async t => {
    const { run, requests, state } = await setup(t, { qqButtons: 'off' })
    const session = { ...qqSession(), stripped: { prefix: '/' } }
    const summary = await run('开始计算', 'fast -i 2', player, 1, session)
    assert.equal(summary[1].type, 'img')
    assert.match(summary.at(-1), /本次为正常击打出分，不包含击打优化。/)
    assert.match(summary.at(-1), /「\/击打详情 T0123456789ab 2」/)
    state.reply = { status: 'ok', data: { ...runInfo, choices: [1, 2, 3].map(slot => ({ ...choices[0], slot })) } }
    const panel = await run('击打详情', calculationId, player, 1, session)
    assert.match(panel.join(''), /2\. Amore EX「\/击打详情 T0123456789ab 2」/)
    assert.equal(session.native.length, 0)
    state.reply.data.choices[0].slot = 2
    assert.match(await run('击打详情', calculationId), /选曲信息/)
    state.reply = { status: 'ok', data: { ...runInfo, calculationId: 'T0123456789ab -i 1', items: picture } }
    assert.match(await run('开始计算', 'auto'), /记录不完整/)
    state.reply = { status: 'ok', data: { ...runInfo, slot: 1, items: picture } }
    assert.match(await run('击打详情', calculationId + ' 2'), /不一致/)
    assert.match(await run('击打详情', 'T0123456789ac 1'), /不一致/)
    state.status = 404
    state.reply = { status: 'error', message: '计算记录已过期。' }
    const count = requests.length
    assert.match(await run('击打计算', calculationId), /已过期/)
    assert.deepEqual(requests.slice(count).map(r => r.path), ['/calcResult/detail'])
})

test('ranking song confirmation is personal and keeps event, chart, slot, display and account', async t => {
    const { run, requests, state } = await setup(t)
    state.reply = { status: 'ok', data: { eventId: 332, choices } }
    const qq = qqSession()
    await run('击打计算', '-i 2 -60 --text', player, 1, qq)
    assert.equal(requests.length, 1)
    assert.equal(qq.sent.length, 0)
    assert.equal(qq.native.length, 1)
    assert.match(qq.native[0].markdown.content, /击打优化.*332/)
    assert.doesNotMatch(qq.native[0].markdown.content, /222|主队|绑定|玩家|昵称/)
    const buttons = qq.native[0].keyboard.content.rows.flatMap(row => row.buttons)
    assert.deepEqual(buttons.map(b => b.render_data.label), ['1. Amore EX', '2. FIRE BIRD SP'])
    assert.equal(buttons[0].action.data, '击打计算 801 ex -e 332 -60 --text --server jp -i 2')
    assert.equal(buttons[1].action.data, '击打计算 187 sp -e 332 --slot 2 -60 --text --server jp -i 2')
    for (const b of buttons) {
        assert.equal(b.action.enter, false)
        assert.deepEqual(b.action.permission, { type: 0, specify_user_ids: ['user'] })
    }
    state.reply = { status: 'ok', data: { items: [{ type: 'string', string: '谱面摘要' }] } }
    const [name, ...args] = buttons[1].action.data.split(' ')
    assert.deepEqual(await run(name, args.join(' ')), ['谱面摘要'])
    assert.deepEqual(requests.at(-1).body, { playerId: 222, mainServer: 0, eventId: 332, songId: 187, difficulty: 4,
        slot: 2, text: true, fps: 60, useEasyBG: true, compress: false })
})

test('explicit normal hits survive personal song selection and copyable fallback without mentions', async t => {
    const { run, requests, state } = await setup(t, { RemoteDBSwitch: true, teamReplyMode: 'both' })
    state.reply = { status: 'ok', data: { eventId: 332, choices } }
    const qq = qqSession()
    await run('微操计算', '--normal -i 2 --server jp -60 --text', player, 1, qq)
    assert.equal(requests.at(-1).body.normal, true)
    assert.equal(qq.sent.length, 0)
    const panel = qq.native[0]
    assert.match(panel.markdown.content, /正常击打.*332/)
    assert.match(panel.markdown.content, /本次为正常击打出分，不包含击打优化。/)
    assert.doesNotMatch(panel.markdown.content, /qqbot-at-user/)
    assert.equal(panel.message_reference, undefined)
    const buttons = panel.keyboard.content.rows.flatMap(row => row.buttons)
    assert.equal(buttons.length, choices.length)
    assert.ok(buttons.every(b => b.action.data.includes(' -n') && b.action.permission.type === 0))
    const command = buttons[1].action.data
    assert.equal(command, '击打计算 187 sp -e 332 --slot 2 -n -60 --text --server jp -i 2')
    const fallback = (await run('击打计算', '-i 2 --server jp -n -60 --text', player, 1, { stripped: { prefix: '/' } })).join('')
    assert.ok(fallback.includes('「/' + command + '」'))
    assert.match(fallback, /正常击打出分/)
    state.reply = { status: 'ok', data: { items: picture } }
    const [name, ...args] = command.split(' ')
    const reply = await run(name, args.join(' '), player, 1, qq)
    assert.equal(reply[1].type, 'img')
    assert.deepEqual(requests.at(-1).body, {
        binding: { platform: 'qq', userId: 'user' }, playerId: 222, mainServer: 0,
        normal: true, fps: 60, text: true, slot: 2, eventId: 332, songId: 187, difficulty: 4,
        useEasyBG: true, compress: false,
    })
    await run('击打计算', '187 sp', player, 1, qq)
    assert.equal('normal' in requests.at(-1).body, false)
})

test('only account-based requests forward the verified remote binding', async t => {
    const { run, requests, state } = await setup(t, { RemoteDBSwitch: true })
    state.reply = { status: 'ok', data: { items: picture } }
    const session = { platform: 'qq', userId: 'bound-user' }
    const binding = { platform: 'qq', userId: 'bound-user' }
    await run('击打计算', '-i 2 -120', player, 1, session)
    assert.deepEqual(requests.at(-2).body, binding)
    assert.deepEqual(requests.at(-1).body, { binding, playerId: 222, mainServer: 0, fps: 120, useEasyBG: true, compress: false })
    state.reply = picture
    await run('开始计算', '--timing', player, 1, session)
    assert.deepEqual(requests.at(-1).body.binding, binding)
    await run('开始计算', 'auto', player, 1, session)
    assert.deepEqual(requests.at(-1).body.binding, binding)
    await run('开始计算', '', player, 1, session)
    assert.equal(requests.at(-1).path, '/calcResult/context')
    assert.deepEqual(requests.at(-1).body.binding, binding)
    state.reply = { status: 'ok', data: { ...runInfo, slot: 2, items: picture } }
    await run('击打详情', '--slot 2', player, 1, session)
    assert.equal(requests.at(-1).path, '/calcResult/detail')
    assert.deepEqual(requests.at(-1).body.binding, binding)
    const prior = requests.length
    await run('击打详情', calculationId + ' 2', player, 1, session)
    assert.deepEqual(requests.slice(prior).map(r => r.path), ['/calcResult/detail'])
    assert.deepEqual(requests.at(-1).body, { calculationId, slot: 2, useEasyBG: true, compress: false })
    state.reply = { status: 'ok', data: {} }
    await run('开始计算', '-t --text', player, 1, session)
    assert.equal(requests.at(-1).path, '/calcResult/team')
    assert.deepEqual(requests.at(-1).body.binding, binding)
    const count = requests.length
    assert.match(await run('击打计算', '--server jp -i 1', player, 1, session), /序号/)
    state.remote = { status: 'success', data: { mainServer: 3, userPlayerList: [] } }
    assert.match(String(await run('击打优化', '-60', player, 1, session)), /请先绑定玩家/)
    state.remote = { status: 'fail' }
    assert.match(await run('击打计算', '-i 2', player, 1, session), /读取玩家绑定失败/)
    assert.deepEqual(requests.slice(count).map(r => r.path), Array(3).fill('/user/getUserData'))
})

test('shared links require neither a local binding nor a remote lookup, even with legacy flags', async t => {
    for (const remote of [false, true]) {
        const { run, requests, state } = await setup(t, { RemoteDBSwitch: remote, teamBuilderToken: 'test-only' })
        state.remote = { status: 'fail' }
        state.reply = { status: 'ok', data: { ...runInfo, slot: 2, items: picture } }
        const visitor = { mainServer: 3, userPlayerList: [] }
        for (const name of ['击打详情', '击打计算', '打击优化', '微操详情', '微操计算']) {
            const result = await run(name, `${calculationId} 2 --server jp -i 99`, visitor)
            assert.equal(result[1].type, 'img')
        }
        assert.deepEqual(requests.map(r => r.path), Array(5).fill('/calcResult/detail'))
        for (const req of requests) {
            assert.equal(req.authorization, 'Bearer test-only')
            assert.deepEqual(req.body, { calculationId, slot: 2, useEasyBG: true, compress: false })
        }
        await run('击打详情', '', visitor)
        assert.equal(requests.filter(r => r.path === '/calcResult/detail').length, 5)
    }
})

test('all micro commands bypass global and team mentions for text, images and errors', async t => {
    const { run, source, beforeSend, state } = await setup(t, { teamReplyMode: 'both', at: true, reply: true })
    const qq = { ...qqSession(), event: { user: { id: 'mock-user' }, message: { id: 'mock-id' } } }
    for (const [name, args] of [
        ['击打详情', calculationId], ['击打详情', ''], ['击打计算', '325 ex'],
        ['打击优化', calculationId], ['微操方案', '325 ex'], ['微操详情', calculationId], ['微操计算', '325 ex'], ['击打详情', 'invalid'],
    ]) {
        state.reply = { status: 'ok', data: { ...runInfo, songCount: 1, slot: 1, items: picture } }
        const message = await run(name, args, player, 1, qq)
        const outgoing = { elements: h.normalize(message) }
        await beforeSend(outgoing, { session: source() })
        assert.ok(!outgoing.elements.some(el => ['at', 'quote'].includes(el.type)))
    }
    state.reply = picture
    const ordinary = await run('组队计算', '287', player, 1, qq)
    const outgoing = { elements: h.normalize(ordinary) }
    await beforeSend(outgoing, { session: source() })
    assert.equal(outgoing.elements[0].type, 'quote')
    assert.equal(qq.native.length + qq.sent.length, 0)
})

test('detail keyboard rejection delivers copyable commands without a second notification', async t => {
    const { run, source, beforeSend } = await setup(t, { teamReplyMode: 'both' })
    const qq = qqSession()
    const packets = []
    qq.bot.internal.sendMessage = async (_, packet) => {
        packets.push(packet)
        if (packet.keyboard) throw new Error('deny keyboards')
        return { id: 'receipt' }
    }
    const reply = await run('开始计算', 'auto', player, 1, qq)
    assert.match(reply.join(''), /本次为正常击打出分，不包含击打优化。/)
    assert.match(reply.join(''), /击打详情 T0123456789ab 2/)
    assert.doesNotMatch(reply.join(''), /--server|-i /)
    const outgoing = { elements: h.normalize(reply) }
    await beforeSend(outgoing, { session: source() })
    assert.equal(packets.length, 1)
    assert.doesNotMatch(packets[0].markdown.content, /qqbot-at-user/)
    assert.equal(packets[0].message_reference, undefined)
    assert.equal(qq.sent.length, 2)
    assert.ok(!outgoing.elements.some(el => ['at', 'quote'].includes(el.type)))
})

test('large fuzzy matches cap the keyboard and keep song names out of command data', async t => {
    const { run, state } = await setup(t)
    const qq = qqSession()
    state.reply = { status: 'ok', data: { eventId: 332, choices: Array.from({ length: 12 }, (_, i) =>
        ({ songId: i + 1, name: 'Long Title\\n -i 2 --text', difficulty: 3 })) } }
    await run('击打计算', 'Long Title ex', player, 1, qq)
    const { keyboard, markdown } = qq.native[0]
    assert.match(markdown.content, /前 10 首/)
    const buttons = keyboard.content.rows.flatMap(r => r.buttons)
    assert.equal(keyboard.content.rows.length, 5)
    assert.equal(buttons.length, 10)
    assert.equal(buttons[0].action.data, '击打计算 1 ex -e 332 --server cn')
    assert.equal(buttons[9].action.data, '击打计算 10 ex -e 332 --server cn')
})

test('ranking song selection falls back to copyable commands and rejects unsafe response IDs', async t => {
    const { run, requests, state } = await setup(t, { qqButtons: 'off' })
    const qq = qqSession()
    state.reply = { status: 'ok', data: { eventId: 332, choices } }
    const manual = (await run('打击优化', '', player, 1, { ...qq, stripped: { prefix: '/' } })).join('')
    assert.match(manual, /1\. Amore EX「\/击打计算 801 ex -e 332 --server cn」/)
    assert.match(manual, /2\. FIRE BIRD SP「\/击打计算 187 sp -e 332 --slot 2 --server cn」/)
    assert.equal(qq.native.length, 0)
    for (const choice of [{ songId: '1 -e 10' }, { difficulty: 7 }, { slot: 4 }, { name: null }]) {
        state.reply.data.choices = [{ ...choices[0], ...choice }]
        assert.match(await run('击打计算'), /选曲信息不完整/)
    }
    const count = requests.length
    for (const [arg, reason] of [['-d xyz', /难度/], ['--slot 4', /曲位/], ['--fps 90', /帧率/], ['801 qq', /难度/],
        ['--fps 120', /帧率/], ['--fps=60', /帧率/], ['-60 -120', /帧率/], ['-120 801 -60', /帧率/],
        ['-90 Amore', /帧率/], ['--60', /帧率/], ['--playerId 111', /用.*击打计算/]]) {
        assert.match(await run('击打计算', arg), reason)
    }
    assert.equal(requests.length, count)
    state.status = 404
    state.reply = { status: 'error', message: '本服暂无歌榜歌曲。' }
    assert.match(await run('击打计算'), /本服暂无歌榜歌曲/)
})

test('text and temporary-song calculation links to the run without an editing prompt', async t => {
    const { run, requests, state } = await setup(t)
    const ids = [10, 11, 12, 13, 14]
    state.reply = { status: 'ok', data: { calculationId, eventId: 317, songCount: 1, result: {
        eventId: 317, totalScore: 1000, totalStat: 300000, hitTiming: { complete: true },
        items: { band: '1', attribute: 'happy', magazine: 'visual' },
        songs: [{ songId: 684, difficulty: 4, score: 1000, captainCardId: 12, teamCardIds: ids,
            teamOrder: { recommendedTeamCardIds: ids, skillOrderCardIds: ids, maxScorePathCount: 1, totalPathCount: 10 } }],
    } } }
    const output = await run('开始计算', '-t --songs 684sp --text --server jp -i 2')
    assert.match(output, /击打优化/)
    assert.match(output, /技能位 1>2>3>4>5>3/)
    assert.doesNotMatch(output, /击打方案|编辑|保留|主队|绑定|玩家|222/)
    assert.match(output, /计算 ID T0123456789ab .*击打详情 T0123456789ab」/)
    assert.doesNotMatch(output, /--server|-i 2/)
    assert.equal(requests[0].path, '/calcResult/team')
    assert.equal(requests[0].body.text, true)
    assert.equal(requests[0].body.hitTiming, true)
    assert.equal(requests[0].body.playerId, 222)
    assert.deepEqual(requests[0].body.songs, [{ songId: 684, difficulty: 4 }])
    assert.doesNotMatch(output, /正常击打出分|微操/)
    delete state.reply.data.result.hitTiming
    state.reply.data.hitTiming = false
    const ordinary = await run('开始计算', 'auto --text')
    assert.match(ordinary, /本次为正常击打出分，不包含击打优化。/)
    assert.match(ordinary, /击打详情 T0123456789ab」/)
    assert.doesNotMatch(ordinary, /微操|已启用|提前|延后/)
})

test('medley timeouts preserve the best completed teams and distinguish unfinished timing', async t => {
    const { run, state } = await setup(t)
    const songs = [1, 2, 3].map(songId => {
        const ids = Array.from({ length: 5 }, (_, i) => 5 * (songId - 1) + i + 1)
        return { songId, difficulty: 3, score: 1000, captainCardId: ids[2], teamCardIds: ids,
            teamOrder: { recommendedTeamCardIds: ids, skillOrderCardIds: ids, maxScorePathCount: 1, totalPathCount: 10 } }
    })
    const result = {
        eventId: runInfo.eventId, eventType: 'medley', totalScore: 3000, totalStat: 900000, songs,
        items: { band: '1', attribute: 'happy', magazine: 'visual' }, timedOut: true, timeoutStage: 'selection',
    }
    state.reply = { status: 'ok', data: { ...runInfo, hitTiming: false, result } }
    const selected = await run('开始计算', 'full --timing --text')
    assert.match(selected, /组曲计算超时.*最佳队伍/)
    assert.match(selected, /方案总分 3000/)
    assert.match(selected, /正常击打出分/)
    assert.match(selected, /--cards 1,2,3,4,5\|6,7,8,9,10\|11,12,13,14,15/)
    assert.match(selected, /击打详情 T0123456789ab/)
    assert.doesNotMatch(selected, /最高总分|已启用击打优化/)
    assert.equal(selected.match(/未确认全局最优/g)?.length, 1)
    result.metrics = { medley: { solverQuality: 'approximate' } }
    assert.equal((await run('开始计算', 'fast --text')).match(/未确认全局最优/g)?.length, 1)

    delete result.metrics
    result.timeoutStage = 'timing'
    const regular = await run('开始计算', 'auto --timing --text')
    assert.match(regular, /击打优化超时.*正常击打/)
    assert.doesNotMatch(regular, /组曲计算超时|已启用击打优化|未确认全局最优/)
    state.reply = { status: 'ok', data: { ...runInfo, hitTiming: false, items: picture, timedOut: true, timeoutStage: 'selection' } }
    const qq = qqSession()
    await run('开始计算', 'auto --timing', player, 1, qq)
    assert.match(qq.native[0].markdown.content, /组曲计算超时.*正常击打出分/)
    assert.doesNotMatch(qq.native[0].markdown.content, /已启用击打优化/)

    state.status = 504
    state.reply = { status: 'error', message: '组曲计算超时，尚未找到可用队伍。' }
    assert.equal(await run('开始计算', 'auto --text'), state.reply.message)
    state.reply = 'Gateway Timeout'
    assert.match(await run('开始计算', 'full'), /超时.*未收到计算结果/)
})

test('only an invalid or missing team event offers an editable activity ID, including structured errors', async t => {
    const { run, state } = await setup(t)
    const qq = qqSession()
    const invalid = '活动 335 为 mission_live，请选择组曲、对邦或挑战活动'
    for (const message of ['活动不存在', invalid, '配置已更新。未选择活动，请发送 组队计算+活动id',
        '请先发送「组队计算 活动ID」选择活动。', '错误：活动序号335类型为mission_live，请使用 组队计算+活动序号 设置正确的活动']) {
        state.reply = [{ type: 'string', string: message }]
        const count = qq.native.length
        await run('组队计算', '', player, 1, qq)
        assert.equal(qq.native.length, count + 1)
        const card = qq.native.at(-1)
        assert.match(card.markdown.content, /组队计算 332/)
        const [button] = card.keyboard.content.rows[0].buttons
        assert.equal(button.render_data.label, '设置组队计算的活动ID')
        assert.equal(button.action.data, '组队计算 332')
        assert.equal(button.action.enter, false)
    }
    state.reply = [{ type: 'string', string: invalid }, picture[1]]
    const count = qq.native.length
    assert.equal((await run('组队计算', '', player, 1, qq))[1].type, 'img')
    state.reply = [{ type: 'string', string: '当前卡牌过少，无法进行组队' }]
    await run('开始计算', 'auto', player, 1, qq)
    assert.equal(qq.native.length, count)
    state.status = 400
    for (const message of [invalid, '请先指定活动序号。']) {
        state.reply = { status: 'error', message }
        await run('开始计算', '335 -i 2', player, 1, qq)
        const button = qq.native.at(-1).keyboard.content.rows[0].buttons[0]
        assert.equal(button.action.data, '组队计算 332 -i 2')
    }
    state.reply = { message: '活动不存在' }
    qq.isDirect = true
    qq.bot.internal.sendPrivateMessage = qq.bot.internal.sendMessage
    await run('开始计算', 'full --text -i 2', player, 1, qq)
    const edit = qq.native.at(-1).keyboard.content.rows[0].buttons[0]
    assert.equal(edit.action.data, '组队计算 332 -i 2')
    assert.equal(edit.action.enter, false)
    assert.deepEqual(qq.sent, ['开始计算（最大 3 分钟），请稍等。', '开始计算（最大 3 分钟），请稍等。'])
    assert.doesNotMatch(qq.native.at(-1).markdown.content, /qqbot-at-user/)
})

test('QQ composition pagination keeps an omitted event ID separate from its plan number', async t => {
    const { run, requests, state } = await setup(t)
    state.reply = [{ type: 'string', string: '方案（1/3）' }, picture[1]]
    let payload
    const qq = { platform: 'qq', userId: 'user', channelId: 'group', messageId: 'm',
        send: async () => ['image'], bot: { checkPermission: () => false, internal: {sendMessage: async (_, data) => { payload = data }} } }
    await run('查组队', '', {mainServer:0, userPlayerList:[]}, 1, qq)
    const [name, ...args] = payload.keyboard.content.rows[0].buttons[0].action.data.split(' ')
    await run(name, args.join(' '))
    assert.equal(requests.at(-1).body.mainServer, 0)
    assert.equal(requests.at(-1).body.id, 2)
    assert.ok(!('eventId' in requests.at(-1).body))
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
        ['开始计算', '--songs 30x', /临时曲目/], ['开始计算', '--songs 30ex,123ex', /临时选曲/], ['开始计算', '--solver nope', /求解方式/],
    ]) assert.match(await run(name, arg), expected)
    assert.deepEqual(requests, [])
})

test('temporary songs and PT parameters reach JSON routes, including Auto and all four server modes', async t => {
    const { run, state, requests } = await setup(t)
    state.reply = { status: 'ok', data: [] }
    await run('开始计算', '--songs 232ex,86sp,669hd --solver fast')
    assert.equal(requests.at(-1).path, '/calcResult/team')
    assert.equal(requests.at(-1).body.text, true)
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
    for (const content of ['组队计算287','添加卡牌2164','组队PT329','组队控分425','开始计算fast','开始计算full','开始计算auto',
        '微操详情T0123456789ab 2','微操计算801ex','微操计算--normal','击打计算801ex','打击优化801ex','组队配置287','组队选歌801 ex','击打计算Amore ex','击打计算-60','击打计算-120 801ex','击打详情T0123456789ab 2']) {
        for (const fn of middleware) {
            await fn({ content, execute: s => commands.push(s) }, () => {})
            if (commands.length && commands.at(-1).replace(' ', '') === content) break
        }
    }
    assert.deepEqual(commands, ['组队计算 287', '添加卡牌 2164', '组队PT 329', '组队控分 425', '开始计算 fast', '开始计算 full', '开始计算 auto',
        '微操详情 T0123456789ab 2','微操计算 801ex','微操计算 --normal','击打计算 801ex','打击优化 801ex','组队配置 287','组队选歌 801 ex','击打计算 Amore ex','击打计算 -60','击打计算 -120 801ex','击打详情 T0123456789ab 2'])
    state.status = 429
    assert.match(await run('开始计算', 'auto'), /正忙/)
    state.status = 400
    state.reply = { status: 'error', message: '活动缺少支援加成' }
    assert.match(await run('组队PT'), /支援加成/)
    state.status = 200
    assert.match(await run('导入配置'), /图文格式/)
    const disabled = await setup(t, { teamBuilderEnabled: false })
    assert.equal(disabled.app.$commander.resolve('组队计算'), undefined)
    assert.equal(disabled.app.$commander.resolve('击打计算'), undefined)
    assert.equal(disabled.app.$commander.resolve('击打详情'), undefined)
    assert.equal(disabled.app.$commander.resolve('组队'), undefined)
    assert.equal(disabled.app.$commander.resolve('击打方案'), undefined)
    assert.equal(disabled.app.$commander.resolve('设置偏移'), undefined)
    assert.equal(disabled.app.$commander.resolve('自动模式'), undefined)
    assert.ok(disabled.app.$commander.resolve('控分'))
})

test('a real calculation sends progress before HTTP, then a mention, image and ID-specific keyboard in order', async t => {
    const { run, beforeSend, requests, state } = await setup(t, { at: true, reply: true })
    const log = []
    const session = {
        ...qqSession(), userId: 'account', messageId: 'original',
        qq: { d: { group_openid: 'group-id', author: { member_openid: 'sender' } } },
        event: { user: { id: 'account' }, message: { id: 'original' } },
        async send(message) {
            const outgoing = { elements: h.normalize(message) }
            // Cordis can provide another proxy to the same incoming event.
            if (await beforeSend(outgoing, { session: new Proxy(this, {}) })) return []
            this.seq = (this.seq || 0) + 1
            log.push({ seq: this.seq, elements: outgoing.elements, requestCount: requests.length })
            return ['ok']
        },
    }
    session.bot.internal.sendMessage = async (group, data) => {
        assert.equal(group, 'group-id')
        log.push({ seq: data.msg_seq, data, requestCount: requests.length })
        return { id: 'markdown' }
    }
    state.reply = { status: 'ok', data: { ...runInfo, items: picture.slice(1) } }
    await run('开始计算', 'auto 287', player, 1, session)
    assert.deepEqual(log.map(m => m.seq), [1, 2, 3, 4])
    assert.deepEqual(log.map(m => m.requestCount), [0, 1, 1, 1])
    assert.equal(log[0].elements.join(''), '开始计算（最大 3 分钟），请稍等。')
    assert.equal(log[1].data.markdown.content, '<qqbot-at-user id="sender" /> 计算完成。')
    assert.deepEqual(log[2].elements.map(e => e.type), ['img'])
    assert.match(log[3].data.markdown.content, /^\*\*击打详情/)
    assert.ok(log[3].data.keyboard.content.rows[0].buttons.every(b => b.action.data.includes(calculationId)))
    assert.equal(log[3].data.message_reference, undefined)
    assert.deepEqual(log[3].data.keyboard.content.rows[0].buttons[0].action.permission, { type: 2 })
    state.reply.data.timedOut = true
    state.reply.data.timeoutStage = 'selection'
    state.reply.data.hitTiming = false
    await run('开始计算', 'full 287', player, 1, session)
    assert.match(log[5].data.markdown.content, /组曲计算超时.*当前最佳队伍/)
    assert.match(log[7].data.markdown.content, /组曲计算超时.*正常击打出分/)
})

test('team reply preferences cover native keyboards and ordinary Koishi results without global duplicates', async t => {
    for (const [mode, at, quote] of [
        ['at', true, false], ['quote', false, true], ['both', true, true], ['off', false, false], ['global', true, true],
    ]) {
        const { run, beforeSend, state, source } = await setup(t, { teamReplyMode: mode, at: true, reply: true })
        const session = qqSession()
        await run('开始计算', '', player, 1, session)
        const menu = session.native[0]
        assert.equal(menu.markdown.content.includes('<qqbot-at-user id="user" />'), at)
        assert.equal(menu.message_reference?.message_id, quote ? 'msg' : undefined)
        state.reply = picture.slice(1)
        const message = await run('组队计算', '287', player, 1, {
            platform: 'onebot', userId: 'sender', event: { user: { id: 'sender' }, message: { id: 'original' } },
        })
        const outgoing = { elements: h.normalize(message) }
        await beforeSend(outgoing, { session: source() })
        assert.deepEqual(outgoing.elements.filter(e => e.type === 'at').map(e => e.attrs.id), at ? ['sender'] : [])
        assert.deepEqual(outgoing.elements.filter(e => e.type === 'quote').map(e => e.attrs.id), quote ? ['original'] : [])
        assert.equal(outgoing.elements.at(-1).type, 'img')
    }
})

test('live micro options stay personal without mentions and unrelated replies keep global settings', async t => {
    const { run, beforeSend, state } = await setup(t, { reply: true })
    state.reply = { status: 'ok', data: { eventId: 332, choices } }
    const group = { ...qqSession(), qq: { d: { author: { member_openid: 'qq-member' } } } }
    await run('击打计算', '', player, 1, group)
    assert.doesNotMatch(group.native[0].markdown.content, /qqbot-at-user/)
    assert.deepEqual(group.native[0].keyboard.content.rows[0].buttons[0].action.permission, { type: 0, specify_user_ids: ['qq-member'] })
    const direct = { ...qqSession(), isDirect: true }
    direct.bot.internal.sendPrivateMessage = direct.bot.internal.sendMessage
    await run('击打计算', '', player, 1, direct)
    assert.doesNotMatch(direct.native[0].markdown.content, /qqbot-at-user/)
    assert.equal(direct.native[0].message_reference, undefined)
    const nonTeam = { elements: [h.text('普通查询')] }
    await beforeSend(nonTeam, { session: { event: { user: { id: 'a' }, message: { id: 'other' } } } })
    assert.deepEqual(nonTeam.elements.map(e => e.type), ['quote', 'text'])
    assert.equal(nonTeam.elements[0].attrs.id, 'other')
})

test('only validated jobs notify, and an unavailable progress message never cancels the job', async t => {
    const { run, requests, state } = await setup(t)
    const send = t.mock.fn(async () => { throw new Error('cannot send progress') })
    const session = { send }
    await run('开始计算', 'fast full', player, 1, session)
    await run('开始计算', '--solver unknown', player, 1, session)
    await run('开始计算', '--songs 1ex,2ex', player, 1, session)
    await run('开始计算', 'full', { ...player, userPlayerList: [] }, 1, session)
    assert.equal(send.mock.callCount(), 0)
    assert.equal(requests.length, 0)
    const result = await run('开始计算', 'full', player, 1, session)
    assert.equal(send.mock.callCount(), 1)
    assert.equal(requests.length, 1)
    assert.equal(result[1].type, 'img')
    state.status = 429
    assert.match(await run('开始计算', 'fast', player, 1, session), /正忙/)
    assert.equal(send.mock.callCount(), 2)
    assert.equal(requests.length, 2)
})
