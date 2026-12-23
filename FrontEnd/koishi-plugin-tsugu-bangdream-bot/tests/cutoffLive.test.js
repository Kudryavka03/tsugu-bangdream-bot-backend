const test = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { WebSocketServer } = require('ws')
const { Database } = require('koishi')
const { SQLiteDriver } = require('@minatojs/driver-sqlite')
const { CutoffLive, DEFAULT_CUTOFF_WATCH_URL, cutoffLiveConfigSchema } = require('../lib/cutoffLive')
const { registerCutoffWatch } = require('../lib/cutoffWatch')
const { createTsuguHttpPool } = require('../lib/api/tsuguHttp')

async function waitFor(fn, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fn()) return
    await delay(15)
  }
  throw new Error('Timed out waiting for condition')
}

async function createMockBackend(t, getRows, onLatest) {
  const calls = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : undefined })
    if (req.url === '/currentEvents') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'success', data: getRows() }))
      return
    }
    if (req.url === '/cutoffCache/latest') {
      const value = onLatest ? onLatest(JSON.parse(raw)) : null
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'success', data: value }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections?.()
  })
  return { url: `http://127.0.0.1:${server.address().port}`, calls }
}

async function createMockCutoffManager(t, onLatestRaw) {
  const rawCalls = []
  const clients = new Set()
  const server = createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1')
    if (parsed.pathname === '/api/bandori/latest/raw') {
      const serverParam = Number(parsed.searchParams.get('server'))
      const eventParam = Number(parsed.searchParams.get('event'))
      const tierParam = parsed.searchParams.get('tier')
      rawCalls.push({
        server: serverParam,
        event: eventParam,
        tier: tierParam === null ? undefined : Number(tierParam),
        type: parsed.searchParams.get('type'),
      })
      const payload = onLatestRaw ? onLatestRaw(rawCalls.at(-1)) : null
      if (!payload) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
      return
    }
    res.writeHead(404)
    res.end()
  })
  const wss = new WebSocketServer({ server, path: '/api/ws' })
  wss.on('connection', socket => {
    clients.add(socket)
    socket.send(JSON.stringify({ type: 'hello', online: clients.size, serverTime: Date.now(), version: '1.0.0' }))
    socket.on('message', raw => {
      try {
        const msg = JSON.parse(raw.toString())
        if (msg?.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', time: Date.now(), online: clients.size }))
        }
      } catch {}
    })
    socket.on('close', () => clients.delete(socket))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    for (const c of clients) c.terminate()
    wss.close()
    server.close()
    server.closeAllConnections?.()
  })
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    rawCalls,
    clients,
    broadcast(msg) {
      const payload = JSON.stringify(msg)
      for (const c of clients) {
        if (c.readyState === 1) c.send(payload)
      }
    },
  }
}

async function createWatchHarness(t, live) {
  const database = new Database()
  database.ctx.baseDir = process.cwd()
  await database.connect(SQLiteDriver, { path: ':memory:' })
  const messages = []
  const bot = {
    platform: 'test',
    selfId: 'bot',
    async sendPrivateMessage(id, body) {
      messages.push([id, body])
    },
  }
  let cleanup
  const watch = registerCutoffWatch(
    { database, model: database, bots: [bot], on(event, fn) { if (event === 'dispose') cleanup = fn } },
    live,
    async (_, name) => name === 'jp' ? 0 : 3,
  )
  t.after(async () => {
    cleanup?.()
    live.stop()
    await database.stopAll()
  })
  return { watch, bot, messages }
}

test('cutoffLiveConfigSchema defaults cutoffWatchUrl to http://localhost:8791 and removes legacy fields', () => {
  const parsed = cutoffLiveConfigSchema({})
  assert.equal(DEFAULT_CUTOFF_WATCH_URL, 'http://localhost:8791')
  assert.equal(parsed.cutoffWatchUrl, 'http://localhost:8791')
  assert.equal('cutoffDashboardPort' in parsed, false)
  assert.equal('cutoffWriteToken' in parsed, false)
})

test('WS score_update delivers multi-server alerts without polling or forwarding, filters invalid items and deduplicates', async t => {
  const now = Date.now()
  const cnEvent = { eventId: 332, startAt: now - 60_000, endAt: now + 600_000 }
  const jpEvent = { eventId: 350, startAt: now - 60_000, endAt: now + 600_000 }
  const rows = Array.from({ length: 5 }, (_, server) => ({
    server,
    current: server === 3 ? cnEvent : server === 0 ? jpEvent : null,
    next: null,
  }))
  const backend = await createMockBackend(t, () => rows, () => null)
  const manager = await createMockCutoffManager(t, () => null)
  const pool = createTsuguHttpPool({ httpKeepWarm: false })
  t.after(() => pool.dispose())

  const live = new CutoffLive({ backendUrl: backend.url, cutoffWatchUrl: manager.url }, pool)
  const { watch, bot, messages } = await createWatchHarness(t, live)
  live.start()
  await waitFor(() => manager.clients.size === 1)

  await watch.start({ platform: 'test', userId: 'alice', isDirect: true, bot }, '1000', '380w', 'cn')
  await watch.start({ platform: 'test', userId: 'bob', isDirect: true, bot }, '500', '200w', 'jp')
  assert.equal(messages.length, 0)

  const sampleTime = Date.now() - 100
  manager.broadcast({
    type: 'score_update',
    cutoffPoints: [
      { server: 3, targetType: 'song', eventId: 332, songId: 0, tier: 1000, time: sampleTime, ep: 9999999 },
      { server: 3, targetType: 'monthly', eventId: 332, songId: 0, tier: 1000, time: sampleTime, ep: 9999999 },
      { server: 3, targetType: 'event', eventId: 999, songId: 0, tier: 1000, time: sampleTime, ep: 9999999 },
      { server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 1000, time: cnEvent.startAt - 10, ep: 9999999 },
    ],
  })
  await delay(50)
  assert.equal(messages.length, 0)

  const update = {
    type: 'score_update',
    cutoffPoints: [
      { server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 1000, time: sampleTime, ep: 3800001 },
      { server: 0, targetType: 'event', eventId: 350, songId: 0, tier: 500, time: sampleTime, ep: 2000005 },
    ],
  }
  manager.broadcast(update)
  manager.broadcast(update)
  await waitFor(() => messages.length === 2)
  await delay(50)
  assert.equal(messages.length, 2)
  assert.match(messages.find(([u]) => u === 'alice')[1], /国服 T1000.*3800001 pt/)
  assert.match(messages.find(([u]) => u === 'bob')[1], /日服 T500.*2000005 pt/)
  assert.equal(backend.calls.some(c => c.url === '/cutoffCache/append'), false)
})

test('latest() prefers fresh WS cache, then CutoffManager latest/raw, then Tsugu backend fallback', async t => {
  const now = Date.now()
  const cnEvent = { eventId: 332, startAt: now - 60_000, endAt: now + 600_000 }
  const rows = Array.from({ length: 5 }, (_, server) => ({
    server,
    current: server === 3 ? cnEvent : null,
    next: null,
  }))
  const backendLatestCalls = []
  const backend = await createMockBackend(t, () => rows, body => {
    backendLatestCalls.push(body)
    return { time: now - 1000, pt: 150000 }
  })
  let rawMode = 'ok'
  const manager = await createMockCutoffManager(t, query => {
    if (rawMode === '404') return null
    if (query.tier === 500) {
      return {
        ok: true,
        type: 'event',
        server: 3,
        eventId: 332,
        fetchedAt: now - 2000,
        topUsers: [],
        borderUsers: [{ ranking: 500, point: 250000 }],
      }
    }
    return null
  })
  const pool = createTsuguHttpPool({ httpKeepWarm: false })
  t.after(() => pool.dispose())

  const live = new CutoffLive({ backendUrl: backend.url, cutoffWatchUrl: manager.url }, pool)
  t.after(() => live.stop())
  live.start()
  await waitFor(() => manager.clients.size === 1)

  // 1. CutoffManager /latest/raw hit for T500
  const fromRaw = await live.latest(3, 332, 500)
  assert.deepEqual(fromRaw, { time: now - 2000, pt: 250000 })
  assert.equal(backendLatestCalls.length, 0)

  // 2. Fresh WS cache hit for T500 (no extra HTTP call)
  const rawCallsBefore = manager.rawCalls.length
  const fromCache = await live.latest(3, 332, 500)
  assert.deepEqual(fromCache, { time: now - 2000, pt: 250000 })
  assert.equal(manager.rawCalls.length, rawCallsBefore)
  assert.equal(backendLatestCalls.length, 0)

  // 3. CutoffManager 404 for T1000 -> fallback to Tsugu backend /cutoffCache/latest
  rawMode = '404'
  const fromBackend = await live.latest(3, 332, 1000)
  assert.deepEqual(fromBackend, { time: now - 1000, pt: 150000 })
  assert.equal(backendLatestCalls.length, 1)
  assert.deepEqual(backendLatestCalls[0], { mainServer: 3, eventId: 332, tier: 1000 })
})

test('on WS open, syncLatestSnapshots pulls CutoffManager latest/raw and triggers crossed alerts', async t => {
  const now = Date.now()
  const cnEvent = { eventId: 332, startAt: now - 60_000, endAt: now + 600_000 }
  const rows = Array.from({ length: 5 }, (_, server) => ({
    server,
    current: server === 3 ? cnEvent : null,
    next: null,
  }))
  const backend = await createMockBackend(t, () => rows, () => null)
  let returnSnapshot = false
  const manager = await createMockCutoffManager(t, query => {
    if (!returnSnapshot || query.server !== 3 || query.event !== 332) return null
    return {
      ok: true,
      type: 'event',
      server: 3,
      eventId: 332,
      fetchedAt: Date.now() - 500,
      topUsers: [],
      borderUsers: [{ ranking: 1000, point: 4000000 }],
    }
  })
  const pool = createTsuguHttpPool({ httpKeepWarm: false })
  t.after(() => pool.dispose())

  const live = new CutoffLive({ backendUrl: backend.url, cutoffWatchUrl: manager.url }, pool)
  const { watch, bot, messages } = await createWatchHarness(t, live)
  await watch.start({ platform: 'test', userId: 'alice', isDirect: true, bot }, '1000', '380w', 'cn')
  assert.equal(messages.length, 0)

  returnSnapshot = true
  live.start()
  await waitFor(() => messages.length === 1)
  assert.match(messages[0][1], /国服 T1000.*4000000 pt/)
})

test('empty cutoffWatchUrl disables WS and uses backend /cutoffCache/latest only', async t => {
  const now = Date.now()
  const cnEvent = { eventId: 332, startAt: now - 60_000, endAt: now + 600_000 }
  const rows = Array.from({ length: 5 }, (_, server) => ({
    server,
    current: server === 3 ? cnEvent : null,
    next: null,
  }))
  const backend = await createMockBackend(t, () => rows, () => ({ time: now - 500, pt: 123456 }))
  const manager = await createMockCutoffManager(t, () => ({
    ok: true,
    type: 'event',
    server: 3,
    eventId: 332,
    fetchedAt: now - 100,
    topUsers: [],
    borderUsers: [{ ranking: 1000, point: 999999 }],
  }))
  const pool = createTsuguHttpPool({ httpKeepWarm: false })
  t.after(() => pool.dispose())

  const live = new CutoffLive({ backendUrl: backend.url, cutoffWatchUrl: '' }, pool)
  t.after(() => live.stop())
  live.start()
  await delay(50)
  assert.equal(manager.clients.size, 0)
  assert.deepEqual(await live.latest(3, 332, 1000), { time: now - 500, pt: 123456 })
  assert.equal(manager.rawCalls.length, 0)
})
