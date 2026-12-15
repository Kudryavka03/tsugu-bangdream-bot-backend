import { Server, serverNameFullList } from '../config'
import type { ControlScoreInput } from './controlScore'

export interface QQAction {
    label: string
    command: string
    prefillOnly?: boolean
}

export interface QQPanel {
    title: string
    description: string
    rows: QQAction[][]
    personal?: boolean
    // A follow-up keyboard can belong to a different command than the image.
    replyCommand?: string
    fallback?: string
}

export function bindingRows(mainServer?: Server | string, cnOnly = false): QQAction[][] {
    const button = (server: Server) => ({
        label: `绑定${serverNameFullList[server]}账号`,
        command: `绑定玩家 ${Server[server]}`,
    })
    if (cnOnly) return [[button(Server.cn)]]
    const servers = [Server.cn, Server.jp, Server.en]
    const key = String(mainServer).trim().toLowerCase()
    const primary = servers.find(id => String(id) === key || Server[id] === key) ?? Server.cn
    return [servers.filter(id => id !== primary).map(button), [button(primary)]]
}

// Use the page actually rendered by the backend, which may clamp a requested page.
function pagination(list: (string | Buffer)[], pattern: RegExp) {
    if (!list.some(Buffer.isBuffer)) return
    for (const item of list) {
        if (typeof item !== 'string') continue
        const match = pattern.exec(item)
        if (!match) continue
        const page = Number(match[1])
        const total = Number(match[2])
        if (Number.isSafeInteger(total) && total > 1 && page >= 1 && page <= total) return { page, total }
    }
}

function pageButtons(page: number, total: number, label: string, command: (n: number) => string) {
    const buttons: QQAction[] = []
    if (page > 1) buttons.push({ label: `上一${label}`, command: command(page - 1) })
    if (page < total) buttons.push({ label: `下一${label}`, command: command(page + 1) })
    return [buttons]
}

export function controlScorePanel(
    input: ControlScoreInput, mainServer: number, list: (string | Buffer)[],
): QQPanel | undefined {
    const pageInfo = pagination(list, /^替代加成倍率共\s*\d+\s*种，当前为第\s*(\d+)\/(\d+)\s*页。/)
    if (!pageInfo || pageInfo.total > 10000 || !Number.isInteger(mainServer) || !Server[mainServer]) return
    const { page, total } = pageInfo
    const { targetPt, eventId, bonusRate, supportBand, cpClear, isWin, easyMode } = input
    if (!Number.isSafeInteger(targetPt) || targetPt < 0 || targetPt > 2000000000) return
    if (eventId !== undefined && (!Number.isSafeInteger(eventId) || eventId < 1)) return
    if (bonusRate !== undefined && (!Number.isFinite(bonusRate) || bonusRate < 0 || bonusRate > 425)) return
    if (supportBand !== undefined && (!Number.isSafeInteger(supportBand) || supportBand < 0 || supportBand > 10000000)) return
    const parts = ['控分', String(targetPt)]
    if (bonusRate !== undefined) parts.push(`加成${bonusRate}`)
    if (eventId !== undefined) parts.push(`活动${eventId}`)
    if (supportBand !== undefined) parts.push(`支援${supportBand}`)
    if (cpClear !== undefined) parts.push(cpClear ? '清CP' : '自由')
    if (isWin !== undefined) parts.push(isWin ? '胜利' : '失败')
    if (easyMode !== undefined) parts.push(easyMode ? '精简' : '完整')
    parts.push(Server[mainServer])
    return {
        title: `控分 · 目标 ${targetPt} PT`,
        description: `替代加成倍率，第 ${page}/${total} 页。`,
        rows: pageButtons(page, total, '页', n => `${parts.join(' ')} 第${n}页`),
    }
}

export function compositionPanel(
    eventId: number | undefined, mainServer: number, list: (string | Buffer)[],
): QQPanel | undefined {
    const pageInfo = pagination(list, /^方案[（(](\d+)\/(\d+)[）)]$/)
    if (!pageInfo || !Number.isInteger(mainServer) || !Server[mainServer]) return
    if (eventId !== undefined && (!Number.isSafeInteger(eventId) || eventId < 1)) return
    const { page, total } = pageInfo
    const prefix = eventId === undefined ? '查组队 --plan' : `查组队 ${eventId}`
    return {
        title: eventId === undefined ? '当前活动组队方案' : `活动 #${eventId} 组队方案`,
        description: `正在查看第 ${page} 个方案，共 ${total} 个。`,
        rows: pageButtons(page, total, '方案', n => `${prefix} ${n} --server ${Server[mainServer]}`),
    }
}
