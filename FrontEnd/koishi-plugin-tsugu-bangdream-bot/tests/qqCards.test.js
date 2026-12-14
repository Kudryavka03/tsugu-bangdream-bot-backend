const { test } = require('node:test')
const assert = require('node:assert/strict')
const { App } = require('koishi')
const { apply, Config } = require('../lib')
const { replyWithActions } = require('../lib/qqCards')
const backend = require('../lib/api/getReplyFromBackend')

const picture = Buffer.from([0xff, 0xd8, 0xff, 0x01])
const menu = { title: '选择计算模式', description: '请选择模式', rows: [
    ['auto', 'fast', 'full'].map(key => ({ label: key, command: '开始计算 ' + key })),
] }

function session(extra = {}) {
    const sent = [], api = []
    const send = kind => async (target, data) => {
        api.push({ kind, target, data })
        return { id: 'reply' }
    }
    return {
        sent, api,
        platform: 'qq', userId: 'u', channelId: 'group', messageId: 'input',
        qq: { d: { group_openid: 'openid-group', author: { member_openid: 'openid-member' } } },
        bot: { checkPermission: () => false, internal: { sendMessage: send('group'), sendPrivateMessage: send('c2c') } },
        async send(elements) { sent.push(elements); return ['img'] },
        async observeUser() { return { tsugu: { mainServer: 3, displayedServerList: ['3', '0'] } } },
        ...extra,
    }
}

test('QQ group keyboards are text-only, preserve prefixes and do not reuse the media sequence', async () => {
    const s = session({ stripped: { prefix: '/' }, seq: 3 })
    const reply = await replyWithActions(s, {}, [picture], menu)
    assert.deepEqual(reply, [])
    assert.equal(s.sent.length, 1)
    assert.equal(s.sent[0][0].type, 'img')
    assert.equal(s.api.length, 1)
    const { kind, target, data } = s.api[0]
    assert.equal(kind, 'group')
    assert.equal(target, 'openid-group')
    assert.equal(data.msg_id, 'input')
    assert.equal(data.msg_seq, 5)
    assert.deepEqual(Object.keys(data).sort(), ['keyboard', 'markdown', 'msg_id', 'msg_seq', 'msg_type'])
    assert.equal(data.msg_type, 2)
    assert.doesNotMatch(data.markdown.content, /https?:|base64|!\[/)
    const buttons = data.keyboard.content.rows[0].buttons
    assert.equal(new Set(buttons.map(b => b.id)).size, 3)
    assert.deepEqual(buttons.map(b => b.action.data), ['/开始计算 auto', '/开始计算 fast', '/开始计算 full'])
    for (const b of buttons) {
        assert.equal(b.action.type, 2)
        assert.equal(b.action.enter, false)
        assert.equal(b.action.permission.type, 2)
        assert.ok(b.render_data.label && b.render_data.label.length <= 10)
    }
})

test('C2C keyboards auto-enter for the original openid and use the current message ID', async () => {
    const s = session({ isDirect: true, channelId: 'private:friend', messageId: undefined,
        qq: { d: { id: 'qq-source', author: { user_openid: 'qq-friend' } } } })
    await replyWithActions(s, {}, [], menu)
    assert.deepEqual(s.sent, [])
    const { kind, target, data } = s.api[0]
    assert.equal(kind, 'c2c')
    assert.equal(target, 'qq-friend')
    assert.equal(data.msg_id, 'qq-source')
    assert.equal(data.msg_seq, 1)
    assert.ok(data.keyboard.content.rows[0].buttons.every(b => b.action.enter))
})

test('non-QQ, disabled, missing context and plain errors keep their original returns', async () => {
    for (const [extra, config] of [
        [{platform: 'onebot'}, {}], [{platform: 'qqguild'}, {}], [{messageId: undefined}, {}],
        [{bot: {}}, {}], [{}, {qqButtons: 'off'}], [{}, {qqButtons: 'team'}],
    ]) {
        const s = session(extra)
        const out = await replyWithActions(s, config, [picture], menu)
        assert.equal(out[0].type, 'img')
        assert.equal(s.sent.length + s.api.length, 0)
        assert.match((await replyWithActions(s, config, [], menu)).join(''), /开始计算 auto/)
    }
    const s = session()
    assert.deepEqual(await replyWithActions(s, {}, ['没有找到结果'], menu), ['没有找到结果'])
    assert.equal(s.sent.length + s.api.length, 0)
})

test('QQ refusing a keyboard falls back to copyable commands without sending the image twice', async () => {
    const s = session()
    s.bot.internal.sendMessage = async () => { throw new Error('missing keyboard permission') }
    const fallback = await replyWithActions(s, {}, [picture], menu)
    assert.equal(s.sent.length, 1)
    assert.deepEqual(fallback, ['「开始计算 auto」  「开始计算 fast」  「开始计算 full」'])
    assert.doesNotMatch(fallback.join(''), /missing keyboard permission/)
})

test('ordinary lookups return just the result, including event cards, while control score keeps paging', async t => {
    const app = new App()
    t.after(() => app.stop())
    apply(app, Config({ backendUrl: 'http://backend.test', httpKeepWarm: false, plateListenerHost: '127.0.0.1', plateListenerPort: 0 }))
    const request = t.mock.method(backend, 'getReplyFromBackend', async url =>
        url.endsWith('controlScore') ? [picture, '替代加成倍率共 12 种，当前为第 1/2 页。'] : [picture])
    t.mock.method(require('../lib/api/fuzzySearch'), 'serverNameFuzzySearchResult', async () => 0)
    for (const [cmd, input] of [
        ['查曲', '232'], ['查卡', '1399'], ['查角色', '10'], ['查活动', '287'], ['查活动卡牌', '15 -s jp'],
    ]) {
        const s = session()
        const c = app.$commander.resolve(cmd)
        const reply = await c.execute({ ...c.parse(input), session: s })
        assert.equal(reply[0].type, 'img', cmd)
        assert.equal(s.sent.length + s.api.length, 0, cmd)
    }
    const [url, payload] = request.mock.calls.at(-1).arguments
    assert.equal(url, 'http://backend.test/searchCard/event')
    assert.equal(payload.eventId, 15)
    assert.equal(payload.mainServer, 0)
    const s = session()
    const c = app.$commander.resolve('控分')
    await c.execute({ ...c.parse('500 120 287 jp'), session: s })
    assert.equal(s.sent.length, 1)
    assert.equal(s.api[0].data.keyboard.content.rows[0].buttons[0].action.data, '控分 500 加成120 活动287 jp 第2页')
})

function assertBindingRows(keyboard, servers, prefix = '') {
    const names = { cn: '国服', jp: '日服', en: '国际服' }
    const rows = keyboard.content.rows.map(row => row.buttons)
    assert.deepEqual(rows.map(row => row.map(btn => btn.render_data.label)),
        servers.map(row => row.map(id => '绑定' + names[id] + '账号')))
    assert.deepEqual(rows.map(row => row.map(btn => btn.action.data)),
        servers.map(row => row.map(id => prefix + '绑定玩家 ' + id)))
    for (const btn of rows.flat()) {
        assert.deepEqual(btn.action.permission, { type: 0, specify_user_ids: ['openid-member'] })
    }
}

test('bare binding selects the account server before requesting any verification code', async t => {
    const app = new App()
    t.after(() => app.stop())
    apply(app, Config({ httpKeepWarm: false, plateListenerHost: '127.0.0.1', plateListenerPort: 0 }))
    const cmd = app.$commander.resolve('绑定玩家')
    const prompt = t.mock.fn(async () => undefined)
    for (const [mainServer, top, bottom] of [
        [3, ['jp', 'en'], 'cn'], [0, ['cn', 'en'], 'jp'], [1, ['cn', 'jp'], 'en'],
        [2, ['jp', 'en'], 'cn'], [undefined, ['jp', 'en'], 'cn'], ['jp', ['cn', 'en'], 'jp'],
    ]) {
        const s = session({ user: { authority: 1, tsugu: { mainServer, userPlayerList: [{ server: 3, playerId: 22 }] } },
            stripped: { prefix: '/' }, prompt })
        await cmd.execute({ ...cmd.parse(''), session: s })
        assert.equal(s.api.length, 1)
        assert.equal(s.sent.length, 0)
        assertBindingRows(s.api[0].data.keyboard, [top, [bottom]], '/')
        assert.match(s.api[0].data.markdown.content, /无需切换主服务器/)
    }
    assert.equal(prompt.mock.callCount(), 0)
    for (const [server, name] of [['jp', '日服'], ['en', '国际服'], ['cn', '国服']]) {
        const s = session({ user: { authority: 1, tsugu: { mainServer: 3 } }, prompt })
        await cmd.execute({ ...cmd.parse(server), session: s })
        assert.equal(s.api.length, 0)
        assert.equal(s.sent.length, 1)
        assert.ok(s.sent[0].startsWith('正在绑定' + name + '玩家'))
        assert.match(s.sent[0], /验证码[\s\S]*\d{5}[\s\S]*个人签名[\s\S]*玩家 ID/)
        assert.equal(s.user.tsugu.mainServer, 3)
    }
    assert.equal(prompt.mock.callCount(), 3)
})

test('remote binding uses the saved primary server and waits for a specific server before verification', async t => {
    const app = new App()
    t.after(() => app.stop())
    apply(app, Config({ RemoteDBSwitch: true, httpKeepWarm: false, plateListenerHost: '127.0.0.1', plateListenerPort: 0 }))
    const remote = require('../lib/api/remoteDB')
    const profile = { mainServer: 0, userPlayerList: [] }
    const read = t.mock.method(remote, 'getRemoteDBUserData', async () => ({ status: 'success', data: profile }))
    const code = t.mock.method(remote, 'bindPlayerRequest', async () => ({ status: 'success', data: { verifyCode: 12345 } }))
    const verify = t.mock.method(remote, 'bindPlayerVerify', async () => ({ status: 'success' }))
    const lookup = t.mock.method(backend, 'getReplyFromBackend', async () => [picture])
    const cmd = app.$commander.resolve('绑定玩家')
    const s = session({ user: { authority: 1, tsugu: { mainServer: 3 } }, prompt: async () => '54321' })
    const run = (input) => cmd.execute({ ...cmd.parse(input), session: s })
    await run('')
    assertBindingRows(s.api[0].data.keyboard, [['cn', 'en'], ['jp']])
    assert.equal(read.mock.callCount(), 1)
    assert.equal(code.mock.callCount(), 0)
    assert.equal(verify.mock.callCount(), 0)
    const answer = await run('en')
    assert.equal(code.mock.callCount(), 1)
    assert.equal(verify.mock.callCount(), 1)
    assert.deepEqual(verify.mock.calls[0].arguments.slice(-3), [1, 54321, 'bind'])
    assert.equal(profile.mainServer, 0)
    assert.equal(lookup.mock.callCount(), 1)
    assert.equal(answer[0].type, 'img')
})

test('a mismatched code offers only the original user a retry on the selected server', async t => {
    const { commandBindPlayer } = require('../lib/commands/user')
    const remote = require('../lib/api/remoteDB')
    const user = { tsugu: { mainServer: 3, userPlayerList: [] } }
    const message = '错误: \n评论为: "Holiday!!", \n卡组名为: "332", \n都与验证码不匹配'
    t.mock.method(remote, 'getRemoteDBUserData', async () => ({ status: 'success', data: user.tsugu }))
    const code = t.mock.method(remote, 'bindPlayerRequest', async () => ({ status: 'success', data: { verifyCode: 12345 } }))
    const verify = t.mock.method(remote, 'bindPlayerVerify', async () => ({ status: 'fail', data: message }))
    t.mock.method(require('../lib/types/Player').Player.prototype, 'initFull', async function () {
        this.isExist = true
        this.profile = { introduction: 'Holiday!!', mainUserDeck: { deckName: '332' } }
    })
    for (const RemoteDBSwitch of [false, true]) {
        const reply = session({ messageId: 'player-id-message', stripped: { content: '54321' } })
        const start = session({ user, stripped: { prefix: '/' }, prompt: callback => callback(reply) })
        const result = await commandBindPlayer({ RemoteDBSwitch }, start, 0)
        assert.deepEqual(result, [])
        assert.equal(start.api.length, 0)
        assert.equal(reply.api.length, 1)
        const { markdown, keyboard, msg_id } = reply.api[0].data
        assert.equal(msg_id, 'player-id-message')
        assert.match(markdown.content, /日服[\s\S]*Holiday!![\s\S]*332[\s\S]*都与验证码不匹配/)
        const buttons = keyboard.content.rows.flatMap(row => row.buttons)
        assert.equal(buttons.length, 1)
        assert.equal(buttons[0].render_data.label, '重新绑定')
        assert.equal(buttons[0].action.data, '/绑定玩家 jp')
        assert.deepEqual(buttons[0].action.permission, { type: 0, specify_user_ids: ['openid-member'] })
    }
    assert.equal(code.mock.callCount(), 1)
    assert.equal(verify.mock.callCount(), 1)
    assert.deepEqual(user.tsugu.userPlayerList, [])
    const plain = session({ user, prompt: async () => '54321' })
    const text = await commandBindPlayer({ qqButtons: 'off' }, plain, 1)
    assert.match(text, /都与验证码不匹配[\s\S]*绑定玩家 en/)
    assert.equal(plain.api.length, 0)
    verify.mock.mockImplementation(async () => ({ status: 'fail', data: '错误: 玩家不存在' }))
    assert.equal(await commandBindPlayer({ RemoteDBSwitch: true }, plain, 1), '错误: 玩家不存在')
    assert.equal(plain.api.length, 0)
})

test('unbound player status embeds the same personal server choices in a single message', async t => {
    const app = new App()
    t.after(() => app.stop())
    apply(app, Config({ backendUrl: 'http://backend.test', httpKeepWarm: false, plateListenerHost: '127.0.0.1', plateListenerPort: 0 }))
    const lookup = t.mock.method(backend, 'getReplyFromBackend', async () => [picture])
    const user = { authority: 1, tsugu: { mainServer: 3, displayedServerList: [3, 0], userPlayerList: [], userPlayerIndex: 0 } }
    const run = (s, input = '', name = '玩家状态') => {
        const cmd = app.$commander.resolve(name)
        const argv = cmd.parse(input)
        assert.equal(argv.error, '')
        return cmd.execute({ ...argv, session: s })
    }
    for (const [name, input] of [
        ['玩家状态', ''], ['玩家状态', '日服'], ['玩家状态列表', ''], ['玩家默认ID', '1'],
    ]) {
        const s = session({ user })
        await run(s, input, name)
        assert.equal(s.sent.length, 0)
        assert.equal(s.api.length, 1)
        const { markdown, keyboard } = s.api[0].data
        assert.match(markdown.content, /^\*\*请先绑定玩家\*\*\n/)
        for (const term of ['未绑定任何玩家', '验证码', '个人签名', '乐队编队名称', '只发送数字玩家 ID']) {
            assert.ok(markdown.content.includes(term), term)
        }
        assertBindingRows(keyboard, [['jp', 'en'], ['cn']])
    }
    const fallback = await run(session({ user, platform: 'onebot', stripped: { prefix: '/' } }))
    assert.match(fallback, /^请先绑定玩家\n未绑定任何玩家[\s\S]*「\/绑定玩家 jp」[\s\S]*「\/绑定玩家 en」[\s\S]*「\/绑定玩家 cn」[\s\S]*只发送数字玩家 ID/)
    const denied = await run(session({ user, bot: { checkPermission: () => false } }))
    assert.match(denied.join(''), /发送「绑定玩家 jp」/)
    assert.equal(lookup.mock.callCount(), 0)
    user.tsugu.userPlayerList.push({ server: 0, playerId: 12345 })
    const other = session({ user })
    await run(other)
    assert.match(other.api[0].data.markdown.content, /尚未绑定国服玩家/)
    const bound = session({ user })
    assert.equal((await run(bound, '日服'))[0].type, 'img')
    assert.equal((await run(bound, '1'))[0].type, 'img')
    assert.match(await run(bound, '2'), /无效/)
    assert.equal(bound.api.length, 0)
    assert.equal(lookup.mock.callCount(), 2)
})

test('settlement offers a CN binding only when needed and still accepts an explicit player ID', async t => {
    const app = new App()
    t.after(() => app.stop())
    apply(app, Config({ backendUrl: 'http://backend.test', httpKeepWarm: false, plateListenerHost: '127.0.0.1', plateListenerPort: 0 }))
    const lookup = t.mock.method(backend, 'getReplyFromBackend', async () => ['ok'])
    const cmd = app.$commander.resolve('结榜图')
    const run = (s, args = '100 500000') => cmd.execute({ ...cmd.parse(args), session: s })
    const tsugu = { mainServer: 0, displayedServerList: ['0', '3'], userPlayerList: [], userPlayerIndex: 0 }
    const s = session({ observeUser: async () => ({ tsugu }) })
    await run(s)
    const { markdown, keyboard } = s.api[0].data
    assert.match(markdown.content, /^\*\*请先绑定玩家\*\*\n[\s\S]*国服[\s\S]*直接填写/)
    assertBindingRows(keyboard, [['cn']])
    assert.equal(lookup.mock.callCount(), 0)
    await run(s, '12345678 100 500000')
    assert.equal(lookup.mock.calls[0].arguments[1].playerId, '12345678')
    tsugu.userPlayerList.push({ server: 0, playerId: 12 }, { server: 3, playerId: 34 })
    assert.match(await run(s), /切换/)
    tsugu.userPlayerIndex = 1
    await run(s)
    assert.equal(lookup.mock.calls[1].arguments[1].playerId, '34')
    assert.equal(s.api.length, 1)
})

test('player database failures never offer to bind a player', async t => {
    const app = new App()
    t.after(() => app.stop())
    apply(app, Config({ RemoteDBSwitch: true, httpKeepWarm: false, plateListenerHost: '127.0.0.1', plateListenerPort: 0 }))
    t.mock.method(require('../lib/api/remoteDB'), 'getRemoteDBUserData', async () => ({status: 'fail', data: '连接失败'}))
    const s = session()
    const cmd = app.$commander.resolve('玩家状态')
    assert.equal(await cmd.execute({ ...cmd.parse(''), session: s }), '连接失败')
    const settlement = app.$commander.resolve('结榜图')
    assert.match(await settlement.execute({ ...settlement.parse('100 500000'), session: s }), /读取玩家绑定失败/)
    assert.equal(s.api.length, 0)
})
