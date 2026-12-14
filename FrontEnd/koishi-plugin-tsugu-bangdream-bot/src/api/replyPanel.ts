import { AsyncLocalStorage } from 'node:async_hooks'
import type { QQAction, QQPanel } from '../commands/qqActions'

// A command may await several requests. Never share its QQ target with other commands.
type PanelSender = (panel: QQPanel) => Promise<boolean>
const panelSender = new AsyncLocalStorage<PanelSender>()

export function withPanelSender<T>(send: PanelSender, run: () => T): T {
    return panelSender.run(send, run)
}

function validButton(button: QQAction): boolean {
    return typeof button?.label === 'string' && !!button.label.trim() &&
        typeof button.command === 'string' && !!button.command.trim() &&
        !/[\p{Cc}\u2028\u2029]/u.test(button.label + button.command) &&
        (button.prefillOnly === undefined || typeof button.prefillOnly === 'boolean')
}

export function escapeQQMarkdown(text: string) {
    return text.replace(/[\\\x60*_\[\]<>@~]/g, '\\$&')
}

// null means the keyboard has already been sent. An empty media reply is still [].
export async function readReplyPanel(bytes: Buffer): Promise<string[] | null> {
    const invalid = '错误: 后端返回的提示格式无效'
    let data
    try {
        data = JSON.parse(bytes.toString('utf8'))
    } catch {
        return [invalid]
    }
    if (data?.type !== 'panel') return [invalid]
    const { version, title, description, rows } = data
    const fallback = typeof data.fallback === 'string' && data.fallback
        ? data.fallback : (typeof description === 'string' && description || invalid)
    if (version !== 1 || typeof title !== 'string' || typeof description !== 'string' ||
        !Array.isArray(rows) || !rows.every(row => Array.isArray(row) && row.length && row.every(validButton))) {
        return [fallback]
    }
    if (!rows.length) return [description || fallback]
    const send = panelSender.getStore()
    if (send && await send({ title: escapeQQMarkdown(title), description: escapeQQMarkdown(description), rows, fallback })) return null
    return [fallback]
}
