const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')
const { performance } = require('node:perf_hooks')
const test = require('node:test')
const axios = require('axios')
const { App } = require('koishi')
const { roomNumber } = require('../lib/commands/roomNumber')
const { registerPlateListener } = require('../lib/plateListener')
const rooms = require('../lib/types/Room')

const finalReminder = '本次推送为最后一次车牌推送。如需继续，请发送「继续监听」，或重新设置监听规则。'

async function setupListener(t, platform = 'onebot', beforeSend, stationDeduplication) {
  const app = new App()
  const rows = []
  const messages = []
  const notifiedChannels = []
  const privateRecipients = []
  const session = { platform, channelId: 'group', guildId: 'group', userId: 'user', selfId: 'bot' }
  const findRows = (query) => rows.filter((row) => Object.entries(query).every(([key, value]) => {
    if (Array.isArray(value?.$in)) return value.$in.includes(row[key])
    if (value?.$ne !== undefined) return row[key] !== value.$ne
    if (value?.$gt !== undefined) return row[key] > value.$gt
    return row[key] === value
  }))
  const createServer = http.createServer
  let server
  let handleMessage
  let nextRuleId = 0
  t.mock.method(http, 'createServer', (...args) => {
    server = createServer(...args)
    return server
  })

  const { receivePlate, watchUpload } = registerPlateListener({
    model: { extend() {} },
    command: app.command.bind(app),
    middleware(handle) { handleMessage = handle },
    database: {
      async get(_table, query) { return findRows(query) },
      async create(_table, rule) { rows.push({ ...rule, id: ++nextRuleId }) },
      async set(_table, query, updates) {
        const matches = findRows(query)
        for (const row of matches) Object.assign(row, updates)
        return { matched: matches.length }
      },
      async remove(_table, query) {
        const matches = findRows(query)
        for (const row of matches) rows.splice(rows.indexOf(row), 1)
        return { removed: matches.length }
      },
    },
    bots: [{
      platform: session.platform,
      selfId: session.selfId,
      internal: {
        async sendMessage(channelId, { markdown }) {
          await beforeSend?.()
          notifiedChannels.push(channelId)
          messages.push(markdown.content)
        },
        async sendPrivateMessage(userId, data) {
          await beforeSend?.(userId)
          privateRecipients.push([userId, data.msg_type])
          messages.push(data.content)
        },
      },
      async sendMessage(channelId, content) {
        await beforeSend?.(channelId)
        notifiedChannels.push(channelId)
        messages.push(Array.isArray(content) ? content.join('') : content)
      },
      async sendPrivateMessage(userId, content) {
        await beforeSend?.(userId)
        privateRecipients.push([userId, 'direct'])
        messages.push(content)
      },
    }],
    on(_event, dispose) { t.after(dispose) },
  }, { plateListenerHost: '127.0.0.1', plateListenerPort: 0, plateListenerPath: '/plate' }, {}, stationDeduplication)
  await once(server, 'listening')

  return {
    rows,
    messages,
    notifiedChannels,
    privateRecipients,
    receivePlate,
    watchUpload,
    run(name, args = '', overrides = {}) {
      const command = app.$commander.get(name)
      return command.execute({ ...command.parse(args), session: { ...session, ...overrides } })
    },
    receive(content, overrides = {}) {
      return handleMessage({ ...session, content, ...overrides }, () => 'next')
    },
    async submit(description, payload = {}) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/plate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ number: 411392, description, ...payload }),
      })
      assert.equal(response.status, 200)
      return (await response.json()).matchedRules
    },
  }
}

test('an immediate WebSocket echo confirms the upload even when listener deduplication skips the reminder', async (t) => {
  const listener = await setupListener(t, 'onebot', undefined, { numberSeconds: 60, descriptionSeconds: 60 })
  await listener.run('监听车牌', '猪车')
  const payload = { number: '041392', description: '猪车 q3', source: 'bandoristation' }
  await listener.receivePlate(payload)
  assert.equal(listener.messages.length, 1)

  const storeRoom = t.mock.method(rooms, 'submitRoomNumber', async () => {})
  const station = {
    sendRoom(number, description) {
      assert.equal(number, payload.number)
      assert.equal(description, payload.description)
      void listener.receivePlate(payload)
      return true
    },
  }
  const session = { content: `${payload.number} ${payload.description}`, username: 'user' }
  const user = { shareRoomNumber: true, platform: 'onebot', userId: 'user', userPlayerList: [] }
  const upload = roomNumber({}, session, user, payload.number, listener.watchUpload, station)
  assert.equal(await upload, '车牌已上传')
  assert.equal(await roomNumber({}, session, { ...user, userId: 'other' }, payload.number, listener.watchUpload, station), '请稍后再上传')
  assert.equal(storeRoom.mock.callCount(), 1)
  assert.equal(storeRoom.mock.calls[0].arguments[0].number, payload.number)
  assert.equal(storeRoom.mock.calls[0].arguments[2], false)
  assert.equal(listener.messages.length, 1)
})

test('SQLite upgrade defaults existing rules to group delivery and retains friend routing after restart', async (t) => {
  const { Database } = require('koishi')
  const { SQLiteDriver } = require('@minatojs/driver-sqlite')
  const { mkdtemp, rm } = require('node:fs/promises')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'tsugu-plate-'))
  const table = 'plate_listener_rule'
  const session = { platform: 'onebot', selfId: 'bot', userId: 'alice', channelId: 'group', guildId: 'group' }
  const now = Date.now()
  const messages = []
  let db
  const open = async () => {
    await db?.stopAll()
    db = new Database()
    db.ctx.baseDir = dir
    await db.connect(SQLiteDriver, { path: 'plate.sqlite' })
  }
  t.after(async () => {
    await db?.stopAll()
    await rm(dir, { recursive: true, force: true })
  })
  await open()
  db.extend(table, {
    id: 'unsigned', platform: 'string', channelId: 'string', guildId: 'string', botSelfId: 'string',
    userId: 'string', mentionId: 'string', keywords: 'json', expireAt: 'unsigned', remaining: 'unsigned',
    initialCount: { type: 'unsigned', initial: 0 }, createdAt: 'unsigned', updatedAt: 'unsigned',
  }, { primary: 'id', autoInc: true })
  await db.create(table, {
    platform: 'onebot', channelId: 'group', guildId: 'group', botSelfId: 'bot',
    userId: 'alice', mentionId: 'alice', keywords: [['猪车']], expireAt: now + 3600000, remaining: 4,
    initialCount: 5, createdAt: now, updatedAt: now,
  })

  async function boot() {
    await open()
    const app = new App()
    const listener = registerPlateListener({
      model: db, database: db, command: app.command.bind(app),
      bots: [{ platform: 'onebot', selfId: 'bot', async sendMessage(channelId, content) {
        messages.push([channelId, Array.isArray(content) ? content.join('') : content])
      } }],
    }, {})
    return {
      ...listener,
      run(name, args, overrides = {}) {
        const command = app.$commander.get(name)
        return command.execute({ ...command.parse(args), session: { ...session, ...overrides } })
      },
    }
  }
  const initial = await boot()
  assert.equal((await db.get(table, {}))[0].direct, false)
  assert.match(await initial.run('监听车牌', '猪车', friend), /先.*取消监听/)
  await initial.run('监听车牌', '猪车', { ...friend, userId: 'bob', channelId: 'private:bob' })
  const restored = await boot()
  assert.equal((await restored.receivePlate({ number: '411392', description: '猪车' })).matchedRules, 2)
  assert.deepEqual(Object.fromEntries(messages), {
    group: '<at id="alice"/> 411392 猪车', 'private:bob': '411392 猪车',
  })
  await restored.run('取消全群车牌监听', '', { user: { authority: 2 }, event: {} })
  const rows = await db.get(table, {})
  assert.equal(rows.length, 1)
  assert.equal(rows[0].userId, 'bob')
  assert.equal(rows[0].remaining, 4)
})

test('the global at option also skips private command replies', async t => {
  const { apply } = require('../lib')
  const { Universal } = require('koishi')
  const app = new App()
  const cleanups = []
  t.after(() => cleanups.forEach(fn => fn()))
  let beforeSend
  apply({
    command: app.command.bind(app), middleware() {}, model: { extend() {} },
    on(name, fn) { if (name === 'dispose') cleanups.push(fn) },
    before(name, fn) { if (name === 'send') beforeSend = fn },
  }, { at: true, backendUrl: 'http://backend.test' })
  function simulate(session) {
    const outgoing = { elements: ['OK'] }
    beforeSend(outgoing, { session: { ...session, event: { user: { id: 'alice' }, ...session.event } } })
    return outgoing.elements.join('')
  }
  assert.equal(simulate({ isDirect: true }), 'OK')
  assert.equal(simulate({ subtype: 'private' }), 'OK')
  assert.equal(simulate({ event: { channel: { type: Universal.Channel.Type.DIRECT } } }), 'OK')
  assert.equal(simulate({ isDirect: false }), '<at id="alice"/>OK')
})

const friend = { isDirect: true, channelId: 'private:user', guildId: undefined }

test('friends can start, inspect, pause, resume and finish a plate rule without a mention', async (t) => {
  const listener = await setupListener(t)
  assert.match(await listener.run('车牌监听', '猪车 -c 1', friend), /好友私聊/)
  assert.equal(listener.rows[0].direct, true)
  assert.match(await listener.run('查看车牌监听', '', friend), /好友私聊.*\n.*条件=猪车/)
  assert.equal(await listener.receive('1', friend), '好的')
  assert.match(await listener.run('继续监听', '', friend), /已继续.*\n条件: 猪车/)
  assert.equal(await listener.submit('猪车'), 1)
  assert.deepEqual(listener.notifiedChannels, [friend.channelId])
  assert.deepEqual(listener.messages, ['411392 猪车\n' + finalReminder])
  assert.equal(await listener.run('查看车牌监听', '', friend), '你目前没有有效的车牌监听。')
  assert.match(await listener.run('继续监听', '', friend), /已继续/)
  assert.equal(await listener.run('取消监听', '', friend), 'OK')
  assert.equal(await listener.submit('猪车'), 0)
})

test('an active group or friend plate alert must be cancelled before mixing destinations', async (t) => {
  const listener = await setupListener(t)
  await listener.run('监听车牌', '38w')
  for (const command of ['车牌监听', '继续监听', '转移监听']) {
    assert.match(await listener.run(command, command === '车牌监听' ? '39w' : '', friend), /群聊.*先.*取消监听/)
  }
  assert.equal(listener.rows.length, 1)
  assert.equal(await listener.submit('38w'), 1)
  assert.deepEqual(listener.notifiedChannels, ['group'])
  assert.equal(await listener.run('取消监听', '', friend), 'OK')
  assert.match(await listener.run('继续监听', '', friend), /提醒位置: 好友私聊/)
  for (const command of ['监听车牌', '继续监听', '转移监听']) {
    assert.match(await listener.run(command, command === '监听车牌' ? '39w' : ''), /私聊.*先.*取消监听/)
  }
  assert.doesNotMatch(await listener.run('查看车牌监听'), /38w/)
  assert.equal(await listener.submit('38w'), 1)
  assert.equal(listener.messages[1], '411392 38w')
  assert.equal(await listener.run('取消监听', '', friend), 'OK')
  assert.match(await listener.run('监听车牌', '39w'), /提醒群: 本群/)
  assert.equal(listener.rows[0].direct, false)
})

test('QQ sends separate text messages to friends and one group mention for all matching members', async (t) => {
  let sends = 0, peak = 0
  const listener = await setupListener(t, 'qq', async () => {
    peak = Math.max(peak, ++sends)
    await new Promise(resolve => setImmediate(resolve))
    sends--
  })
  for (const userId of ['bob', 'alice']) {
    await listener.run('监听车牌', '猪车', { userId, qq: { d: { author: { member_openid: userId + '-member' } } } })
  }
  for (const userId of ['carol', 'dave']) {
    await listener.run('监听车牌', '猪车 -c 1', { userId, subtype: 'private', guildId: undefined, channelId: userId })
  }
  assert.equal(await listener.submit('猪车'), 4)
  assert.equal(peak, 1)
  assert.deepEqual(listener.notifiedChannels, ['group'])
  assert.deepEqual(listener.privateRecipients, [['carol', 0], ['dave', 0]])
  assert.equal(listener.messages[0], '<qqbot-at-user id="bob-member" /> <qqbot-at-user id="alice-member" /> 411392 猪车')
  assert.deepEqual(listener.messages.slice(1), Array(2).fill('411392 猪车\n' + finalReminder))
})

test('a failed friend delivery does not consume its rule or prevent sending to other friends', async (t) => {
  const listener = await setupListener(t, 'onebot', async id => {
    if (id === 'alice') throw new Error('recipient offline')
  })
  for (const userId of ['alice', 'bob']) {
    await listener.run('监听车牌', '猪车 -c 1', { ...friend, userId, channelId: undefined })
  }
  assert.equal(await listener.submit('猪车'), 1)
  assert.deepEqual(listener.privateRecipients, [['bob', 'direct']])
  assert.deepEqual(listener.rows.map(row => row.remaining), [1, 0])
})

test('group admin and numeric cancellation cannot affect a direct channel with a colliding ID', async (t) => {
  const listener = await setupListener(t)
  const direct = { ...friend, channelId: 'group', guildId: 'group' }
  await listener.run('监听车牌', '猪车', direct)
  await listener.run('监听车牌', '猪车', { userId: 'other' })
  assert.equal(await listener.receive('111'), 'next')
  assert.equal(await listener.run('取消全群车牌监听', '', direct), '该指令仅支持群聊场景。')
  assert.match(await listener.run('取消全群车牌监听', '', { event: {}, user: { authority: 2 } }), /已取消本群/)
  assert.equal(listener.rows.length, 1)
  assert.equal(listener.rows[0].direct, true)
  assert.equal(await listener.submit('猪车'), 1)
  assert.deepEqual(listener.messages, ['411392 猪车'])
})

test('simultaneous friend and group requests for the same plate listener only reserve one destination', async (t) => {
  const listener = await setupListener(t)
  const replies = await Promise.all([listener.run('监听车牌', '猪车', friend), listener.run('监听车牌', '猪车')])
  assert.equal(replies.filter(reply => /先.*取消监听/.test(reply)).length, 1)
  assert.equal(listener.rows.length, 1)
  assert.equal(await listener.submit('猪车'), 1)
})

test('an HTTP submission waits for the matching listener callback and ignores unrelated and historical plates', async (t) => {
  const listener = await setupListener(t)
  const request = t.mock.method(axios, 'post', async () => ({ status: 200, data: { status: 'success' } }))
  const config = { RemoteDBSwitch: true, RemoteDBUrl: 'http://localhost' }
  const session = { content: '411392 猪车 q3', username: 'user', event: {} }
  const user = { shareRoomNumber: true, platform: 'onebot', userId: 'user' }
  let reply
  const upload = roomNumber(config, session, user, '411392', listener.watchUpload).then((result) => { reply = result })
  assert.equal(await roomNumber(config, session, user, '411392', listener.watchUpload), '请稍后再上传')
  assert.equal(request.mock.callCount(), 1)

  await listener.receivePlate({ number: '411392', description: '猪车 q3', publishedAt: Date.now() - 1000 }, true)
  await listener.submit('猪车 q3', { number: 411393 })
  await listener.submit('猪车 q2')
  assert.equal(reply, undefined)

  await listener.submit('411392 猪车  q3')
  await upload
  assert.equal(reply, '车牌已上传')
})

test('an upload times out after ten seconds even if the submission request still has no response', async (t) => {
  const listener = await setupListener(t)
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = t.mock.method(axios, 'post', () => new Promise(() => {}))
  const config = { RemoteDBSwitch: true, RemoteDBUrl: 'http://localhost' }
  const session = { content: '411392 猪车 q3', username: 'user', event: {} }
  const user = { shareRoomNumber: true, platform: 'onebot', userId: 'user' }
  const upload = roomNumber(config, session, user, '411392', listener.watchUpload)
  const otherUpload = roomNumber(config, { ...session, content: '411393 猪车 q3' }, user, '411393', listener.watchUpload)
  await listener.receivePlate({ number: '411393' })
  assert.equal(await otherUpload, '车牌已上传')

  now = 9999
  t.mock.timers.tick(9999)
  assert.equal(await roomNumber(config, session, user, '411392', listener.watchUpload), '请稍后再上传')
  now = 10000
  t.mock.timers.tick(1)
  assert.equal(await upload, '车牌上传超时')

  const retry = roomNumber(config, session, user, '411392', listener.watchUpload)
  await listener.receivePlate({ number: 411392, description: '猪车 q3' })
  assert.equal(await retry, '车牌已上传')
  assert.equal(request.mock.callCount(), 3)
})

test('spaces require every group and slash permits either alternative', async (t) => {
  const listener = await setupListener(t)
  const reply = await listener.run('车牌监听', '猪车 跳/e -t 2 -c 3')
  assert.match(reply, /猪车 且 跳\/e/)
  assert.match(reply, /时效: 2 小时/)
  assert.deepEqual(listener.rows[0].keywords, [['猪车'], ['跳', 'e']])
  assert.equal(listener.rows[0].remaining, 3)

  assert.equal(await listener.submit('39W150车大E q3 hyqh'), 0)
  assert.equal(await listener.submit('39W150猪车 q3 hyqh'), 0)
  assert.equal(await listener.submit('39W150猪车大E q3 hyqh'), 1)
  assert.equal(await listener.submit('39W150猪车跳 q3 hyqh'), 1)
  assert.equal(listener.rows[0].remaining, 1)
})

test('an existing rule saved with the old greedy parser is matched with the repaired groups', async (t) => {
  const listener = await setupListener(t)
  await listener.run('监听车牌', '猪车 跳/e')
  listener.rows[0].keywords = [['猪车 跳', 'e']]

  assert.match(await listener.run('查看车牌监听'), /猪车 且 跳\/e/)
  assert.equal(await listener.submit('39W150车大E q3 hyqh'), 0)
  assert.equal(await listener.submit('39W150🐷🚗跳 q3 hyqh'), 1)
  assert.ok(listener.messages[0].endsWith('411392 39W150🐷🚗跳 q3 hyqh'))
})

test('an active rule blocks duplicate and different conditions across groups until cancelled', async (t) => {
  const listener = await setupListener(t)
  const otherGroup = { channelId: 'other-group', guildId: 'other-group' }
  await listener.run('监听车牌', '猪车 跳/e -c 3')
  const original = { ...listener.rows[0] }

  for (const args of ['猪车 跳/e -t 5 -c 30', '39w', 'x']) {
    const reply = await listener.run('车牌监听', args)
    assert.match(reply, /请先发送「取消监听」/)
    assert.match(reply, /提醒群: 本群/)
    assert.match(reply, /#1 条件=猪车 且 跳\/e 剩余提醒=3 剩余时长≈\d+分钟/)
  }
  for (const args of ['', '39w']) {
    const crossGroupReply = await listener.run('监听车牌', args, otherGroup)
    assert.match(crossGroupReply, /提醒群: 群 group/)
    assert.match(crossGroupReply, /条件=猪车 且 跳\/e/)
    assert.match(crossGroupReply, /如需在本群监听车牌，可以发送「转移监听」。如需修改规则，请发送「取消监听」再重新设置规则。/)
  }
  assert.deepEqual(listener.rows, [original])

  assert.equal(await listener.run('取消监听', '', otherGroup), 'OK')
  assert.match(await listener.run('监听车牌', '39w', otherGroup), /已开启车牌监听/)
  assert.equal(listener.rows[0].channelId, otherGroup.channelId)
})

test('transferring a listener moves delivery and preserves the rule and remaining reminders', async (t) => {
  const listener = await setupListener(t, 'qq')
  const target = { channelId: 'other-group', guildId: 'other-group', qq: { d: { author: { member_openid: 'new-mention' } } } }
  await listener.run('监听车牌', '猪车 跳/e -t 2 -c 3')
  await listener.run('监听车牌', '39w', { userId: 'other-user' })
  const own = listener.rows[0]
  const original = { ...own }
  const other = { ...listener.rows[1] }
  const expired = { ...original, id: 1000, expireAt: Date.now() - 1 }
  listener.rows.push(expired)

  assert.equal(await listener.run('转移监听', '', { ...target, userId: 'unknown-user' }), '你目前没有有效的车牌监听。')
  assert.match(await listener.run('转移监听', '', { ...target, isDirect: true }), /先.*取消监听/)
  assert.equal(await listener.run('转移监听', '', target), '已将车牌监听转移到本群。')
  assert.deepEqual(own, {
    ...original,
    channelId: target.channelId,
    guildId: target.guildId,
    mentionId: 'new-mention',
    updatedAt: own.updatedAt,
  })
  assert.deepEqual(listener.rows[1], other)
  assert.equal(expired.channelId, original.channelId)
  assert.equal(await listener.run('转移监听', '', target), '你的车牌监听已在本群。')
  assert.match(await listener.run('查看车牌监听', '', target), /提醒群: 本群/)

  assert.equal(await listener.submit('猪车跳'), 1)
  assert.deepEqual(listener.notifiedChannels, [target.channelId])
  assert.equal(listener.messages[0], '<qqbot-at-user id="new-mention" /> 411392 猪车跳')
  assert.equal(own.remaining, original.remaining - 1)
})

test('cross-group cancellations are owner-scoped and numbered cancellation leaves other rules in place', async (t) => {
  const listener = await setupListener(t)
  const otherGroup = { channelId: 'other-group', guildId: 'other-group' }
  await listener.run('监听车牌', '猪车')
  await listener.run('监听车牌', '39w', { userId: 'other-user' })
  const [own, other] = listener.rows
  const originalOther = { ...other }
  const legacy = { ...own, id: 1000, keywords: [['40w']] }
  listener.rows.push(legacy)

  assert.equal(await listener.run('取消监听', String(other.id), otherGroup), '未找到该规则，或该规则不属于你。')
  assert.equal(await listener.run('取消监听', String(legacy.id), otherGroup), '已取消规则 #1000')
  assert.deepEqual(listener.rows.filter((row) => row.remaining > 0), [own, other])
  assert.equal(own.channelId, 'group')
  assert.equal(await listener.submit('40w'), 0)

  assert.equal(await listener.run('取消监听', '', otherGroup), 'OK')
  assert.deepEqual(listener.rows.filter((row) => row.remaining > 0), [originalOther])
})

test('concurrent registrations for the same user create exactly one active rule', async (t) => {
  const listener = await setupListener(t)
  const replies = await Promise.all([
    listener.run('监听车牌', '猪车'),
    listener.run('车牌监听', '39w', { channelId: 'other-group', guildId: 'other-group' }),
  ])

  assert.equal(replies.filter((reply) => reply.startsWith('已开启车牌监听')).length, 1)
  assert.equal(replies.filter((reply) => reply.includes('你已有有效的车牌监听')).length, 1)
  assert.equal(listener.rows.length, 1)
})

test('legacy active rules are listed together and expired or exhausted rules allow new registrations', async (t) => {
  const listener = await setupListener(t)
  await listener.run('监听车牌', '猪车')
  const first = listener.rows[0]
  const legacy = { ...first, id: 1000, keywords: [['39w']] }
  listener.rows.push(legacy)

  const blocked = await listener.run('监听车牌', '40w')
  assert.match(blocked, /#1 条件=猪车/)
  assert.match(blocked, /#1000 条件=39w/)
  first.expireAt = Date.now() - 1
  legacy.remaining = 0

  assert.match(await listener.run('监听车牌', '40w'), /已开启车牌监听/)
  const current = await listener.run('查看车牌监听')
  assert.deepEqual(current.match(/条件=\S+/g), ['条件=40w'])
})

test('cancelling all plate rules by command replies with OK without punctuation', async (t) => {
  const listener = await setupListener(t)
  for (const command of ['取消监听', '上了', '上车了', '已上', '已上车']) {
    await listener.run('监听车牌', '猪车 跳/e')
    assert.equal(await listener.run(command), 'OK', command)
    assert.equal(await listener.run('查看车牌监听'), '你目前没有有效的车牌监听。', command)
  }
})

test('one to five ones cancel the sender’s active rules, including in a quoted reply', async (t) => {
  const listener = await setupListener(t)
  for (let count = 1; count <= 5; count++) {
    await listener.run('监听车牌', '猪车 跳/e')
    const first = listener.rows.find((row) => row.remaining > 0)
    listener.rows.push({ ...first, id: 1000 + count, keywords: [['39w']] })
    assert.equal(await listener.receive('1'.repeat(count)), '好的')
    assert.equal(await listener.run('查看车牌监听'), '你目前没有有效的车牌监听。')
  }

  await listener.run('监听车牌', '猪车')
  assert.equal(await listener.receive('<at id="bot"/>111', {
    quote: { id: 'notification' },
    stripped: { content: '111' },
  }), '好的')
  assert.equal(await listener.receive('11111'), 'next')
})

test('numeric replies leave other users, groups, private messages and nonmatching text alone', async (t) => {
  const listener = await setupListener(t)
  await listener.run('监听车牌', '猪车')
  await listener.run('监听车牌', '猪车', { userId: 'other-user' })
  for (const overrides of [
    { channelId: 'other-group', guildId: 'other-group' },
    { guildId: 'other-group' },
    { userId: 'unknown-user' },
    { platform: 'qq' },
    { isDirect: true },
  ]) {
    assert.equal(await listener.receive('1', overrides), 'next')
  }
  for (const content of ['111111', '11112', '1 1', '1上车', '<at id="bot"/>1']) {
    assert.equal(await listener.receive(content), 'next', content)
  }
  assert.equal(listener.rows.length, 2)

  listener.rows[0].expireAt = Date.now() - 1
  assert.equal(await listener.receive('1'), 'next')
  assert.equal(listener.rows.length, 2)
  assert.equal(await listener.receive('1', { userId: 'other-user' }), '好的')
  assert.equal(await listener.run('查看车牌监听', '', { userId: 'other-user' }), '你目前没有有效的车牌监听。')
  assert.equal(await listener.submit('猪车'), 0)
})

test('only e, 跳 and a can be added as single-character keywords', async (t) => {
  const listener = await setupListener(t)
  for (const keyword of ['车', '🚗', '🏍️', 'x']) {
    assert.match(await listener.run('车牌监听', keyword), /单独的 e、跳、a 除外/)
  }
  assert.deepEqual(listener.rows, [])

  assert.match(await listener.run('车牌监听', '37/38w e/跳/a --time 2 --count 8'), /提醒次数: 8 次/)
  assert.deepEqual(listener.rows[0].keywords, [['37', '38w'], ['e', '跳', 'a']])
  assert.equal(listener.rows[0].remaining, 8)
})

test('vehicle emojis match as 车 inside a keyword and descriptions keep their original glyphs', async (t) => {
  const listener = await setupListener(t)
  const vehicles = Array.from(new Intl.Segmenter().segment('🚗🚕🚙🚌🚎🚓🚑🚒🚐🛻🚚🚛🚜🛴🚲🛵🏍️🛺🚔🚍🚘🚖🚠🚟🚃🚋🚞🚝🚄🚅🚈🚂🚆🚇🚊🚉'), ({ segment }) => segment)
  const alternatives = [...vehicles.map((vehicle) => `猪${vehicle}`), '猪车'].join('/')
  assert.match(await listener.run('监听车牌', alternatives), /条件: 猪🚗/)
  assert.deepEqual(listener.rows[0].keywords, [['猪🚗']])

  const description = vehicles.map((vehicle) => `祝${vehicle}`).join(' ')
  assert.equal(await listener.submit(description), 1)
  assert.ok(listener.messages[0].endsWith(`411392 ${description}`))
})

test('matching treats pig spellings as equivalent while displays keep the original text', async (t) => {
  const listener = await setupListener(t, 'qq')
  assert.match(await listener.run('监听车牌', '🐷🚗 红黄跳/E'), /条件: 🐷🚗 且 红跳\/黄跳\/E/)
  assert.deepEqual(listener.rows[0].keywords, [['🐷🚗'], ['红跳', '黄跳', 'E']])
  assert.match(await listener.run('监听车牌', '猪车 红黄跳/e'), /条件=🐷🚗 且 红跳\/黄跳\/E/)
  assert.match(await listener.run('查看车牌监听'), /条件=🐷🚗 且 红跳\/黄跳\/E/)

  for (const pig of ['猪', '🐷', '🐖', '㊗️', '祝']) {
    const description = `${pig}🏍️ 红黄跳`
    assert.equal(await listener.submit(`411392 ${description}`), 1)
    assert.equal(listener.messages.at(-1).split('\n')[0], `<qqbot-at-user id="user" /> 411392 ${description}`)
  }
})

test('traditional red and yellow match independently without changing the notification', async (t) => {
  const listener = await setupListener(t)
  assert.match(await listener.run('监听车牌', '紅黃跳 -c 6'), /条件: 红跳\/黄跳/)
  assert.match(await listener.run('监听车牌', '红黄跳'), /请先发送「取消监听」/)
  assert.equal(await listener.submit('39W 紅黃'), 0)

  for (const keyword of ['紅跳', '黃跳', '紅黃跳', '黃紅跳', '红黃跳', '黄紅跳']) {
    const description = `39W ${keyword}`
    assert.equal(await listener.submit(description), 1, keyword)
    assert.ok(listener.messages.at(-1).split('\n')[0].endsWith(`411392 ${description}`), keyword)
  }

  assert.match(await listener.run('监听车牌', '紅跳'), /条件: 紅跳/)
  assert.equal(await listener.submit('39W 红跳'), 1)
})

test('the last reminder offers another run using the original rule in the group that requests it', async (t) => {
  const listener = await setupListener(t)
  const otherGroup = { channelId: 'other-group', guildId: 'other-group' }
  await listener.run('监听车牌', '猪车 跳/e -t 2 -c 2')

  assert.equal(await listener.submit('猪车跳'), 1)
  assert.ok(listener.messages[0].endsWith('411392 猪车跳'))
  assert.ok(!listener.messages[0].includes(finalReminder))
  assert.equal(await listener.submit('猪车E'), 1)
  assert.ok(listener.messages[1].endsWith(`411392 猪车E\n${finalReminder}`))
  assert.equal(await listener.submit('猪车跳'), 0)
  assert.equal(await listener.run('查看车牌监听'), '你目前没有有效的车牌监听。')

  const beforeResume = Date.now()
  await listener.run('继续监听', '', otherGroup)
  const active = listener.rows.find((row) => row.remaining > 0)
  assert.deepEqual(active?.keywords, [['猪车'], ['跳', 'e']])
  assert.equal(active.channelId, otherGroup.channelId)
  assert.equal(active.remaining, 2)
  assert.ok(active.expireAt >= beforeResume + 2 * 60 * 60 * 1000)
  assert.ok(active.expireAt <= Date.now() + 2 * 60 * 60 * 1000)

  const blocked = await listener.run('继续监听')
  assert.match(blocked, /已有有效的车牌监听/)
  assert.equal(listener.rows.filter((row) => row.remaining > 0).length, 1)
  assert.equal(await listener.submit('猪车跳'), 1)
  assert.equal(await listener.submit('猪车E'), 1)
  assert.deepEqual(listener.notifiedChannels, ['group', 'group', 'other-group', 'other-group'])
  assert.ok(!listener.messages[2].includes(finalReminder))
  assert.ok(listener.messages[3].endsWith(`411392 猪车E\n${finalReminder}`))

  assert.equal(await listener.run('取消监听', '', otherGroup), 'OK')
  assert.equal(await listener.run('查看车牌监听', '', otherGroup), '你目前没有有效的车牌监听。')
  assert.equal(await listener.submit('猪车跳'), 0)
  assert.match(await listener.run('继续监听', '', otherGroup), /已继续车牌监听/)
  assert.equal(await listener.submit('猪车跳'), 1)
  assert.equal(listener.notifiedChannels.at(-1), otherGroup.channelId)
})

for (const method of ['command', 'numbered command', 'numeric shortcut']) {
  test(`a listener cancelled by ${method} resumes with its original settings and a full summary`, async (t) => {
    const listener = await setupListener(t)
    const otherGroup = { channelId: 'other-group', guildId: 'other-group' }
    await listener.run('监听车牌', '猪车 跳/e -t 3 -c 4')
    assert.equal(await listener.submit('猪车跳'), 1)

    if (method === 'command') {
      assert.equal(await listener.run('取消监听', '', otherGroup), 'OK')
    } else if (method === 'numbered command') {
      const id = listener.rows[0].id
      assert.equal(await listener.run('取消监听', String(id), otherGroup), `已取消规则 #${id}`)
    } else {
      assert.equal(await listener.receive('111'), '好的')
    }
    assert.equal(await listener.run('查看车牌监听'), '你目前没有有效的车牌监听。')
    assert.equal(await listener.submit('猪车E'), 0)
    assert.match(await listener.run('继续监听', '', { ...otherGroup, userId: 'other-user' }), /没有可继续的车牌监听/)

    const reply = await listener.run('继续监听', '', otherGroup)
    assert.equal(reply, [
      '已继续车牌监听',
      '条件: 猪车 且 跳/e',
      '时效: 3 小时',
      '提醒次数: 4 次',
      '当前关键词: 3/8',
      '提醒群: 本群',
    ].join('\n'))
    assert.match(await listener.run('查看车牌监听', '', otherGroup), /提醒群: 本群\n.* 剩余提醒=4/)
    assert.equal(await listener.submit('猪车E'), 1)
    assert.deepEqual(listener.notifiedChannels, ['group', otherGroup.channelId])
  })
}

test('continue immediately after cancel waits until the previous settings are saved', async (t) => {
  const listener = await setupListener(t)
  const otherGroup = { channelId: 'other-group', guildId: 'other-group' }
  await listener.run('监听车牌', '猪车 -t 2 -c 3')

  const cancelled = listener.run('取消监听')
  const resumed = listener.run('继续监听', '', otherGroup)
  assert.equal(await cancelled, 'OK')
  assert.match(await resumed, /已继续车牌监听\n条件: 猪车\n时效: 2 小时\n提醒次数: 3 次/)
  assert.equal(await listener.submit('猪车'), 1)
  assert.deepEqual(listener.notifiedChannels, [otherGroup.channelId])
})

test('a shared QQ reminder addresses its last-reminder footer only to users who used up their reminders', async (t) => {
  const listener = await setupListener(t, 'qq')
  await listener.run('监听车牌', '猪车 -c 1')
  await listener.run('监听车牌', '猪车 -c 2', { userId: 'other-user' })

  assert.equal(await listener.submit('猪车'), 2)
  assert.equal(listener.messages.length, 1)
  const [body, footer] = listener.messages[0].split(/\n+/)
  assert.equal(body, '<qqbot-at-user id="user" /> <qqbot-at-user id="other-user" /> 411392 猪车')
  assert.equal(footer, `<qqbot-at-user id="user" /> ${finalReminder}`)

  assert.equal(await listener.submit('猪车'), 1)
  const [lastBody, lastFooter] = listener.messages[1].split(/\n+/)
  assert.equal(lastBody, '<qqbot-at-user id="other-user" /> 411392 猪车')
  assert.equal(lastFooter, finalReminder)
})

test('overlapping matching payloads consume the last reminder only once', async (t) => {
  const listener = await setupListener(t, 'onebot', () => new Promise((resolve) => setTimeout(resolve, 25)))
  await listener.run('监听车牌', '猪车 -c 1')

  const matched = await Promise.all([listener.submit('猪车'), listener.submit('猪车跳')])
  assert.deepEqual(matched.sort(), [0, 1])
  assert.equal(listener.messages.length, 1)
  assert.ok(listener.messages[0].endsWith(`\n${finalReminder}`))
})

test('continuing during the last delivery waits for its result', async (t) => {
  let startSend
  let finishSend
  const sending = new Promise((resolve) => { startSend = resolve })
  const receipt = new Promise((resolve) => { finishSend = resolve })
  const listener = await setupListener(t, 'onebot', () => {
    startSend()
    return receipt
  })
  await listener.run('监听车牌', '猪车 -c 1')

  const push = listener.submit('猪车')
  await sending
  const resume = listener.run('继续监听')
  await new Promise((resolve) => setImmediate(resolve))
  finishSend()

  assert.equal(await push, 1)
  assert.match(await resume, /已继续车牌监听/)
  assert.match(await listener.run('查看车牌监听'), /剩余提醒=1/)
})

test('a legacy listener without a saved initial count resumes with the default reminder count', async (t) => {
  const listener = await setupListener(t)
  await listener.run('监听车牌', '猪车 -t 3 -c 1')
  delete listener.rows[0].initialCount

  assert.equal(await listener.submit('猪车'), 1)
  assert.ok(listener.messages[0].endsWith(`\n${finalReminder}`))
  const resume = await listener.run('继续监听')
  assert.match(resume, /时效: 3 小时/)
  assert.match(resume, /提醒次数: 5 次/)
})

test('a failed last reminder leaves the rule active for the next successful push', async (t) => {
  let attempts = 0
  const listener = await setupListener(t, 'onebot', () => {
    if (++attempts === 1) throw new Error('test delivery failure')
  })
  await listener.run('监听车牌', '猪车 -c 1')

  assert.equal(await listener.submit('猪车'), 0)
  assert.deepEqual(listener.messages, [])
  assert.match(await listener.run('查看车牌监听'), /剩余提醒=1/)
  assert.equal(await listener.submit('猪车'), 1)
  assert.ok(listener.messages[0].endsWith(`\n${finalReminder}`))
  assert.equal(await listener.run('查看车牌监听'), '你目前没有有效的车牌监听。')
})
