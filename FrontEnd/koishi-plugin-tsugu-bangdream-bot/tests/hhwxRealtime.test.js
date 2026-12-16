const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const axios = require('axios')
const ws = require('ws')
const { HhwxRealtime, HHWX_SUPABASE_URL, HHWX_PUBLISHABLE_KEY } = require('../lib/api/hhwxRealtime')

const token = 'mock-private-token'
const time = 1_800_000_000_000

function snapshot(revision, eventId = 321) {
  return {
    schemaVersion: 1, server: 'cn', namespace: 'events', targetId: eventId, revision,
    publishedAt: time, sampleId: `cn:events:${eventId}:${time}`,
    event: [[100, time - 1, 10000 + revision], [1000, time, 5000, 1]],
  }
}

class Socket extends EventEmitter {
  sent = []
  send(data) { this.sent.push(JSON.parse(data)) }
  terminate() { this.closed = true; this.emit('close') }
  frame(frame) { this.emit('message', Buffer.from(JSON.stringify(frame))) }
  reply({ topic, ref } = this.sent[0], status = 'ok') {
    this.frame({ topic, ref, event: 'phx_reply', payload: { status, response: { reason: token } } })
  }
  broadcast(payload, topic = this.sent[0].topic) {
    this.frame({ topic, event: 'broadcast', payload: { type: 'broadcast', event: 'cutoff_snapshot', payload } })
  }
}

function setup(t, onPoints) {
  const sockets = [], requests = [], received = [], states = []
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  t.mock.method(ws, 'WebSocket', function (url) {
    const socket = new Socket()
    socket.url = url
    sockets.push(socket)
    return socket
  })
  t.mock.method(axios, 'get', (url, options) => new Promise((resolve, reject) => {
    requests.push({ url, options, reject, finish: payload => resolve({ data: payload ? [{ payload }] : [] }) })
  }))
  const client = new HhwxRealtime(onPoints ?? (points => received.push(points)), state => states.push(state))
  t.after(() => client.stop())
  client.connect(321, token, 20)
  const [socket] = sockets
  socket.emit('open')
  return { client, socket, sockets, requests, received, states }
}

test('HHWX orders early broadcasts by revision and forwards repeated snapshots but not older versions', async t => {
  const { client, socket, sockets, requests, received } = setup(t)
  client.connect(321, token, 20)
  assert.equal(sockets.length, 1)
  assert.equal(socket.url, `${HHWX_SUPABASE_URL.replace('https:', 'wss:')}/realtime/v1/websocket?apikey=${HHWX_PUBLISHABLE_KEY}&vsn=1.0.0`)
  const [join] = socket.sent
  assert.equal(join.topic, 'realtime:bandori:cutoff:cn:events:321')
  assert.equal(join.event, 'phx_join')
  assert.equal(join.payload.config.private, true)
  assert.equal(join.payload.access_token, token)
  assert.equal(join.ref, join.join_ref)
  socket.reply({ ...join, ref: 'unrelated' })
  assert.equal(requests.length, 0)
  socket.reply()
  socket.reply()
  assert.ok(client.activity.joinedAt)
  assert.equal(client.activity.broadcastAt, 0)
  assert.equal(requests.length, 1)
  const { url, options, finish } = requests[0]
  assert.equal(url, `${HHWX_SUPABASE_URL}/rest/v1/bandori_tracker_latest`)
  assert.deepEqual(options.headers, { apikey: HHWX_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` })
  assert.deepEqual(options.params, { select: 'payload', server: 'eq.cn', namespace: 'eq.events', target_id: 'eq.321' })
  socket.broadcast(snapshot(4))
  socket.broadcast(snapshot(2))
  assert.ok(client.activity.broadcastAt)
  assert.equal(client.activity.snapshotAt, 0)
  assert.deepEqual(received, [])
  finish(snapshot(3))
  await Promise.resolve()
  assert.ok(client.activity.snapshotAt)
  socket.broadcast(snapshot(4))
  socket.broadcast(snapshot(1))
  assert.deepEqual(received.map(points => points[0].pt), [10002, 10003, 10004, 10004])
  assert.deepEqual(received[3], received[2])
  assert.deepEqual(received[2], [
    { server: 3, eventId: 321, tier: 100, time: time - 1, pt: 10004 },
    { server: 3, eventId: 321, tier: 1000, time, pt: 5000 },
  ])
})

test('HHWX ignores malformed, misdirected and non-event data without advancing the revision', async t => {
  const { socket, requests, received } = setup(t)
  socket.reply()
  requests[0].finish(snapshot(10, 322))
  await Promise.resolve()
  socket.emit('message', Buffer.from('invalid JSON'))
  socket.broadcast(null)
  socket.broadcast(snapshot(10), 'realtime:bandori:cutoff:cn:events:999')
  for (const invalid of [
    { server: 'jp' }, { namespace: 'monthly' }, { period: '2026-12' }, { schemaVersion: 2 },
    { revision: 1.5 }, { publishedAt: -1 }, { sampleId: 'bad' }, { monthly: [[20, time, 1]] },
    { event: [] }, { event: [[20, time, 90], [20, time, 80]] }, { event: [[20, time, 0]] },
    { event: [[20, time, 80, 0]] }, { event: [[20, time + 1, 80]] }, { event: [[20, time, '80']] },
  ]) socket.broadcast({ ...snapshot(10), ...invalid })
  socket.broadcast(snapshot(1))
  assert.equal(received.length, 1)
  assert.equal(received[0][0].pt, 10001)
})

test('HHWX keeps broadcasting during snapshot retries and isolates callback and request errors', async t => {
  const points = []
  const { socket, requests, states } = setup(t, data => {
    if (data[0].pt === 10002) throw new Error(token)
    points.push(data[0].pt)
  })
  socket.reply()
  socket.broadcast(snapshot(1))
  requests[0].reject(new Error(token))
  await Promise.resolve()
  assert.deepEqual(points, [10001])
  t.mock.timers.tick(1000)
  socket.broadcast(snapshot(2))
  socket.broadcast(snapshot(3))
  requests[1].finish(snapshot(1))
  await Promise.resolve()
  assert.deepEqual(points, [10001, 10003])
  assert.ok(!states.join().includes(token))
})

test('HHWX detects a missed heartbeat and reconnects once, preserving the revision across connections', async t => {
  const { client, socket, sockets, requests, received, states } = setup(t)
  socket.reply()
  requests[0].finish(snapshot(5))
  await Promise.resolve()
  t.mock.timers.tick(20000)
  const beat = socket.sent[1]
  assert.equal(beat.event, 'heartbeat')
  assert.equal(beat.topic, 'phoenix')
  socket.reply(beat)
  assert.ok(client.activity.heartbeatAt)
  t.mock.timers.tick(20000)
  assert.equal(socket.sent[2].event, 'heartbeat')
  socket.reply(beat)
  t.mock.timers.tick(20000)
  assert.ok(socket.closed)
  assert.equal(client.activity.heartbeatAt, 0)
  assert.match(states.at(-1), /心跳超时/)
  socket.emit('error', new Error(token))
  client.connect(321, token, 20)
  t.mock.timers.tick(1000)
  assert.equal(sockets.length, 2)
  sockets[1].emit('open')
  sockets[1].reply()
  requests[1].finish(snapshot(4))
  await Promise.resolve()
  sockets[1].broadcast(snapshot(6))
  assert.deepEqual(received.map(points => points[0].pt), [10005, 10006])
})

test('HHWX retains broadcasts when the channel closes during snapshot loading', async t => {
  const { socket, sockets, requests, received } = setup(t)
  socket.reply()
  socket.broadcast(snapshot(2))
  socket.broadcast(snapshot(1))
  socket.frame({ topic: socket.sent[0].topic, event: 'phx_close', payload: {} })
  assert.ok(requests[0].options.signal.aborted)
  requests[0].finish(snapshot(3))
  await Promise.resolve()
  assert.deepEqual(received.map(points => points[0].pt), [10001, 10002])
  t.mock.timers.tick(1000)
  assert.equal(sockets.length, 2)
})

test('HHWX rejects stale responses and broadcasts after changing credentials, switching events and stopping', async t => {
  const { client, socket, sockets, requests, received } = setup(t)
  socket.reply()
  client.connect(321, 'replacement', 20)
  assert.ok(requests[0].options.signal.aborted)
  sockets[1].emit('open')
  assert.equal(sockets[1].sent[0].payload.access_token, 'replacement')
  sockets[1].reply()
  requests[0].finish(snapshot(9))
  requests[1].finish(snapshot(7))
  await Promise.resolve()
  client.connect(322, 'replacement', 15)
  sockets[1].broadcast(snapshot(10))
  sockets[2].emit('open')
  sockets[2].reply()
  requests[2].finish(snapshot(1, 322))
  await Promise.resolve()
  assert.deepEqual(received.map(points => points[0].eventId), [321, 322])
  client.stop()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 3)
  client.connect(322, 'replacement', 15)
  assert.equal(sockets.length, 4)
})

test('HHWX backs off on failed joins, hides server errors and cancels scheduled reconnects on stop', t => {
  const { client, socket, sockets, requests, states } = setup(t)
  socket.reply(undefined, 'error')
  assert.ok(!states.join().includes(token))
  assert.ok(socket.closed)
  assert.equal(requests.length, 0)
  t.mock.timers.tick(1000)
  sockets[1].emit('open')
  t.mock.timers.tick(10000)
  assert.match(states.at(-1), /订阅超时/)
  t.mock.timers.tick(1000)
  assert.equal(sockets.length, 2)
  client.stop()
  t.mock.timers.tick(60000)
  assert.equal(sockets.length, 2)
})
