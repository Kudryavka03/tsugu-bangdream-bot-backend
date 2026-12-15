import { h, type Session, Universal } from 'koishi'

export interface ReminderTarget {
  platform: string
  botSelfId: string
  guildId: string
  channelId: string
  direct: boolean
  userId: string
  mentionId: string
}

export function isDirectSession(session?: Session) {
  return !!(session?.isDirect || session?.subtype === 'private'
    || session?.event?.channel?.type === Universal.Channel.Type.DIRECT)
}

export function reminderTarget(session: Session): ReminderTarget | undefined {
  const { platform, userId } = session
  const botSelfId = session.selfId || session.bot?.selfId
  const direct = isDirectSession(session)
  if (!platform || !botSelfId || !userId || (!direct && !session.channelId)) return
  const qq = (session as Session & { qq?: { d?: { author?: { member_openid?: string } } } }).qq
  return {
    platform, botSelfId, direct, userId,
    guildId: session.guildId || '', channelId: session.channelId || '',
    mentionId: qq?.d?.author?.member_openid || userId,
  }
}

// 好友按人分开，群聊按会话合并。不同类型即使编号相同也不可合并。
export function reminderKey(target: ReminderTarget) {
  return JSON.stringify(target.direct
    ? [target.platform, target.botSelfId, 'direct', target.userId]
    : [target.platform, target.botSelfId, 'group', target.guildId, target.channelId])
}

function groupLine(ids: string[], text: string) {
  const mentions = ids.flatMap((id, i) => i === 0 ? [h.at(id)] : [' ', h.at(id)])
  return [...mentions, h.escape(mentions.length ? ' ' + text : text)]
}

export function qqLine(ids: string[], text: string) {
  const labels = ids.map(id => `<qqbot-at-user id="${id.replace(/"/g, '')}" />`)
  const escaped = text.replace(/[\\`*_{}\[\]()#+\-.!|<>]/g, char => '\\' + char)
  return [...labels, escaped].join(' ')
}

export async function sendReminder(
  bot: Session['bot'], target: ReminderTarget, mentionIds: string[], body: string,
  footer = '', footerIds: string[] = [],
) {
  const { channelId, userId, guildId, direct, platform } = target
  const seq = () => Math.floor(Math.random() * 65535) + 1
  let result: unknown
  if (direct) {
    const text = footer ? body + '\n' + footer : body
    // QQ 好友主动推送使用 C2C 接口，不依赖已结束的收信 session。
    if (platform === 'qq' && typeof bot.internal?.sendPrivateMessage === 'function') {
      result = await bot.internal.sendPrivateMessage(userId, { msg_type: 0, msg_seq: seq(), content: text })
    } else {
      result = channelId && platform !== 'qq'
        ? await bot.sendMessage(channelId, h.escape(text))
        : await bot.sendPrivateMessage(userId, h.escape(text), guildId || undefined)
    }
  } else {
    const ids = [...new Set(mentionIds)]
    const last = [...new Set(footerIds)]
    const extra = last.length === ids.length ? [] : last
    if (platform === 'qq' && typeof bot.internal?.sendMessage === 'function') {
      const content = qqLine(ids, body) + (footer ? '\n\n' + qqLine(extra, footer) : '')
      result = await bot.internal.sendMessage(channelId, {
        msg_type: 2, msg_seq: seq(), markdown: { content },
      })
    } else {
      const content = groupLine(ids, body)
      if (footer) content.push('\n', ...groupLine(extra, footer))
      result = await bot.sendMessage(channelId, content)
    }
  }
  if (Array.isArray(result) && !result.length) throw new Error('未发送消息')
}
