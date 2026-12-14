import type { Session } from 'koishi'
import type { Config } from './index'
import type { QQPanel } from './commands/qqActions'
import { isDirectSession } from './reminder'
import { paresMessageList } from './utils'

type QQSession = Session & {
    seq?: number
    qq?: { d?: { id?: string, group_openid?: string, author?: { member_openid?: string, user_openid?: string } } }
}

export function qqButtonsEnabled(session: Session, config: Config, scope: 'team' | 'query' = 'query') {
    return session.platform === 'qq' && config.qqButtons !== 'off' &&
        (scope === 'team' || config.qqButtons !== 'team')
}

// The QQ encoder cannot keep a keyboard on a pending media attachment.
// Hand the adapter a separate text-only Markdown message with command buttons.
export async function replyWithActions(
    session: QQSession,
    config: Config,
    list: (string | Buffer)[],
    panel?: QQPanel,
    scope: 'team' | 'query' = 'query',
) {
    const plain = () => list.length ? paresMessageList(list) : [panel?.description ?? '']
    if (!panel?.rows.length || (list.length && !list.some(Buffer.isBuffer))) return plain()
    const prefix = session.stripped?.prefix || ''
    const manual = () => [panel.rows.flat().map(btn => `「${prefix}${btn.command}」`).join('  ')]
    const textPanel = () => panel.fallback ? [panel.fallback] : [panel.description, '\n', ...manual()]
    const fallback = () => list.length ? plain() : textPanel()
    if (!qqButtonsEnabled(session, config, scope)) return fallback()
    const msgId = session.messageId || session.qq?.d?.id || session.event?.message?.id
    const direct = isDirectSession(session) || !!session.channelId?.startsWith('private:')
    const internal = session.bot?.internal
    const target = direct ? session.qq?.d?.author?.user_openid || session.userId
        : session.qq?.d?.group_openid || session.channelId
    const method = direct ? internal?.sendPrivateMessage : internal?.sendMessage
    const uid = session.qq?.d?.author?.member_openid || session.userId
    if (!msgId || !target || typeof method !== 'function' || (panel.personal && !direct && !uid)) return fallback()

    const permission = panel.personal && !direct ? { type: 0, specify_user_ids: [uid] } : { type: 2 }
    const rows = panel.rows.map((row, r) => ({
        buttons: row.map(({ label, command, prefillOnly }, i) => ({
            id: `tsugu_${r}_${i}`,
            render_data: { label, visited_label: label, style: i === 0 ? 1 : 0 },
            // QQ group clicks prefill the command. Only C2C supports auto-send.
            action: {
                type: 2, data: prefix + command, permission,
                enter: direct && !prefillOnly, reply: false, unsupport_tips: `请发送「${prefix}${command}」`,
            },
        })),
    }))

    if (list.length) {
        if (typeof session.send !== 'function') return plain()
        const nextSeq = (session.seq || 0) + 1
        const sent = await session.send(plain())
        if (Array.isArray(sent) && !sent.length) return plain()
        // Match adapter-qq's per-message counter, even on versions that don't expose it.
        session.seq = Math.max(session.seq || 0, nextSeq)
    }
    try {
        session.seq = (session.seq || 0) + 1
        const response = await method.call(internal, target, {
            msg_type: 2, msg_id: msgId, msg_seq: session.seq,
            markdown: { content: `**${panel.title}**\n${panel.description}` },
            keyboard: { content: { rows } },
        })
        if (response?.code || (Array.isArray(response) && !response.length)) return list.length ? manual() : textPanel()
        return []
    } catch {
        // If QQ refuses dynamic keyboards, never repeat the query or the original reply.
        return list.length ? manual() : textPanel()
    }
}
