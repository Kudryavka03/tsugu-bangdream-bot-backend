const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const ws = require('ws')
const {
  CutoffManagerRealtime,
  DEFAULT_CUTOFF_WATCH_URL,
  extractCutoffPointsFromLatestRaw,
  extractCutoffPointsFromScoreUpdate,
  isLoopbackUrl,
  resolveCutoffManagerEndpoints,
} = require('../lib/api/cutoffManagerRealtime')

const time = 1_800_000_000_000

class FakeSocket extends EventEmitter {
  sent = []
  readyState = ws.WebSocket.OPEN
  send(data, cb) {
    this.sent.push(JSON.parse(data))
    cb?.()
  }
  terminate() {
    this.closed = true
    this.readyState = ws.WebSocket.CLOSED
    this.emit('close')
  }
  frame(payload) {
    this.emit('message', Buffer.from(JSON.stringify(payload)))
  }
}

function setup(t, options = {}) {
  const sockets = []
  const received = []
  const states = []
  let openCount = 0
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  t.mock.method(ws, 'WebSocket', function (url) {
    const socket = new FakeSocket()
    socket.url = url
    sockets.push(socket)
    return socket
  })
  const client = new CutoffManagerRealtime(
    points => received.push(points),
    {
      heartbeatIntervalMs: 25_000,
      onOpen: () => { openCount++ },
      onState: state => states.push(state),
      ...options,
    },
  )
  t.after(() => client.stop())
  return { client, sockets, received, states, getOpenCount: () => openCount }
}

test('resolveCutoffManagerEndpoints normalizes http, https, ws, wss, paths and invalid values', () => {
  assert.equal(DEFAULT_CUTOFF_WATCH_URL, 'http://localhost:8791')
  assert.deepEqual(resolveCutoffManagerEndpoints('http://localhost:8791'), {
    wsUrl: 'ws://localhost:8791/api/ws',
    httpBaseUrl: 'http://localhost:8791',
  })
  assert.deepEqual(resolveCutoffManagerEndpoints('http://localhost:8791/'), {
    wsUrl: 'ws://localhost:8791/api/ws',
    httpBaseUrl: 'http://localhost:8791',
  })
  assert.deepEqual(resolveCutoffManagerEndpoints('https://cutoff.example.com/sub/'), {
    wsUrl: 'wss://cutoff.example.com/sub/api/ws',
    httpBaseUrl: 'https://cutoff.example.com/sub',
  })
  assert.deepEqual(resolveCutoffManagerEndpoints('ws://127.0.0.1:8791/api/ws?foo=1'), {
    wsUrl: 'ws://127.0.0.1:8791/api/ws?foo=1',
    httpBaseUrl: 'http://127.0.0.1:8791',
  })
  assert.deepEqual(resolveCutoffManagerEndpoints('wss://cutoff.example.com/ws'), {
    wsUrl: 'wss://cutoff.example.com/ws',
    httpBaseUrl: 'https://cutoff.example.com',
  })
  assert.deepEqual(resolveCutoffManagerEndpoints('http://127.0.0.1:8791/api/ws'), {
    wsUrl: 'ws://127.0.0.1:8791/api/ws',
    httpBaseUrl: 'http://127.0.0.1:8791',
  })
  assert.equal(resolveCutoffManagerEndpoints(''), null)
  assert.equal(resolveCutoffManagerEndpoints('   '), null)
  assert.equal(resolveCutoffManagerEndpoints(undefined), null)
  assert.equal(resolveCutoffManagerEndpoints('not-a-url'), null)
  assert.equal(resolveCutoffManagerEndpoints('ftp://localhost:8791'), null)

  assert.equal(isLoopbackUrl('http://localhost:8791'), true)
  assert.equal(isLoopbackUrl('http://127.0.0.1:8791'), true)
  assert.equal(isLoopbackUrl('http://[::1]:8791'), true)
  assert.equal(isLoopbackUrl('https://cutoff.example.com'), false)
})

test('extractCutoffPointsFromScoreUpdate reads event cutoffPoints and snapshots across servers and skips non-event rows', () => {
  const points = extractCutoffPointsFromScoreUpdate({
    type: 'score_update',
    cutoffPoints: [
      { server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 1000, time, ep: 120000 },
      { server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 1000, time: time + 1000, ep: 125000 },
      { server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 1000, time: time - 1000, ep: 999999 },
      { server: 0, targetType: 'event', eventId: 350, songId: 0, tier: 500, time, ep: 50000 },
      { server: 3, targetType: 'song', eventId: 332, songId: 0, tier: 100, time, ep: 88888 },
      { server: 3, targetType: 'event', eventId: 332, songId: 123, tier: 100, time, ep: 88888 },
      { server: 3, targetType: 'monthly', eventId: 22, songId: 0, tier: 100, time, ep: 88888 },
      { server: 5, targetType: 'event', eventId: 332, songId: 0, tier: 100, time, ep: 88888 },
      { server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 100, time, ep: 0 },
    ],
    latestSnapshots: [
      {
        server: 3,
        targetType: 'event',
        eventId: 332,
        songId: 0,
        fetchedAt: time + 500,
        topUsers: [{ ranking: 1, point: 900000 }],
        borderUsers: [{ ranking: 100, point: 300000 }, { ranking: 1000, point: 121000 }],
      },
      {
        server: 3,
        targetType: 'song',
        eventId: 332,
        songId: 700,
        fetchedAt: time + 500,
        borderUsers: [{ ranking: 100, point: 777777 }],
      },
    ],
  })

  assert.deepEqual(points, [
    { server: 0, eventId: 350, tier: 500, time, pt: 50000 },
    { server: 3, eventId: 332, tier: 1, time: time + 500, pt: 900000 },
    { server: 3, eventId: 332, tier: 100, time: time + 500, pt: 300000 },
    { server: 3, eventId: 332, tier: 1000, time: time + 1000, pt: 125000 },
  ])

  assert.deepEqual(extractCutoffPointsFromScoreUpdate({ type: 'presence', online: 1 }), [])
  assert.deepEqual(extractCutoffPointsFromScoreUpdate(null), [])
})

test('extractCutoffPointsFromLatestRaw validates envelope and extracts deduplicated event tiers', () => {
  const points = extractCutoffPointsFromLatestRaw({
    ok: true,
    type: 'event',
    server: 3,
    eventId: 332,
    fetchedAt: time,
    topUsers: [{ ranking: 1, point: 800000 }, { ranking: 0, point: 10 }],
    borderUsers: [
      { ranking: 100, point: 200000 },
      { ranking: 100, point: 210000 },
      { ranking: 500, point: -1 },
    ],
  })
  assert.deepEqual(points, [
    { server: 3, eventId: 332, tier: 1, time, pt: 800000 },
    { server: 3, eventId: 332, tier: 100, time, pt: 210000 },
  ])
  assert.deepEqual(extractCutoffPointsFromLatestRaw({ ok: false, type: 'event', server: 3, eventId: 332, fetchedAt: time }), [])
  assert.deepEqual(extractCutoffPointsFromLatestRaw({ ok: true, type: 'monthly', server: 3, eventId: 22, fetchedAt: time, borderUsers: [{ ranking: 100, point: 100 }] }), [])
})

test('CutoffManagerRealtime sends ping/pong heartbeats, delivers score_update, reconnects with backoff, and stops cleanly', (t) => {
  const { client, sockets, received, states, getOpenCount } = setup(t)
  client.connect('ws://localhost:8791/api/ws')
  client.connect('ws://localhost:8791/api/ws')
  assert.equal(sockets.length, 1)

  const first = sockets[0]
  first.emit('open')
  assert.equal(getOpenCount(), 1)
  assert.equal(states.at(-1), '已连接')

  first.frame({ type: 'hello', online: 1, serverTime: time, version: '1.0.0' })
  first.frame({
    type: 'score_update',
    cutoffPoints: [{ server: 3, targetType: 'event', eventId: 332, songId: 0, tier: 1000, time, ep: 321000 }],
  })
  assert.deepEqual(received, [[{ server: 3, eventId: 332, tier: 1000, time, pt: 321000 }]])

  t.mock.timers.tick(25_000)
  assert.deepEqual(first.sent, [{ type: 'ping' }])
  first.frame({ type: 'pong', time: time + 1000, online: 1 })

  t.mock.timers.tick(25_000)
  assert.deepEqual(first.sent, [{ type: 'ping' }, { type: 'ping' }])
  // Missed pong triggers disconnect and 1s reconnect backoff.
  t.mock.timers.tick(25_000)
  assert.equal(first.closed, true)
  assert.match(states.at(-1), /心跳超时.*1 秒后重连/)

  t.mock.timers.tick(1000)
  assert.equal(sockets.length, 2)
  const second = sockets[1]
  second.emit('error', new Error('boom'))
  assert.match(states.at(-1), /连接异常.*2 秒后重连/)
  t.mock.timers.tick(2000)
  assert.equal(sockets.length, 3)

  const third = sockets[2]
  third.emit('open')
  assert.equal(getOpenCount(), 2)
  third.emit('close')
  assert.match(states.at(-1), /连接断开.*1 秒后重连/)

  client.stop()
  t.mock.timers.tick(60_000)
  assert.equal(sockets.length, 3)
  assert.equal(states.at(-1), '已停止')
})
