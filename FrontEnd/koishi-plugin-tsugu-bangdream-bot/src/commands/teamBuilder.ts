import type { Command, Context, Session, User } from 'koishi'
import type { Config } from '../index'
import { bindingPrompt, getUser } from './user'
import { getUserPlayerByUser } from '../database/userDB'
import { getFuzzySearchResult, serverNameFuzzySearchResult } from '../api/fuzzySearch'
import { getServerByName, isServer, Server } from '../types/Server'
import { serverNameFullList } from '../config'
import { paresMessageList } from '../utils'
import { TeamError, isCalculationId, microCalculation, ptCalculation, ptTeamCalculation, teamCalculation, teamContext, teamDetail, teamReply, type TeamContext, type TeamMode } from '../api/teamBuilder'
import { cardGrowth, difficultyId, integer, ptRequest, scoreRangeArguments, solverPreference, songMask, supportArguments, supportBonus, temporarySongs, type PtOptions } from './teamInput'
import { createPtGuide, menuOwnerTag, type PtJob } from './teamPtGuide'
import { formatTeamResult } from './teamResults'
import { deckTimingNotice, detailPanel, detailRequest, frameArguments, microHelp, microPanel, microPlayerArgs, microRequest, scoreTimingNotice, type MicroOptions } from './teamTiming'
import { chartMirrorArgs, MIRROR_CANCELLED_NOTICE, resolveChartMirrorState } from './songChart'
import { compositionPanel, type QQPanel } from './qqActions'
import { replyWithActions } from '../qqCards'
import { budgetLabel, markTeamCommand, notifyCalculating } from '../teamReply'

const modes = [
    { label: '自动模式', key: 'auto' },
    { label: '快速模式', key: 'fast' },
    { label: '完整模式', key: 'full' },
] as const

function isPtMode(text: string) {
    return /^(pt|pt最大化|pt-maximize)$/i.test(text)
}

function isScoreMode(text: string) {
    return /^(score|分数最大化|最高分)$/i.test(text)
}

function isMode(text: string) {
    return isPtMode(text) || isScoreMode(text) || modes.some(({ key, label }) => key === text.toLowerCase() || label === text)
}

const teamGuide = (seconds: number, max: number) => [
    '组队与组曲 · 先用「绑定玩家」绑定游戏账号',
    '① 组队计算 287　选活动并查看配置，-p 2 翻页',
    '② 导入配置　导入公开主乐队，可换队后重复导入',
    '③ 添加卡牌 2164 2165 2168 -s 5 -b 4',
    '　 删除卡牌 2164　或「删除卡牌 all」清空卡池',
    '　 一键升级 / 重置等级　调整道具和角色加成',
    '④ 单曲用「选择歌曲 801 ex」',
    '　 组曲用「选择歌曲 1 232 ex」，曲位也可填 13 或 all',
    '　 重置歌曲　恢复活动歌榜曲',
    '⑤ 发送「开始计算」选择分数最大化或 PT 最大化',
    '　 开始计算 score　分数最大化：对邦、挑战直接算，组曲再选搜索方式',
    '　 开始计算 auto　按候选队伍数量自动选择',
    '　 开始计算 fast　快速搜索，可能漏掉更高分',
    '　 开始计算 full　完整搜索，耗时可能较长',
    '　 开始计算 pt　按活动引导填写 PT 参数，协力须选「四人统一」或「分别填写」',
    '　 开始计算 pt -b 282999　任务 LIVE 支援乐队综合力',
    '　 开始计算 pt -u 290000/130/7 -n 0　统一队友参数，不限个人综合力',
    '　 开始计算 pt -v CP -s 1ex -x　挑战演出，临时选曲并输出文字',
    `　 开始计算 auto --timing　击打优化：${scoreTimingNotice}`,
    `　 选队和击打优化共用时限，默认 ${budgetLabel(seconds)}。用 -d 或 --duration 指定 20 至 ${max} 秒。`,
    '　 组曲使用整个卡池。最高分搜索超时后如有可用队伍，会返回当前最佳方案。',
    '　 击打详情 计算ID [曲位]　公开查看本次得分与站位，组曲可选 1、2、3',
    `　 击打计算　${deckTimingNotice}无需导入卡池。`,
    '　 击打计算 -n　查看正常击打得分和最佳站位，不优化击打时机',
    '　 微操计算 650 sp -m　切换本次谱面方向，击打详情也可用 -m',
    '　 击打计算 Amore ex -60　临时指定曲目和难度，按 60 帧/秒显示，默认 -120',
    '　 查组队 287 2　查看已保存的第 2 个方案',
    '组队PT　按活动选择演出，-v 自由 可指定自由演出，-x 可复制参数',
    '　 -v 演出 -r 名次 -o 胜负 -b 支援 -u 队友 -n 最低综合力 -l 协力队长',
    '队伍PT　用 -c 卡牌和 -g 道具评估指定队伍',
    '组队控分 99575 100000 [-e 活动ID] [-a 0.5|0.75]　在全服常驻曲库中查补到目标 PT 的 Auto 打法',
    '以上组队计算默认返回图片，加 -x 或 --text 可查看文字版。',
    '临时选曲：-s、--song、--songs 等价。-f 日服 或 -i 2 可临时切换绑定。用「help 指令名」看用例。'
].join('\n')

const aliases = {
    组队计算: ['组队配置', '组队组曲'],
    组队帮助: ['组曲帮助'],
    查组队: ['查组曲', '查询组队'],
    导入配置: ['导入主乐队'],
    选择歌曲: ['组队选歌'],
    重置歌曲: ['重置选歌'],
    一键升级: [],
    重置等级: [],
    添加卡牌: [],
    删除卡牌: [],
    开始计算: ['计算组队'],
    击打详情: ['微操详情'],
    击打计算: ['微操计算', '打击优化', '击打优化', '击打方案', '微操方案', '打击方案'],
    组队PT: ['PT组队', '组队pt', 'pt组队'],
    PT向导: ['pt向导'],
    队伍PT: ['计算队伍PT', '队伍pt', '计算队伍pt'],
    组队控分: ['卡池控分'],
}
export const teamBuilderKeywords = Object.entries(aliases)
    .flatMap(([name, names]) => [name, ...names]).sort((a, b) => b.length - a.length)

interface AccountOptions {
    server?: string
    index?: number
    playerId?: number
}

class BindingRequired extends TeamError {
    constructor(message: string, readonly mainServer: Server) {
        super(message)
    }
}

function accountSuffix(options: AccountOptions, mainServer: number, pinServer = false) {
    return (!pinServer && options.server === undefined ? '' : ` --server ${Server[mainServer]}`) +
        (options.index === undefined ? '' : ` -i ${options.index}`)
}

function calculationBinding(session: Session, config: Config) {
    if (!config.RemoteDBSwitch) return {}
    if (!session.platform || !session.userId) throw new TeamError('无法确认当前用户，请重新发送指令。')
    return { binding: { platform: session.platform, userId: session.userId } }
}

function choicePanel(title: string, lines: string[], rows: QQPanel['rows'], prefix = ''): QQPanel {
    const description = lines.join('\n')
    const manual = rows.flat().map(({ label, command }) => `${label}「${prefix}${command}」`)
    return { title, description, rows, personal: true, fallback: [title, description, ...manual].join('\n') }
}

function supportsScore(eventType: TeamContext['eventType']) {
    return eventType === 'medley' || eventType === 'versus' || eventType === 'challenge'
}

function goalPanel({ eventId, eventType }: TeamContext, suffix: string, seconds: number, timingFlags: string, prefix?: string) {
    const medley = eventType === 'medley'
    const ptOnly = !supportsScore(eventType)
    const pt = { label: 'PT 最大化', command: `开始计算 pt ${eventId}${suffix}` }
    const score = { label: '分数最大化', command: `开始计算 ${medley ? 'score' : 'auto'} ${eventId}${timingFlags}${suffix}` }
    const free = { label: 'PT·自由', command: pt.command + ' -v 自由' }
    const rows: QQPanel['rows'] = ptOnly ? [[pt, free]] : [[score, pt]]
    if (!medley && !ptOnly) {
        const timing = { label: '击打优化', command: `开始计算 auto ${eventId} -t${timingFlags}${suffix}` }
        const cp = { label: 'PT·挑战CP', command: pt.command + ' -v CP' }
        rows.push(eventType === 'challenge' ? [timing, cp, free] : [timing, free])
    }
    const defaults = {
        medley: '三队共用道具，选中后直接计算。', versus: '选择预计名次后计算。', festival: '先选胜负，再选队内名次。',
        challenge: '默认协力，须填写队友参数。', live_try: '默认协力，须填写队友参数。',
        mission_live: '任务 LIVE 先填支援乐队综合力，协力还须填写队友参数。',
    }
    return choicePanel(`活动 ${eventId} · 选择计算目标`, [
        ptOnly ? '本活动仅支持 PT 最大化，不支持分数最大化。'
            : medley ? '分数最大化按三曲总分选队，下一步选择搜索方式。'
            : '分数最大化按正常击打选队。击打优化在分数最大化的基础上微调按键时机。',
        `PT 最大化按平均活动 PT 选队。${defaults[eventType]}`,
        `本次限时 ${budgetLabel(seconds)}。用「help 开始计算」查看参数。`,
    ], rows, prefix)
}

function medleyScorePanel(eventId: number, suffix: string, seconds: number, extra: string, prefix?: string) {
    const rows: QQPanel['rows'] = [modes.map(({ label, key }) => ({ label, command: `开始计算 ${key} ${eventId}${extra}${suffix}` }))]
    // Only offer a return path when it opens the goal menu. Bare -s/-x/-t are direct-run shortcuts.
    if (!extra) rows.push([{ label: '返回上一步', command: `开始计算 ${eventId}${suffix}` }])
    return choicePanel(`活动 ${eventId} · 分数最大化 · 选择搜索方式`, [
        ...(extra.includes(' -t') ? [`已选击打优化：${scoreTimingNotice}`] : []),
        '自动模式：按候选队伍数量选择算法。',
        '快速模式：近似搜索，可能漏掉更高分。',
        '完整模式：精确搜索，大卡池可能耗时较长。',
        `本次限时 ${budgetLabel(seconds)}。超时后如已找到完整三队，返回当前最佳方案。`,
    ], rows, prefix)
}

// Both legacy image replies and structured calculation errors can carry these messages.
function invalidEventPanel(message: string, suffix: string): QQPanel | undefined {
    const reason = message.replace(/^配置已更新。/, '').replace(/^错误[:：]\s*/, '').trim()
    const missing = /^(?:未选择活动[，。]|请先发送「组队计算 活动ID」选择活动|请先?指定活动序号)/.test(reason)
    const invalid = /^(?:活动不存在|活动\s*\d+\s*(?:为\s*\w+，请选择组曲、对邦或挑战活动|不支持该计算模式)|活动序号\d+类型为\w+，请使用 组队计算\+活动序号 设置正确的活动)[。！]?$/.test(reason)
    if (!missing && !invalid) return
    const updated = message.startsWith('配置已更新。') ? '配置已更新。' : ''
    const explanation = missing ? '还没有选择活动' : reason.startsWith('活动不存在') ? '活动不存在' : '该活动不支持组队计算'
    return {
        title: '请设置组队计算的活动 ID',
        description: `${updated}${explanation}。可选组曲、对邦或挑战，例如「组队计算 332」。PT 最大化还支持任务、试炼和 5v5。`,
        rows: [[{ label: '设置组队计算的活动ID', command: '组队计算 332' + suffix, prefillOnly: true }]],
        personal: true,
    }
}

async function account(config: Config, session: Session<'tsugu'>, options: AccountOptions, publicQuery = false) {
    const explicitPlayerId = options.playerId
    if (explicitPlayerId !== undefined && options.index !== undefined) {
        throw new TeamError('请只指定玩家 ID 或绑定序号中的一项。')
    }
    let user: User['tsugu']
    try {
        // Do not fall back to another account's local profile after a remote DB failure.
        user = config.RemoteDBSwitch || session.user?.tsugu
            ? await getUser(session, config) : (await session.observeUser(['tsugu'])).tsugu
    } catch {
        if (explicitPlayerId === undefined) throw new TeamError('读取玩家绑定失败，请检查用户数据库连接。')
        if (options.server === undefined) throw new TeamError('读取默认服务器失败，请用 --server 指定服务器。')
        user = session.user?.tsugu
    }
    const index = options.index === undefined ? undefined : integer(options.index, '绑定序号') - 1
    let mainServer = Number(user?.mainServer)
    if (options.server !== undefined) {
        const name = options.server.trim().toLowerCase()
        mainServer = getServerByName(name)
        if (!isServer(mainServer)) {
            mainServer = await serverNameFuzzySearchResult(config, name).catch(() => -1)
        }
        if (!isServer(mainServer)) throw new TeamError('无法识别服务器，请使用 jp、en、tw、cn、kr 或中文服名。')
    } else if (index !== undefined && user?.userPlayerList?.length) {
        mainServer = Number(user?.userPlayerList?.[index]?.server)
    }
    if (explicitPlayerId !== undefined) {
        if (!isServer(mainServer)) throw new TeamError('无法确定服务器，请用 --server 指定服务器。')
        return { player: { playerId: explicitPlayerId, mainServer }, defaultMirror: !!user?.defaultMirrorChart }
    }
    if (!publicQuery && Array.isArray(user?.userPlayerList) && !user.userPlayerList.length) {
        const message = options.server === undefined ? '未绑定任何玩家' : `尚未绑定${serverNameFullList[mainServer]}玩家`
        throw new BindingRequired(message, user.mainServer)
    }
    if (!isServer(mainServer)) throw new TeamError('无法确定服务器，请用「玩家状态列表」检查绑定序号。')
    if (publicQuery) return { player: { mainServer }, defaultMirror: false }
    if (!Array.isArray(user?.userPlayerList)) throw new TeamError('读取玩家绑定失败，请检查用户数据库连接。')
    if (index === undefined && !user.userPlayerList.some(p => Number(p.server) === mainServer)) {
        throw new BindingRequired(`尚未绑定${serverNameFullList[mainServer]}玩家`, user.mainServer)
    }
    const player = getUserPlayerByUser(user, mainServer, index)
    const playerId = Number(player?.playerId)
    if (!Number.isSafeInteger(playerId) || playerId < 1 || Number(player?.server) !== mainServer) {
        throw new TeamError('绑定序号无效或与指定服务器不符，请用「玩家状态列表」查看。')
    }
    return { player: { playerId, mainServer }, defaultMirror: !!user.defaultMirrorChart }
}

// Public calculation IDs must work without an account or a remote DB lookup.
// Their buttons are evaluated against the viewer's locally available preference.
function publicMirror(session: Session<'tsugu'>) {
    return !!session.user?.tsugu?.defaultMirrorChart
}

function chartDisplay(defaultMirror: boolean, requested: boolean) {
    const { effectiveMirror, mirrorCancelledByDefault } = resolveChartMirrorState(defaultMirror, requested)
    return {
        mirror: defaultMirror || requested ? effectiveMirror : undefined,
        reply: (items: unknown[]) => paresMessageList(mirrorCancelledByDefault ? [MIRROR_CANCELLED_NOTICE, ...items] : items),
    }
}

const eventOption = '-e, --event <活动ID:posint> 指定活动'
const mirrorOption = '-m, --mirror 切换本次谱面方向，默认镜像时显示原谱'
const songsOption = '-s, --song, --songs <曲目:string> 临时选曲，如 232ex,86sp,669hd，不修改已保存的选曲'
const supportOption = '-b, --support <综合力:integer> 任务 LIVE 的活动支援乐队综合力，如 --support 282999 或 支援282999'
const supportHelp = '任务 LIVE 请填支援乐队综合力，如 -b 282999 或 支援282999，折合 +94 PT。'
const ptHelp = '默认使用所选活动和歌曲。用 -e 和 -s 可临时指定。' + supportHelp
const modeOption = '-v, --mode <模式:string> PT 演出：自由、组曲、CP、对邦，推荐队伍还支持协力和 5v5'
const rankOption = '-r, --rank <名次:integer> 对邦或 5v5 的名次，1–5'
const minStatOption = '-n, --min-stat <综合力:integer> 最低个人综合力，0 不限制'
const matesOption = '-u, --mate, --mates <队友:string> 协力必填综合力/加分百分比/秒数，统一填一组或用 | 分隔四组'
const leaderOption = '-l, --leader <队长:string> 协力队长：最大综合力、随机、自己或队友序号 1–4'
const outcomeOption = '-o, --outcome <胜负:string> 5v5 胜或负'
// The help plugin recognizes hidden, but its type augmentation is optional.
const guideOption = { type: 'string', hidden: true } as const

export function registerTeamBuilderCommands(config: Config, settings: Command.Config, register: Context['command']) {
    const maxBudget = config.teamBuilderMaxBudgetSeconds ?? 300
    const defaultBudget = Math.min(config.teamBuilderBudgetSeconds ?? 180, maxBudget)
    const guide = teamGuide(defaultBudget, maxBudget)
    function command(name: keyof typeof aliases, description: string, overrides?: Command.Config) {
        const path = name === '组队计算' ? name : `组队计算/${name}`
        const cmd = register(`${path} [...args:string]`, description, { ...settings, ...overrides, captureQuote: false })
        cmd.action(({ session, next }) => {
            markTeamCommand(session, name)
            return next()
        }, true)
        // Koishi normalizes Latin letters in the command name.
        const extra = aliases[name].filter(alias => alias.toLowerCase() !== name.toLowerCase())
        if (extra.length) cmd.alias(...new Set(extra.map(alias => alias.toLowerCase())))
        return cmd
    }
    function bound(name: keyof typeof aliases, description: string, overrides?: Command.Config) {
        return command(name, description, overrides)
            .userFields(['tsugu'])
            .option('server', '-f, --server <服务器:string> 临时指定已绑定的服务器')
            .option('index', '-i, --index <序号:posint> 临时使用玩家状态列表中的账号')
    }
    type Reply = ReturnType<typeof paresMessageList> | string
    type Player = Awaited<ReturnType<typeof account>>['player']
    async function run(session: Session<'tsugu'>, options: AccountOptions,
        action: (player: Player, defaultMirror: boolean) => Promise<Reply>, publicQuery = false) {
        let player: Player
        let reply: Reply
        try {
            const current = await account(config, session, options, publicQuery)
            player = current.player
            reply = await action(player, current.defaultMirror)
        } catch (error) {
            if (error instanceof BindingRequired) return bindingPrompt(config, session, error.mainServer, error.message, 'team')
            if (!(error instanceof TeamError)) throw error
            if (!player) return error.message
            reply = error.message
        }
        if (!publicQuery && options.playerId === undefined && (typeof reply === 'string' || (Array.isArray(reply) && reply.every(item => typeof item === 'string')))) {
            const message = typeof reply === 'string' ? reply : reply.at(-1)
            const panel = message && invalidEventPanel(message, accountSuffix(options, player.mainServer))
            if (panel) return replyWithActions(session, config, [], panel, 'team')
        }
        return reply
    }
    async function profile(path: Parameters<typeof teamReply>[1],
        payload: { mainServer: number, eventId?: number, [key: string]: unknown }) {
        return paresMessageList(await teamReply(config, path, payload))
    }

    async function ptReply(mode: Exclude<TeamMode, 'maximize'>, payload: object & { supportBand?: number }, text?: boolean, autoBaseMultiplier?: number) {
        const output = await ptCalculation(config, mode, payload, text)
        return 'list' in output ? paresMessageList(output.list) : formatTeamResult(mode, output.result, payload.supportBand, autoBaseMultiplier)
    }

    const ptGuide = createPtGuide()
    async function submitPt(session: Session<'tsugu'>, player: Player, job: PtJob) {
        const { eventId, songs, support: supportBand, budgetSeconds, text = false } = job
        const request = ptRequest(job, player.mainServer, false, budgetSeconds !== undefined)
        const payload = { ...player, eventId, songs, request, supportBand, ...calculationBinding(session, config) }
        if (budgetSeconds !== undefined) {
            markTeamCommand(session, '开始计算')
            await notifyCalculating(session, budgetSeconds)
            const output = await ptTeamCalculation(config, { ...payload, text, budgetSeconds })
            return 'result' in output ? formatTeamResult('pt-maximize', output.result, supportBand) : paresMessageList(output.list)
        }
        markTeamCommand(session, '组队PT')
        return ptReply('pt-maximize', payload, text)
    }

    async function startPt(session: Session<'tsugu'>, player: Player, options: PtOptions & AccountOptions & { text?: boolean },
        eventId: number | undefined, songs: PtJob['songs'], budgetSeconds?: number) {
        markTeamCommand(session, '组队向导')
        const { index, text, mode, rank, support, minStat, mates, leader, outcome } = options
        const job: PtJob = { eventId, songs, budgetSeconds, index, text, mode, rank, support, minStat, mates, leader, outcome }
        const panel = await ptGuide.begin(session, { mainServer: player.mainServer, playerId: player.playerId }, job, () =>
            teamContext(config, { ...player, eventId, ...calculationBinding(session, config) }))
        if (panel) return replyWithActions(session, config, [], panel, 'team')
        return submitPt(session, player, job)
    }

    command('PT向导', '继续填写 PT 组队参数', { strictOptions: true })
        .userFields(['tsugu'])
        .action(async ({ session }, ...args) => {
            if (!args.length) return '发送「开始计算 pt」按活动填写参数，或发送「开始计算」选择计算目标。'
            try {
                const step = ptGuide.resume(session, args)
                if ('cancelled' in step) return '已取消本次 PT 组队。'
                if ('panel' in step) return replyWithActions(session, config, [], step.panel, 'team')
                const { job, player: original } = step.draft
                return run(session, { server: Server[original.mainServer], index: job.index }, player => {
                    if (original.playerId !== player.playerId) throw new TeamError('绑定账号已变更，请重新发起 PT 组队。')
                    return submitPt(session, player, job)
                })
            } catch (error) {
                if (error instanceof TeamError) return error.message
                throw error
            }
        })

    bound('组队计算', '选择活动、查看卡池和组队配置')
        .usage(guide)
        .option('page', '-p, --page <页码:posint> 查看指定页的卡牌，每页 60 张')
        .example('组队计算 287')
        .action(({ session, options }, ...args) => {
            if (args[0] === '帮助' || args[0] === 'help') return guide
            if (args.length > 1) return '用法「组队计算 [活动ID] [-p 页码]」。'
            return run(session, options, player => profile('/teamBuildDetail', {
                ...player, eventId: args.length ? integer(args[0], '活动 ID') : undefined, page: options.page,
            }))
        })
    command('组队帮助', '查看组队计算步骤和示例').action(() => guide)

    command('查组队', '查看已上传的组队方案，无需绑定')
        .userFields(['tsugu'])
        .option('server', '-f, --server <服务器:string> 临时指定服务器')
        .option('plan', '-p, --plan <序号:posint> 查看当前活动的指定方案')
        .usage('查组队 [活动ID] [方案序号]，默认查看当前活动的第 1 个方案。')
        .example('查组队 287 2')
        .action(({ session, options }, ...args) => {
            if (args.length > 2 || (args.length === 2 && options.plan !== undefined)) return '用法「查组队 [活动ID] [方案序号]」。'
            return run(session, options, async player => {
                const eventId = args.length ? integer(args[0], '活动 ID') : undefined
                const id = args.length > 1 ? integer(args[1], '方案序号') : options.plan
                const list = await teamReply(config, '/searchComposition', { ...player, eventId, id })
                return replyWithActions(session, config, list, compositionPanel(eventId, player.mainServer, list), 'team')
            }, true)
        })

    for (const [name, path, description] of [
        ['导入配置', '/teamBuildDetail/importPlayerData', '合并导入公开主乐队的卡牌、培养、角色加成和区域道具'],
        ['重置歌曲', '/teamBuildDetail/resetSong', '将当前活动的选曲还原为歌榜曲目'],
        ['一键升级', '/teamBuildDetail/levelUp', '将区域道具和角色加成升至本服上限'],
        ['重置等级', '/teamBuildDetail/levelReset', '清零区域道具和角色加成，保留卡池'],
    ] as const) {
        bound(name, description).action(({ session, options }, ...args) => {
            if (args.length) return `「${name}」无需填写玩家 ID。切换绑定请使用 -i 序号。`
            return run(session, options, player => profile(path, player))
        })
    }

    bound('选择歌曲', '按歌曲 ID 或曲名和难度更换曲目')
        .usage('对邦、挑战用「选择歌曲 歌曲ID或曲名 难度」。组曲在歌曲前加曲位，可填 1、2、3、13、123 或 all。')
        .example('选择歌曲 801 ex')
        .example('选择歌曲 13 232 ex')
        .example('选择歌曲 all 306 sp')
        .action(({ session, options }, ...args) => run(session, options, async player => {
            if (args.length < 2) return '请填写歌曲和难度，例如「选择歌曲 801 ex」。组曲请加曲位，例如「选择歌曲 1 232 ex」。'
            // In two-argument commands even "1" and "13" are song IDs. Keep multiword titles intact.
            const hasPosition = args.length > 2 && (/^([123]{1,3}|all|全部|全)$/i.test(args[0]) ||
                (/^\d+$/.test(args[0]) && /^\d+$/.test(args[1])))
            const id = hasPosition ? songMask(args[0]) : undefined
            const song = args.slice(hasPosition ? 1 : 0, -1).join(' ').trim()
            if (!song) return '请填写歌曲 ID 或曲名。'
            const name = args[args.length - 1]
            let difficulty = difficultyId(name)
            if (difficulty < 0) {
                const match = await getFuzzySearchResult(config, name).catch(() => undefined)
                if (match?.difficulty?.length === 1) difficulty = Number(match.difficulty[0])
            }
            if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 4) return '难度请填 EZ、NM、HD、EX 或 SP。'
            const selection = /^\d+$/.test(song) ? { songId: integer(song, '歌曲 ID') } : { songName: song }
            return profile('/teamBuildDetail/updateSong', { ...player, id, ...selection, difficulty })
        }))

    bound('添加卡牌', '按关键词或 ID 批量添加和更新卡牌')
        .option('skill_level', '-s, --skill-level, --skill_level <等级:integer> 技能等级 1–5，默认 5')
        .option('break_rank', '-b, --break-rank, --break_rank <等级:integer> 突破等级 0–4，默认 4')
        .option('level', '-l, --level <等级:integer> 卡牌实际等级，0 为满级')
        .option('training', '-t, --training <状态:string> 特训状态，1 已特训，0 未特训')
        .option('illust', '-a, --illust <状态:string> 使用特训插画填 1，使用原画填 0')
        .option('episodes', '-e, --episodes <剧情:string> 两段剧情各填 0 或 1，如 10')
        .example('添加卡牌 -s 1 -b 0 蓝 ppp 4x 5x <2171')
        .example('添加卡牌 2164 2165 2168')
        .action(({ session, options }, ...args) => run(session, options, player => {
            const text = args.join(' ').trim()
            if (!text) throw new TeamError('请填写卡牌 ID 或筛选条件，例如「添加卡牌 2164 2165」。')
            return profile('/teamBuildDetail/addCard', { ...player, ...cardGrowth(options), text })
        }))
    bound('删除卡牌', '按关键词或 ID 移除卡牌，all 清空全部卡牌')
        .example('删除卡牌 2164 2165 2168')
        .action(({ session, options }, ...args) => run(session, options, player => {
            const text = args.join(' ').trim()
            if (!text) throw new TeamError('请填写要删除的卡牌 ID 或筛选条件。')
            return profile('/teamBuildDetail/delCard', { ...player, text })
        }))

    bound('开始计算', '选择分数最大化或 PT 最大化，计算推荐队伍和站位', { strictOptions: true })
        .option('eventId', eventOption)
        .option('guide', '-k <标记:string> 向导自动附加，无需手填', guideOption)
        .option('solver', '-a, --solver <模式:string> 兼容旧版 auto、exact、fast')
        .option('hitTiming', `-t, --timing 击打优化：${scoreTimingNotice}`)
        .option('duration', `-d, --duration <秒数:string> 本次计算时限，20 至 ${maxBudget} 秒`)
        .option('mirror', mirrorOption)
        .option('text', '-x, --text 输出文字和可复制的配队参数')
        .option('songs', songsOption)
        .option('mode', modeOption)
        .option('rank', rankOption)
        .option('support', supportOption)
        .option('minStat', minStatOption)
        .option('mates', matesOption)
        .option('leader', leaderOption)
        .option('outcome', outcomeOption)
        .usage(`发送「开始计算」选择计算目标。score 是分数最大化，组曲再选搜索方式；也可直接用 auto、fast 或 full。加 -t 开启击打优化：${scoreTimingNotice}-s 1ex 临时选曲。pt 按平均活动 PT 选队，缺少参数时打开向导。协力队友必填，最低综合力默认 29 万，最高综合力当队长。${supportHelp}默认限时 ${budgetLabel(defaultBudget)}，用 -d 指定 20 至 ${maxBudget} 秒。用 -60 或 -120 设置详情帧率，发送「击打详情 计算ID」查看谱面。`)
        .example('开始计算 score 287')
        .example('开始计算 pt')
        .example('开始计算 pt 336 -b 282999')
        .example('开始计算 pt -s 1ex -n 0 -u 300000/130/7 -l 随机')
        .example('开始计算 full 287')
        .example(`开始计算 fast -d ${defaultBudget} --text`)
        .example('开始计算 fast --timing -60')
        .action(({ session, options, source }, ...args) => run(session, options, async (player, defaultMirror) => {
            markTeamCommand(session, '组队向导')
            if (args.some(arg => /^--save(?:=|$)/.test(arg))) return '已取消上传方案。-s 现在用于临时选曲，例如「开始计算 -s 1ex」。'
            if ((source?.match(/(?:^|\s)(?:-d|--duration)(?=\s|=|$)/g)?.length ?? 0) > 1) {
                throw new TeamError('计算时限请只指定一次。')
            }
            const budgetSeconds = options.duration === undefined
                ? defaultBudget : integer(options.duration, '计算时限（秒）', 20, maxBudget)
            const { fps, args: remaining } = frameArguments(args)
            const { args: positional, support } = supportArguments(remaining, options.support, source)
            // Accept the displayed two-word label when it is typed instead of clicked.
            const ptLabel = positional.findIndex((arg, i) => /^pt$/i.test(arg) && positional[i + 1] === '最大化')
            if (ptLabel >= 0) positional.splice(ptLabel, 2, 'pt')
            const selected = positional.filter(isMode)
            const mode = selected[0]
            if (selected.length > 1 || (mode && options.solver !== undefined)) return '请只选择一种计算模式。'
            const ids = positional.filter(arg => !isMode(arg))
            if (ids.length > 1 || (ids.length && options.eventId) || (ids.length && !/^\d+$/.test(ids[0]))) {
                return '用法「开始计算 [score|auto|fast|full|pt] [活动ID] [-s 1ex]」。'
            }
            let eventId = options.eventId ?? (ids.length ? integer(ids[0], '活动 ID') : undefined)
            if (options.guide !== undefined && (!eventId || options.guide !== menuOwnerTag(session, player.mainServer, player.playerId, eventId))) {
                return '这张向导卡片已失效或不属于你，请在当前会话重新发送「开始计算」。'
            }
            const pt = isPtMode(mode ?? options.solver ?? '')
            if (!pt && [options.mode, options.rank, support, options.minStat, options.mates, options.leader, options.outcome]
                .some(value => value !== undefined)) return '演出参数仅适用于 PT 最大化，例如「开始计算 pt --mode 自由」。'
            if (pt && options.hitTiming) return 'PT 最大化不支持击打优化。击打优化是在分数最大化的基础上微调按键时机，请使用「开始计算 auto -t」。'
            const text = !!options.text
            const songs = temporarySongs(options.songs, source)
            if (songs && ![1, 3].includes(songs.length)) return '临时选曲请填写一首歌曲或三首组曲。'
            if (pt) return startPt(session, player, { ...options, support }, eventId, songs, budgetSeconds)
            const score = isScoreMode(mode ?? '')
            if (score || (!mode && options.solver === undefined && !text && !options.hitTiming && !songs)) {
                const context = await teamContext(config, { ...player, eventId, ...calculationBinding(session, config) })
                if (eventId !== undefined && context.eventId !== eventId) return '返回的活动与所选活动不符，请重新指定活动 ID。'
                eventId = context.eventId
                const suffix = (options.duration === undefined ? '' : ` -d ${budgetSeconds}`) + ` -f ${Server[player.mainServer]}` +
                    (options.index === undefined ? '' : ` -i ${options.index}`) +
                    ` -k ${menuOwnerTag(session, player.mainServer, player.playerId, eventId)}`
                const timingFlags = (fps ? ` -${fps}` : '') + (options.mirror ? ' -m' : '')
                const prefix = session.stripped?.prefix
                if (!score || !supportsScore(context.eventType)) {
                    return replyWithActions(session, config, [], goalPanel(context, suffix, budgetSeconds, timingFlags, prefix), 'team')
                }
                if (context.eventType === 'medley') {
                    if (songs && songs.length !== 3) return '组曲需要三首临时曲目。'
                    const extra = (options.hitTiming ? ' -t' : '') + (text ? ' -x' : '') +
                        (songs ? ` -s ${songs.map(s => `${s.songId}:${s.difficulty}`).join(',')}` : '')
                    const panel = medleyScorePanel(eventId, timingFlags + suffix, budgetSeconds, extra, prefix)
                    return replyWithActions(session, config, [], panel, 'team')
                }
                if (songs && songs.length !== 1) return '单曲活动请只指定一首临时曲目。'
            }
            const payload = {
                ...player, ...calculationBinding(session, config), eventId, text, fps,
                songs, budgetSeconds, hitTiming: !!options.hitTiming, solverPreference: score ? 'auto' : solverPreference(mode ?? options.solver),
            }
            markTeamCommand(session, '开始计算')
            await notifyCalculating(session, budgetSeconds)
            const result = await teamCalculation(config, payload)
            const prefix = session.stripped?.prefix || ''
            const toggle = resolveChartMirrorState(defaultMirror, options.mirror).effectiveMirror !== publicMirror(session)
            if ('result' in result) {
                const hint = `击打详情 ${result.calculationId}${toggle ? ' -m' : ''}`
                return `${formatTeamResult('maximize', result.result)}\n计算 ID ${result.calculationId} · 查看谱面「${prefix}${hint}」`
            }
            if (result.timeoutStage) markTeamCommand(session, '开始计算', result.timeoutStage)
            return replyWithActions(session, config, result.list, detailPanel(result, prefix, undefined, false, toggle), 'team')
        }))

    async function showDetail(session: Session<'tsugu'>, args: string[], options: AccountOptions & MicroOptions) {
        try {
            const request = detailRequest(args, options)
            const display = async (defaultMirror: boolean, owner = {}) => {
                const chart = chartDisplay(defaultMirror, !!options.mirror)
                const result = await teamDetail(config, { ...owner, ...request, mirror: chart.mirror })
                if ('list' in result) return chart.reply(result.list)
                const toggle = !!chart.mirror !== publicMirror(session)
                const panel = detailPanel(result, session.stripped?.prefix, result.choices, request.text, toggle)
                return replyWithActions(session, config, [], panel, 'team')
            }
            // An explicit ID is public and picks its own server. Only the
            // caller's latest result requires looking up a bound account.
            if (request.calculationId) return await display(publicMirror(session))
            return run(session, options, (player, defaultMirror) =>
                display(defaultMirror, { ...player, ...calculationBinding(session, config) }))
        } catch (error) {
            if (error instanceof TeamError) return error.message
            throw error
        }
    }

    bound('击打详情', '按原计算模式查看得分、最佳站位和谱面', { strictOptions: true })
        .option('eventId', eventOption)
        .option('mirror', mirrorOption)
        .option('slot', '-k, --slot <曲位:posint> 组曲曲位 1 至 3')
        .option('text', '-x, --text 返回文字版')
        .usage(`击打详情 [计算ID] [曲位]。持有计算 ID 即可查看，无需绑定或指定服务器。省略 ID 查看自己最近一次计算。组曲可指定第 1、2 或 3 首。击打优化：${scoreTimingNotice}查看详情沿用原结果，正常击打不补算按键偏移。记录有效期 24 小时。`)
        .example('击打详情')
        .example('击打详情 T0123456789ab 2')
        .example('微操详情 T0123456789ab 2 -m')
        .action(({ session, options }, ...input) => {
            const { args, requested } = chartMirrorArgs(input, options.mirror)
            return showDetail(session, args, { ...options, mirror: requested })
        })

    bound('击打计算', `${deckTimingNotice}加 -n 查看正常击打得分和最佳站位。`, { strictOptions: true })
        .option('eventId', eventOption)
        .option('difficulty', '-d, --difficulty <难度:string> EZ、NM、HD、EX 或 SP')
        .option('slot', '-k, --slot <曲位:posint> 组曲中查看或替换的曲位 1 至 3')
        .option('normal', '-n, --normal 计算正常击打得分，不优化按键时机')
        .option('mirror', mirrorOption)
        .option('text', '-x, --text 返回文字版')
        .usage(microHelp)
        .example('击打计算')
        .example('击打计算 Amore ex -60')
        .example('微操计算 Amore ex -n')
        .example('微操计算 650 sp -m')
        .example('击打计算 801 ex -e 332')
        .action(({ session, options, source }, ...input) => {
            let selection: ReturnType<typeof microPlayerArgs>
            try {
                selection = microPlayerArgs(input, source)
            } catch (error) {
                if (error instanceof TeamError) return error.message
                throw error
            }
            const { args, requested } = chartMirrorArgs(selection.args, options.mirror)
            const explicitPlayer = selection.playerId !== undefined
            if (isCalculationId(args[0])) {
                if (explicitPlayer) return '指定玩家 ID 时，请选曲或指定活动进行实时计算。'
                return showDetail(session, args, { ...options, mirror: requested })
            }
            return run(session, { ...options, playerId: selection.playerId }, async (player, defaultMirror) => {
                const request = microRequest(args, options)
                const chart = chartDisplay(defaultMirror, requested)
                const result = await microCalculation(config, {
                    ...player, ...request, mirror: chart.mirror,
                    ...(explicitPlayer ? {} : calculationBinding(session, config)),
                })
                if (result.list) return chart.reply(result.list)
                // Only bound-account choices generate commands for the chat.
                const suffix = accountSuffix(options, player.mainServer, true)
                const panel = microPanel(result.eventId, result.choices,
                    { ...request, mirror: requested, manualSelection: explicitPlayer }, suffix, session.stripped?.prefix)
                if (explicitPlayer) return panel.fallback
                return replyWithActions(session, config, [], panel, 'team')
            })
        })

    for (const evaluate of [false, true]) {
        const cmd = bound(evaluate ? '队伍PT' : '组队PT', evaluate ? '计算指定队伍的 PT 分布' : '按平均活动 PT 推荐队伍')
            .option('eventId', eventOption)
            .option('songs', songsOption)
            .option('mode', modeOption)
            .option('rank', rankOption)
            .option('support', supportOption)
            .option('text', '-x, --text 以文字显示 PT 和可复制的站位、道具参数')
            .usage(ptHelp + (evaluate ? '' : '协力须选择统一或分别填写队友参数。对邦和 5v5 缺少名次、胜负时按提示选择。'))
        if (evaluate) {
            cmd.option('cards', '-c, --card, --cards <站位:string> 每队 5 个卡牌 ID，用逗号隔开，多队用 | 分隔')
                .option('items', '-g, --item, --items <道具:string> 乐队/属性/杂志，可复制「组队PT --text」的结果')
                .option('autoPlay', '-a, --auto 使用自动演出')
                .example('队伍PT --cards 1,5,9,13,17 --items 1/cool/performance')
        } else {
            cmd.option('minStat', minStatOption)
                .option('mates', matesOption)
                .option('leader', leaderOption)
                .option('outcome', outcomeOption)
                .example('组队PT 336 支援282999')
                .example('组队PT 329 --songs 1ex --mode CP')
                .example('组队PT 350 --mode 对邦 --rank 1')
        }
        cmd.action(({ session, options, source }, ...input) => run(session, options, async player => {
            const { args, support } = supportArguments(input, options.support, source)
            if (args.length > 1 || (args.length && options.eventId)) return '请只指定一个活动 ID。'
            const eventId = options.eventId ?? (args.length ? integer(args[0], '活动 ID') : undefined)
            const songs = temporarySongs(options.songs, source)
            if (!evaluate) return startPt(session, player, { ...options, support }, eventId, songs)
            const request = ptRequest({ ...options, support }, player.mainServer, true)
            const payload = { ...player, ...calculationBinding(session, config), eventId, songs, request, supportBand: support }
            return ptReply('pt-evaluate', payload, options.text)
        }))
    }

    bound('组队控分', '按活动和全服常驻曲库，寻找补到目标 PT 的 Auto 方案', { strictOptions: true })
        .option('eventId', eventOption)
        .option('auto', '-a, --auto, --multiplier <倍率:string> 可选 Auto 基础倍率，0.5 或 0.75（默认日服 0.75，其他服 0.5）')
        .option('support', supportOption)
        .option('text', '-x, --text 以文字显示控分方案')
        .usage('组队控分 <当前PT> <目标总PT>（也可只填待补 PT）。会自动在当前服全部已实装常驻谱面中选歌，无需指定曲目。可用 -e 指定活动，-a 0.5 或 0.75 指定 Auto 基础倍率（省略时日服 0.75，其他服 0.5）。' + supportHelp)
        .example('组队控分 1164427 1165000')
        .example('组队控分 99575 100000 -e 329 -a 0.75')
        .action(({ session, options, source }, ...input) => run(session, options, async player => {
            if (input.some(arg => /^(?:-s|--songs?)(?:=|$)/i.test(arg))) {
                return '组队控分会在当前服全部常驻谱面中自动选歌，无需也不能指定曲目。'
            }
            const { args, eventId, autoBaseMultiplier, support } = scoreRangeArguments(input, options, source)
            if (!args.length || args.length > 2) return '请发送「组队控分 当前PT 目标总PT」或「组队控分 待补PT」。'
            const currentPt = args.length === 1 ? 0 : integer(args[0], '当前 PT', 0, 2000000000)
            const targetTotalPt = integer(args[args.length - 1], '目标 PT', 1, 2000000000)
            if (currentPt >= targetTotalPt) return '目标总 PT 应高于当前 PT。'
            const request = {
                currentPt,
                targetTotalPt,
                ...(autoBaseMultiplier !== undefined && { autoBaseMultiplier }),
                missionSupportPtBonus: supportBonus(support),
                maxResults: 3,
            }
            const payload = { ...player, ...calculationBinding(session, config), eventId, request, supportBand: support }
            const effectiveAuto = autoBaseMultiplier ?? (player.mainServer === Server.jp ? 0.75 : 0.5)
            return ptReply('score-range', payload, options.text, effectiveAuto)
        }))
}
