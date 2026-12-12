import type { Context, Session } from 'koishi'
import { h, Logger, Schema } from 'koishi'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'

export interface PlateListenerConfig {
  plateListenerHost: string
  plateListenerPort: number
  plateListenerPath: string
  plateListenerToken?: string
}

interface StationDeduplication {
  numberSeconds: number
  descriptionSeconds: number
}

interface PlateListenerRule {
  id: number
  platform: string
  channelId: string
  guildId: string
  botSelfId: string
  userId: string
  mentionId: string
  keywords: string[][]
  expireAt: number
  remaining: number
  initialCount: number
  createdAt: number
  updatedAt: number
}

declare module 'koishi' {
  interface Tables {
    plate_listener_rule: PlateListenerRule
  }
}

interface PlatePayload {
  platform?: string
  channelId?: string
  groupId?: string
  number?: string | number
  description?: string
  source?: string
  receive_time?: number
  publishedAt?: number
  raw?: string
  message?: string
  content?: string
  title?: string
  roomNumber?: string | number
  [key: string]: unknown
}

type PlateUploadResult = 'uploaded' | 'timeout' | undefined

export type WatchPlateUpload = (number: string, description: string) => {
  result: Promise<PlateUploadResult>
  ignoreEcho: () => void
} | undefined

const logger = new Logger('tsugu-plate-listener')
const PLATE_UPLOAD_WINDOW_MS = 10_000
const MAX_HOURS = 5
const DEFAULT_HOURS = 1
const MAX_COUNT = 30
const DEFAULT_COUNT = 5
const HOUR_MS = 60 * 60 * 1000
const MAX_KEYWORDS_PER_RULE = 8
const MIN_KEYWORD_LENGTH = 2
const SINGLE_CHARACTER_KEYWORDS = new Set(['e', '跳', 'a'])
const VEHICLE_EMOJI = /[🚗🚕🚙🚌🚎🚓🚑🚒🚐🛻🚚🚛🚜🛴🚲🛵🏍🛺🚔🚍🚘🚖🚠🚟🚃🚋🚞🚝🚄🚅🚈🚂🚆🚇🚊🚉]\uFE0F?/gu
const LAST_REMINDER_HINT = '本次推送为最后一次车牌推送。如需继续，请发送「继续监听」，或重新设置监听规则。'

function clampInt(value: unknown, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback
  const int = Math.floor(value)
  if (int < min) return min
  if (int > max) return max
  return int
}

function normalizePlateText(text: string) {
  return text
    .replace(/🐷|🐖|㊗\uFE0F?|祝\uFE0F?/g, '猪')
    .replace(VEHICLE_EMOJI, '车')
    .replace(/紅/g, '红')
    .replace(/黃/g, '黄')
    .trim()
}

function keywordLength(text: string) {
  return [...text].length
}

function normalizeKeyword(text: string) {
  return normalizePlateText(text).toLowerCase()
}

function acceptsKeywordLength(keyword: string) {
  return SINGLE_CHARACTER_KEYWORDS.has(keyword) || keywordLength(keyword) >= MIN_KEYWORD_LENGTH
}

function expandKeyword(keyword: string) {
  const matched = /^(?:红黄|黄红|黄紅|紅黄|紅黃|黃紅|红黃|黃红)(.*)$/.exec(keyword)
  if (!matched) return [keyword]
  const suffix = matched[1]
  return [`红${suffix}`, `黄${suffix}`]
}

function keywordGroups(raw: unknown): string[][] {
  if (!Array.isArray(raw)) return []
  if (raw.every((item) => typeof item === 'string')) {
    return raw.map((item) => item.trim()).filter(Boolean).map((item) => [item])
  }
  const groups = raw
    .filter((item) => Array.isArray(item))
    .map((group) => group.map((item) => String(item).trim()).filter(Boolean))
    .filter((group) => group.length > 0)
  // The old greedy argument collapsed space-separated conditions into one group.
  // Multiple space-containing alternatives may already have been expanded from 红黄 or 黄红.
  const [firstGroup] = groups
  if (groups.length === 1 && firstGroup.filter((keyword) => /\s/.test(keyword)).length === 1) {
    const parsed = parseKeywordInput([firstGroup.join('/')])
    if (parsed.ok) return parsed.groups
  }
  return groups
}

function normalizedKeywordGroups(raw: unknown) {
  return keywordGroups(raw).map((group) => group.map(normalizeKeyword))
}

function groupSignature(group: string[]) {
  return [...group].sort().join('\0')
}

function formatKeywords(raw: unknown) {
  return keywordGroups(raw).map((group) => group.join('/')).join(' 且 ')
}

function usedSeparators(tokens: string[]) {
  const found = new Set<string>()
  for (const token of tokens) {
    const text = String(token ?? '')
    if (text.includes('/')) found.add('/')
    if (text.includes('\\')) found.add('\\')
    if (text.includes('|')) found.add('|')
  }
  return [...found]
}

function parseKeywordInput(tokens: string[]) {
  const separators = usedSeparators(tokens)
  if (separators.length > 1) {
    return { ok: false as const, error: `同一次添加只能使用一种分隔符 /、\\ 或 |，当前混用了 ${separators.join('、')}` }
  }
  const groups: string[][] = []
  const seenGroups = new Set<string>()
  const tooShort: string[] = []
  const conditions = tokens.flatMap((token) => token.trim().split(/\s+/))
  for (const condition of conditions) {
    const parts = condition.split(/[/\\|]/).filter(Boolean)
    const alternatives: string[] = []
    const seenAlternatives = new Set<string>()
    for (const part of parts) {
      for (const keyword of expandKeyword(part)) {
        const normalized = normalizeKeyword(keyword)
        if (!normalized) continue
        if (!acceptsKeywordLength(normalized)) {
          tooShort.push(keyword)
          continue
        }
        if (seenAlternatives.has(normalized)) continue
        seenAlternatives.add(normalized)
        alternatives.push(keyword)
      }
    }
    if (!alternatives.length) continue
    const signature = groupSignature([...seenAlternatives])
    if (seenGroups.has(signature)) continue
    seenGroups.add(signature)
    groups.push(alternatives)
  }
  if (tooShort.length) {
    return { ok: false as const, error: `每个关键词至少 ${MIN_KEYWORD_LENGTH} 个字符，单独的 ${[...SINGLE_CHARACTER_KEYWORDS].join('、')} 除外：${tooShort.join('、')}` }
  }
  if (!groups.length) {
    return { ok: false as const, error: '请至少提供一个关键词，例如：监听车牌 38w 猪车' }
  }
  return { ok: true as const, groups }
}

function ruleMatches(raw: unknown, text: string) {
  const groups = normalizedKeywordGroups(raw)
  return groups.length > 0 && groups.every((group) => group.some((keyword) => text.includes(keyword)))
}

function getPlateNumber(payload: PlatePayload) {
  return String(payload.number ?? payload.roomNumber ?? '').trim()
}

function getPlateDescription(payload: PlatePayload) {
  for (const field of [payload.description, payload.title, payload.message, payload.content]) {
    if (typeof field !== 'string') continue
    const text = field.trim()
    if (text) return text
  }
  return ''
}

function stripPlate(text: string, plate: string) {
  if (!plate) return text.trim()
  const removed = /^\d+$/.test(plate)
    ? text.replace(new RegExp(`(^|\\D)${plate}(?!\\d)`, 'g'), '$1 ')
    : text.replace(new RegExp(plate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ' ')
  return removed.replace(/\s+/g, ' ').trim()
}

function escapeMarkdownBody(text: string) {
  return text.replace(/[\\`*_{}\[\]()#+\-.!|>]/g, (char) => `\\${char}`)
}

function mentionUserId(session: { userId?: string, qq?: { d?: { author?: { member_openid?: string } } } }) {
  return session.qq?.d?.author?.member_openid || session.userId || ''
}

function buildOnebotLine(userIds: string[], body: string) {
  const mentions = userIds.flatMap((userId, index) => index === 0 ? [h.at(userId)] : [' ', h.at(userId)])
  return body ? [...mentions, mentions.length ? ` ${body}` : body] : mentions
}

function buildQQLine(userIds: string[], body: string) {
  return [...userIds.map((userId) => `<qqbot-at-user id="${userId.replace(/"/g, '')}" />`), escapeMarkdownBody(body)].filter(Boolean).join(' ')
}

async function deliverNotify(bot: { platform?: string, internal?: { sendMessage?: (channelId: string, data: unknown) => Promise<unknown> }, sendMessage: (channelId: string, content: any) => Promise<unknown> }, channelId: string, userIds: string[], body: string, lastUserIds: string[]) {
  const footer = lastUserIds.length ? LAST_REMINDER_HINT : ''
  const footerMentions = lastUserIds.length === userIds.length ? [] : lastUserIds
  if (bot.platform === 'qq' && typeof bot.internal?.sendMessage === 'function') {
    const content = [buildQQLine(userIds, body), buildQQLine(footerMentions, footer)].filter(Boolean).join('\n\n')
    await bot.internal.sendMessage(channelId, {
      msg_type: 2,
      msg_seq: Math.floor(Math.random() * 65535) + 1,
      markdown: { content },
    })
    return
  }
  if (bot.platform === 'qq') {
    logger.warn('qq bot cannot send markdown mention, fallback to plain text')
    await bot.sendMessage(channelId, [body, footer].filter(Boolean).join('\n'))
    return
  }
  const content = buildOnebotLine(userIds, body)
  if (footer) content.push('\n', ...buildOnebotLine(footerMentions, footer))
  await bot.sendMessage(channelId, content)
}

async function readJsonBody(req: IncomingMessage) {
  let raw = ''
  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('body_too_large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve())
    req.on('error', (error) => reject(error))
  })
  if (!raw.trim()) return {}
  return JSON.parse(raw) as PlatePayload
}

function writeJson(res: ServerResponse, statusCode: number, data: unknown) {
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
}

function wasRecentlyReceived(previous: Map<string, number>, key: string, seconds: number, now: number) {
  if (!key || seconds <= 0) return false
  const cutoff = now - seconds * 1000
  for (const [value, time] of previous) {
    if (time <= cutoff) previous.delete(value)
  }
  return previous.has(key)
}

export function registerPlateListener(ctx: Context, config: PlateListenerConfig, commandConfig: Record<string, unknown> = {}, stationDeduplication?: StationDeduplication) {
  let pendingUpdates: Promise<unknown> | undefined
  const recentStationNumbers = new Map<string, number>()
  const recentStationDescriptions = new Map<string, number>()
  const plateUploads = new Map<string, {
    startedAt: number
    submittedAt: number
    description: string
    timer: ReturnType<typeof setTimeout>
    confirm: () => void
    finish: (result: PlateUploadResult) => void
  }>()
  ctx.model.extend('plate_listener_rule', {
    id: 'unsigned',
    platform: 'string',
    channelId: 'string',
    guildId: 'string',
    botSelfId: 'string',
    userId: 'string',
    mentionId: 'string',
    keywords: 'json',
    expireAt: 'unsigned',
    remaining: 'unsigned',
    initialCount: { type: 'unsigned', initial: 0 },
    createdAt: 'unsigned',
    updatedAt: 'unsigned',
  }, {
    primary: 'id',
    autoInc: true,
  })

  function isActiveRule(row: PlateListenerRule, now: number) {
    return row.expireAt > now && row.remaining > 0
  }

  function isResumableRule(row: PlateListenerRule) {
    return row.remaining === 0 && row.initialCount > 0
  }

  function latestRule(rows: PlateListenerRule[]) {
    return rows.reduce<PlateListenerRule | undefined>((latest, row) => {
      if (!latest || row.updatedAt > latest.updatedAt || (row.updatedAt === latest.updatedAt && row.id > latest.id)) return row
      return latest
    }, undefined)
  }

  function isReminderGroup(rule: PlateListenerRule, session: { channelId?: string, guildId?: string }) {
    return rule.channelId === session.channelId && (rule.guildId || '') === (session.guildId || '')
  }

  function formatActiveRules(rows: PlateListenerRule[], session: { channelId?: string, guildId?: string }, now: number) {
    const target = latestRule(rows)
    const targetText = target && isReminderGroup(target, session) ? '本群' : `群 ${target?.channelId}`
    const lines = [...rows].sort((a, b) => a.id - b.id).map((row) => {
      const leftMinutes = Math.max(1, Math.ceil((row.expireAt - now) / 60000))
      return `#${row.id} 条件=${formatKeywords(row.keywords)} 剩余提醒=${row.remaining} 剩余时长≈${leftMinutes}分钟`
    })
    return `你的车牌监听规则:\n提醒群: ${targetText}\n${lines.join('\n')}`
  }

  async function listUserRules(session: { platform: string, userId?: string }) {
    if (!session.userId) return []
    return await ctx.database.get('plate_listener_rule', {
      platform: session.platform,
      userId: session.userId,
    }) as PlateListenerRule[]
  }

  async function queueListenerUpdate<T>(work: () => Promise<T>) {
    const update = (pendingUpdates ?? Promise.resolve()).then(work, work)
    pendingUpdates = update
    try {
      return await update
    } finally {
      if (pendingUpdates === update) pendingUpdates = undefined
    }
  }

  async function rememberRule(row: PlateListenerRule, group?: { channelId: string, guildId: string }) {
    const owner = { platform: row.platform, userId: row.userId }
    const result = await ctx.database.set('plate_listener_rule', {
      ...owner,
      ...group,
      id: row.id,
      createdAt: row.createdAt,
      remaining: row.remaining,
    }, {
      remaining: 0,
      initialCount: row.initialCount || DEFAULT_COUNT,
      updatedAt: Date.now(),
    })
    if (result?.matched === 0) return false
    await ctx.database.remove('plate_listener_rule', { ...owner, id: { $ne: row.id }, remaining: 0 })
    return true
  }

  async function configureListener(session: Session, settings?: { keywords: string[], time?: number, count?: number }) {
    if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) {
      return '该指令仅支持群聊场景。'
    }
    const { platform, userId, channelId, guildId, selfId } = session
    return queueListenerUpdate(async () => {
      const rows = await listUserRules(session)
      const now = Date.now()
      const active = rows.filter((row) => isActiveRule(row, now))
      const target = latestRule(active)
      if (target) {
        const guidance = isReminderGroup(target, session)
          ? '请先发送「取消监听」，再重新设置。'
          : '如需在本群监听车牌，可以发送「转移监听」。如需修改规则，请发送「取消监听」再重新设置规则。'
        return `你已有有效的车牌监听。\n${formatActiveRules(active, session, now)}\n${guidance}`
      }

      const saved = latestRule(rows.filter(isResumableRule))
      if (!settings && !saved) return '你没有可继续的车牌监听，请先发送「监听车牌」设置规则。'
      const parsed = settings ? parseKeywordInput(settings.keywords) : { ok: true as const, groups: keywordGroups(saved.keywords) }
      if (!parsed.ok) return parsed.error
      const requestedKeywords = new Set(normalizedKeywordGroups(parsed.groups).flat())
      if (settings && requestedKeywords.size > MAX_KEYWORDS_PER_RULE) {
        return `每条规则最多可提交 ${MAX_KEYWORDS_PER_RULE} 个关键词。`
      }

      const time = settings ? settings.time : (saved.expireAt - saved.createdAt) / HOUR_MS
      const timeHours = clampInt(time, 1, MAX_HOURS, DEFAULT_HOURS)
      const reminderCount = clampInt(settings ? settings.count : saved.initialCount, 1, MAX_COUNT, DEFAULT_COUNT)
      const nextRule = {
        platform,
        channelId,
        guildId: guildId || '',
        botSelfId: selfId || '',
        userId,
        mentionId: mentionUserId(session),
        keywords: parsed.groups,
        expireAt: now + timeHours * HOUR_MS,
        remaining: reminderCount,
        initialCount: reminderCount,
        createdAt: now,
        updatedAt: now,
      }
      if (saved) {
        const result = await ctx.database.set('plate_listener_rule', { id: saved.id, platform, userId, remaining: 0 }, nextRule)
        if (result?.matched === 0) return '车牌监听状态已变化，请重新发送指令。'
      } else {
        await ctx.database.create('plate_listener_rule', nextRule)
      }
      const conditions = formatKeywords(parsed.groups)
      logger.info(`${settings ? 'create' : 'resume'} rule platform=${platform} channel=${channelId} user=${userId} keywords=${conditions} hours=${timeHours} count=${reminderCount}`)
      return `已${settings ? '开启' : '继续'}车牌监听\n条件: ${conditions}\n时效: ${timeHours} 小时\n提醒次数: ${reminderCount} 次\n当前关键词: ${requestedKeywords.size}/${MAX_KEYWORDS_PER_RULE}\n提醒群: 本群`
    })
  }

  ctx.middleware(async (session, next) => {
    if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) return next()
    const content = session.quote ? session.stripped?.content ?? session.content : session.content
    if (!/^1{1,5}$/.test(content?.trim() ?? '')) return next()

    const cancelled = await queueListenerUpdate(async () => {
      const now = Date.now()
      const active = (await listUserRules(session)).filter((row) => isActiveRule(row, now))
      const target = latestRule(active)
      if (!target || !isReminderGroup(target, session)) return false

      const group = { channelId: session.channelId, guildId: session.guildId || '' }
      if (!(await rememberRule(target, group))) return false
      const otherIds = active.filter((row) => row.id !== target.id && isReminderGroup(row, session)).map((row) => row.id)
      if (otherIds.length) {
        await ctx.database.remove('plate_listener_rule', {
          id: { $in: otherIds },
          platform: session.platform,
          userId: session.userId,
          ...group,
        })
      }
      logger.info(`pause rules by reply platform=${session.platform} channel=${session.channelId} user=${session.userId}`)
      return true
    })
    return cancelled ? '好的' : next()
  })

  ctx.command('监听车牌 <...keywords:string>', '在当前群开启车牌关键词监听', commandConfig)
    .alias('车牌监听')
    .option('time', '-t, --time <time:number> 监听时长，单位小时，默认 1，最高 5')
    .option('count', '-c, --count <count:number> 提醒条数，默认 5，最高 30')
    .usage([
      '在当前群注册车牌关键词监听。目前仅群聊可用。',
      '每人同时只能设置一条有效规则。要换提醒群，请在目标群发送「转移监听」。要修改规则，请先发送「取消监听」再重新设置。',
      `关键词除了${[...SINGLE_CHARACTER_KEYWORDS].join('/')}以外，必须两个字以上才可以添加`,
      '关键词不区分大小写。空格隔开多个关键词，使用空格隔开的关键词需要所有关键词满足才会艾特你',
      '如果需要添加多个条件，则使用/关键词将多个条件接在一起',
      '例如：监听车牌 37/38w 跳/e  他会首先检查车牌是否有包含关键词37或者38w，然后检查是否包含跳或者e。当二者均满足时才会推送车牌',
      '例如：监听车牌 37/38w e 他会首先检查车牌是否有包含关键词37或者38w，然后检查是否包含e。当二者均满足时才会推送车牌',
      '例如：监听车牌 猪车 他会检查车牌是否为猪车（🐷、🐖、㊗️ 和「祝」都会自动转换为「猪」；🚗、🚌、🚆 等车辆表情同理），符合的车牌会被推送',
    ].join('\n'))
    .example('监听车牌 37w')
    .example('监听车牌 38w 猪车')
    .example('监听车牌 猪车 跳/e')
    .example('监听车牌 红黄跳')
    .example('监听车牌 a 38w')
    .example('监听车牌 37w -t 5 -c 30')
    .action(({ session, options }, ...keywords) => configureListener(session, { keywords, time: options.time, count: options.count }))

  ctx.command('继续监听', '在本群继续上一次车牌监听', commandConfig)
    .usage('取消个人监听或用完提醒次数后，发送「继续监听」即可按原条件、时长和提醒次数开启新一轮，提醒发到发送指令的群。')
    .example('继续监听')
    .action(({ session }) => configureListener(session))

  ctx.command('查看车牌监听', '查看你的有效车牌监听规则', commandConfig)
    .alias('车牌监听列表')
    .usage([
      '查看你自己仍然有效的车牌监听，以及当前会提醒到哪个群。仅群聊可用。',
      '结果包含规则编号、关键词、剩余提醒次数和大约剩余时间。',
      '查看不会改变提醒群。取消单条规则时，使用这里显示的编号。',
    ].join('\n'))
    .example('查看车牌监听')
    .example('车牌监听列表')
    .action(async ({ session }) => {
      if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) {
        return '该指令仅支持群聊场景。'
      }
      const now = Date.now()
      const rows = await listUserRules(session)
      const active = rows.filter((row) => isActiveRule(row, now))
      if (!active.length) return '你目前没有有效的车牌监听。'
      return formatActiveRules(active, session, now)
    })

  ctx.command('转移监听', '将你的车牌监听提醒移到本群', commandConfig)
    .usage('在想接收提醒的群发送「转移监听」，即可按原有关键词、剩余次数和时效在该群接收提醒。仅群聊可用。')
    .example('转移监听')
    .action(async ({ session }) => {
      if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) {
        return '该指令仅支持群聊场景。'
      }
      return queueListenerUpdate(async () => {
        const rows = await listUserRules(session)
        const now = Date.now()
        const active = rows.filter((row) => isActiveRule(row, now))
        if (!active.length) return '你目前没有有效的车牌监听。'

        const { platform, userId, channelId } = session
        const botSelfId = session.selfId || ''
        const mentionId = mentionUserId(session)
        if (active.every((row) => isReminderGroup(row, session) && (row.botSelfId || '') === botSelfId && (row.mentionId || '') === mentionId)) {
          return '你的车牌监听已在本群。'
        }
        const result = await ctx.database.set('plate_listener_rule', {
          platform,
          userId,
          id: { $in: active.map((row) => row.id) },
          expireAt: { $gt: now },
          remaining: { $gt: 0 },
        }, {
          channelId,
          guildId: session.guildId || '',
          botSelfId,
          mentionId,
          updatedAt: now,
        })
        if (result?.matched === 0) return '你目前没有有效的车牌监听。'
        logger.info(`retarget platform=${platform} user=${userId} channel=${channelId}`)
        return '已将车牌监听转移到本群。'
      })
    })

  ctx.command('取消监听 [id:number]', '取消你自己的车牌监听', commandConfig)
    .alias('找到车了', '找到了', '上车了', '上了', '已上车', '已上', '删除车牌监听', '取消车牌监听')
    .usage([
      '在群聊中取消你自己的车牌监听，也可以从其他群取消。',
      '也可以直接发送：找到车了、找到了、上车了、上了、已上车、已上。',
      '在当前提醒群发送或回复 1、11、111、1111 或 11111，可取消你在该群的有效监听。',
      '不填写编号时，取消你的全部规则，不论它们原先登记在哪个群。',
      '填写编号时，只取消对应规则。编号可通过「查看车牌监听」查询。',
      '取消后可发送「继续监听」，按上一次的设置开启新一轮提醒。',
    ].join('\n'))
    .example('找到车了')
    .example('上车了')
    .example('找到了')
    .example('上了')
    .example('已上车')
    .example('已上')
    .example('取消监听')
    .example('取消监听 3')
    .action(async ({ session }, id) => {
      if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) {
        return '该指令仅支持群聊场景。'
      }
      const owner = { platform: session.platform, userId: session.userId }
      return queueListenerUpdate(async () => {
        const rows = await listUserRules(session)
        if (id != null) {
          const row = rows.find((item) => item.id === id && item.remaining > 0)
          if (!row || !(await rememberRule(row))) return '未找到该规则，或该规则不属于你。'
          logger.info(`pause rule id=${id} platform=${owner.platform} user=${owner.userId} channel=${session.channelId}`)
          return `已取消规则 #${id}`
        }

        const now = Date.now()
        const previous = latestRule(rows.filter((row) => isActiveRule(row, now)))
          ?? latestRule(rows.filter((row) => row.remaining > 0 || isResumableRule(row)))
        if (previous && !isResumableRule(previous) && !(await rememberRule(previous))) {
          return '车牌监听状态已变化，请重新发送指令。'
        }
        const otherIds = rows.filter((row) => row.id !== previous?.id).map((row) => row.id)
        if (otherIds.length) {
          await ctx.database.remove('plate_listener_rule', { ...owner, id: { $in: otherIds } })
        }
        logger.info(`pause all rules platform=${owner.platform} user=${owner.userId}`)
        return 'OK'
      })
    })

  ctx.command('取消全群车牌监听', '清空当前群所有人的车牌监听', commandConfig)
    .userFields(['authority'])
    .usage([
      '清空当前提醒目标为本群的全部车牌监听。提醒目标在其他群的用户不受影响。',
      '仅群聊可用。需要是群主、群管理员，或 Koishi 权限等级大于 1。',
    ].join('\n'))
    .example('取消全群车牌监听')
    .action(async ({ session }) => {
      if (!session.channelId || session.subtype === 'private' || session.isDirect) {
        return '该指令仅支持群聊场景。'
      }
      const eventMemberRoles = session.event.member?.roles || []
      const authorRoles = session.author?.roles || []
      const roles = Array.from(new Set([...eventMemberRoles, ...authorRoles]))
      const hasRequiredRole = roles.includes('admin') || roles.includes('owner')
      if (!(session.user?.authority > 1 || hasRequiredRole)) {
        return '你没有权限执行该操作（需要管理员/群主或更高权限）。'
      }
      await queueListenerUpdate(() => ctx.database.remove('plate_listener_rule', {
        platform: session.platform,
        channelId: session.channelId,
      }))
      logger.info(`remove group rules platform=${session.platform} channel=${session.channelId}`)
      return '已取消本群全部车牌监听。'
    })

  const handlePayload = async (payload: PlatePayload) => {
    const now = Date.now()
    const number = getPlateNumber(payload)
    const description = getPlateDescription(payload)
    logger.info(`receive number=${number || '-'} source=${payload.source || '-'} description=${description.slice(0, 80) || '-'}`)
    const rows = await ctx.database.get('plate_listener_rule', {}) as PlateListenerRule[]
    if (!rows.length) return { matchedGroups: 0, matchedRules: 0 }
    const valid = rows.filter((row) => isActiveRule(row, now))
    if (!valid.length) return { matchedGroups: 0, matchedRules: 0 }
    if (!number) logger.warn('plate payload missing number')
    const text = stripPlate(normalizePlateText(description), normalizePlateText(number)).toLowerCase()
    const matchedRows = valid.filter((row) => ruleMatches(row.keywords, text))
    if (!matchedRows.length) {
      logger.info(`no keyword hit number=${number || '-'}`)
      return { matchedGroups: 0, matchedRules: 0 }
    }

    const latestByUser = new Map<string, PlateListenerRule>()
    for (const row of valid) {
      const key = `${row.platform}\0${row.userId}`
      const previous = latestByUser.get(key)
      if (!previous || row.updatedAt > previous.updatedAt || (row.updatedAt === previous.updatedAt && row.id > previous.id)) {
        latestByUser.set(key, row)
      }
    }
    const matchedIds = new Set(matchedRows.map((row) => row.id))
    const usersWithRemaining = new Set(valid
      .filter((row) => row.remaining > 1 || !matchedIds.has(row.id))
      .map((row) => `${row.platform}\0${row.userId}`))
    const lastRuleIds = new Set([...latestByUser]
      .filter(([key]) => !usersWithRemaining.has(key))
      .map(([, row]) => row.id))

    const grouped = new Map<string, { platform: string, channelId: string, guildId: string, botSelfIds: Set<string>, rows: PlateListenerRule[] }>()
    for (const row of matchedRows) {
      const target = latestByUser.get(`${row.platform}\0${row.userId}`)
      if (!target) continue
      const key = `${target.platform}\0${target.guildId || ''}\0${target.channelId}`
      if (!grouped.has(key)) {
        grouped.set(key, {
          platform: target.platform,
          channelId: target.channelId,
          guildId: target.guildId || '',
          botSelfIds: new Set<string>(),
          rows: [],
        })
      }
      const group = grouped.get(key)!
      if (target.botSelfId) group.botSelfIds.add(target.botSelfId)
      group.rows.push(row)
    }

    const body = [number, stripPlate(description, number)].filter(Boolean).join(' ')
    const notifiedIds = new Set<number>()
    for (const group of grouped.values()) {
      const mentionIds = [...new Set(group.rows.map((row) => {
        const target = latestByUser.get(`${row.platform}\0${row.userId}`)
        return target?.mentionId || row.userId
      }))]
      const lastMentionIds = [...new Set(group.rows
        .filter((row) => lastRuleIds.has(row.id))
        .map((row) => row.mentionId || row.userId))]
      const bots = ctx.bots.filter((bot) => bot.platform === group.platform)
      const selfIds = group.botSelfIds
      const orderedBots = [
        ...bots.filter((bot) => selfIds.has(bot.selfId)),
        ...bots.filter((bot) => !selfIds.has(bot.selfId)),
      ]
      if (!orderedBots.length) {
        logger.warn(`no bot for platform=${group.platform}, skip channel=${group.channelId}`)
        continue
      }
      let sent = false
      for (const bot of orderedBots) {
        try {
          await deliverNotify(bot, group.channelId, mentionIds, body, lastMentionIds)
          sent = true
          break
        } catch (error) {
          logger.warn(error)
        }
      }
      if (!sent) {
        logger.warn(`send failed platform=${group.platform} channel=${group.channelId}`)
        continue
      }
      for (const row of group.rows) notifiedIds.add(row.id)
      logger.info(`notify platform=${group.platform} channel=${group.channelId} users=${mentionIds.join(',')} number=${number || '-'}`)
    }

    for (const row of matchedRows) {
      if (!notifiedIds.has(row.id)) continue
      const remaining = row.remaining - 1
      const query = { id: row.id, createdAt: row.createdAt, remaining: row.remaining }
      if (lastRuleIds.has(row.id)) {
        await rememberRule(row)
      } else if (remaining <= 0) {
        await ctx.database.remove('plate_listener_rule', query)
      } else {
        await ctx.database.set('plate_listener_rule', query, { remaining })
      }
    }
    return { matchedGroups: grouped.size, matchedRules: notifiedIds.size }
  }

  const watchUpload: WatchPlateUpload = (number, description) => {
    const startedAt = performance.now()
    const previous = plateUploads.get(number)
    if (previous && startedAt - previous.startedAt < PLATE_UPLOAD_WINDOW_MS) return
    if (previous) {
      clearTimeout(previous.timer)
      previous.finish('timeout')
    }

    let acceptsEcho = true
    const result = new Promise<PlateUploadResult>((resolve) => {
      let settled = false
      function finish(outcome: PlateUploadResult) {
        if (settled) return
        settled = true
        if (outcome) {
          const elapsed = (performance.now() - startedAt).toFixed(1)
          logger.info(`upload number=${number} result=${outcome} ${elapsed} ms`)
        }
        resolve(outcome)
      }
      const timer = setTimeout(() => {
        plateUploads.delete(number)
        finish('timeout')
      }, PLATE_UPLOAD_WINDOW_MS)
      plateUploads.set(number, {
        startedAt,
        submittedAt: Date.now(),
        description: stripPlate(description, number).toLowerCase(),
        timer,
        confirm() {
          if (acceptsEcho) finish('uploaded')
        },
        finish,
      })
    })
    return { result, ignoreEcho() { acceptsEcho = false } }
  }

  function receivePlate(payload: PlatePayload, isHistory = false) {
    const number = getPlateNumber(payload)
    const upload = plateUploads.get(number)
    if (upload && performance.now() - upload.startedAt < PLATE_UPLOAD_WINDOW_MS) {
      const description = stripPlate(getPlateDescription(payload), number).toLowerCase()
      // BandoriStation uses the same action for the initial list and live pushes.
      const isNew = !isHistory || (typeof payload.publishedAt === 'number' && payload.publishedAt >= upload.submittedAt)
      if (isNew && (description === upload.description || (!description && !isHistory))) upload.confirm()
    }
    if (isHistory) return Promise.resolve({ matchedGroups: 0, matchedRules: 0 })

    return queueListenerUpdate(async () => {
      if (!stationDeduplication || payload.source !== 'bandoristation') return handlePayload(payload)

      const now = Date.now()
      const description = stripPlate(getPlateDescription(payload), number).toLowerCase()
      const { numberSeconds, descriptionSeconds } = stationDeduplication
      if (wasRecentlyReceived(recentStationNumbers, number, numberSeconds, now)
        || wasRecentlyReceived(recentStationDescriptions, description, descriptionSeconds, now)) {
        return { matchedGroups: 0, matchedRules: 0 }
      }

      const result = await handlePayload(payload)
      if (number && numberSeconds > 0) recentStationNumbers.set(number, now)
      if (description && descriptionSeconds > 0) recentStationDescriptions.set(description, now)
      return result
    })
  }

  const cleanupTimer = setInterval(async () => {
    try {
      const result = await queueListenerUpdate(() => ctx.database.remove('plate_listener_rule', {
        expireAt: { $lte: Date.now() },
        remaining: { $gt: 0 },
      }))
      if (result?.removed) logger.info(`cleanup expired rules count=${result.removed}`)
    } catch (error) {
      logger.warn(error)
    }
  }, 5 * 60 * 1000)

  const listenPath = config.plateListenerPath.startsWith('/') ? config.plateListenerPath : `/${config.plateListenerPath}`
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || (req.url ?? '').split('?')[0] !== listenPath) {
        writeJson(res, 404, { ok: false, message: 'not found' })
        return
      }
      if (config.plateListenerToken) {
        const tokenHeader = req.headers['x-plate-token']
        const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader
        if (token !== config.plateListenerToken) {
          writeJson(res, 401, { ok: false, message: 'unauthorized' })
          return
        }
      }
      const payload = await readJsonBody(req)
      const result = await receivePlate(payload)
      writeJson(res, 200, { ok: true, ...result })
    } catch (error) {
      logger.warn(error)
      const message = error instanceof Error ? error.message : ''
      if (message === 'body_too_large') {
        writeJson(res, 413, { ok: false, message: 'body too large' })
        return
      }
      if (error instanceof SyntaxError) {
        writeJson(res, 400, { ok: false, message: 'invalid json' })
        return
      }
      writeJson(res, 500, { ok: false, message: 'internal error' })
    }
  })

  server.on('error', (error) => {
    logger.error(error)
  })

  server.listen(config.plateListenerPort, config.plateListenerHost, () => {
    logger.info(`plate listener server started on http://${config.plateListenerHost}:${config.plateListenerPort}${listenPath}`)
  })

  ctx.on('dispose', () => {
    clearInterval(cleanupTimer)
    for (const upload of plateUploads.values()) {
      clearTimeout(upload.timer)
      upload.finish(undefined)
    }
    plateUploads.clear()
    server.close()
  })

  return { receivePlate, watchUpload }
}

export const plateListenerConfigSchema: Schema<PlateListenerConfig> = Schema.object({
  plateListenerHost: Schema.string().default('0.0.0.0').description('车牌监听 HTTP 服务监听地址'),
  plateListenerPort: Schema.natural().max(65535).default(32223).description('车牌监听 HTTP 服务监听端口'),
  plateListenerPath: Schema.string().default('/tsugu/plate-listener').description('车牌监听 HTTP 服务路径，接收 POST application/json'),
  plateListenerToken: Schema.string().role('secret').description('车牌监听 HTTP 服务令牌。填写后，请求头需要带 x-plate-token'),
}).description('车牌监听')
