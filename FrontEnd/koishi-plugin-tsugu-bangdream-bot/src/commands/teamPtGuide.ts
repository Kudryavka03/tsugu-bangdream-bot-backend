import { createHmac, randomBytes } from 'node:crypto'
import type { Session } from 'koishi'
import type { QQSession } from '../teamReply'
import { TeamError, type TeamContext } from '../api/teamBuilder'
import type { Server } from '../types/Server'
import type { QQAction, QQPanel } from './qqActions'
import { integer, ptVariant, teammate, type PtOptions, type temporarySongs } from './teamInput'

export interface PtJob extends PtOptions {
    eventId?: number
    songs?: ReturnType<typeof temporarySongs>
    index?: number
    text?: boolean
    // Only 开始计算 has a search budget. Both commands use the event's PT variant.
    budgetSeconds?: number
}

type Player = { mainServer: Server, playerId: number }

// QQ restricts clicks, but a copied command (including the text fallback) must also
// belong to the same sender, bot and conversation when it reaches Koishi.
function guideKey(session: QQSession) {
    const qq = session.qq?.d
    const author = qq?.author?.member_openid || qq?.author?.user_openid
    const uid = session.userId || session.event?.user?.id || author
    if (!uid) throw new TeamError('无法确认向导发起人，请直接填写完整参数。')
    return JSON.stringify([session.platform, session.selfId ?? session.bot?.selfId, session.guildId,
        session.channelId, qq?.group_openid, uid, author])
}

// The score menus are reusable and stateless. Never put an openid or a player ID
// into a visible button. PT input steps still use their own single-use tokens.
const menuSecret = randomBytes(32)
export function menuOwnerTag(session: QQSession, server: Server, playerId: number, eventId: number) {
    return createHmac('sha256', menuSecret).update(JSON.stringify([guideKey(session), server, playerId, eventId]))
        .digest('hex').slice(0, 16)
}

type Step = 'support' | 'mates' | 'outcome' | 'rank' | 'leader'
interface Draft {
    player: Player
    job: PtJob
    mission: boolean
    members: string[]
    step: Step
}

const defaults: Record<TeamContext['eventType'], string> = {
    medley: 'medley', challenge: 'cooperative', mission_live: 'cooperative', live_try: 'cooperative',
    versus: 'versus', festival: 'festival',
}

function nextStep({ job, mission }: Pick<Draft, 'job' | 'mission'>): Step | undefined {
    if (mission && job.support == null) return 'support'
    if (job.mode === 'cooperative' && job.mates == null) return 'mates'
    if (job.mode === 'festival' && job.outcome == null) return 'outcome'
    if ((job.mode === 'versus' || job.mode === 'festival') && job.rank == null) return 'rank'
}

// Buttons carry only a short, single-use step token. Teammates and temporary
// charts stay in the initiating user's conversation, never in the keyboard.
function panel(draft: Draft, token: string, prefix: string, error?: string): QQPanel {
    const { job, step, members } = draft
    const rows: QQAction[][] = []
    const button = (label: string, action: string, prefillOnly = false): QQAction => ({
        label, command: `PT向导 ${token} ${action}`, prefillOnly,
    })
    const cancel = button('取消', '取消')
    const field = '综合力/加分/秒数'
    let title: string, prompt: string
    switch (step) {
        case 'support':
            title = '任务 LIVE · 支援乐队'
            prompt = '请将命令中的 290000 改为你在游戏内实际的支援乐队综合力，再发送。没有支援请填 0。不要填主队综合力或 PT。'
            rows.push([button('填写支援综合力', '支援 290000', true), cancel])
            break
        case 'mates': {
            const separate = members.length > 0
            title = separate ? `协力 · 队友 ${members.length + 1}/4` : '协力 · 选择队友填写方式'
            const minStat = job.minStat ?? (job.budgetSeconds ? 290000 : 0)
            prompt = (separate ? `已填 ${members.length} 人，请填写第 ${members.length + 1} 位。` : '队友参数必填。四人相同只填一组，分别填写从第 1 位开始。') +
                '\n替换末尾的「综合力/加分/秒数」，例如 290000/130/7（加分 130%）。' +
                `\n最低综合力：${minStat || '不限制'}，协力队长：${job.leader ?? '最高综合力'}。`
            if (separate) {
                rows.push([button(`填写队友 ${members.length + 1}`, `分别 ${field}`, true), button('重新选择', '重填'), cancel])
            } else {
                rows.push([button('四人统一', `统一 ${field}`, true), button('分别填写', `分别 ${field}`, true)],
                    [button('改最低综合力', '门槛 综合力', true), button('改队长', '队长'), cancel])
            }
            break
        }
        case 'leader':
            title = '协力 · 队长选择'
            prompt = '只影响协力演出的队长选择。队友序号按填写顺序排列。'
            rows.push(['最高综合力', '自己', '随机'].map(label => button(label, `队长 ${label}`)),
                [1, 2, 3, 4].map(i => button(`队友 ${i}`, `队长 ${i}`)), [cancel])
            break
        case 'outcome':
            title = '5v5 · 队伍结果'
            prompt = job.rank == null ? '先选队伍胜负，再选队内名次。' : `队内第 ${job.rank} 名，请选择队伍胜负。`
            rows.push([button('队伍获胜', '结果 胜'), button('队伍未获胜', '结果 负'), cancel])
            break
        case 'rank': {
            const festival = job.mode === 'festival'
            title = festival ? '5v5 · 队内名次' : '对邦 · 预计名次'
            prompt = festival ? `队伍结果：${job.outcome}。选择队内名次后计算。` : '选择预计名次后计算。'
            const buttons = [1, 2, 3, 4, 5].map(rank => button(`第${rank}名`, `名次 ${rank}`))
            rows.push(buttons.slice(0, 3), [...buttons.slice(3), cancel])
            break
        }
    }
    title = `活动 ${job.eventId} · ${title}`
    const description = [error, prompt, '10 分钟内有效，填完后自动计算。'].filter(Boolean).join('\n')
    const manual = rows.flat().map(b => `${b.label}「${prefix}${b.command}」`)
    return { title, description, rows, personal: true, fallback: [title, description, ...manual].join('\n') }
}

function fill(draft: Draft, [action, value, ...rest]: string[]) {
    const { job, step, members } = draft
    if (rest.length) throw new TeamError('请按卡片格式填写本步参数。')
    if (step === 'support' && action === '支援') {
        job.support = integer(value, '支援乐队综合力', 0, 10000000)
    } else if (step === 'outcome' && action === '结果' && (value === '胜' || value === '负')) {
        job.outcome = value
    } else if (step === 'rank' && action === '名次') {
        job.rank = integer(value, '名次', 1, 5)
    } else if (step === 'leader' && action === '队长' && /^(最高综合力|自己|随机|[1-4])$/.test(value)) {
        job.leader = value
    } else if (step === 'mates' && !members.length && action === '队长' && !value) {
        return 'leader'
    } else if (step === 'mates' && action === '门槛') {
        job.minStat = integer(value, '最低综合力', 0)
    } else if (step === 'mates' && action === '重填') {
        members.length = 0
    } else if (step === 'mates' && (action === '分别' || (action === '统一' && !members.length))) {
        teammate(value)
        if (action === '统一') job.mates = value
        else {
            members.push(value)
            if (members.length === 4) job.mates = members.join('|')
        }
    } else throw new TeamError('请使用当前步骤的按钮或指令。')
    return nextStep(draft)
}

export function createPtGuide() {
    const drafts = new Map<string, { token: string, draft: Draft, expires: number, timer: NodeJS.Timeout }>()
    function clear(id: string) {
        clearTimeout(drafts.get(id)?.timer)
        drafts.delete(id)
    }
    function show(session: Session, draft: Draft, error?: string) {
        const id = guideKey(session)
        clear(id)
        const token = randomBytes(5).toString('hex')
        const ttl = 10 * 60_000
        const timer = setTimeout(() => clear(id), ttl).unref()
        drafts.set(id, { token, draft, expires: Date.now() + ttl, timer })
        return panel(draft, token, session.stripped?.prefix ?? '', error)
    }
    async function begin(session: Session, player: Player, job: PtJob, context: () => Promise<TeamContext>) {
        const variant = ptVariant(job, false, job.budgetSeconds !== undefined)
        // Known complete requests go straight to the original endpoint. Otherwise
        // resolve the event once, without writing the profile or starting a search.
        if (session.userId) clear(guideKey(session))
        if (variant && !nextStep({ job: { ...job, mode: variant }, mission: variant === 'solo' || variant === 'cooperative' })) return
        const { eventId, eventType } = await context()
        if (job.eventId != null && job.eventId !== eventId) throw new TeamError('返回的活动与所选活动不符，请重新指定活动 ID。')
        const mode = variant ?? defaults[eventType]
        if (mode !== defaults[eventType] && !(mode === 'solo' && eventType !== 'medley')) {
            throw new TeamError('演出模式与活动不符，请用「开始计算」查看支持的模式。')
        }
        if (job.songs && job.songs.length !== (eventType === 'medley' ? 3 : 1)) {
            throw new TeamError(eventType === 'medley' ? '组曲需要三首临时曲目。' : '单曲活动请只指定一首临时曲目。')
        }
        job.eventId = eventId
        job.mode = mode
        if (!variant) ptVariant(job, false, job.budgetSeconds !== undefined)
        const mission = eventType === 'mission_live'
        const step = nextStep({ job, mission })
        if (step) return show(session, { player, job, mission, members: [], step })
    }
    function resume(session: Session, [token, ...input]: string[]) {
        const id = guideKey(session)
        const current = drafts.get(id)
        if (!current || current.token !== token || Date.now() >= current.expires) {
            throw new TeamError('这张卡片已失效或不属于你，请用最新卡片或重新发送「开始计算 pt」。')
        }
        const { draft } = current
        if (input[0] === '取消') {
            clear(id)
            return { cancelled: true } as const
        }
        try {
            const step = fill(draft, input)
            if (step) return { panel: show(session, { ...draft, step }) } as const
        } catch (error) {
            if (!(error instanceof TeamError)) throw error
            return { panel: show(session, draft, error.message) } as const
        }
        // Consume before awaiting the binding check so repeated clicks cannot run twice.
        clear(id)
        return { draft } as const
    }
    return { begin, resume }
}
