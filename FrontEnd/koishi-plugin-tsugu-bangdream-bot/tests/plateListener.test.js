const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')
const test = require('node:test')
const { App } = require('koishi')
const { registerPlateListener } = require('../lib/plateListener')

async function setupListener(t) {
  const app = new App()
  const rows = []
  const messages = []
  const session = { platform: 'onebot', channelId: 'group', guildId: 'group', userId: 'user', selfId: 'bot' }
  const findRows = (query) => rows.filter((row) => Object.entries(query).every(([key, value]) => {
    return Array.isArray(value?.$in) ? value.$in.includes(row[key]) : row[key] === value
  }))
  const createServer = http.createServer
  let server
  let handleMessage
  let nextRuleId = 0
  t.mock.method(http, 'createServer', (...args) => {
    server = createServer(...args)
    return server
  })

  registerPlateListener({
    model: { extend() {} },
    command: app.command.bind(app),
    middleware(handle) { handleMessage = handle },
    database: {
      async get(_table, query) { return findRows(query) },
      async create(_table, rule) { rows.push({ ...rule, id: ++nextRuleId }) },
      async set(_table, query, updates) {
        for (const row of findRows(query)) Object.assign(row, updates)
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
      async sendMessage(_channelId, content) { messages.push(content.join('')) },
    }],
    on(_event, dispose) { t.after(dispose) },
  }, { plateListenerHost: '127.0.0.1', plateListenerPort: 0, plateListenerPath: '/plate' })
  await once(server, 'listening')

  return {
    rows,
    messages,
    run(name, args = '', overrides = {}) {
      const command = app.$commander.get(name)
      return command.execute({ ...command.parse(args), session: { ...session, ...overrides } })
    },
    receive(content, overrides = {}) {
      return handleMessage({ ...session, content, ...overrides }, () => 'next')
    },
    async submit(description) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/plate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ number: 411392, description }),
      })
      assert.equal(response.status, 200)
      return (await response.json()).matchedRules
    },
  }
}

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
})

test('cancelling all plate rules replies with 收到 without punctuation', async (t) => {
  const listener = await setupListener(t)
  for (const command of ['取消监听', '上了', '上车了', '已上', '已上车']) {
    await listener.run('监听车牌', '猪车 跳/e')
    assert.equal(await listener.run(command), '收到', command)
    assert.deepEqual(listener.rows, [])
  }
})

test('one to five ones cancel the sender’s active rules, including in a quoted reply', async (t) => {
  const listener = await setupListener(t)
  for (let count = 1; count <= 5; count++) {
    await listener.run('监听车牌', '猪车 跳/e')
    await listener.run('监听车牌', '39w')
    assert.equal(await listener.receive('1'.repeat(count)), '收到')
    assert.deepEqual(listener.rows, [])
  }

  await listener.run('监听车牌', '猪车')
  assert.equal(await listener.receive('<at id="bot"/>111', {
    quote: { id: 'notification' },
    stripped: { content: '111' },
  }), '收到')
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
  assert.equal(await listener.receive('1', { userId: 'other-user' }), '收到')
  assert.deepEqual(listener.rows.map(({ userId }) => userId), ['user'])
})

test('every supported vehicle emoji is equivalent to 车 in both keywords and descriptions', async (t) => {
  const listener = await setupListener(t)
  const vehicles = Array.from(new Intl.Segmenter().segment('🚗🚕🚙🚌🚎🚓🚑🚒🚐🛻🚚🚛🚜🛴🚲🛵🏍️🛺🚔🚍🚘🚖🚠🚟🚃🚋🚞🚝🚄🚅🚈🚂🚆🚇🚊🚉'), ({ segment }) => segment)
  assert.match(await listener.run('监听车牌', vehicles[0]), /条件: 车/)
  assert.deepEqual(listener.rows[0].keywords, [['车']])
  for (const vehicle of vehicles.slice(1)) {
    assert.match(await listener.run('监听车牌', vehicle), /这条监听条件已存在/, vehicle)
  }

  assert.equal(await listener.submit(vehicles.join(' ')), 1)
  assert.ok(listener.messages[0].endsWith(`411392 ${vehicles.map(() => '车').join(' ')}`))
})
