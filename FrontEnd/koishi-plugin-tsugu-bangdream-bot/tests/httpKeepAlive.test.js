const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { App } = require('koishi')
const { pack } = require('msgpackr')
const { apply, Config } = require('../lib')
const { createTsuguHttpPool, getTsuguHttpClient } = require('../lib/api/tsuguHttp')

test('Koishi commands share the configured connection pool across backend and remote database requests', async (t) => {
  const requests = []
  let active = 0
  let peak = 0
  const backend = http.createServer({ keepAliveTimeout: 10_000 }, async (req, res) => {
    active++
    peak = Math.max(peak, active)
    req.resume()
    requests.push({ path: req.url, port: req.socket.remotePort })
    await delay(25)
    active--

    if (req.url === '/user/getUserData') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ status: 'success', data: { mainServer: 3 } }))
    } else {
      res.end(pack([{ type: 'text', text: 'fixture response' }]))
    }
  })
  backend.listen(0, '127.0.0.1')
  t.after(() => {
    backend.close()
    backend.closeAllConnections()
  })
  await once(backend, 'listening')

  const app = new App()
  const cleanups = []
  const backendUrl = `http://127.0.0.1:${backend.address().port}`
  t.after(() => cleanups.forEach(dispose => dispose()))
  apply({
    command: app.command.bind(app),
    model: { extend() {} },
    middleware() {},
    before() {},
    on(event, callback) { if (event === 'dispose') cleanups.push(callback) },
  }, Config({
    backendUrl, RemoteDBUrl: backendUrl, RemoteDBSwitch: true,
    plateListenerHost: '127.0.0.1', plateListenerPort: 0,
    httpMaxSockets: 1, httpMaxFreeSockets: 1,
  }))

  const session = { platform: 'onebot', userId: 'user' }
  function run(name, args) {
    const command = app.$commander.get(name)
    return command.execute({ ...command.parse(args), session })
  }

  assert.deepEqual(await run('查卡面', '1399'), ['fixture response'])
  assert.deepEqual(await run('火罐计算', '10 2 1'), ['fixture response'])
  assert.deepEqual(requests.map(({ path }) => path), ['/getCardIllustration', '/user/getUserData', '/calcFireBonus'])
  await Promise.all([run('查卡面', '1400'), run('查卡面', '1401')])
  assert.equal(peak, 1)
  assert.equal(new Set(requests.map(({ port }) => port)).size, 1)
})

test('startKeepWarm pre-warms immediately, keeps one TCP connection alive past httpFreeSocketTimeoutMs and reconnects if dropped', async (t) => {
  const openSockets = new Set()
  const requests = []
  const backend = http.createServer({ keepAliveTimeout: 5_000 }, (req, res) => {
    req.resume()
    requests.push({ method: req.method, url: req.url, port: req.socket.remotePort })
    if (req.method === 'HEAD' && req.url === '/currentEvents') {
      res.writeHead(204, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  backend.on('connection', (socket) => {
    openSockets.add(socket)
    socket.on('close', () => openSockets.delete(socket))
  })
  backend.listen(0, '127.0.0.1')
  t.after(() => {
    backend.close()
    backend.closeAllConnections()
  })
  await once(backend, 'listening')

  const backendUrl = `http://127.0.0.1:${backend.address().port}`
  const pool = createTsuguHttpPool({
    httpKeepAlive: true,
    httpKeepWarm: true,
    httpFreeSocketTimeoutMs: 120,
    httpMaxSockets: 2,
    httpMaxFreeSockets: 2,
  })
  t.after(() => pool.dispose())

  pool.startKeepWarm([backendUrl, `${backendUrl}/`], 40)
  await delay(300)

  const headRequests = requests.filter((r) => r.method === 'HEAD' && r.url === '/currentEvents')
  assert.ok(headRequests.length >= 2)
  assert.equal(new Set(requests.map((r) => r.port)).size, 1)
  const initialPort = requests[0].port

  await pool.run(() => getTsuguHttpClient().post(`${backendUrl}/searchCard`, { text: '1' }))
  assert.equal(requests.at(-1).method, 'POST')
  assert.equal(requests.at(-1).port, initialPort)
  assert.equal(new Set(requests.map((r) => r.port)).size, 1)

  for (const socket of openSockets) socket.destroy()
  await delay(100)

  const portsAfterDrop = [...new Set(requests.map((r) => r.port))]
  assert.equal(portsAfterDrop.length, 2)
  assert.equal(requests.at(-1).method, 'HEAD')
  assert.notEqual(requests.at(-1).port, initialPort)

  pool.dispose()
  await delay(20)
  const countAfterDispose = requests.length
  await delay(100)
  assert.equal(requests.length, countAfterDispose)
})

test('httpKeepWarm switch in Config controls warm-up on Koishi ready', async (t) => {
  assert.equal(Config({}).httpKeepWarm, true)
  assert.equal(Config({ httpKeepWarm: false }).httpKeepWarm, false)

  const requests = []
  const backend = http.createServer({ keepAliveTimeout: 5_000 }, (req, res) => {
    req.resume()
    requests.push({ method: req.method, url: req.url })
    res.writeHead(204)
    res.end()
  })
  backend.listen(0, '127.0.0.1')
  t.after(() => {
    backend.close()
    backend.closeAllConnections()
  })
  await once(backend, 'listening')

  const app = new App()
  const readyCallbacks = []
  const disposeCallbacks = []
  t.after(() => disposeCallbacks.forEach((fn) => fn()))
  apply({
    command: app.command.bind(app),
    model: { extend() {} },
    middleware() {},
    before() {},
    on(event, callback) {
      if (event === 'ready') readyCallbacks.push(callback)
      if (event === 'dispose') disposeCallbacks.push(callback)
    },
  }, Config({
    backendUrl: `http://127.0.0.1:${backend.address().port}`,
    httpKeepWarm: false,
    plateListenerHost: '127.0.0.1',
    plateListenerPort: 0,
    cutoffDashboardPort: 0,
  }))

  for (const fn of readyCallbacks) await fn()
  await delay(80)
  assert.equal(requests.filter((r) => r.method === 'HEAD').length, 0)
})
