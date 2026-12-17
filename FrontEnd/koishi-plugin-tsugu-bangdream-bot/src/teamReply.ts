import { h, type Session } from 'koishi'
import type { Config } from './index'
import { isDirectSession, qqLine } from './reminder'
import { timingTimeoutNotice } from './commands/teamTiming'

export type TeamReplyMode = 'at' | 'quote' | 'both' | 'off' | 'global'
export type QQSession = Session & {
    seq?: number
    qq?: { d?: { id?: string, group_openid?: string, author?: { member_openid?: string, user_openid?: string } } }
}

// Koishi sends the return value after the command handler has finished.
// Cordis can give the command and the send hook different proxies for one
// session. Both still refer to the same incoming event.
const sourceKey = (session: Session) => session.event ?? session
const teamCommands = new WeakMap<object, { name: string, timeoutStage?: 'selection' | 'timing' }>()
const progress = new WeakSet<object>()

export function markTeamCommand(session: Session, name: string, timeoutStage?: 'selection' | 'timing') {
    teamCommands.set(sourceKey(session), { name, timeoutStage })
}

export function teamAddress(session: QQSession, config: Config, command = teamSendContext(session)) {
    if (command === '击打详情' || command === '击打计算') return {}
    const mode = config.teamReplyMode ?? 'at'
    // Immediate guide messages never ping, even if a keyboard falls back to text.
    // Quoting and the eventual calculation result still follow the user's settings.
    const guide = command === '组队向导' || command === 'PT向导'
    const at = !guide && (mode === 'global' ? config.at : mode === 'at' || mode === 'both')
    const quote = mode === 'global' ? config.reply : mode === 'quote' || mode === 'both'
    const direct = isDirectSession(session) || session.channelId?.startsWith('private:')
    const uid = session.qq?.d?.author?.member_openid || session.userId || session.event?.user?.id
    const messageId = session.messageId || session.qq?.d?.id || session.event?.message?.id
    return { mention: at && !direct ? uid : undefined, quote: quote ? messageId : undefined }
}

// Both the QQ adapter and our raw keyboard requests share the passive reply
// sequence. Some adapter versions advance it themselves, others do not.
export async function sendSequenced(session: QQSession, content: Parameters<Session['send']>[0]) {
    const next = (session.seq || 0) + 1
    try {
        return await session.send(content)
    } finally {
        if (session.platform === 'qq') session.seq = Math.max(session.seq || 0, next)
    }
}

export function budgetLabel(seconds: number) {
    const minutes = Math.floor(seconds / 60)
    const rest = seconds % 60
    if (!minutes) return `${rest} 秒`
    return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`
}

export async function notifyCalculating(session: Session, seconds: number) {
    if (typeof session.send !== 'function') return
    const key = sourceKey(session)
    progress.add(key)
    try {
        await sendSequenced(session, `开始计算（最大 ${budgetLabel(seconds)}），请稍等。`)
    } catch {
        // A failed progress notice must not cancel the calculation.
    } finally {
        progress.delete(key)
    }
}

export function teamSendContext(source?: Session) {
    return source && teamCommands.get(sourceKey(source))?.name
}

// In QQ groups the media encoder discards ordinary Koishi at elements.
// Send the mention in Markdown immediately before media. For a text-only
// response the same Markdown message carries the answer itself.
export async function addressTeamReply(source: QQSession, outgoing: Session, config: Config, command: string) {
    if (progress.has(sourceKey(source))) return
    const { mention, quote } = teamAddress(source, config, command)
    const elements = outgoing.elements
    const internal = source.bot?.internal
    const target = source.qq?.d?.group_openid || source.channelId
    const msgId = source.messageId || source.qq?.d?.id || source.event?.message?.id
    const plain = elements.every(e => e.type === 'text')
    const completed = command === '开始计算' && elements.some(e => e.type === 'img' || e.type === 'image')
    let tagged = false
    if ((plain || completed) && mention && !isDirectSession(outgoing) && source.platform === 'qq' && target && msgId &&
        typeof internal?.sendMessage === 'function') {
        const timeout = teamCommands.get(sourceKey(source))?.timeoutStage
        const body = plain ? elements.map(e => e.attrs.content).join('')
            : timeout === 'selection' ? '组曲计算超时，已返回当前最佳队伍。'
            : timeout === 'timing' ? timingTimeoutNotice : '计算完成。'
        source.seq = (source.seq || 0) + 1
        try {
            const response = await internal.sendMessage(target, {
                msg_type: 2, msg_id: msgId, msg_seq: source.seq,
                markdown: { content: qqLine([mention], body) },
                ...(quote && { message_reference: { message_id: quote } }),
            })
            tagged = !response?.code && !(Array.isArray(response) && !response.length)
            if (tagged && plain) return true
        } catch {
            // Keep the normal adapter reply if custom Markdown is unavailable.
        }
    }
    if (!tagged && mention && !isDirectSession(outgoing) && (plain || completed || source.platform !== 'qq') &&
        !elements.some(e => e.type === 'at' && e.attrs.id === mention)) {
        elements.unshift(h.at(mention), h.text(' '))
    }
    if (quote && !elements.some(e => e.type === 'quote')) elements.unshift(h('quote', { id: quote }))
}
