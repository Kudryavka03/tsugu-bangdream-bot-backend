import { h, type Session } from 'koishi'
import type { Config } from './index'
import { isDirectSession, qqLine } from './reminder'

export type TeamReplyMode = 'at' | 'quote' | 'both' | 'off' | 'global'
export type QQSession = Session & {
    seq?: number
    qq?: { d?: { id?: string, group_openid?: string, author?: { member_openid?: string, user_openid?: string } } }
}

// Koishi sends the return value after the command handler has finished.
// Cordis can give the command and the send hook different proxies for one
// session. Both still refer to the same incoming event.
const sourceKey = (session: Session) => session.event ?? session
const teamCommands = new WeakMap<object, string>()
const progress = new WeakSet<object>()

export function markTeamCommand(session: Session, name: string) {
    teamCommands.set(sourceKey(session), name)
}

export function teamAddress(session: QQSession, config: Config, command = teamSendContext(session)) {
    if (command === '击打详情' || command === '击打计算') return {}
    const mode = config.teamReplyMode ?? 'at'
    const at = mode === 'global' ? config.at : mode === 'at' || mode === 'both'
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

export async function notifyCalculating(session: Session) {
    if (typeof session.send !== 'function') return
    const key = sourceKey(session)
    progress.add(key)
    try {
        await sendSequenced(session, '计算中，请稍等。')
    } catch {
        // A failed progress notice must not cancel the calculation.
    } finally {
        progress.delete(key)
    }
}

export function teamSendContext(source?: Session) {
    return source && teamCommands.get(sourceKey(source))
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
        const body = plain ? elements.map(e => e.attrs.content).join('') : '计算完成。'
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
