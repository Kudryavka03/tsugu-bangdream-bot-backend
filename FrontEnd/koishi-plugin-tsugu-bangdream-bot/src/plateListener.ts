import type { Context } from 'koishi'
import { h, Logger, Schema } from 'koishi'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export interface PlateListenerConfig {
  plateListenerHost: string
  plateListenerPort: number
  plateListenerPath: string
  plateListenerToken?: string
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
  raw?: string
  message?: string
  content?: string
  title?: string
  roomNumber?: string | number
  [key: string]: unknown
}

const logger = new Logger('tsugu-plate-listener')
const MAX_HOURS = 5
const DEFAULT_HOURS = 1
const MAX_COUNT = 30
const DEFAULT_COUNT = 5
const MAX_KEYWORDS_PER_USER = 8
const MIN_KEYWORD_LENGTH = 2
const SINGLE_CHARACTER_KEYWORDS = new Set(['a', 'e', '跳', '车'])
const VEHICLE_EMOJI = /[🚗🚕🚙🚌🚎🚓🚑🚒🚐🛻🚚🚛🚜🛴🚲🛵🏍🛺🚔🚍🚘🚖🚠🚟🚃🚋🚞🚝🚄🚅🚈🚂🚆🚇🚊🚉]\uFE0F?/gu

function clampInt(value: unknown, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback
  const int = Math.floor(value)
  if (int < min) return min
  if (int > max) return max
  return int
}

function normalizePlateText(text: string) {
  return text.replace(/🐷|🐖|㊗\uFE0F?|祝\uFE0F?/g, '猪').replace(VEHICLE_EMOJI, '车').trim()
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
  const matched = /^(?:红黄|黄红)(.*)$/.exec(keyword)
  if (!matched) return [keyword]
  const suffix = matched[1]
  return [`红${suffix}`, `黄${suffix}`]
}

function keywordGroups(raw: unknown): string[][] {
  if (!Array.isArray(raw)) return []
  if (raw.every((item) => typeof item === 'string')) {
    return raw.map((item) => normalizeKeyword(String(item))).filter((item) => item).map((item) => [item])
  }
  const groups = raw
    .filter((item) => Array.isArray(item))
    .map((group) => group.map((item) => normalizeKeyword(String(item))).filter((item) => item))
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

function groupSignature(group: string[]) {
  return [...group].sort().join('\0')
}

function ruleSignature(groups: string[][]) {
  return groups.map(groupSignature).sort().join('\n')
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
      for (const keyword of expandKeyword(normalizeKeyword(part))) {
        if (!keyword) continue
        if (!acceptsKeywordLength(keyword)) {
          tooShort.push(keyword)
          continue
        }
        if (seenAlternatives.has(keyword)) continue
        seenAlternatives.add(keyword)
        alternatives.push(keyword)
      }
    }
    if (!alternatives.length) continue
    const signature = groupSignature(alternatives)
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
  const groups = keywordGroups(raw)
  return groups.length > 0 && groups.every((group) => group.some((keyword) => text.includes(keyword)))
}

function getPlateNumber(payload: PlatePayload) {
  if (payload.number != null) return normalizePlateText(String(payload.number))
  if (payload.roomNumber != null) return normalizePlateText(String(payload.roomNumber))
  return ''
}

function getPlateDescription(payload: PlatePayload) {
  if (typeof payload.description === 'string' && payload.description.trim()) return normalizePlateText(payload.description)
  if (typeof payload.title === 'string' && payload.title.trim()) return normalizePlateText(payload.title)
  if (typeof payload.message === 'string' && payload.message.trim()) return normalizePlateText(payload.message)
  if (typeof payload.content === 'string' && payload.content.trim()) return normalizePlateText(payload.content)
  return ''
}

function stripPlate(text: string, plate: string) {
  if (!plate) return text.trim()
  const removed = /^\d+$/.test(plate)
    ? text.replace(new RegExp(`(^|\\D)${plate}(?!\\d)`, 'g'), '$1 ')
    : text.replace(new RegExp(plate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ' ')
  return removed.replace(/\s+/g, ' ').trim()
}

function resolvePlateContent(payload: PlatePayload) {
  const plate = getPlateNumber(payload)
  const rawDescription = getPlateDescription(payload)
  if (!plate) logger.warn('plate payload missing number')
  return {
    plate,
    description: stripPlate(rawDescription, plate),
  }
}

function getMatchText(payload: PlatePayload) {
  return resolvePlateContent(payload).description.toLowerCase()
}

function escapeMarkdownBody(text: string) {
  return text.replace(/[\\`*_{}\[\]()#+\-.!|>]/g, (char) => `\\${char}`)
}

function mentionUserId(session: { userId?: string, qq?: { d?: { author?: { member_openid?: string } } } }) {
  return session.qq?.d?.author?.member_openid || session.userId || ''
}

function buildNotifyBody(payload: PlatePayload) {
  const { plate, description } = resolvePlateContent(payload)
  return [plate, description].filter(Boolean).join(' ')
}

function buildOnebotNotify(userIds: string[], body: string) {
  const mentions = userIds.flatMap((userId, index) => index === 0 ? [h.at(userId)] : [' ', h.at(userId)])
  return body ? [...mentions, ` ${body}`] : mentions
}

async function deliverNotify(bot: { platform?: string, internal?: { sendMessage?: (channelId: string, data: unknown) => Promise<unknown> }, sendMessage: (channelId: string, content: any) => Promise<unknown> }, channelId: string, userIds: string[], body: string) {
  if (bot.platform === 'qq' && typeof bot.internal?.sendMessage === 'function') {
    const mentions = userIds.map((userId) => `<qqbot-at-user id="${userId.replace(/"/g, '')}" />`).join(' ')
    const content = [mentions, body ? escapeMarkdownBody(body) : ''].filter(Boolean).join(' ')
    await bot.internal.sendMessage(channelId, {
      msg_type: 2,
      msg_seq: Math.floor(Math.random() * 65535) + 1,
      markdown: { content },
    })
    return
  }
  if (bot.platform === 'qq') {
    logger.warn('qq bot cannot send markdown mention, fallback to plain text')
    await bot.sendMessage(channelId, body)
    return
  }
  await bot.sendMessage(channelId, buildOnebotNotify(userIds, body))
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

export function registerPlateListener(ctx: Context, config: PlateListenerConfig, commandConfig: Record<string, unknown> = {}) {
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
    createdAt: 'unsigned',
    updatedAt: 'unsigned',
  }, {
    primary: 'id',
    autoInc: true,
  })

  function isActiveRule(row: PlateListenerRule, now: number) {
    return row.expireAt > now && row.remaining > 0
  }

  function latestRule(rows: PlateListenerRule[]) {
    return rows.reduce<PlateListenerRule | undefined>((latest, row) => {
      if (!latest || row.updatedAt > latest.updatedAt || (row.updatedAt === latest.updatedAt && row.id > latest.id)) return row
      return latest
    }, undefined)
  }

  async function listUserRules(session: { platform: string, userId?: string }) {
    if (!session.userId) return []
    return await ctx.database.get('plate_listener_rule', {
      platform: session.platform,
      userId: session.userId,
    }) as PlateListenerRule[]
  }

  ctx.middleware(async (session, next) => {
    if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) return next()
    const content = session.quote ? session.stripped?.content ?? session.content : session.content
    if (!/^1{1,5}$/.test(content?.trim() ?? '')) return next()

    const now = Date.now()
    const active = (await listUserRules(session)).filter((row) => isActiveRule(row, now))
    const target = latestRule(active)
    const guildId = session.guildId || ''
    if (!target || target.channelId !== session.channelId || (target.guildId || '') !== guildId) return next()

    const result = await ctx.database.remove('plate_listener_rule', {
      id: { $in: active.map((row) => row.id) },
      platform: session.platform,
      userId: session.userId,
      channelId: session.channelId,
      guildId,
    })
    if (result?.removed === 0) return next()
    logger.info(`remove rules by reply platform=${session.platform} channel=${session.channelId} user=${session.userId}`)
    return '收到'
  })

  async function retargetUserRules(session: { platform: string, channelId?: string, guildId?: string, selfId?: string, userId?: string, qq?: { d?: { author?: { member_openid?: string } } } }, now: number) {
    if (!session.userId || !session.channelId) return { changed: false, rows: [] as PlateListenerRule[] }
    const rows = await listUserRules(session)
    const guildId = session.guildId || ''
    const botSelfId = session.selfId || ''
    const mentionId = mentionUserId(session)
    const changed = rows.some((row) => row.channelId !== session.channelId || (row.guildId || '') !== guildId || (row.botSelfId || '') !== botSelfId || (row.mentionId || '') !== mentionId)
    if (changed) {
      await ctx.database.set('plate_listener_rule', {
        platform: session.platform,
        userId: session.userId,
      }, {
        channelId: session.channelId,
        guildId,
        botSelfId,
        mentionId,
        updatedAt: now,
      })
      for (const row of rows) {
        row.channelId = session.channelId
        row.guildId = guildId
        row.botSelfId = botSelfId
        row.mentionId = mentionId
        row.updatedAt = now
      }
      logger.info(`retarget platform=${session.platform} user=${session.userId} channel=${session.channelId}`)
    }
    return { changed, rows }
  }

  ctx.command('监听车牌 <...keywords:string>', '在当前群开启车牌关键词监听', commandConfig)
    .alias('车牌监听')
    .option('time', '-t, --time <time:number> 监听时长，单位小时，默认 1，最高 5')
    .option('count', '-c <count:number> 提醒条数，默认 5，最高 30')
    .usage([
      '在当前群注册车牌关键词监听。仅群聊可用。',
      '关键词不区分大小写，按包含关系匹配描述。空格分隔的条件必须同时满足。',
      `同一个条件里可用 /、\\ 或 | 分隔多个词，命中其中任意一个即可。同一次添加只能使用其中一种，混用不会添加。每个词至少 ${MIN_KEYWORD_LENGTH} 个字符，单独的 ${[...SINGLE_CHARACTER_KEYWORDS].join('、')} 不受此限制。`,
      '红黄X 和 黄红X 会自动转换为 红X/黄X，例如红黄跳、黄红跳都会变成红跳/黄跳。',
      '🐷、🐖、㊗️ 和「祝」都会自动转换为「猪」，车牌内容里的这些写法也会先转换再匹配。',
      '🚗、🚌、🚆 等车辆表情会在关键词和车牌描述中自动转换为「车」。',
      '匹配时会先去掉 number 字段中的车牌号。描述里所有与该车牌号相同的独立数字都会去掉，避免重复车牌号触发关键词；提醒时这个车牌号只放在描述前面一次。',
      '同一条规则里的条件共用同一时效和提醒次数。想分开设置时，请分多次添加。',
      `每人最多 ${MAX_KEYWORDS_PER_USER} 个不重复关键词。完全相同的条件组合不会重复添加。`,
      '每位用户同时只在一个群收到提醒。在某个群新增或修改监听后，提醒目标改为该群。',
      '同一群里命中的用户会在同一条消息里被同时 @，后面依次是车牌号和描述。提醒次数用完或超过时效后，对应规则自动失效。',
    ].join('\n'))
    .example('监听车牌 37w')
    .example('监听车牌 38w 猪车')
    .example('监听车牌 猪车 跳/e')
    .example('监听车牌 红黄跳')
    .example('监听车牌 a 38w')
    .example('监听车牌 37w -t 5 -c 30')
    .action(async ({ session, options }, ...keywords) => {
      if (!session.channelId || !session.userId || session.subtype === 'private' || session.isDirect) {
        return '该指令仅支持群聊场景。'
      }
      const current = {
        platform: session.platform,
        channelId: session.channelId,
        guildId: session.guildId,
        selfId: session.selfId,
        userId: session.userId,
        qq: (session as { qq?: { d?: { author?: { member_openid?: string } } } }).qq,
      }
      const parsed = parseKeywordInput(keywords)
      if (!parsed.ok) return parsed.error
      const requestedKeywords = new Set(parsed.groups.flat())
      if (requestedKeywords.size > MAX_KEYWORDS_PER_USER) {
        return `单次最多可提交 ${MAX_KEYWORDS_PER_USER} 个关键词。`
      }
      const now = Date.now()
      const userRules = await listUserRules(current)
      const activeRules = userRules.filter((row) => isActiveRule(row, now))
      const existingGroups = activeRules.flatMap((row) => keywordGroups(row.keywords))
      const existingKeywords = new Set(existingGroups.flat())
      const addedKeywords = [...requestedKeywords].filter((keyword) => !existingKeywords.has(keyword))
      const remainQuota = Math.max(0, MAX_KEYWORDS_PER_USER - existingKeywords.size)
      if (addedKeywords.length > remainQuota) {
        return `你的监听关键词总上限为 ${MAX_KEYWORDS_PER_USER} 个，当前还可新增 ${remainQuota} 个。`
      }
      const { changed } = await retargetUserRules(current, now)
      const targetLine = changed ? '提醒群已切换为本群。' : '提醒群: 本群'
      const requestedSignature = ruleSignature(parsed.groups)
      const duplicated = activeRules.some((row) => ruleSignature(keywordGroups(row.keywords)) === requestedSignature)
      if (duplicated) {
        return `这条监听条件已存在。${targetLine}你还可新增 ${remainQuota} 个关键词。`
      }
      const timeHours = clampInt(options.time, 1, MAX_HOURS, DEFAULT_HOURS)
      const reminderCount = clampInt(options.count, 1, MAX_COUNT, DEFAULT_COUNT)
      const expireAt = now + timeHours * 60 * 60 * 1000
      const payload: Omit<PlateListenerRule, 'id'> = {
        platform: current.platform,
        channelId: current.channelId,
        guildId: current.guildId || '',
        botSelfId: current.selfId || '',
        userId: current.userId,
        mentionId: mentionUserId(session),
        keywords: parsed.groups,
        expireAt,
        remaining: reminderCount,
        createdAt: now,
        updatedAt: now,
      }
      await ctx.database.create('plate_listener_rule', payload)
      logger.info(`create rule platform=${current.platform} channel=${current.channelId} user=${current.userId} keywords=${formatKeywords(parsed.groups)} hours=${timeHours} count=${reminderCount}`)
      return `已开启车牌监听\n条件: ${formatKeywords(parsed.groups)}\n时效: ${timeHours} 小时\n提醒次数: ${reminderCount} 次\n当前关键词: ${existingKeywords.size + addedKeywords.length}/${MAX_KEYWORDS_PER_USER}\n${targetLine}`
    })

  ctx.command('查看车牌监听', '查看你在当前群的车牌监听规则', commandConfig)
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
      const target = latestRule(active)
      const targetText = target?.channelId === session.channelId ? '本群' : `群 ${target?.channelId}`
      const lines = active
        .sort((a, b) => a.id - b.id)
        .map((row) => {
          const leftMinutes = Math.max(1, Math.ceil((row.expireAt - now) / 60000))
          return `#${row.id} 条件=${formatKeywords(row.keywords)} 剩余提醒=${row.remaining} 剩余时长≈${leftMinutes}分钟`
        })
      return `你的车牌监听规则:\n提醒群: ${targetText}\n${lines.join('\n')}`
    })

  ctx.command('取消监听 [id:number]', '取消你在当前群的车牌监听', commandConfig)
    .alias('找到车了', '找到了', '上车了', '上了', '已上车', '已上', '删除车牌监听', '取消车牌监听')
    .usage([
      '取消你自己的车牌监听，表示已经找到车。仅群聊可用，不会影响其他成员。',
      '也可以直接发送：找到车了、找到了、上车了、上了、已上车、已上。',
      '在当前提醒群发送或回复 1、11、111、1111 或 11111，可取消你在该群的有效监听。',
      '不填写编号时，取消你的全部规则，不论它们原先登记在哪个群。',
      '填写编号时，只取消对应规则，其余规则的提醒目标改为当前群。编号可通过「查看车牌监听」查询。',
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
      const current = {
        platform: session.platform,
        channelId: session.channelId,
        guildId: session.guildId,
        selfId: session.selfId,
        userId: session.userId,
        qq: (session as { qq?: { d?: { author?: { member_openid?: string } } } }).qq,
      }
      if (id == null) {
        await ctx.database.remove('plate_listener_rule', {
          platform: session.platform,
          userId: session.userId,
        })
        logger.info(`remove all rules platform=${session.platform} user=${session.userId}`)
        return '收到'
      }
      const rows = await ctx.database.get('plate_listener_rule', {
        id,
        platform: session.platform,
        userId: session.userId,
      }) as PlateListenerRule[]
      if (!rows.length) return '未找到该规则，或该规则不属于你。'
      await ctx.database.remove('plate_listener_rule', { id })
      const { changed, rows: rest } = await retargetUserRules(current, Date.now())
      logger.info(`remove rule id=${id} platform=${session.platform} user=${session.userId} channel=${session.channelId}`)
      const hasRest = rest.some((row) => row.id !== id && isActiveRule(row, Date.now()))
      if (changed && hasRest) return `已取消规则 #${id}\n其余监听的提醒群已切换为本群。`
      return `已取消规则 #${id}`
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
      await ctx.database.remove('plate_listener_rule', {
        platform: session.platform,
        channelId: session.channelId,
      })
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
    const text = getMatchText(payload)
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

    const notifiedIds = new Set<number>()
    for (const group of grouped.values()) {
      const mentionIds = [...new Set(group.rows.map((row) => {
        const target = latestByUser.get(`${row.platform}\0${row.userId}`)
        return target?.mentionId || row.userId
      }))]
      const body = buildNotifyBody(payload)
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
          await deliverNotify(bot, group.channelId, mentionIds, body)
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
      if (remaining <= 0) {
        await ctx.database.remove('plate_listener_rule', { id: row.id })
      } else {
        await ctx.database.set('plate_listener_rule', { id: row.id }, {
          remaining,
        })
      }
    }
    return { matchedGroups: grouped.size, matchedRules: notifiedIds.size }
  }

  const cleanupTimer = setInterval(async () => {
    try {
      const now = Date.now()
      const allRows = await ctx.database.get('plate_listener_rule', {}) as PlateListenerRule[]
      const expiredIds = allRows.filter((row) => row.expireAt <= now || row.remaining <= 0).map((row) => row.id)
      if (!expiredIds.length) return
      for (const id of expiredIds) {
        await ctx.database.remove('plate_listener_rule', { id })
      }
      logger.info(`cleanup expired rules count=${expiredIds.length}`)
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
      const result = await handlePayload(payload)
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
    server.close()
  })
}

export const plateListenerConfigSchema: Schema<PlateListenerConfig> = Schema.object({
  plateListenerHost: Schema.string().default('0.0.0.0').description('车牌监听 HTTP 服务监听地址'),
  plateListenerPort: Schema.natural().max(65535).default(32223).description('车牌监听 HTTP 服务监听端口'),
  plateListenerPath: Schema.string().default('/tsugu/plate-listener').description('车牌监听 HTTP 服务路径，接收 POST application/json'),
  plateListenerToken: Schema.string().role('secret').description('车牌监听 HTTP 服务令牌。填写后，请求头需要带 x-plate-token'),
}).description('车牌监听')
