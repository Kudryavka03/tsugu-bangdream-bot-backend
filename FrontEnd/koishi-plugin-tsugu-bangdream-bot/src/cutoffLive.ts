import { join } from 'node:path'
import { Logger, Schema, type Context } from 'koishi'
import { HhwxRealtime } from './api/hhwxRealtime'
import { createTsuguHttpPool, getTsuguHttpClient } from './api/tsuguHttp'
import { Server, tierListOfServer } from './config'
import { CutoffSession } from './cutoffSession'
import { startCutoffDashboard } from './cutoffDashboard'

export interface CutoffLiveConfig {
  cutoffDashboardPort?: number
  cutoffWriteToken?: string
}

export const cutoffLiveConfigSchema = Schema.object({
  cutoffDashboardPort: Schema.natural().max(65535).default(32224)
    .description('本机管理首页端口。默认 http://127.0.0.1:32224/ ，可设置 HHWX 登录凭据、活动 ID 和心跳。填 0 关闭首页。'),
  cutoffWriteToken: Schema.string().role('secret')
    .description('写入自建后端档线缓存的口令，与后端 CUTOFF_WRITE_TOKEN 一致。未设口令仅向本机后端写入。不要填 HHWX 登录凭据。'),
}).description('实时档线与盯线')

type Config = CutoffLiveConfig & { backendUrl: string }
type EventWindow = { eventId: number, startAt: number, endAt: number }
type Schedule = { server: number, current: EventWindow | null, next: EventWindow | null }
type Reading = { time: number, pt: number }
type Point = Reading & { server: number, eventId: number, tier: number }
const syncInterval = 30 * 60_000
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

export class CutoffLive {
  readonly session: CutoffSession
  private schedule: Schedule[] = []
  private fetchedAt = 0
  private fetchAfter = 0
  private fetching?: Promise<void>
  private scheduleError = ''
  private listeners = new Set<(point: Point) => void>()
  private readings = new Map<number, Point>()
  private writes = new Map<number, Promise<void>>()
  private written = new Map<number, number>()
  private transport: HhwxRealtime
  private connection = '等待登录'
  private target: number | null = null
  private lastWrite = 0
  private writeError = ''
  private readonly backend: string
  private readonly allowWrite: boolean
  private readonly controller = new AbortController()
  private timer?: NodeJS.Timeout

  constructor(private readonly config: Config, filename: string,
    private readonly pool: Pick<ReturnType<typeof createTsuguHttpPool>, 'run'>) {
    this.backend = config.backendUrl.replace(/\/+$/, '')
    this.session = new CutoffSession(filename)
    this.allowWrite = Boolean(config.cutoffWriteToken) ||
      ['localhost', '127.0.0.1', '[::1]'].includes(new URL(this.backend).hostname)
    this.transport = new HhwxRealtime(points => this.receive(points), state => { this.connection = state })
  }

  async start() {
    await this.session.load()
    if (this.controller.signal.aborted) return
    this.timer = setInterval(() => this.tick(), 15_000)
    this.tick()
  }

  stop() {
    clearInterval(this.timer)
    this.controller.abort()
    this.listeners.clear()
    this.transport.stop()
  }

  private tick() {
    void this.ensureSchedule()
    void this.session.autoRefresh().then(() => this.reconcile())
    this.reconcile()
  }

  private event(server: number) {
    return active(this.schedule.find(row => row.server === server), Date.now())
  }

  private async ensureSchedule() {
    if (this.fetching) return this.fetching
    if (Date.now() < this.fetchAfter || this.controller.signal.aborted) return
    const startedAt = Date.now()
    this.fetching = this.pool.run(async () => {
      try {
        const { data } = await getTsuguHttpClient().get(this.backend + '/currentEvents', {
          timeout: 10_000, signal: this.controller.signal,
        })
        if (data?.status !== 'success' || !isSchedule(data.data)) throw new Error()
        this.schedule = data.data
        this.fetchedAt = Date.now()
        this.fetchAfter = startedAt + syncInterval
        this.scheduleError = ''
      } catch {
        this.scheduleError = '活动时间同步失败，请检查 Tsugu 后端，1 分钟后重试'
        this.fetchAfter = startedAt + 60_000
      }
    }).finally(() => { this.fetching = undefined; this.reconcile() })
    return this.fetching
  }

  async currentEvent(server: number) {
    await this.ensureSchedule()
    if (!this.schedule.length && this.scheduleError) throw new Error(this.scheduleError)
    return this.event(server)
  }

  onPoint(listener: (point: Point) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async latest(server: number, eventId: number, tier: number): Promise<Reading | null> {
    const current = await this.currentEvent(server)
    if (current?.eventId !== eventId) return null
    const point = server === Server.cn ? this.readings.get(tier) : undefined
    const live = point?.eventId === eventId && point.time >= current.startAt ? point : null
    if (live && Date.now() - live.time < 300_000) return live
    const { data } = await this.pool.run(() => getTsuguHttpClient().post(this.backend + '/cutoffCache/latest',
      { mainServer: server, eventId, tier }, { timeout: 15_000, signal: this.controller.signal }))
    if (data?.status !== 'success') throw new Error('读取档线缓存失败')
    const value = data.data
    if (!value || !positive(value.pt) || !positive(value.time) || value.time < current.startAt
      || value.time > Date.now() || value.time >= current.endAt || (live && value.time <= live.time)) return live
    return { time: value.time, pt: value.pt }
  }

  async change(action: 'settings' | 'refresh' | 'clear', input: object) {
    try {
      if (action === 'refresh') await this.session.refresh()
      else await this.session.configure(input, action === 'clear')
    } finally {
      this.tick()
    }
  }

  private reconcile() {
    if (this.controller.signal.aborted) return
    const { enabled, autoEvent, eventId, expiresAt, heartbeatSeconds } = this.session.status
    const selected = autoEvent ? this.event(Server.cn)?.eventId ?? null : eventId
    const target = enabled ? selected : null
    if (target !== this.target || !expiresAt) {
      this.readings.clear()
      this.written.clear()
      this.lastWrite = 0
      this.writeError = ''
    }
    this.target = target
    const token = this.session.activeToken
    if (token && target) {
      this.transport.connect(target, token, heartbeatSeconds)
    } else {
      this.transport.stop()
      this.connection = !enabled ? '已暂停' : !token ? (expiresAt ? '登录已过期' : '等待登录')
        : !this.schedule.length ? '等待活动时间' : '国服休活中'
    }
  }

  private receive(points: Point[]) {
    const current = this.event(Server.cn)
    for (const point of points) {
      const { eventId, time, pt, tier } = point
      if (eventId !== this.target || time > Date.now() || !tierListOfServer.cn.includes(tier)) continue
      const previous = this.readings.get(tier)
      if (previous && (time <= previous.time || pt < previous.pt)) continue
      this.readings.set(tier, point)
      // 手选非当期活动只供查看，不能触发当期提醒或写入后端。
      if (!current || current.eventId !== eventId || time < current.startAt || time >= current.endAt) continue
      for (const listener of this.listeners) listener(point)
      if (!this.allowWrite) continue
      const pending = (this.writes.get(tier) ?? Promise.resolve())
        .then(() => this.write(point))
        .finally(() => { if (this.writes.get(tier) === pending) this.writes.delete(tier) })
      this.writes.set(tier, pending)
    }
  }

  private async write({ server, eventId, tier, time, pt }: Point) {
    if (this.controller.signal.aborted || !this.session.activeToken || this.target !== eventId || this.event(server)?.eventId !== eventId
      || this.written.get(tier) === pt) return
    try {
      const token = this.config.cutoffWriteToken
      const response = await this.pool.run(() => getTsuguHttpClient().post(this.backend + '/cutoffCache/append',
        { mainServer: server, eventId, tier, time, pt }, {
          headers: token ? { Authorization: 'Bearer ' + token } : undefined,
          maxRedirects: 0, timeout: 10_000, signal: this.controller.signal, validateStatus: code => code === 200 || code === 409,
        }))
      if (this.target !== eventId) return
      // 后端已有相同或更新的分数时，无需再次写入这次采样。
      if (response.status === 409) {
        this.written.set(tier, pt)
        return
      }
      if (response.data?.status !== 'success') throw new Error()
      this.written.set(tier, pt)
      this.lastWrite = Date.now()
      this.writeError = ''
    } catch {
      this.writeError = '写入失败，请检查后端地址和写入口令'
    }
  }

  status() {
    const now = Date.now()
    return {
      ...this.session.status, connection: this.connection, target: this.target, activity: this.transport.activity,
      events: this.schedule.map(row => ({ server: row.server, current: active(row, now) })),
      fetchedAt: this.fetchedAt, scheduleError: this.scheduleError,
      readings: [...this.readings.values()].sort((a, b) => a.tier - b.tier),
      lastWrite: this.lastWrite, writeError: this.allowWrite ? this.writeError : '未配置远程写入口令，仅在插件内接收',
    }
  }
}

export function registerCutoffLive(ctx: Context, config: Config, pool: ReturnType<typeof createTsuguHttpPool>) {
  const live = new CutoffLive(config, join(ctx.baseDir || process.cwd(), 'data/tsugu-cutoff/session.json'), pool)
  let dashboard: ReturnType<typeof startCutoffDashboard>
  let disposed = false
  ctx.on?.('ready', async () => {
    await live.start()
    if (!disposed && config.cutoffDashboardPort) dashboard = startCutoffDashboard(config.cutoffDashboardPort, live, logger)
  })
  ctx.on?.('dispose', () => {
    disposed = true
    dashboard?.close()
    live.stop()
  })
  return live
}
