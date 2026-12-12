const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')
const { setTimeout: delay } = require('node:timers/promises')
const { test } = require('node:test')
const { App } = require('koishi')
const { pack } = require('msgpackr')
const { apply, Config } = require('../lib')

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
