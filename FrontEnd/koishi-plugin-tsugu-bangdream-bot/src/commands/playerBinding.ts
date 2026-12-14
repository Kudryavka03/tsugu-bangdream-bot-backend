import { randomBytes } from 'node:crypto'
import type { Session } from 'koishi'
import type { Config } from '../index'
import { bindingPlayerPromptWaitingTime as lifetime, serverNameFullList } from '../config'
import { Server } from '../types/Server'
import { Player } from '../types/Player'
import { bindPlayerRequest, bindPlayerVerify, cancelPlayerBinding } from '../api/remoteDB'
import { escapeQQMarkdown } from '../api/replyPanel'
import { updateUserPlayerList } from '../database/userDB'
import { qqButtonsEnabled, replyWithActions } from '../qqCards'
import { paresMessageList } from '../utils'
import { commandSearchPlayer } from './searchPlayer'
import { generateVerifyCode } from './utils'

interface Attempt {
    server: Server
    code: number
    bindingId?: string
    playerId?: number
    expiresAt: number
    step: 'input' | 'checking' | 'invalid' | 'missing' | 'mismatch'
    token?: string
    timer?: NodeJS.Timeout
}

const expired = '本次绑定已失效，请重新发送「绑定玩家」开始绑定。'
const busy = '正在处理本次绑定，请稍候。'
const pending = new WeakMap<Config, Map<string, Attempt>>()

// Only keep temporary values, never an old Koishi session or database record.
function slot(config: Config, session: Session) {
    let entries = pending.get(config)
    if (!entries) pending.set(config, entries = new Map())
    const key = JSON.stringify([session.platform, session.selfId ?? session.bot?.selfId,
        session.guildId, session.channelId, session.userId])
    function clear(attempt: Attempt) {
        if (entries.get(key) !== attempt) return
        clearTimeout(attempt.timer)
        entries.delete(key)
    }
    function get() {
        const current = entries.get(key)
        if (current && Date.now() >= current.expiresAt) clear(current)
        else return current
    }
    function save(attempt: Attempt) {
        clearTimeout(entries.get(key)?.timer)
        entries.set(key, attempt)
        attempt.timer = setTimeout(() => clear(attempt), attempt.expiresAt - Date.now()).unref()
    }
    return { get, clear, save }
}

function retryPrompt(config: Config, session: Session, attempt: Attempt, prefix: string, message: string) {
    const token = randomBytes(6).toString('hex')
    attempt.token = token
    const button = (label: string, action: string) => ({ label, command: '绑定玩家 ' + action })
    const reenter = button('重新输入ID', '重新输入ID')
    const stop = button('取消绑定', '取消绑定')
    let rows = [[reenter, stop]]
    let help = '请只发送游戏里的数字玩家 ID。'
    if (attempt.step === 'missing') {
        const alternatives = [Server.cn, Server.jp, Server.en].filter(id => id !== attempt.server).slice(0, 2)
        rows = [
            alternatives.map(id => button('绑定' + serverNameFullList[id] + '账号', '换服 ' + Server[id])),
            [reenter],
        ]
        help = '请核对 ID，也可以用同一 ID 到其他服务器查询。'
    } else if (attempt.step === 'mismatch') {
        rows = [[button('重新验证', '重新验证'), stop]]
        help = '请将个人签名或当前编队名称改成原验证码并保存，再重新验证。'
    }
    const title = '绑定' + serverNameFullList[attempt.server] + '账号失败'
    const description = [message.replace(/^错误[:：]\s*/, ''), help, '玩家 ID 自首次提交起保留 10 分钟。'].join('\n')
    const commands = rows.flat().map(({ command }) => '「' + prefix + command + '」')
    const fallback = [title, description, '可发送' + commands.join('、')].join('\n')
    if (!qqButtonsEnabled(session, config)) return fallback
    return replyWithActions(session, config, [], {
        title, description: escapeQQMarkdown(description), personal: true, fallback,
        rows: rows.map(row => row.map(({ label, command }) => ({ label, command: command + ' ' + token }))),
    }, 'query', prefix)
}

async function cancel(config: Config, session: Session, attempt: Attempt) {
    slot(config, session).clear(attempt)
    if (attempt.bindingId) {
        const result = await cancelPlayerBinding(config.RemoteDBUrl, session.platform, session.userId, attempt.bindingId)
        if (result.status !== 'success' && result.reason !== 'EXPIRED') {
            return '已停止本次绑定，远程验证码未能撤销。请重新发送「绑定玩家」获取新验证码。'
        }
    }
    return '已取消本次绑定，已绑定的账号不受影响。'
}

async function verify(config: Config, session: Session, attempt: Attempt, reply: Session = session) {
    const current = slot(config, session)
    if (current.get() !== attempt) return expired
    attempt.step = 'checking'
    const { server, playerId, code, bindingId } = attempt
    const prefix = session.stripped?.prefix || ''
    const retry = (step: 'missing' | 'mismatch', message: string) => {
        attempt.step = step
        return retryPrompt(config, reply, attempt, prefix, message)
    }
    try {
        if (config.RemoteDBSwitch) {
            const result = await bindPlayerVerify(config.RemoteDBUrl, session.platform, session.userId,
                server, playerId, 'bind', bindingId)
            if (result.status !== 'success') {
                if (current.get() !== attempt || result.reason === 'EXPIRED') return expired
                const message = String(result.data || '查询玩家信息失败')
                // Older backends only return a localized message.
                if (result.reason === 'PLAYER_NOT_FOUND' || (!result.reason && /不存在该玩家ID|玩家不存在|不存在玩家/.test(message))) {
                    return retry('missing', message)
                }
                if (result.reason === 'CODE_MISMATCH' || (!result.reason && message.trimEnd().endsWith('都与验证码不匹配'))) {
                    return retry('mismatch', message)
                }
                return message
            }
        } else {
            const player = new Player(playerId, server)
            await player.initFull(false, 3)
            if (current.get() !== attempt) return expired
            if (player.initError) return '查询玩家信息失败，请稍后重新绑定。'
            if (!player.isExist) return retry('missing', serverNameFullList[server] + '未找到玩家 ID ' + playerId + '。')
            const name = player.profile.mainUserDeck?.deckName ?? ''
            const intro = player.profile.introduction ?? ''
            if (name !== String(code) && intro !== String(code)) {
                return retry('mismatch', '评论为: "' + intro + '"\n卡组名为: "' + name + '"\n都与验证码不匹配')
            }
            await updateUserPlayerList(session, 'bind', { playerId, server }, true)
        }
    } catch (error) {
        return error instanceof Error ? error.message : '绑定失败，请稍后重试。'
    } finally {
        if (attempt.step === 'checking') current.clear(attempt)
    }
    await session.send('绑定 ' + serverNameFullList[server] + ' 玩家 ' + playerId + ' 成功，正在生成玩家状态图片')
    return paresMessageList(await commandSearchPlayer(config, playerId, server))
}

async function askForId(config: Config, session: Session, attempt: Attempt) {
    const current = slot(config, session)
    attempt.step = 'input'
    const prompt = attempt.playerId ? '请在本次对话中重新发送数字玩家 ID，验证码保持不变。' : [
        '正在绑定' + serverNameFullList[attempt.server] + '玩家，本次验证码为',
        String(attempt.code),
        '请在游戏里把个人签名（评论）或当前使用的乐队编队名称改成上面的验证码并保存。',
        '请在 10 分钟内回到本次对话，只发送你的数字玩家 ID。',
    ].join('\n')
    await session.send(prompt)
    if (current.get() !== attempt) return expired
    const timeout = attempt.expiresAt - Date.now()
    let reply = session
    const raw = qqButtonsEnabled(session, config)
        ? await session.prompt(input => { reply = input; return input.stripped.content }, { timeout })
        : await session.prompt(timeout)
    if (current.get() !== attempt) return expired
    if (!raw) {
        current.clear(attempt)
        return expired
    }
    const input = raw.trim()
    if (input === '取消绑定' || input === '取消') return cancel(config, session, attempt)
    const id = Number(input)
    if (!/^\d+$/.test(input) || !Number.isSafeInteger(id) || id < 1) {
        attempt.step = 'invalid'
        return retryPrompt(config, reply, attempt, session.stripped?.prefix || '', '玩家 ID 必须是正整数。')
    }
    if (attempt.playerId === undefined) {
        attempt.expiresAt = Date.now() + lifetime
        current.save(attempt)
    }
    attempt.playerId = id
    return verify(config, session, attempt, reply)
}

export async function startBinding(config: Config, session: Session, server: Server) {
    const current = slot(config, session)
    const previous = current.get()
    if (previous?.step === 'checking' || previous?.step === 'input') return busy
    const attempt: Attempt = { server, code: 0, expiresAt: Date.now() + lifetime, step: 'checking' }
    current.save(attempt)
    if (config.RemoteDBSwitch) {
        const result = await bindPlayerRequest(config.RemoteDBUrl, session.platform, session.userId, 'bind')
        if (current.get() !== attempt) return expired
        if (result.status !== 'success') {
            current.clear(attempt)
            return result.data
        }
        attempt.code = result.data.verifyCode
        attempt.bindingId = result.data.bindingId
    } else {
        attempt.code = generateVerifyCode()
    }
    return askForId(config, session, attempt)
}

// Buttons carry a one-use menu token, never a player ID, verification code or remote binding ID.
export function resumeBinding(config: Config, session: Session, input: string) {
    const match = /^(重新验证|取消绑定|重新输入id|换服 (cn|jp|en))(?: ([a-f0-9]{12}))?$/i.exec(input)
    if (!match) return
    const [, action, target, token] = match
    const attempt = slot(config, session).get()
    if (!attempt || (token && token !== attempt.token)) return expired
    if (attempt.step === 'checking' || attempt.step === 'input') return busy
    if (action === '取消绑定') return cancel(config, session, attempt)
    if (action === '重新验证' && attempt.step === 'mismatch') return verify(config, session, attempt)
    if (action.toLowerCase() === '重新输入id' && (attempt.step === 'missing' || attempt.step === 'invalid')) {
        return askForId(config, session, attempt)
    }
    if (target && attempt.step === 'missing') {
        attempt.server = Server[target as keyof typeof Server]
        return verify(config, session, attempt)
    }
    return expired
}
