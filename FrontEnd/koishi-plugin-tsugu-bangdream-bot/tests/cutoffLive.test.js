const test = require('node:test')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { setImmediate: flush } = require('node:timers/promises')
const axios = require('axios')
const { CutoffSession } = require('../lib/cutoffSession')
const { CutoffLive } = require('../lib/cutoffLive')
const { startCutoffDashboard } = require('../lib/cutoffDashboard')
const { createTsuguHttpPool } = require('../lib/api/tsuguHttp')
const { HHWX_SUPABASE_URL, HhwxRealtime } = require('../lib/api/hhwxRealtime')
const { registerCutoffWatch } = require('../lib/cutoffWatch')

async function filename(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tsugu-live-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'tsugu-cutoff', 'session.json')
}

function token(ms = 3600000) {
  const claims = { iss: HHWX_SUPABASE_URL + '/auth/v1', exp: Math.floor((Date.now() + ms) / 1000) }
  return 'fake.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fake'
}

test('access-only sessions work until expiry and refresh credentials rotate once across restarts', async t => {
  const file = await filename(t)
  const session = new CutoffSession(file)
  await assert.rejects(session.configure({ accessToken: 'not-a-JWT' }), /JWT/)
  await assert.rejects(session.configure({ autoEvent: false, eventId: 0 }), /ID/)
  await assert.rejects(session.configure({ heartbeatSeconds: 26 }), /心跳/)
  await assert.rejects(session.configure({ heartbeatSeconds: 0 }), /心跳/)
  const access = token(45000)
  await session.configure({ accessToken: access })
  await assert.rejects(session.refresh(), /缺少/)
  assert.equal(session.activeToken, access)
  assert.equal(session.status.canRefresh, false)
  const nextToken = token()
  const calls = []
  t.mock.method(axios, 'post', async (url, body, options) => {
    calls.push(body.refresh_token)
    assert.equal(url, HHWX_SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token')
    assert.equal(options.maxRedirects, 0)
    return { data: { access_token: nextToken, refresh_token: 'rotated-secret' } }
  })
  await session.configure({ accessToken: access, refreshToken: 'old-secret', autoRefresh: false })
  await session.autoRefresh()
  assert.equal(calls.length, 0)
  await session.configure({ accessToken: '', refreshToken: '', autoRefresh: true })
  await Promise.all([session.autoRefresh(), session.autoRefresh()])
  assert.equal(session.activeToken, nextToken)
  assert.deepEqual(calls, ['old-secret'])
  const restored = new CutoffSession(file)
  await restored.load()
  await restored.autoRefresh()
  assert.equal(restored.activeToken, nextToken)
  await restored.refresh()
  assert.deepEqual(calls, ['old-secret', 'rotated-secret'])
  assert.doesNotMatch(JSON.stringify(restored.status), /secret|fake|accessToken|refreshToken/)
  await restored.configure({ accessToken: token(-10000) })
  assert.equal(restored.activeToken, '')
  assert.equal(restored.status.canRefresh, false)
})

test('chat JWT cannot replace a working session or be used for token rotation', async t => {
  const session = new CutoffSession(await filename(t))
  const access = token()
  await session.configure({ accessToken: access })
  const chat = 'test.' + Buffer.from(JSON.stringify({ iss: 'hhwx-chat', aud: 'hhwx-chat' })).toString('base64url') + '.test'
  await assert.rejects(session.configure({ accessToken: chat }), /聊天令牌/)
  await assert.rejects(session.configure({ refreshToken: chat }), /聊天令牌/)
  assert.equal(session.activeToken, access)
})

test('a rejected refresh is redacted and does not cause an automatic retry loop', async t => {
  const session = new CutoffSession(await filename(t))
  const post = t.mock.method(axios, 'post', async () => {
    throw Object.assign(new Error('fake-sensitive'), { isAxiosError: true, response: { status: 400 } })
  })
  await session.configure({ refreshToken: 'fake-sensitive' })
  await session.autoRefresh()
  await session.autoRefresh()
  assert.match(session.status.sessionError, /凭据无效/)
  assert.doesNotMatch(JSON.stringify(session.status), /fake-sensitive/)
  assert.equal(post.mock.callCount(), 1)
})

async function dashboard(t, live) {
  const server = startCutoffDashboard(0, live, { info() {}, warn() {} })
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

test('local dashboard serves controls, rejects cross-origin posts and never returns the tokens', async t => {
  const session = new CutoffSession(await filename(t))
  const root = await dashboard(t, {
    status: () => session.status,
    change: (action, input) => session.configure(input, action === 'clear'),
  })
  const page = await fetch(root)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(await page.text(), /手动刷新 Token/)
  for (const name of ['dashboard.css', 'dashboard.js']) assert.equal((await fetch(root + '/' + name)).status, 200)
  const post = (path, origin, body = {}) => fetch(root + path, {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  assert.equal((await post('/settings', 'https://untrusted.test')).status, 403)
  assert.equal((await post('/settings', root, { eventId: -1 })).status, 400)
  const configured = await post('/settings', root, { accessToken: token(), refreshToken: 'fake-sensitive', autoEvent: false, eventId: 331 })
  assert.equal(configured.status, 200)
  const data = await configured.json()
  assert.equal(data.eventId, 331)
  assert.equal(data.canRefresh, true)
  assert.doesNotMatch(JSON.stringify(data), /fake|sensitive/)
  assert.doesNotMatch(await (await fetch(root + '/status')).text(), /fake|sensitive/)
  const cleared = await (await post('/clear', root)).json()
  assert.equal(cleared.canRefresh, false)
  assert.equal(cleared.expiresAt, 0)
})

test('every current CN sample is forwarded in order, including repeats, without duplicate alerts', async t => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const current = { eventId: 331, startAt: now - 60000, endAt: now + 5000 }
  const next = { eventId: 92, startAt: now + 10000, endAt: now + 4000000 }
  const rows = Array.from({ length: 5 }, (_, server) => ({
    server, current: server === 3 ? current : null, next: server === 3 ? next : null,
  }))
  const writes = [], messages = [], connections = []
  let syncs = 0, reads = 0, receive
  const backend = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let data = null
    if (req.url === '/currentEvents') {
      syncs++
      data = rows
    } else if (req.url === '/cutoffCache/append') {
      writes.push([JSON.parse(raw), req.headers.authorization])
      data = { appended: writes.length !== 2 }
    } else if (req.url === '/cutoffCache/latest') {
      reads++
      data = { time: now - 5000, pt: 3800000 }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ status: 'success', data }))
  })
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  const pool = createTsuguHttpPool({})
  const live = new CutoffLive({
    backendUrl: 'http://127.0.0.1:' + backend.address().port, cutoffWriteToken: 'local-only',
  }, await filename(t), pool)
  const database = new (require('koishi').Database)()
  await database.connect(require('@minatojs/driver-sqlite').SQLiteDriver, { path: ':memory:' })
  const bot = { platform: 'test', selfId: 'bot', async sendPrivateMessage(id, body) { messages.push([id, body]) } }
  let cleanup
  const watch = registerCutoffWatch({
    database, model: database, bots: [bot], on(event, fn) { if (event === 'dispose') cleanup = fn },
  }, live, async () => 3)
  t.after(async () => { cleanup(); live.stop(); pool.dispose(); backend.close(); await database.stopAll() })
  t.mock.method(HhwxRealtime.prototype, 'connect', function (id, accessToken, heartbeat) {
    connections.push([id, heartbeat])
    receive = this.onPoints
  })
  await live.start()
  assert.deepEqual(await live.currentEvent(3), current)
  assert.equal(await live.currentEvent(0), null)
  await live.change('settings', { accessToken: token(), heartbeatSeconds: 12 })
  assert.deepEqual(connections.at(-1), [331, 12])
  await watch.start({
    platform: 'test', userId: 'alice', isDirect: true,
    bot,
  }, '1000', '380w')
  assert.equal(messages.length, 0)
  const point = { server: 3, eventId: 331, tier: 1000, time: now - 1000, pt: 3800001 }
  const nextSample = { ...point, time: now - 500 }
  const samples = [point, point, nextSample]
  for (const sample of samples) receive([sample])
  await live.writes.get(point.tier)
  await flush()
  assert.deepEqual(writes, samples.map(({ server, ...sample }) => [{ mainServer: server, ...sample }, 'Bearer local-only']))
  assert.equal(messages.length, 1)
  assert.match(messages[0][1], /3800001 pt/)
  assert.deepEqual(await live.latest(3, 331, 1000), nextSample)
  assert.equal(reads, 1)
  await live.change('settings', { autoEvent: false, eventId: 400 })
  assert.deepEqual(connections.at(-1), [400, 12])
  receive([{ ...point, eventId: 400 }])
  await flush()
  assert.equal(writes.length, samples.length)
  Date.now.mock.mockImplementation(() => now + 5000)
  await live.change('settings', { autoEvent: true })
  assert.equal(live.status().target, null)
  Date.now.mock.mockImplementation(() => now + 10000)
  await live.currentEvent(3)
  await live.change('settings', { heartbeatSeconds: 10 })
  assert.deepEqual(connections.at(-1), [92, 10])
  assert.equal(syncs, 1)
  Date.now.mock.mockImplementation(() => now + 1800000)
  assert.equal((await live.currentEvent(3)).eventId, 92)
  assert.equal(syncs, 2)
})
