import { WebSocket, type RawData } from 'ws'

export const DEFAULT_CUTOFF_WATCH_URL = 'http://localhost:8791'

export interface CutoffPoint {
  server: number
  eventId: number
  tier: number
  time: number
  pt: number
}

export interface CutoffManagerEndpoints {
  wsUrl: string
  httpBaseUrl: string
}

export interface CutoffManagerRealtimeOptions {
  heartbeatIntervalMs?: number
  handshakeTimeoutMs?: number
  maxPayloadBytes?: number
  onOpen?: () => void
  onState?: (state: string) => void
}

interface ActiveConnection {
  socket: WebSocket
  awaitingPong: boolean
  heartbeatTimer?: NodeJS.Timeout
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000
const DEFAULT_MAX_PAYLOAD_BYTES = 8 * 1024 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isValidServerId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export function resolveCutoffManagerEndpoints(rawUrl: string | undefined): CutoffManagerEndpoints | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  let wsProtocol: string
  let httpProtocol: string
  if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
    wsProtocol = 'wss:'
    httpProtocol = 'https:'
  } else if (parsed.protocol === 'http:' || parsed.protocol === 'ws:') {
    wsProtocol = 'ws:'
    httpProtocol = 'http:'
  } else {
    return null
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  let wsPath: string
  let httpBasePath: string
  if (normalizedPath.endsWith('/api/ws')) {
    wsPath = normalizedPath
    httpBasePath = normalizedPath.slice(0, -'/api/ws'.length)
  } else if (normalizedPath.endsWith('/ws')) {
    wsPath = normalizedPath
    httpBasePath = normalizedPath.slice(0, -'/ws'.length)
  } else {
    wsPath = `${normalizedPath}/api/ws`
    httpBasePath = normalizedPath
  }

  return {
    wsUrl: `${wsProtocol}//${parsed.host}${wsPath}${parsed.search}`,
    httpBaseUrl: `${httpProtocol}//${parsed.host}${httpBasePath}`,
  }
}

function sortCutoffPoints(points: Iterable<CutoffPoint>): CutoffPoint[] {
  return [...points].sort((a, b) => a.server - b.server || a.eventId - b.eventId || a.tier - b.tier)
}

function readUserPoints(
  target: Map<string, CutoffPoint>,
  users: unknown,
  server: number,
  eventId: number,
  fetchedAt: number,
): void {
  if (!Array.isArray(users)) return
  for (const user of users) {
    if (!isPlainObject(user)) continue
    const tier = user.ranking
    const pt = user.point
    if (!isPositiveSafeInt(tier) || !isPositiveSafeInt(pt)) continue
    const key = `${server}:${eventId}:${tier}`
    const prev = target.get(key)
    if (!prev || fetchedAt > prev.time || (fetchedAt === prev.time && pt > prev.pt)) {
      target.set(key, { server, eventId, tier, time: fetchedAt, pt })
    }
  }
}

export function extractCutoffPointsFromScoreUpdate(message: unknown): CutoffPoint[] {
  if (!isPlainObject(message) || message.type !== 'score_update') return []
  const best = new Map<string, CutoffPoint>()

  if (Array.isArray(message.latestSnapshots)) {
    for (const snap of message.latestSnapshots) {
      if (!isPlainObject(snap)) continue
      if (snap.targetType !== 'event') continue
      if (snap.songId !== undefined && snap.songId !== null && snap.songId !== 0) continue
      const { server, eventId, fetchedAt } = snap
      if (!isValidServerId(server) || !isPositiveSafeInt(eventId) || !isPositiveSafeInt(fetchedAt)) continue
      readUserPoints(best, snap.borderUsers, server, eventId, fetchedAt)
      readUserPoints(best, snap.topUsers, server, eventId, fetchedAt)
    }
  }

  if (Array.isArray(message.cutoffPoints)) {
    for (const point of message.cutoffPoints) {
      if (!isPlainObject(point)) continue
      if (point.targetType !== 'event') continue
      if (point.songId !== undefined && point.songId !== null && point.songId !== 0) continue
      const { server, eventId, tier, time, ep } = point
      if (
        !isValidServerId(server)
        || !isPositiveSafeInt(eventId)
        || !isPositiveSafeInt(tier)
        || !isPositiveSafeInt(time)
        || !isPositiveSafeInt(ep)
      ) {
        continue
      }
      const key = `${server}:${eventId}:${tier}`
      const prev = best.get(key)
      if (!prev || time > prev.time || (time === prev.time && ep >= prev.pt)) {
        best.set(key, { server, eventId, tier, time, pt: ep })
      }
    }
  }

  return sortCutoffPoints(best.values())
}

export function extractCutoffPointsFromLatestRaw(data: unknown): CutoffPoint[] {
  if (!isPlainObject(data)) return []
  if (data.ok !== true || data.type !== 'event') return []
  const { server, eventId, fetchedAt } = data
  if (!isValidServerId(server) || !isPositiveSafeInt(eventId) || !isPositiveSafeInt(fetchedAt)) return []

  const best = new Map<string, CutoffPoint>()
  readUserPoints(best, data.borderUsers, server, eventId, fetchedAt)
  readUserPoints(best, data.topUsers, server, eventId, fetchedAt)
  return sortCutoffPoints(best.values())
}

function parseJsonFrame(data: RawData): Record<string, unknown> | null {
  try {
    const buffer = Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.isBuffer(data)
        ? data
        : Buffer.from(data)
    const parsed = JSON.parse(buffer.toString('utf8'))
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

export class CutoffManagerRealtime {
  private targetUrl?: string
  private active?: ActiveConnection
  private reconnectTimer?: NodeJS.Timeout
  private retries = 0
  private readonly heartbeatIntervalMs: number
  private readonly handshakeTimeoutMs: number
  private readonly maxPayloadBytes: number

  constructor(
    private readonly onPoints: (points: CutoffPoint[]) => void,
    private readonly options: CutoffManagerRealtimeOptions = {},
  ) {
    this.heartbeatIntervalMs = Math.max(50, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS)
    this.handshakeTimeoutMs = Math.max(50, options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS)
    this.maxPayloadBytes = Math.max(1024, options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES)
  }

  connect(wsUrl: string): void {
    const trimmed = typeof wsUrl === 'string' ? wsUrl.trim() : ''
    if (!/^wss?:\/\//i.test(trimmed)) {
      this.stop()
      return
    }
    if (this.targetUrl === trimmed) return
    this.disconnect()
    this.targetUrl = trimmed
    this.retries = 0
    this.open()
  }

  stop(): void {
    if (!this.targetUrl && !this.active && !this.reconnectTimer) return
    this.targetUrl = undefined
    this.disconnect()
    this.report('已停止')
  }

  private report(state: string): void {
    try {
      this.options.onState?.(state)
    } catch {}
  }

  private disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    const connection = this.active
    if (!connection) return
    this.active = undefined
    if (connection.heartbeatTimer) {
      clearInterval(connection.heartbeatTimer)
      connection.heartbeatTimer = undefined
    }
    if (connection.socket.readyState !== WebSocket.CLOSED) {
      try {
        connection.socket.terminate()
      } catch {}
    }
  }

  private reconnect(connection: ActiveConnection | undefined, reason: string): void {
    if (!this.targetUrl || this.active !== connection) return
    this.disconnect()
    const seconds = Math.min(30, 2 ** Math.min(this.retries++, 5))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.open()
    }, seconds * 1000)
    this.reconnectTimer.unref?.()
    this.report(`${reason}，${seconds} 秒后重连`)
  }

  private open(): void {
    if (!this.targetUrl) return
    let socket: WebSocket
    try {
      socket = new WebSocket(this.targetUrl, {
        handshakeTimeout: this.handshakeTimeoutMs,
        maxPayload: this.maxPayloadBytes,
      })
    } catch {
      this.reconnect(undefined, '连接失败')
      return
    }

    const connection: ActiveConnection = { socket, awaitingPong: false }
    this.active = connection

    socket.on('error', () => {
      this.reconnect(connection, '连接异常')
    })
    socket.on('close', () => {
      this.reconnect(connection, '连接断开')
    })
    socket.on('pong', () => {
      if (this.active === connection) {
        connection.awaitingPong = false
      }
    })
    socket.on('open', () => {
      if (this.active !== connection) return
      this.retries = 0
      connection.awaitingPong = false
      connection.heartbeatTimer = setInterval(() => {
        if (this.active !== connection) return
        if (connection.awaitingPong) {
          this.reconnect(connection, '心跳超时')
          return
        }
        connection.awaitingPong = true
        try {
          connection.socket.send(JSON.stringify({ type: 'ping' }), (err) => {
            if (err) this.reconnect(connection, '心跳发送失败')
          })
        } catch {
          this.reconnect(connection, '心跳发送失败')
        }
      }, this.heartbeatIntervalMs)
      connection.heartbeatTimer.unref?.()
      this.report('已连接')
      try {
        this.options.onOpen?.()
      } catch {}
    })
    socket.on('message', (data) => {
      if (this.active !== connection) return
      const msg = parseJsonFrame(data)
      if (!msg) return
      const type = msg.type
      if (
        type === 'hello'
        || type === 'pong'
        || type === 'presence'
        || type === 'score_update'
        || type === 'cache_cleared'
      ) {
        connection.awaitingPong = false
      }
      if (type !== 'score_update') return
      const points = extractCutoffPointsFromScoreUpdate(msg)
      if (!points.length) return
      try {
        this.onPoints(points)
      } catch {}
    })
  }
}
