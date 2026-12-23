import { Logger, Schema, type Context } from 'koishi'
import {
  CutoffManagerRealtime,
  DEFAULT_CUTOFF_WATCH_URL,
  extractCutoffPointsFromLatestRaw,
  isLoopbackUrl,
  resolveCutoffManagerEndpoints,
  type CutoffManagerEndpoints,
  type CutoffPoint,
} from './api/cutoffManagerRealtime'
import { createTsuguHttpPool, getTsuguHttpClient } from './api/tsuguHttp'
import { Server, tierListOfServer } from './config'
import { isServer } from './types/Server'

export { DEFAULT_CUTOFF_WATCH_URL }

export interface CutoffLiveConfig {
  cutoffWatchUrl?: string
}

export const cutoffLiveConfigSchema = Schema.object({
  cutoffWatchUrl: Schema.string().default(DEFAULT_CUTOFF_WATCH_URL)
    .description('CutoffManager 盯线地址，默认 http://localhost:8791（通过 /api/ws 接收实时档线推送）。留空则关闭 WebSocket 推送，仅按轮询查询后端。'),
}).description('实时档线与盯线')

type Config = CutoffLiveConfig & { backendUrl: string }
type EventWindow = { eventId: number, startAt: number, endAt: number }
type Schedule = { server: number, current: EventWindow | null, next: EventWindow | null }
type Reading = { time: number, pt: number }

const syncInterval = 30 * 60_000
const scheduleTickInterval = 60_000
const wsFreshnessMs = 300_000
const latestRawTimeoutMs = 6_000
const logger = new Logger('tsugu-cutoff')
const positive = (value: number) => Number.isSafeInteger(value) && value > 0

function isSchedule(rows: Schedule[]) {
  return Array.isArray(rows) && rows.length === 5 && [0, 1, 2, 3, 4].every(server => {
    const row = rows.find(r => r?.server === server)
    return row && [row.current, row.next].every(e => e === null ||
      (e && positive(e.eventId) && positive(e.startAt) && positive(e.endAt) && e.endAt > e.startAt))
  })
}

function active(row: Schedule | undefined, now: number) {
  return [row?.next, row?.current].find(e => e && e.startAt <= now && now < e.endAt) ?? null
}

function readingKey(server: number, eventId: number, tier: number) {
  return `${server}:${eventId}:${tier}`
}

export class CutoffLive {
  private schedule: Schedule[] = []
  private fetchAfter = 0
  private fetching?: Promise<void>
  private syncing?: Promise<void>
  private scheduleError = ''
  private listeners = new Set<(point: CutoffPoint) => void>()
  private readings = new Map<string, CutoffPoint>()
  private transport: CutoffManagerRealtime
  private readonly endpoints: CutoffManagerEndpoints | null
  private readonly backend: string
  private readonly controller = new AbortController()
  private timer?: NodeJS.Timeout
  private connectedOnce = false
  private warnedDisconnect = false

  constructor(
    config: Config,
    private readonly pool: Pick<ReturnType<typeof createTsuguHttpPool>, 'run'>,
  ) {
    this.backend = (config.backendUrl ?? '').trim().replace(/\/+$/, '')
    const rawWatchUrl = config.cutoffWatchUrl === undefined ? DEFAULT_CUTOFF_WATCH_URL : config.cutoffWatchUrl
    this.endpoints = resolveCutoffManagerEndpoints(rawWatchUrl)
    if (rawWatchUrl?.trim() && !this.endpoints) {
      logger.warn('盯线地址无效，已跳过 WebSocket 推送：%s', rawWatchUrl)
    }
    this.transport = new CutoffManagerRealtime(
      points => this.receive(points),
      {
        onOpen: () => void this.syncLatestSnapshots(),
        onState: state => this.handleState(state),
      },
    )
  }

  start() {
    if (this.controller.signal.aborted) return
    this.timer = setInterval(() => void this.ensureSchedule(), scheduleTickInterval)
    this.timer.unref?.()
    void this.ensureSchedule()
    if (this.endpoints) {
      this.transport.connect(this.endpoints.wsUrl)
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    this.controller.abort()
    this.listeners.clear()
    this.transport.stop()
  }

  private handleState(state: string) {
    if (this.controller.signal.aborted || state === '已停止') return
    if (state === '已连接') {
      logger.info(this.connectedOnce ? 'CutoffManager 盯线 WebSocket 已重连：%s' : 'CutoffManager 盯线 WebSocket 已连接：%s', this.endpoints?.wsUrl)
      this.connectedOnce = true
      this.warnedDisconnect = false
      return
    }
    if (!this.warnedDisconnect) {
      this.warnedDisconnect = true
      logger.warn('CutoffManager 盯线 WebSocket %s', state)
    }
  }

  private event(server: number) {
    return active(this.schedule.find(row => row.server === server), Date.now())
  }

  private pruneReadings() {
    const allowed = new Set<string>()
    for (const row of this.schedule) {
      if (row.current) allowed.add(`${row.server}:${row.current.eventId}`)
      if (row.next) allowed.add(`${row.server}:${row.next.eventId}`)
    }
    for (const [key, point] of this.readings) {
      if (!allowed.has(`${point.server}:${point.eventId}`)) {
        this.readings.delete(key)
      }
    }
  }

  private async ensureSchedule() {
    if (this.fetching) return this.fetching
    if (!this.backend || Date.now() < this.fetchAfter || this.controller.signal.aborted) return
    const startedAt = Date.now()
    this.fetching = this.pool.run(async () => {
      try {
        const { data } = await getTsuguHttpClient().get(this.backend + '/currentEvents', {
          timeout: 10_000, signal: this.controller.signal,
        })
        if (data?.status !== 'success' || !isSchedule(data.data)) throw new Error()
        this.schedule = data.data
        this.fetchAfter = startedAt + syncInterval
        this.scheduleError = ''
        this.pruneReadings()
      } catch {
        this.scheduleError = '活动时间同步失败，请检查 Tsugu 后端，1 分钟后重试'
        this.fetchAfter = startedAt + scheduleTickInterval
      }
    }).finally(() => { this.fetching = undefined })
    return this.fetching
  }

  async currentEvent(server: number) {
    await this.ensureSchedule()
    if (!this.schedule.length && this.scheduleError) throw new Error(this.scheduleError)
    return this.event(server)
  }

  onPoint(listener: (point: CutoffPoint) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private async fetchLatestRaw(server: number, eventId: number, tier?: number): Promise<CutoffPoint[]> {
    if (!this.endpoints || this.controller.signal.aborted) return []
    const params = new URLSearchParams({
      server: String(server),
      type: 'event',
      event: String(eventId),
    })
    if (tier !== undefined) params.set('tier', String(tier))
    const url = `${this.endpoints.httpBaseUrl}/api/bandori/latest/raw?${params.toString()}`
    const response = await this.pool.run(() => getTsuguHttpClient().get(url, {
      timeout: latestRawTimeoutMs,
      signal: this.controller.signal,
      validateStatus: code => code === 200 || code === 404,
      ...(isLoopbackUrl(this.endpoints!.httpBaseUrl) ? { proxy: false as const } : {}),
    }))
    if (response.status !== 200) return []
    return extractCutoffPointsFromLatestRaw(response.data)
  }

  private syncLatestSnapshots() {
    if (this.syncing) return this.syncing
    if (!this.endpoints || this.controller.signal.aborted) return
    this.syncing = (async () => {
      if (this.backend) {
        try {
          await this.ensureSchedule()
        } catch {}
      }
      if (this.controller.signal.aborted) return
      const tasks: Promise<void>[] = []
      for (const server of [0, 1, 2, 3, 4]) {
        const current = this.event(server)
        if (!current) continue
        tasks.push((async () => {
          try {
            const points = await this.fetchLatestRaw(server, current.eventId)
            if (points.length) this.receive(points)
          } catch {}
        })())
      }
      await Promise.all(tasks)
    })().finally(() => { this.syncing = undefined })
    return this.syncing
  }

  async latest(server: number, eventId: number, tier: number): Promise<Reading | null> {
    const current = await this.currentEvent(server)
    if (current?.eventId !== eventId) return null

    const now = Date.now()
    const key = readingKey(server, eventId, tier)
    const cached = this.readings.get(key)
    const live = cached
      && cached.eventId === eventId
      && cached.time >= current.startAt
      && cached.time <= now
      && cached.time < current.endAt
      ? cached
      : null
    if (live && now - live.time < wsFreshnessMs) {
      return { time: live.time, pt: live.pt }
    }

    if (this.endpoints) {
      try {
        const points = await this.fetchLatestRaw(server, eventId, tier)
        const matched = points.find(p => p.server === server && p.eventId === eventId && p.tier === tier)
        if (matched) {
          const checkNow = Date.now()
          if (matched.time >= current.startAt && matched.time <= checkNow && matched.time < current.endAt) {
            if (!live || matched.time > live.time || (matched.time === live.time && matched.pt > live.pt)) {
              this.readings.set(key, matched)
              return { time: matched.time, pt: matched.pt }
            }
            return { time: live.time, pt: live.pt }
          }
        }
      } catch {}
    }

    if (!this.backend) {
      return live ? { time: live.time, pt: live.pt } : null
    }

    const { data } = await this.pool.run(() => getTsuguHttpClient().post(this.backend + '/cutoffCache/latest',
      { mainServer: server, eventId, tier }, { timeout: 15_000, signal: this.controller.signal }))
    if (data?.status !== 'success') throw new Error('读取档线缓存失败')
    const value = data.data
    if (!value || !positive(value.pt) || !positive(value.time) || value.time < current.startAt
      || value.time > Date.now() || value.time >= current.endAt || (live && value.time <= live.time)) {
      return live ? { time: live.time, pt: live.pt } : null
    }
    return { time: value.time, pt: value.pt }
  }

  private receive(points: CutoffPoint[]) {
    if (this.controller.signal.aborted) return
    const now = Date.now()
    const hasSchedule = this.schedule.length > 0
    for (const point of points) {
      const { server, eventId, time, pt, tier } = point
      if (!isServer(server) || !positive(eventId) || !positive(time) || !positive(pt) || time > now) continue
      const tiers = tierListOfServer[Server[server]]
      if (!tiers?.includes(tier)) continue

      const current = this.event(server)
      if (hasSchedule && (!current || current.eventId !== eventId || time < current.startAt || time >= current.endAt)) {
        continue
      }

      const key = readingKey(server, eventId, tier)
      const previous = this.readings.get(key)
      const newer = !previous || time > previous.time || (time === previous.time && pt > previous.pt)
      if (newer) {
        this.readings.set(key, point)
      }
      if (current && current.eventId === eventId && time >= current.startAt && time < current.endAt && newer) {
        for (const listener of this.listeners) {
          try {
            listener(point)
          } catch {}
        }
      }
    }
  }
}

export function registerCutoffLive(ctx: Context, config: Config, pool: ReturnType<typeof createTsuguHttpPool>) {
  const live = new CutoffLive(config, pool)
  ctx.on?.('ready', () => { live.start() })
  ctx.on?.('dispose', () => { live.stop() })
  return live
}
