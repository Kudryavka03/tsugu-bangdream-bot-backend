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

function menuCommand(button) {
    assert.match(button.action.data, / -k [0-9a-f]{16}(?= |$)/)
    return button.action.data.replace(/ -k [0-9a-f]{16}(?= |$)/, '')
}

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
        if (state.context && req.url.endsWith('/calcResult/context')) {
            reply = { status: 'ok', data: state.context }
        } else if (reply === picture && req.url.endsWith('/calcResult/context')) {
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
    assert.ok(!('save' in requests.at(-1).body))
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

test('scope, calcBackendUrl and solver options survive the removal of save', async t => {
    const { run, requests } = await setup(t, { calcBackendUrl: true })
    await run('组队计算', '--server 日服')
    assert.equal(requests.at(-1).body.playerId, 222)
    assert.equal(requests.at(-1).body.mainServer, 0)
    await run('导入配置', '-i 1')
    assert.equal(requests.at(-1).body.playerId, 111)
    await run('组队计算', '', { ...player, userPlayerIndex: 99 })
    assert.equal(requests.at(-1).body.playerId, 111)
    await run('开始计算', '-e 287 --timing --solver exact', player, 5)
    assert.equal(requests.at(-1).path, '/compute/calcResult/team')
    assert.deepEqual(requests.at(-1).body, {
        playerId: 333, mainServer: 3, eventId: 287, useEasyBG: true, compress: false,
        solverPreference: 'strictExact', budgetSeconds: 180, hitTiming: true, text: false,
    })
    await run('开始计算', '-a fast -60 -t -s 1ex,2hd,3sp', player, 5)
    assert.equal(requests.at(-1).body.fps, 60)
    assert.deepEqual(requests.at(-1).body.songs.map(s => s.songId), [1,2,3])
    assert.equal(requests.at(-1).body.solverPreference, 'fastApproximate')
    const count = requests.length
    assert.match(await run('开始计算', 'auto --save 不上传', player, 5), /取消上传/)
    assert.match(await run('开始计算', 'auto -s 备注', player, 5), /临时曲目/)
    assert.equal(requests.length, count)
    assert.ok(requests.every(({ body }) => !('save' in body) && !('description' in body)))
})

test('modes are only available under 开始计算 and never become standalone commands', async t => {
    const { run, requests, app } = await setup(t)
    for (const name of ['自动模式', '快速模式', '完整模式', '自动微操', '快速微操', '完整微操', '组队模式', '计算模式', 'auto', 'fast', 'full']) {
        assert.equal(app.$commander.resolve(name), undefined)
    }
    const menu = (await run('开始计算')).join('')
    for (const key of ['score', 'pt']) assert.ok(menu.includes('开始计算 ' + key))
    assert.doesNotMatch(menu, /自动模式|快速模式|完整模式|--timing/)
    assert.doesNotMatch(menu, /击打详情/)
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context'])
    assert.deepEqual(requests[0].body, { playerId: 333, mainServer: 3 })
    const choices = (await run('开始计算', '分数最大化 287', player, 1, { stripped: { prefix: '/' } })).join('')
    for (const key of ['auto', 'fast', 'full']) assert.ok(choices.includes(`/开始计算 ${key} 287 -f cn`))
    assert.match(choices, /返回上一步「\/开始计算 287 -f cn -k [a-f0-9]{16}」/)
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context', '/calcResult/context'])
    for (const [key, preference] of [['auto', 'auto'], ['fast', 'fastApproximate'], ['full', 'strictExact']]) {
        for (const input of [key + ' 287', '287 ' + key]) {
            await run('开始计算', input)
            const { path, body } = requests.at(-1)
            assert.equal(path, '/calcResult/team')
            assert.equal(body.eventId, 287)
            assert.equal(body.solverPreference, preference)
            assert.ok(!('save' in body))
        }
    }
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

test('only the original sender and binding can use a copied goal or search button in the same conversation', async t => {
    const { run, requests, state } = await setup(t, { teamReplyMode: 'both' })
    const group = (member, channel = 'group') => ({ d: { group_openid: channel, author: { member_openid: member } } })
    const sender = { ...qqSession(), selfId: 'bot', qq: group('owner') }
    const press = (button, actor = sender, account = player) =>
        run('开始计算', button.action.data.slice('开始计算 '.length), account, 1, actor)
    await run('开始计算', '287', player, 1, sender)
    const [score, pt] = sender.native[0].keyboard.content.rows[0].buttons
    await press(score)
    const [methods, back] = sender.native[1].keyboard.content.rows
    for (const button of [score, pt, ...methods.buttons, ...back.buttons]) {
        assert.deepEqual(button.action.permission, { type: 0, specify_user_ids: ['owner'] })
        assert.doesNotMatch(button.action.data, /owner|group|user/)
        for (const other of [{ userId: 'stranger' }, { qq: group('stranger') }, { qq: group('owner', 'other') },
            { selfId: 'another-bot' }, { channelId: 'elsewhere' }]) {
            assert.match(await press(button, { ...sender, ...other }), /不属于你/)
        }
        assert.match(await press(button, sender, { ...player, userPlayerIndex: 0 }), /不属于你/)
    }
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context', '/calcResult/context'])
    assert.equal(sender.sent.length, 0)
    assert.equal(sender.native.length, 2)
    await press(methods.buttons[1])
    assert.equal(requests.at(-1).body.solverPreference, 'fastApproximate')
    assert.equal(requests.at(-1).body.guide, undefined)
    state.context = { eventId: 317, eventType: 'challenge' }
    await run('开始计算', '317', player, 1, sender)
    for (const button of sender.native.at(-1).keyboard.content.rows.flatMap(r => r.buttons)) {
        assert.match(await press(button, { ...sender, qq: group('other') }), /不属于你/)
    }
    assert.equal(requests.length, 4)
})

test('guide text, validation, cancellation and rejected keyboards never ping; completed PT still does', async t => {
    const { run, requests, state, source, beforeSend } = await setup(t, { teamReplyMode: 'global', at: true, reply: true })
    const qq = qqSession()
    qq.bot.internal.sendMessage = async (_, packet) => {
        qq.native.push(packet)
        return packet.keyboard ? { code: 400 } : { id: 'ok' }
    }
    state.context = { eventId: 317, eventType: 'challenge' }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 317, songCount: 1, items: picture.slice(1) } }
    const guide = async (name, args, other = {}) => {
        const result = await run(name, args, player, 1, { ...qq, ...other })
        const outgoing = { elements: h.normalize(result) }
        await beforeSend(outgoing, { session: source() })
        assert.ok(!outgoing.elements.some(e => e.type === 'at'))
        assert.ok(qq.native.every(m => m.keyboard && !m.markdown.content.includes('qqbot-at-user')))
        return Array.isArray(result) ? result.join('') : result
    }
    const menu = await guide('开始计算', '')
    const pt = menu.match(/PT 最大化「开始计算 ([^」]+)」/)[1]
    assert.match(await guide('开始计算', pt, { userId: 'other' }), /不属于你/)
    const token = text => text.match(/PT向导 (\w+) 统一/)[1]
    const first = token(await guide('开始计算', pt))
    assert.match(await guide('PT向导', first + ' 取消', { userId: 'other' }), /不属于你/)
    const retry = token(await guide('PT向导', first + ' 统一 bad'))
    assert.match(await guide('PT向导', retry + ' 取消'), /已取消/)
    assert.match(await guide('PT向导', retry + ' 取消'), /失效/)
    await guide('组队PT', '317')
    const last = token(await guide('开始计算', 'pt 317'))
    assert.ok(requests.every(r => r.path === '/calcResult/context'))
    const result = await run('PT向导', last + ' 统一 300000/130/7', player, 1, qq)
    await beforeSend({ elements: h.normalize(result) }, { session: source() })
    assert.match(qq.native.at(-1).markdown.content, /qqbot-at-user id="user".*计算完成/)
    assert.equal(requests.at(-1).path, '/calcResult/team')
})

test('a command budget survives the menu, account selection, FPS and mirror settings', async t => {
    const { run, requests } = await setup(t, { teamBuilderBudgetSeconds: 75, teamBuilderMaxBudgetSeconds: 120 })
    const qq = qqSession()
    await run('开始计算', '-d 90 --mirror -60 --server jp -i 2', player, 1, qq)
    assert.equal(qq.sent.length, 0)
    assert.match(qq.native[0].markdown.content, /1 分 30 秒/)
    const [score, pt] = qq.native[0].keyboard.content.rows[0].buttons
    assert.equal(menuCommand(score), '开始计算 score 287 -60 -m -d 90 -f jp -i 2')
    assert.equal(menuCommand(pt), '开始计算 pt 287 -d 90 -f jp -i 2')
    await run('开始计算', score.action.data.slice('开始计算 '.length), player, 1, qq)
    const buttons = qq.native[1].keyboard.content.rows[0].buttons
    for (const b of buttons) assert.match(b.action.data, /-60 -m -d 90 -f jp -i 2/)
    const back = qq.native[1].keyboard.content.rows[1].buttons[0]
    await run('开始计算', back.action.data.slice('开始计算 '.length), player, 1, qq)
    assert.deepEqual(qq.native[2].keyboard, qq.native[0].keyboard)
    assert.equal(qq.sent.length, 0)
    assert.ok(requests.every(r => r.path === '/calcResult/context'))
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
    await run('开始计算', 'full --duration=120 -t -m -s 90ex', player, 5)
    assert.equal(requests.at(-1).body.budgetSeconds, 120)
    assert.equal(requests.at(-1).body.songs[0].songId, 90)
    assert.equal(requests.at(-1).body.hitTiming, true)
    assert.equal(requests.at(-1).body.save, undefined)
    await run('开始计算', 'auto -m 287 --duration 60', player, 1)
    assert.equal(requests.at(-1).body.eventId, 287)
    assert.equal(requests.at(-1).body.budgetSeconds, 60)
    assert.match(await run('开始计算', 'fast -d 121'), /20 至 120/)
})

test('explicit score goal preserves validated temporary charts and output options until a solver is chosen', async t => {
    const { run, state, requests } = await setup(t)
    const qq = { ...qqSession(), stripped: { prefix: '/' } }
    await run('开始计算', 'score 287 -s 232ex,86sp,669hd -x -t -60', player, 1, qq)
    const rows = qq.native[0].keyboard.content.rows
    assert.equal(rows.length, 1) // No back command that could run the bare -s shortcut.
    assert.equal(qq.sent.length, 0)
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context'])
    const command = rows[0].buttons[2].action.data
    assert.match(command, /^\/开始计算 full 287 /)
    await run('开始计算', command.slice('/开始计算 '.length), player, 1, qq)
    const { body } = requests.at(-1)
    assert.deepEqual(body.songs.map(s => [s.songId, s.difficulty]), [[232,3], [86,4], [669,2]])
    assert.deepEqual([body.text, body.hitTiming, body.fps, body.solverPreference], [true, true, 60, 'strictExact'])
    assert.match(await run('开始计算', 'score -s 1ex'), /组曲需要三首/)
    assert.match(await run('开始计算', 'score 288'), /活动与所选活动不符/)
    state.context = { eventId: 332, eventType: 'versus' }
    assert.match(await run('开始计算', 'score -s 1ex,2hd,3sp'), /单曲活动/)
    await run('开始计算', '最高分')
    assert.equal(requests.at(-1).body.eventId, 332)
    assert.equal(requests.at(-1).body.solverPreference, 'auto')
    state.context = { eventId: 336, eventType: 'mission_live' }
    const ptOnly = (await run('开始计算', 'score')).join('')
    assert.match(ptOnly, /仅支持 PT 最大化/)
    assert.doesNotMatch(ptOnly, /开始计算 (auto|score)/)
    assert.equal(requests.filter(r => r.path === '/calcResult/team').length, 2)
})

test('medley PT goes directly from the first menu to one PT calculation, including the typed label', async t => {
    const { run, requests, state } = await setup(t)
    const qq = qqSession()
    state.context = { eventId: 287, eventType: 'medley' }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 287, songCount: 3, items: picture } }
    await run('开始计算', '287', player, 1, qq)
    const command = qq.native[0].keyboard.content.rows[0].buttons[1].action.data
    for (const args of [command.slice('开始计算 '.length), 'PT 最大化 287']) {
        const reply = await run('开始计算', args, player, 1, qq)
        assert.equal(reply[1].type, 'img')
        assert.equal(requests.at(-1).body.mode, 'pt-maximize')
        assert.equal(requests.at(-1).body.request.liveVariant, 'medley')
    }
    assert.equal(qq.native.length, 1)
    assert.equal(requests.filter(r => r.path === '/calcResult/team').length, 2)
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
    assert.deepEqual(qq.native[0].keyboard.content.rows[0].buttons.map(menuCommand),
        ['开始计算 score 287 -f cn', '开始计算 pt 287 -f cn'])
    const menu = qq.native[1]
    assert.equal(menu.markdown.content.split('\n').length, 4)
    const goals = menu.keyboard.content.rows[0].buttons
    assert.deepEqual(goals.map(b => b.render_data.label), ['分数最大化', 'PT 最大化'])
    assert.equal(menuCommand(goals[1]), '开始计算 pt 287 -f jp -i 2')
    assert.doesNotMatch(menu.markdown.content, /击打详情|qqbot-at-user/)
    await run('开始计算', goals[0].action.data.slice('开始计算 '.length), player, 1, qq)
    const submenu = qq.native[2]
    assert.match(submenu.markdown.content, /分数最大化 · 选择搜索方式[\s\S]*可能漏掉更高分/)
    assert.doesNotMatch(submenu.markdown.content, /qqbot-at-user/)
    const rows = submenu.keyboard.content.rows.map(row => row.buttons)
    assert.deepEqual(rows.map(row => row.map(b => b.render_data.label)), [['自动模式', '快速模式', '完整模式'], ['返回上一步']])
    assert.equal(requests.at(-1).path, '/calcResult/context')
    assert.equal(qq.sent.length, 0)
    for (const [i, button] of rows[0].entries()) {
        assert.deepEqual(button.action.permission, { type: 0, specify_user_ids: ['user'] })
        const [name, ...args] = button.action.data.split(' ')
        await run(name, args.join(' '), player, 1, qqSession())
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
    assert.equal(qq.native.length, 4)
    const detail = qq.native.at(-1)
    assert.match(detail.markdown.content, /本次已启用击打优化。/)
    assert.match(detail.markdown.content, /分数最大化的基础上微调按键时机/)
    assert.match(detail.markdown.content, /^\*\*击打详情/)
    assert.equal(detail.msg_seq, 3)
    const follow = detail.keyboard.content.rows[0].buttons
    assert.deepEqual(follow.map(b => b.action.data), [1, 2, 3].map(slot => `/击打详情 ${calculationId} ${slot}`))
    assert.ok(follow.every(b => b.action.permission.type === 2))
    assert.doesNotMatch(detail.markdown.content, /222|主队|绑定|玩家|昵称/)
})

test('single-song menus put score and PT first; score starts immediately without a solver menu', async t => {
    const { run, requests, state } = await setup(t)
    for (const eventType of ['versus', 'challenge']) {
        const qq = qqSession()
        state.reply = { status: 'ok', data: { eventId: 332, eventType } }
        await run('开始计算', '332', player, 1, qq)
        const menu = qq.native[0]
        const rows = menu.keyboard.content.rows.map(row => row.buttons)
        assert.equal(menu.markdown.content.split('\n').length, 4)
        assert.doesNotMatch(menu.markdown.content, /自动模式|快速模式|完整模式|击打计算|击打详情/)
        const challenge = eventType === 'challenge'
        assert.deepEqual(rows.map(row => row.map(b => b.render_data.label)), [['分数最大化', 'PT 最大化'],
            ['击打优化', ...(challenge ? ['PT·挑战CP'] : []), 'PT·自由']])
        assert.match(menu.markdown.content, /击打优化在分数最大化的基础上微调按键时机/)
        assert.deepEqual(rows.flat().map(menuCommand), [
            '开始计算 auto 332 -f cn', '开始计算 pt 332 -f cn',
            '开始计算 auto 332 -t -f cn', ...(challenge ? ['开始计算 pt 332 -f cn -v CP'] : []),
            '开始计算 pt 332 -f cn -v 自由',
        ])
        state.reply = { status: 'ok', data: { eventId: 332, songCount: 1, calculationId, items: picture } }
        const before = requests.length
        await run('开始计算', rows[0][0].action.data.slice('开始计算 '.length), player, 1, qq)
        assert.deepEqual(requests.slice(before).map(r => r.path), ['/calcResult/team'])
        assert.equal(requests.at(-1).body.hitTiming, false)
        assert.equal(requests.at(-1).body.solverPreference, 'auto')
        const [follow] = qq.native[1].keyboard.content.rows
        assert.deepEqual(follow.buttons.map(b => b.action.data), [`击打详情 ${calculationId}`])
        assert.deepEqual(follow.buttons[0].action.permission, { type: 2 })
        await run('开始计算', rows[1][0].action.data.slice('开始计算 '.length), player, 1, qq)
        assert.equal(requests.at(-1).body.hitTiming, true)
    }
    state.reply = { status: 'ok', data: { eventId: 332, eventType: 'unknown' } }
    assert.match(await run('开始计算'), /活动类型/)
})

test('PT-only menus preserve the binding, event and budget; PT images have no misleading detail button', async t => {
    const { run, requests, state } = await setup(t, { calcBackendUrl: true, RemoteDBSwitch: true })
    for (const eventType of ['live_try', 'mission_live', 'festival']) {
        const qq = qqSession()
        state.context = { eventId: 335, eventType }
        await run('开始计算', '335 -d 45 -i 2', player, 1, qq)
        const buttons = qq.native[0].keyboard.content.rows.flatMap(row => row.buttons)
        assert.deepEqual(buttons.map(b => b.render_data.label), ['PT 最大化', 'PT·自由'])
        assert.deepEqual(buttons[0].action.permission, { type: 0, specify_user_ids: ['user'] })
        const mission = eventType === 'mission_live'
        if (mission) {
            assert.match(qq.native[0].markdown.content, /任务 LIVE.*支援乐队综合力/)
            assert.ok(buttons.every(b => !b.action.data.includes('300000')))
        } else assert.ok(buttons.every(b => !b.action.data.includes('--support')))
        state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 335, songCount: 1, items: picture } }
        await run('开始计算', buttons[0].action.data.slice('开始计算 '.length), player, 1, qq)
        assert.equal(qq.sent.length, 0)
        const choose = async (label, input) => {
            const button = qq.native.at(-1).keyboard.content.rows.flatMap(r => r.buttons).find(b => b.render_data.label === label)
            assert.ok(button, label)
            const command = button.action.data.split(' ').slice(1)
            if (input) command[command.length - 1] = input
            return run('PT向导', command.join(' '), player, 1, qq)
        }
        if (mission) {
            const card = qq.native.at(-1)
            assert.match(card.markdown.content, /290000 改为.*实际的支援乐队综合力.*没有支援请填 0/)
            assert.doesNotMatch(card.markdown.content, /qqbot-at-user/)
            assert.match(card.keyboard.content.rows[0].buttons[0].action.data, /^PT向导 [a-f0-9]{10} 支援 290000$/)
            await choose('填写支援综合力', '282999')
        }
        const festival = eventType === 'festival'
        if (festival) await choose('队伍未获胜')
        const output = festival ? await choose('第2名') : await choose('四人统一', '310000/140/6.5')
        assert.equal(requests.at(-1).path, '/compute/calcResult/team')
        assert.deepEqual(requests.at(-1).body, {
            playerId: 222, mainServer: 0, binding: { platform: 'qq', userId: 'user' }, eventId: 335,
            mode: 'pt-maximize', request: festival ? { liveVariant: 'festival', festival: { teamRank: 1, won: false } }
                : { liveVariant: 'cooperative', cooperative: { teammates: { expectedStat: 310000, leaderScoreUp: 1.4, leaderSkillDuration: 6.5 } },
                    ...(mission && { missionSupportPtBonus: 94 }) }, ...(mission && { supportBand: 282999 }),
            budgetSeconds: 45, useEasyBG: true, compress: false, text: false,
        })
        assert.equal(output[1].type, 'img')
        assert.deepEqual(qq.sent, ['开始计算（最大 45 秒），请稍等。'])
        assert.equal(qq.native.length, mission || festival ? 3 : 2)
    }
})

test('all temporary chart flags are equivalent, including short PT, gear, profile and detail options', async t => {
    const { run, state, requests, app } = await setup(t)
    state.reply = { status: 'ok', data: [] }
    for (const [name, args] of [['开始计算', 'auto'], ['开始计算', 'pt -v CP'], ['组队PT', '-v CP'],
        ['队伍PT', '-a -c 1,2,3,4,5 -g 1/cool/visual']]) {
        let first
        for (const flag of ['-s', '--song', '--songs']) {
            await run(name, `${args} -e 329 -f jp -i 2 ${flag} 123ex`)
            const { body } = requests.at(-1)
            assert.deepEqual(body.songs, [{ songId: 123, difficulty: 3 }])
            assert.equal(body.mainServer, 0)
            assert.equal(body.playerId, 222)
            assert.deepEqual(body, first ??= body)
            assert.equal(body.save, undefined)
        }
    }
    const before = requests.length
    assert.match(await run('开始计算', 'pt --song 1ex -s 2hd'), /选曲请只填写一次/)
    assert.match(await run('组队PT', '-u 1/2/3 --mates 4/5/6'), /队友参数请只填写一次/)
    assert.match(await run('组队PT', '-b 20000 --support 0'), /支援乐队综合力/)
    assert.equal(requests.length, before)
    const parse = (name, input) => app.$commander.resolve(name).parse(input).options
    assert.deepEqual(parse('添加卡牌', '-s 3 -b 2 -a 1 -t 0 -e 01'),
        { skill_level: 3, break_rank: 2, illust: '1', training: '0', episodes: '01' })
    assert.deepEqual(parse('击打详情', '-k 2 -x -m'), { slot: 2, text: true, mirror: true })
    assert.deepEqual(parse('查组队', '-p 3 -f cn'), { plan: 3, server: 'cn' })
})

test('cooperative wizard collects four people, keeps the chart, guards steps and submits exactly once', async t => {
    const { run, state, requests } = await setup(t)
    const qq = { ...qqSession(), stripped: { prefix: '/' } }
    state.context = { eventId: 329, eventType: 'challenge' }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 329, songCount: 1, items: picture } }
    const buttons = () => qq.native.at(-1).keyboard.content.rows.flatMap(row => row.buttons)
    function entry(label, value) {
        const button = buttons().find(b => b.render_data.label === label)
        assert.ok(button, label)
        assert.equal(button.action.permission.type, 0)
        assert.match(button.action.data, /^\/PT向导 [a-f0-9]{10} /)
        assert.ok(button.action.data.length <= 36)
        let args = button.action.data.slice('/PT向导 '.length)
        if (value != null) args = args.replace(/ [^ ]+$/, ' ' + value)
        return args
    }
    const next = (args, extra) => run('PT向导', args, player, 1, { ...qq, ...extra })
    await run('开始计算', 'pt 329 -d 30 -i 2 -s 1ex', player, 1, qq)
    assert.match(qq.native[0].markdown.content, /队友参数必填/)
    assert.deepEqual(buttons().slice(0, 2).map(b => b.render_data.label), ['四人统一', '分别填写'])
    const first = entry('四人统一', '999999/130/7')
    assert.match(await next(first, { userId: 'another' }), /失效|不属于/)
    assert.match(await next(first, { channelId: 'elsewhere' }), /失效|不属于/)
    await next(entry('改最低综合力', '0'))
    await next(entry('改队长'))
    await next(entry('队友 2'))
    assert.match(await next(first), /失效/)
    await next(entry('分别填写', '280001/125/6.5'))
    await next(entry('填写队友 2', 'bad'))
    assert.match(qq.native.at(-1).markdown.content, /队友 2\/4.*\n队友参数请填/)
    await next(entry('填写队友 2', '280002/130%/7'))
    await next(entry('填写队友 3', '280003/135/7'))
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context'])
    assert.equal(qq.sent.length, 0)
    assert.ok(qq.native.every(m => !m.markdown.content.includes('qqbot-at-user')))
    const last = entry('填写队友 4', '280004/140/7')
    const image = await next(last)
    assert.equal(image[1].type, 'img')
    assert.match(await next(last), /失效/)
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context', '/calcResult/team'])
    const { request, budgetSeconds, songs, playerId, mainServer } = requests[1].body
    assert.deepEqual([budgetSeconds, playerId, mainServer], [30, 222, 0])
    assert.deepEqual(songs, [{ songId: 1, difficulty: 3 }])
    assert.equal(request.minimumPersonalStat, 0)
    assert.deepEqual(request.cooperative.leaderSelection, { mode: 'specified', playerIndex: 2 })
    assert.deepEqual(request.cooperative.teammates.map(m => [m.expectedStat, m.leaderScoreUp, m.leaderSkillDuration]),
        [[280001, 1.25, 6.5], [280002, 1.3, 7], [280003, 1.35, 7], [280004, 1.4, 7]])
    assert.equal(qq.sent.length, 1)
})

test('PT guide has a text fallback, cancellation, expiry and final account check; non-coop modes skip teammates', async t => {
    const { run, state, requests } = await setup(t, { qqButtons: 'off' })
    const session = { ...qqSession(), stripped: { prefix: '!' } }
    state.context = { eventId: 335, eventType: 'live_try' }
    state.reply = { status: 'ok', data: { items: picture } }
    const guide = async () => (await run('组队PT', '-s 2hd', player, 1, session)).join('')
    const token = text => text.match(/!PT向导 (\w+) 统一/)[1]
    const first = token(await guide())
    assert.match(await run('PT向导', first + ' 取消', player, 1, session), /已取消/)
    assert.match(await run('PT向导', first + ' 统一 1/2/3', player, 1, session), /失效/)
    const second = token(await guide())
    assert.match(await run('PT向导', second + ' 统一 1/2/3', { ...player, userPlayerIndex: 0 }, 1, session), /绑定账号已变更/)
    const third = token(await guide())
    const now = Date.now()
    const clock = t.mock.method(Date, 'now', () => now + 600001)
    assert.match(await run('PT向导', third + ' 统一 1/2/3', player, 1, session), /失效/)
    clock.mock.restore()
    assert.ok(requests.every(r => r.path.endsWith('/context')))
    const final = token(await guide())
    await run('PT向导', final + ' 统一 300000/130/7', player, 1, session)
    assert.equal(requests.at(-1).path, '/calcResult/pt-maximize')
    assert.equal(requests.at(-1).body.request.cooperative.teammates.expectedStat, 300000)
    assert.equal((await run('组队PT', '-v 自由', player, 1, session))[1].type, 'img')
    assert.equal(requests.at(-1).body.request.cooperative, undefined)
    state.context = { eventId: 332, eventType: 'versus' }
    const rank = await guide()
    assert.match(rank, /对邦.*名次/)
    assert.doesNotMatch(rank, /队友|胜负/)
    await run('PT向导', rank.match(/!PT向导 (\w+ 名次 5)/)[1], player, 1, session)
    assert.equal(requests.at(-1).body.request.versus.teamRank, 4)
    assert.equal(session.native.length, 0)
})

test('mission support text fallback keeps the prefill editable and only submits the confirmed power', async t => {
    const { run, requests, state, beforeSend, source } = await setup(t, { qqButtons: 'off', teamReplyMode: 'both' })
    const qq = { ...qqSession(), stripped: { prefix: '/' } }
    state.context = { eventId: 336, eventType: 'mission_live' }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 336, songCount: 1, items: picture } }
    const guide = await run('开始计算', 'pt 336 -v 自由', player, 1, qq)
    const text = guide.join('')
    assert.match(text, /290000 改为.*实际的支援乐队综合力/)
    const token = text.match(/\/PT向导 ([a-f0-9]{10}) 支援 290000」/)[1]
    const outgoing = { elements: h.normalize(guide) }
    await beforeSend(outgoing, { session: source() })
    assert.ok(!outgoing.elements.some(e => e.type === 'at'))
    assert.equal(qq.native.length, 0)
    assert.match(await run('PT向导', token + ' 支援 290000', player, 1, { ...qq, userId: 'stranger' }), /不属于你/)
    assert.deepEqual(requests.map(r => r.path), ['/calcResult/context'])
    assert.equal(qq.sent.length, 0)
    await run('PT向导', token + ' 支援 0', player, 1, qq)
    assert.equal(requests.at(-1).body.supportBand, 0)
    assert.equal(requests.at(-1).body.request.missionSupportPtBonus, 0)
})

test('direct PT and partial guides only ask for missing data, with no example teammates submitted', async t => {
    const { run, requests, state } = await setup(t)
    const qq = { ...qqSession(), isDirect: true }
    qq.bot.internal.sendPrivateMessage = qq.bot.internal.sendMessage
    state.reply = { status: 'ok', data: { items: picture } }
    state.context = { eventId: 336, eventType: 'mission_live' }
    const buttons = () => qq.native.at(-1).keyboard.content.rows.flatMap(row => row.buttons)
    await run('组队PT', '336 -b 0 -l 随机', player, 1, qq)
    assert.ok(buttons().slice(0, 2).every(b => !b.action.enter && b.action.data.endsWith('综合力/加分/秒数')))
    assert.equal(requests.at(-1).path, '/calcResult/context')
    await run('组队PT', '336 -u 1/2/3|4/5/6|7/8/9|10/11/12', player, 1, qq)
    assert.equal(buttons()[0].render_data.label, '填写支援综合力')
    assert.match(buttons()[0].action.data, / 支援 290000$/)
    assert.equal(buttons()[0].action.enter, false)
    const reply = await run('PT向导', buttons()[0].action.data.split(' ').slice(1, -1).join(' ') + ' 282999', player, 1, qq)
    assert.equal(reply[1].type, 'img')
    assert.equal(requests.at(-1).body.supportBand, 282999)
    assert.equal(requests.at(-1).body.request.cooperative.teammates.length, 4)
    const count = requests.length
    await run('组队PT', '-b 0 --mate 280000/120/5 -n 0 -l 3', player, 1, qq)
    assert.equal(requests.length, count + 1)
    assert.equal(requests.at(-1).body.request.cooperative.leaderSelection.playerIndex, 3)
    state.context = { eventId: 324, eventType: 'festival' }
    await run('组队PT', '324 -r 2', player, 1, qq)
    assert.equal(buttons()[0].render_data.label, '队伍获胜')
    await run('PT向导', buttons()[0].action.data.split(' ').slice(1).join(' '), player, 1, qq)
    assert.deepEqual(requests.at(-1).body.request.festival, { teamRank: 1, won: true })
    assert.throws(() => ptRequest({ mode: '协力' }, 3, false, true), /必须填写队友参数/)
    assert.throws(() => ptRequest({ mates: '1/2/3|4/5/6' }, 3, false), /四组/)
})

test('mission support accepts raw power in both PT commands and catches errors before submission', async t => {
    const { run, requests, state } = await setup(t)
    state.context = { eventId: 336, eventType: 'mission_live' }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 336, songCount: 1, items: picture } }
    for (const [name, prefix] of [['开始计算', 'pt -v 自由 '], ['组队PT', '-v 自由 ']]) {
        for (const input of ['--support 282999', '支援282999', '支援乐队综合力 282999', '支援：282999']) {
            const reply = await run(name, `${prefix}336 ${input}`)
            assert.equal(reply[1].type, 'img')
            assert.equal(requests.at(-1).body.supportBand, 282999)
            assert.equal(requests.at(-1).body.request.missionSupportPtBonus, 94)
        }
        await run(name, prefix + '336 支援0')
        assert.equal(requests.at(-1).body.request.missionSupportPtBonus, 0)
        const count = requests.length
        for (const invalid of ['支援', '支援-1', '支援1.5', '支援10000001', '支援0 --support 1', '支援1 支援2', '--support 1 --support 2']) {
            assert.match(await run(name, prefix + '336 ' + invalid), /支援乐队综合力/)
        }
        assert.equal(requests.length, count)
    }
    assert.match(await run('开始计算', 'auto -s 支援282999', player, 5), /临时曲目/)
})

test('PT mode sends scenario options, shows the distribution and never accepts score runs as PT', async t => {
    const { run, requests, state } = await setup(t)
    for (const input of ['pt full', 'pt --timing', 'pt -s 保存', 'auto --mode 自由', 'pt --mode CP --min-stat 1',
        'pt --mode 协力 --leader 5', 'pt --mode 5v5 --rank 0', 'pt --mode 5v5 --outcome 平']) {
        assert.match(await run('开始计算', input), /模式|不支持|仅适用|队长|名次|胜负|临时曲目/)
    }
    assert.deepEqual(requests, [])
    assert.match(await run('开始计算', 'pt'), /PT 最大化结果不完整/)
    const team = { teamCardIds: [1, 2, 3, 4, 5], captainCardId: 1, totalStat: 255000,
        items: { band: '1', attribute: 'happy', magazine: 'technique' }, evaluation: {
            averagePt: { ptSum: 505, sampleCount: 2 }, minPt: 252, maxPt: 253,
            scoreDistribution: { minScore: 1000, maxScore: 1100, scoreSum: 2100, sampleCount: 2 },
            recommendedTeamCardIds: [4, 3, 1, 2, 5],
        } }
    const songs = [{ songId: 1, difficulty: 3 }]
    const request = { liveVariant: 'cooperative', minimumPersonalStat: 0, missionSupportPtBonus: 94,
        cooperative: { teammates: { expectedStat: 300000, leaderScoreUp: 1.3, leaderSkillDuration: 7 },
            leaderSelection: { mode: 'specified', playerIndex: 2 } } }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 335, songCount: 1,
        result: { eventId: 335, liveVariant: 'cooperative', scenario: request, songs, team, rewards: [{ label: '3 火', pt: 3788 }] } } }
    const text = await run('开始计算', '335 PT最大化 --text --songs 1ex --mode 协力 --min-stat 0 --support 282000 --mates 300000/130/7 --leader 2')
    assert.deepEqual(requests.at(-1).body.request, request)
    assert.deepEqual(requests.at(-1).body.songs, songs)
    assert.equal(requests.at(-1).body.text, true)
    assert.match(text, /基础 PT 期望 252\.5（252–253）/)
    assert.match(text, /3 火 3788 PT/)
    assert.match(text, /协力队长：队友 2/)
    assert.match(text, /支援乐队综合力 282000（\+94 PT）/)
    assert.match(text, /平均分 1050/)
    assert.match(text, /--cards 4,3,1,2,5/)
    assert.doesNotMatch(text, /击打详情|计算 ID/)
    await run('开始计算', 'PT --mode 5v5 --rank 3 --outcome 负 --text')
    assert.deepEqual(requests.at(-1).body.request, { liveVariant: 'festival', festival: { teamRank: 2, won: false } })
    state.context = { eventId: 335, eventType: 'challenge' }
    await run('开始计算', 'pt --mode 协力 --leader 随机 -u 300000/130/7 --text')
    assert.deepEqual(requests.at(-1).body.request.cooperative, { teammates: request.cooperative.teammates, leaderSelection: { mode: 'random' } })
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
    assert.ok(buttons().every(cmd => cmd.includes(' -m') === !cmd.startsWith('开始计算 pt ')))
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
    assert.match(qq.native[0].markdown.content, /固定当前阵容.*分数最大化的基础上微调按键时机/)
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

test('the hidden live player override uses the specified profile without a player binding', async t => {
    const { run, requests, state, app } = await setup(t, { RemoteDBSwitch: true })
    const unbound = { mainServer: 3, defaultMirrorChart: true, userPlayerList: [] }
    state.remote.data = unbound
    state.reply = { status: 'ok', data: { items: picture } }
    const command = app.$commander.resolve('微操计算')
    assert.doesNotMatch([command.declaration, command._usage, ...command._examples,
        ...Object.values(command._options).map(option => option.syntax)].join('\n'), /-pid/)

    await run('微操计算', '-pid 3000000000 801 ex -n -60', unbound)
    assert.equal(requests.at(-1).path, '/calcResult/micro')
    assert.deepEqual(requests.at(-1).body, { playerId: 3000000000, mainServer: 3, songId: 801,
        difficulty: 3, normal: true, fps: 60, mirror: true, useEasyBG: true, compress: false })

    state.remote = { status: 'fail' }
    state.reply = { status: 'ok', data: { eventId: 332, choices: [{ songId: 187, name: 'FIRE BIRD', difficulty: 4, slot: 2 }] } }
    const choice = await run('微操计算', '--server jp -pid 4242424242 -n', unbound)
    assert.equal(requests.at(-1).body.mainServer, 0)
    assert.equal(requests.at(-1).body.playerId, 4242424242)
    assert.match(choice, /FIRE BIRD SP（歌曲 ID 187，--slot 2）/)
    assert.doesNotMatch(choice, /-pid|4242424242/)

    state.reply = { status: 'ok', data: { items: picture } }
    await run('微操计算', '187 sp -e 332 --slot 2 --server jp -pid 4242424242 -n', unbound)
    assert.deepEqual(requests.at(-1).body, { playerId: 4242424242, mainServer: 0, songId: 187, eventId: 332,
        slot: 2, difficulty: 4, normal: true, fps: 120, mirror: true, useEasyBG: true, compress: false })

    const count = requests.length
    for (const input of ['-pid', '-pid 0', '-pid -n 801 ex', '-pid 9007199254740992',
        '-pid 45678 -pid 4242424242', '-pid 4242424242 -i 1', `-pid 4242424242 ${calculationId}`]) {
        assert.match(await run('微操计算', input, unbound), /玩家 ID/)
    }
    assert.equal(requests.length, count)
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
    assert.match(output, /分数最大化的基础上微调按键时机/)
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
        ['组队控分', '100 99', /高于/], ['组队控分', '100 500 --songs 20ex', /无需也不能指定曲目/],
        ['组队控分', '100 500 -a 0.6', /0\.5 或 0\.75/], ['组队控分', '100 500 -a 0.5 倍率0.75', /只填写一次/],
        ['组队PT', '--mode 对邦 -r 6', /名次/],
        ['队伍PT', '--cards 1,2,3,4,1 --items 1/pure/visual', /重复/],
        ['开始计算', '--songs 30x', /临时曲目/], ['开始计算', '--songs 30ex,123ex', /临时选曲/], ['开始计算', '--solver nope', /求解方式/],
    ]) assert.match(await run(name, arg), expected)
    assert.deepEqual(requests, [])
})

test('temporary songs and PT parameters reach JSON routes, including Auto and all four server modes', async t => {
    const { run, state, requests } = await setup(t)
    state.context = { eventId: 329, eventType: 'challenge' }
    const score = await run('开始计算', '--songs 232ex,86sp,669hd --solver fast')
    assert.ok(score.some(item => item.type === 'img'))
    assert.equal(requests.at(-1).path, '/calcResult/team')
    assert.equal(requests.at(-1).body.text, false)
    assert.equal(requests.at(-1).body.solverPreference, 'fastApproximate')
    assert.deepEqual(requests.at(-1).body.songs.map(x => x.difficulty), [3, 4, 2])
    state.reply = { status: 'ok', data: [] }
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
    assert.match(await run('组队控分', '1164427 1165000'), /没有可用/)
    assert.equal(requests.at(-1).path, '/calcResult/score-range')
    assert.equal(requests.at(-1).body.eventId, undefined)
    assert.equal(requests.at(-1).body.songs, undefined)
    assert.deepEqual(requests.at(-1).body.request, { currentPt: 1164427, targetTotalPt: 1165000, maxResults: 3 })
    assert.match(await run('组队控分', '99575 100000 -e 329 -a 0.75 --support 282000'), /没有可用/)
    assert.equal(requests.at(-1).body.eventId, 329)
    assert.equal(requests.at(-1).body.songs, undefined)
    assert.deepEqual(requests.at(-1).body.request, { currentPt: 99575, targetTotalPt: 100000, autoBaseMultiplier: 0.75, maxResults: 3, missionSupportPtBonus: 94 })
    assert.match(await run('组队控分', '425 活动329 倍率0.5 支援282000'), /没有可用/)
    assert.equal(requests.at(-1).body.eventId, 329)
    assert.deepEqual(requests.at(-1).body.request, { currentPt: 0, targetTotalPt: 425, autoBaseMultiplier: 0.5, maxResults: 3, missionSupportPtBonus: 94 })
    assert.match(await run('组队控分', '425 x0.75 -x'), /当前活动和卡池没有可用/)
    assert.equal(requests.at(-1).body.request.autoBaseMultiplier, 0.75)
    assert.deepEqual(ptRequest({ mode: '5v5', rank: 1, outcome: '负' }, 3, false).festival, { teamRank: 0, won: false })
    assert.equal(ptRequest({ mode: '对邦', rank: 5 }, 3, false).versus.teamRank, 4)
    assert.equal(ptRequest({ mode: 'CP' }, 3, false).liveVariant, 'challenge_cp')
    assert.equal(songMask('123'), 7)
    assert.equal(temporarySongs('1:0,2nm')[0].difficulty, 0)
})

test('fixed PT evaluations and Auto plans use images by default and still accept text or legacy responses', async t => {
    const { run, requests, state } = await setup(t)
    const team = { teamCardIds: [1, 2, 3, 4, 5], totalStat: 252000, items: { band: '1', attribute: 'cool', magazine: 'visual' } }
    const song = { songId: 684, difficulty: 4 }
    const evaluation = { eventId: 317, liveVariant: 'solo', songs: [song], scoreMode: { mode: 'auto' },
        team: { ...team, captainCardId: 3, evaluation: { averagePt: { ptSum: 100, sampleCount: 1 }, minPt: 100, maxPt: 100,
            scoreDistribution: { minScore: 400, maxScore: 400 } } } }
    const plans = [{ ...team, targetDeltaPt: 425, playCount: 1, totalFireCost: 1,
        plays: [{ ...song, fireMultiplier: 5, pt: 425, count: 1 }] }]
    for (const [name, args, path, raw, pattern] of [
        ['队伍PT', '-a -c 1,2,3,4,5 -g 1/cool/visual', 'pt-evaluate', evaluation, /指定队伍 · Auto/],
        ['组队控分', '99575 100000', 'score-range', plans, /每局 1 火、425 PT/],
    ]) {
        state.reply = { status: 'ok', data: { items: picture } }
        assert.equal((await run(name, args))[1].type, 'img')
        const image = requests.at(-1)
        assert.equal(image.path, `/calcResult/${path}`)
        assert.equal(image.body.image, true)
        assert.equal(image.body.useEasyBG, true)
        assert.equal(image.body.compress, false)
        state.reply = { status: 'ok', data: raw }
        const fallback = await run(name, args)
        assert.match(fallback, pattern)
        for (const flag of ['-x', '--text']) {
            assert.equal(await run(name, `${args} ${flag}`), fallback)
            assert.equal(requests.at(-1).body.image, undefined)
        }
    }
    assert.equal(requests.length, 8)
})

test('组队PT and its aliases request a result image even for temporary songs, with opt-in text and old-server fallback', async t => {
    const { run, requests, state } = await setup(t)
    state.context = { eventId: 329, eventType: 'challenge' }
    state.reply = { status: 'ok', data: { items: picture } }
    for (const name of ['组队pt', 'PT组队']) {
        const image = await run(name, '329 --songs 1ex --mode CP')
        assert.equal(image[1].type, 'img')
        assert.equal(requests.at(-1).path, '/calcResult/pt-maximize')
        assert.deepEqual(requests.at(-1).body, { mainServer: 3, playerId: 333, eventId: 329, image: true,
            useEasyBG: true, compress: false, songs: [{ songId: 1, difficulty: 3 }], request: { liveVariant: 'challenge_cp' } })
    }
    state.reply = { status: 'ok', data: { mode: 'pt-maximize', eventId: 329, songCount: 1, items: picture } }
    assert.equal((await run('开始计算', 'pt 329 --songs 1ex --mode CP'))[1].type, 'img')
    assert.equal(requests.at(-1).body.text, false)
    state.reply = { status: 'ok', data: { eventId: 329, liveVariant: 'solo', songs: [{ songId: 1, difficulty: 3 }],
        team: { teamCardIds: [1, 2, 3, 4, 5], captainCardId: 3, totalStat: 295000,
            items: { band: '1', attribute: 'cool', magazine: 'visual' }, evaluation: {
                averagePt: { ptSum: 100, sampleCount: 1 }, minPt: 100, maxPt: 100,
                scoreDistribution: { minScore: 400, maxScore: 400 },
            } } } }
    const text = await run('组队PT', '329 -v 自由 --text')
    assert.match(text, /--cards 1,2,3,4,5 --items 1\/cool\/visual/)
    assert.equal(requests.at(-1).body.image, undefined)
    assert.equal(await run('组队PT', '329 -v 自由'), text)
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
        assert.doesNotMatch(menu.markdown.content, /qqbot-at-user/)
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
