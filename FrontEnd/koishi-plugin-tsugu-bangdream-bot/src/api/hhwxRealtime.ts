import axios from 'axios'
import { WebSocket, type RawData } from 'ws'
import { Server } from '../types/Server'

export const HHWX_SUPABASE_URL = 'https://zovvzerptkmowenkkxpm.supabase.co'
export const HHWX_PUBLISHABLE_KEY = 'sb_publishable_7mZeApr20bs36Xw1Is3h9g_kBiomUkn'

const SOCKET_URL = HHWX_SUPABASE_URL.replace(/^https:/, 'wss:')
  + `/realtime/v1/websocket?apikey=${HHWX_PUBLISHABLE_KEY}&vsn=1.0.0`
const TIMEOUT = 10_000
const JOIN_REF = '1'

type CutoffPoint = { server: number, eventId: number, tier: number, time: number, pt: number }
type Snapshot = { revision: number, points: CutoffPoint[] }
type Subscription = { eventId: number, accessToken: string, heartbeatSeconds: number }

interface Connection {
  socket: WebSocket
  topic: string
  request: AbortController
  pending?: Snapshot[]
  joinTimer?: NodeJS.Timeout
  heartbeatTimer?: NodeJS.Timeout
  heartbeatRef?: string
  snapshotRetry?: NodeJS.Timeout
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function readSnapshot(data: unknown, eventId: number): Snapshot | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return
  const { schemaVersion, server, namespace, targetId, period, sampleId, publishedAt, revision, event, monthly }
    = data as Record<string, unknown>
  if (schemaVersion !== 1 || server !== 'cn' || namespace !== 'events' || targetId !== eventId || period !== undefined) return
  if (!positiveInteger(revision) || !positiveInteger(publishedAt) || sampleId !== `cn:events:${eventId}:${publishedAt}`) return
  if (monthly !== undefined && (!Array.isArray(monthly) || monthly.length)) return
  if (!Array.isArray(event) || !event.length) return

  // HHWX 的 event 记录为 [档位, 毫秒时间, EP, 可选标记]，按档位严格递增。歌曲榜单不参与活动档线。
  const points: CutoffPoint[] = []
  let previousTier = 0
  for (const row of event) {
    if (!Array.isArray(row) || (row.length !== 3 && row.length !== 4) || !row.every(positiveInteger)) return
    const [tier, time, pt] = row
    if (tier <= previousTier || time > publishedAt) return
    previousTier = tier
    points.push({ server: Server.cn, eventId, tier, time, pt })
  }
  return { revision, points }
}

function readFrame(data: RawData) {
  try {
    if (Array.isArray(data)) data = Buffer.concat(data)
    return JSON.parse((Buffer.isBuffer(data) ? data : Buffer.from(data)).toString())
  } catch {
    return undefined
  }
}

export class HhwxRealtime {
  private subscription?: Subscription
  private active?: Connection
  private revision = 0
  private retries = 0
  private reconnectTimer?: NodeJS.Timeout
  private times = { joinedAt: 0, heartbeatAt: 0, snapshotAt: 0, broadcastAt: 0 }

  get activity() {
    return { ...this.times }
  }

  constructor(
    private readonly onPoints: (points: CutoffPoint[]) => void,
    private readonly onState: (state: string) => void,
  ) {}

  connect(eventId: number, accessToken: string, heartbeatSeconds: number): void {
    if (!positiveInteger(eventId) || typeof accessToken !== 'string' || !accessToken.trim()) {
      this.stop()
      return this.report('缺少有效的国服活动编号或登录凭据')
    }
    accessToken = accessToken.trim()
    heartbeatSeconds = positiveInteger(heartbeatSeconds) ? Math.min(25, heartbeatSeconds) : 20
    const previous = this.subscription
    if (previous?.eventId === eventId && previous.accessToken === accessToken && previous.heartbeatSeconds === heartbeatSeconds) return
    this.disconnect()
    if (previous?.eventId !== eventId) this.revision = 0
    this.subscription = { eventId, accessToken, heartbeatSeconds }
    this.retries = 0
    this.open()
  }

  stop(): void {
    if (!this.subscription) return
    this.subscription = undefined
    this.disconnect()
    this.report('已停止')
  }

  private report(state: string) {
    // 不向上层传递可能包含登录凭据的请求对象、错误详情或服务端消息。
    try { this.onState(state) } catch {}
  }

  private disconnect() {
    clearTimeout(this.reconnectTimer)
    this.times = { joinedAt: 0, heartbeatAt: 0, snapshotAt: 0, broadcastAt: 0 }
    const connection = this.active
    if (!connection) return
    this.active = undefined
    clearTimeout(connection.joinTimer)
    clearTimeout(connection.snapshotRetry)
    clearInterval(connection.heartbeatTimer)
    connection.request.abort()
    if (connection.socket.readyState !== WebSocket.CLOSED) connection.socket.terminate()
  }

  private reconnect(connection: Connection | undefined, reason: string) {
    if (!this.subscription || this.active !== connection) return
    // 已订阅但快照尚未返回时断线，仍保留这段时间收到的广播。
    if (connection?.heartbeatTimer && connection.pending) {
      this.flush(connection, connection.pending)
      if (connection !== this.active) return
    }
    this.disconnect()
    const seconds = Math.min(30, 2 ** this.retries++)
    this.reconnectTimer = setTimeout(() => this.open(), seconds * 1000)
    this.report(`${reason}，${seconds} 秒后重连`)
  }

  private open() {
    if (!this.subscription) return
    const { eventId, accessToken } = this.subscription
    let socket: WebSocket
    try {
      socket = new WebSocket(SOCKET_URL, { handshakeTimeout: TIMEOUT, maxPayload: 1_048_576 })
    } catch {
      return this.reconnect(undefined, '连接失败')
    }
    const topic = `realtime:bandori:cutoff:cn:events:${eventId}`
    const connection: Connection = { socket, topic, request: new AbortController(), pending: [] }
    this.active = connection
    socket.on('error', () => this.reconnect(connection, '连接异常'))
    socket.on('close', () => this.reconnect(connection, '连接断开'))
    socket.on('open', () => {
      if (connection !== this.active) return
      connection.joinTimer = setTimeout(() => this.reconnect(connection, '订阅超时'), TIMEOUT)
      this.send(connection, {
        topic, event: 'phx_join', ref: JOIN_REF, join_ref: JOIN_REF,
        payload: {
          access_token: accessToken,
          config: {
            private: true, broadcast: { ack: false, self: false },
            presence: { enabled: false, key: '' }, postgres_changes: [],
          },
        },
      })
    })
    socket.on('message', (data) => {
      if (connection === this.active) this.receive(connection, data)
    })
    this.report(`正在连接国服活动 ${eventId}`)
  }

  private send(connection: Connection, message: object) {
    try {
      connection.socket.send(JSON.stringify(message), error => {
        if (error) this.reconnect(connection, '消息发送失败')
      })
    } catch {
      this.reconnect(connection, '消息发送失败')
    }
  }

  private receive(connection: Connection, data: RawData) {
    const frame = readFrame(data)
    if (!frame) return
    const { topic, event, ref, payload } = frame
    if (topic === 'phoenix' && event === 'phx_reply' && connection.heartbeatRef && ref === connection.heartbeatRef) {
      if (payload?.status === 'ok') {
        connection.heartbeatRef = undefined
        this.times.heartbeatAt = Date.now()
      } else this.reconnect(connection, '心跳异常')
      return
    }
    if (topic !== connection.topic) return
    if (event === 'phx_error' || event === 'phx_close' || (event === 'system' && payload?.status === 'error')) {
      return this.reconnect(connection, '订阅中断')
    }
    if (event === 'phx_reply' && ref === JOIN_REF && !connection.heartbeatTimer) {
      if (payload?.status !== 'ok') return this.reconnect(connection, '订阅失败，请检查登录状态')
      clearTimeout(connection.joinTimer)
      this.times.joinedAt = Date.now()
      this.retries = 0
      let sequence = 1
      connection.heartbeatTimer = setInterval(() => {
        if (connection.heartbeatRef) return this.reconnect(connection, '心跳超时')
        connection.heartbeatRef = String(++sequence)
        this.send(connection, { topic: 'phoenix', event: 'heartbeat', ref: connection.heartbeatRef, payload: {} })
      }, this.subscription.heartbeatSeconds * 1000)
      void this.loadSnapshot(connection)
      this.report(`已订阅国服活动 ${this.subscription.eventId}`)
    }
    if (event !== 'broadcast' || payload?.event !== 'cutoff_snapshot') return
    const snapshot = readSnapshot(payload.payload, this.subscription.eventId)
    if (!snapshot) return
    this.times.broadcastAt = Date.now()
    if (connection.pending) connection.pending.push(snapshot)
    else this.deliver(connection, snapshot)
  }

  private async loadSnapshot(connection: Connection, attempt = 0) {
    const { eventId, accessToken } = this.subscription
    const pending = connection.pending ?? []
    try {
      const { data } = await axios.get(`${HHWX_SUPABASE_URL}/rest/v1/bandori_tracker_latest`, {
        headers: { apikey: HHWX_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
        params: { select: 'payload', server: 'eq.cn', namespace: 'eq.events', target_id: `eq.${eventId}` },
        timeout: TIMEOUT, signal: connection.request.signal, maxRedirects: 0, maxContentLength: 1_048_576,
      })
      if (connection !== this.active) return
      const snapshot = Array.isArray(data) && data.length === 1 && readSnapshot(data[0]?.payload, eventId)
      if (snapshot) {
        this.times.snapshotAt = Date.now()
        pending.push(snapshot)
      }
      if (attempt) this.report(`已订阅国服活动 ${eventId}`)
    } catch {
      if (connection !== this.active) return
      if (attempt < 3) {
        connection.snapshotRetry = setTimeout(() => void this.loadSnapshot(connection, attempt + 1), 1000 * 2 ** attempt)
      }
      this.report('读取快照失败，继续接收实时广播')
    }
    // 先订阅再查询。查询期间可能收到更新，按版本合并。首次查询失败也要放行广播。
    this.flush(connection, pending)
  }

  private flush(connection: Connection, pending: Snapshot[]) {
    connection.pending = undefined
    for (const snapshot of pending.sort((a, b) => a.revision - b.revision)) this.deliver(connection, snapshot)
  }

  private deliver(connection: Connection, { revision, points }: Snapshot) {
    // 同版本的快照也要逐次交给写入队列，只丢弃已经过时的版本。
    if (this.active !== connection || revision < this.revision) return
    this.revision = revision
    try {
      this.onPoints(points)
    } catch {
      this.report('处理档线数据失败')
    }
  }
}
