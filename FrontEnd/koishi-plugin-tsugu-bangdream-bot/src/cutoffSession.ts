import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import axios from 'axios'
import { HHWX_PUBLISHABLE_KEY, HHWX_SUPABASE_URL } from './api/hhwxRealtime'

const defaults = {
  enabled: true, autoEvent: true, eventId: null as number | null, heartbeatSeconds: 20,
  autoRefresh: true, accessToken: '', refreshToken: '',
}

type Settings = typeof defaults

function claimsOf(token: string) {
  const parts = token.split('.')
  if (parts.length !== 3) return
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString())
  } catch {}
}

// 本地只判断用途并读取有效期，签名和权限由 HHWX 的 Supabase 项目校验。
function expiry(token: string): number {
  if (!token) return 0
  const claims = claimsOf(token)
  if (claims?.iss === 'hhwx-chat' || claims?.aud === 'hhwx-chat') {
    throw new Error('这是 HHWX 聊天令牌。档线需要 Supabase 登录会话的 Access Token。')
  }
  if (claims?.iss !== HHWX_SUPABASE_URL + '/auth/v1'
    || !Number.isSafeInteger(claims.exp) || claims.exp <= 0 || claims.exp >= 8640000000000) {
    throw new Error('请填写 HHWX 登录后的 Access Token（JWT）')
  }
  return claims.exp * 1000
}

function parseSettings(input: Partial<Settings>, previous: Settings): Settings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('设置格式错误')
  const { enabled, autoRefresh, autoEvent, heartbeatSeconds, eventId } = { ...previous, ...input }
  if (![enabled, autoRefresh, autoEvent].every(flag => typeof flag === 'boolean')) throw new Error('开关值无效')
  if (!Number.isSafeInteger(heartbeatSeconds) || heartbeatSeconds < 1 || heartbeatSeconds > 25) {
    throw new Error('心跳间隔须为 1 至 25 秒的整数')
  }
  if ((!autoEvent || eventId != null) && (!Number.isSafeInteger(eventId) || eventId < 1 || eventId > 2147483647)) {
    throw new Error('请填写正确的活动 ID')
  }
  function token(value: unknown) {
    if (value === undefined) return ''
    if (typeof value !== 'string' || value.length > 16384 || /\s/.test(value.trim())) throw new Error('Token 格式错误')
    return value.trim()
  }
  const access = token(input.accessToken)
  const refresh = token(input.refreshToken)
  if (refresh && claimsOf(refresh)?.iss) throw new Error('Refresh Token 一栏不能填入登录 JWT 或聊天令牌')
  // 替换登录凭据时不可将两个会话的令牌拼在一起，留空两项则保留原会话。
  const accessToken = access || (refresh ? '' : previous.accessToken)
  const refreshToken = refresh || (access ? '' : previous.refreshToken)
  expiry(accessToken)
  return { enabled, autoRefresh, autoEvent, heartbeatSeconds, eventId, accessToken, refreshToken }
}

export class CutoffSession {
  private settings = { ...defaults }
  private pending?: Promise<void>
  private retryAt = 0
  private error = ''
  private storageError = ''

  constructor(private readonly filename: string) {}

  async load() {
    try {
      this.settings = parseSettings(JSON.parse(await readFile(this.filename, 'utf8')), defaults)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.storageError = '无法读取本机设置，请检查文件或重新保存'
    }
  }

  get status() {
    const { accessToken, refreshToken, ...settings } = this.settings
    return { ...settings, expiresAt: expiry(accessToken), canRefresh: Boolean(refreshToken),
      sessionError: this.storageError || this.error, busy: !!this.pending }
  }

  get activeToken() {
    return expiry(this.settings.accessToken) > Date.now() ? this.settings.accessToken : ''
  }

  private async save(next: Settings) {
    const temp = this.filename + '.' + randomUUID() + '.tmp'
    try {
      await mkdir(dirname(this.filename), { recursive: true, mode: 0o700 })
      await writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
      await rename(temp, this.filename)
      this.storageError = ''
    } catch {
      await unlink(temp).catch(() => {})
      this.storageError = '本机设置保存失败，请检查数据目录的写入权限'
      throw new Error(this.storageError)
    }
  }

  private exclusive(action: () => Promise<void>) {
    if (this.pending) throw new Error('正在更新登录会话，请稍后再试')
    this.pending = action().finally(() => { this.pending = undefined })
    return this.pending
  }

  configure(input: Partial<Settings>, clear = false) {
    return this.exclusive(async () => {
      const next = clear
        ? { ...this.settings, accessToken: '', refreshToken: '' }
        : parseSettings(input, this.settings)
      await this.save(next)
      this.settings = next
      this.error = ''
      this.retryAt = 0
    })
  }

  async autoRefresh() {
    const s = this.settings
    if (!s.enabled || !s.autoRefresh || !s.refreshToken || this.pending || Date.now() < this.retryAt
      || expiry(s.accessToken) > Date.now() + 120_000) return
    await this.refresh().catch(() => {}) // 错误状态在首页显示，后续由定时器退避重试。
  }

  refresh() {
    return this.exclusive(async () => {
      const refreshToken = this.settings.refreshToken
      if (!refreshToken) throw new Error('缺少 Refresh Token，单独的 JWT 无法续期')
      let data: { access_token: string, refresh_token: string }
      try {
        const response = await axios.post(HHWX_SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token',
          { refresh_token: refreshToken },
          { headers: { apikey: HHWX_PUBLISHABLE_KEY }, timeout: 12_000, maxRedirects: 0 })
        data = response.data
        if (!data || typeof data.refresh_token !== 'string' || !data.refresh_token
          || typeof data.access_token !== 'string' || expiry(data.access_token) <= Date.now()) throw new Error()
      } catch (err) {
        const invalid = axios.isAxiosError(err) && [400, 401, 403, 422].includes(err.response?.status)
        this.error = invalid ? '续期凭据无效，请重新设置登录会话' : '暂时无法续期，请检查网络后重试'
        this.retryAt = invalid ? Infinity : Date.now() + 60_000
        throw new Error(this.error)
      }
      // 服务端已轮换 Refresh Token。即使落盘失败，运行中的进程也应使用新的一对凭据。
      this.settings = { ...this.settings, accessToken: data.access_token, refreshToken: data.refresh_token }
      this.error = ''
      this.retryAt = 0
      await this.save(this.settings)
    })
  }
}
