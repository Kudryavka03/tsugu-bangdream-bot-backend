import type { Command, Context, Session, User } from 'koishi'
import type { Config } from '../index'
import { bindingPrompt, getUser } from './user'
import { getUserPlayerByUser } from '../database/userDB'
import { getFuzzySearchResult, serverNameFuzzySearchResult } from '../api/fuzzySearch'
import { getServerByName, isServer, Server } from '../types/Server'
import { serverNameFullList } from '../config'
import { paresMessageList } from '../utils'
import { TeamError, isCalculationId, microCalculation, teamCalculation, teamContext, teamData, teamDetail, teamReply, type TeamContext } from '../api/teamBuilder'
import { cardGrowth, difficultyId, integer, ptRequest, solverPreference, songMask, supportBonus, temporarySongs } from './teamInput'
import { formatTeamResult } from './teamResults'
import { detailPanel, detailRequest, frameArguments, microHelp, microPanel, microRequest, type MicroOptions } from './teamTiming'
import { chartMirrorArgs, MIRROR_CANCELLED_NOTICE, resolveChartMirrorState } from './songChart'
import { compositionPanel, type QQPanel } from './qqActions'
import { replyWithActions } from '../qqCards'
import { budgetLabel, markTeamCommand, notifyCalculating } from '../teamReply'

const modes = [
    { label: '自动模式', key: 'auto' },
    { label: '快速模式', key: 'fast' },
    { label: '完整模式', key: 'full' },
] as const

function isMode(text: string) {
    return modes.some(({ key, label }) => key === text.toLowerCase() || label === text)
}

const teamGuide = (seconds: number, max: number) => [
    '组队与组曲 · 先用「绑定玩家」绑定游戏账号',
    '① 组队计算 287　选活动并查看配置，-p 2 翻页',
    '② 导入配置　导入公开主乐队，可换队后重复导入',
    '③ 添加卡牌 2164 2165 2168 -s 5 -b 4',
    '　 删除卡牌 2164　或「删除卡牌 all」清空卡池',
    '　 一键升级 / 重置等级　调整道具和角色加成',
    '④ 对邦、挑战用「选择歌曲 801 ex」',
    '　 组曲用「选择歌曲 1 232 ex」，曲位也可填 13 或 all',
    '　 重置歌曲　恢复活动歌榜曲',
    '⑤ 发送「开始计算」选择模式，或直接输入下列指令',
    '　 开始计算 auto　按候选队伍数量自动选择',
    '　 开始计算 fast　快速搜索，可能漏掉更高分',
    '　 开始计算 full　完整搜索，耗时可能较长',
    '　 开始计算 auto --timing　自动组队后按本次选卡和道具优化站位与击打时机',
    `　 选队和击打优化共用时限，默认 ${budgetLabel(seconds)}。用 -d 或 --duration 指定 20 至 ${max} 秒。`,
    '　 组曲使用整个卡池。超时后如有可用队伍，会返回当前最佳方案。',
    '　 击打详情 计算ID [曲位]　公开查看本次得分与站位，组曲可选 1、2、3',
    '　 击打计算　查看本服歌榜曲全谱及提前、延后的击打时机，无需导入卡池',
    '　 击打计算 -n　查看正常击打得分和最佳站位，不优化击打时机',
    '　 微操计算 650 sp -m　切换本次谱面方向，击打详情也可用 -m',
    '　 击打计算 Amore ex -60　临时指定曲目和难度，按 60 帧/秒显示，默认 -120',
    '　 查组队 287 2　查看已保存的第 2 个方案',
    '组队PT　最大化平均 PT',
    '队伍PT　用 --cards 和 --items 评估指定队伍',
    '组队控分 99575 100000　查补到目标 PT 的打法',
    '用「help 指令名」看用例。--server 日服 或 -i 2 可临时切换绑定。'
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
    队伍PT: ['计算队伍PT', '队伍pt', '计算队伍pt'],
    组队控分: ['卡池控分'],
}
export const teamBuilderKeywords = Object.entries(aliases)
    .flatMap(([name, names]) => [name, ...names]).sort((a, b) => b.length - a.length)

interface AccountOptions {
    server?: string
    index?: number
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

function modePanel({ eventId, eventType }: TeamContext, suffix: string, seconds: number, fps?: number, prefix = ''): QQPanel {
    const medley = eventType === 'medley'
    const start = (key: string, timing = false) =>
        `开始计算 ${key} ${eventId}${timing ? ' --timing' : ''}${fps ? ' -' + fps : ''}${suffix}`
    const rows: QQPanel['rows'] = medley ? [
        modes.map(({ label, key }) => ({ label, command: start(key) })),
    ] : [[
        { label: '常规模式', command: start('auto') },
        { label: '击打优化', command: start('auto', true) },
    ]]
    const title = `活动 ${eventId} · 选择计算模式`
    const description = [
        medley ? '自动模式按候选队伍数量选择组队算法。' : '常规模式按标准击打时机计算最高分。',
        medley ? `快速模式可能漏掉更高分。各模式限时 ${budgetLabel(seconds)}，超时后如有可用队伍，会返回当前最佳方案。`
            : `击打优化会计算提前或延后按键的时机。各模式限时 ${budgetLabel(seconds)}。`,
        medley ? '三首共用道具，按曲序累计连击和分数。' : '两种模式都使用已选的歌曲、难度和卡池。',
    ].join('\n')
    const manual = rows.flat().map(({ label, command }) => `${label}「${prefix}${command}」`)
    return { title, description, rows, personal: true, fallback: [title, description, ...manual].join('\n') }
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
        description: `${updated}${explanation}。请选择组曲、对邦或挑战活动，例如「组队计算 332」。发送前可修改编号。`,
        rows: [[{ label: '设置组队计算的活动ID', command: '组队计算 332' + suffix, prefillOnly: true }]],
        personal: true,
    }
}

async function account(config: Config, session: Session<'tsugu'>, options: AccountOptions, publicQuery = false) {
    let user: User['tsugu']
    try {
        // Do not fall back to another account's local profile after a remote DB failure.
        user = config.RemoteDBSwitch || session.user?.tsugu
            ? await getUser(session, config) : (await session.observeUser(['tsugu'])).tsugu
    } catch {
        throw new TeamError('读取玩家绑定失败，请检查用户数据库连接。')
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
const songsOption = '--songs <曲目:string> 临时选曲，如 232ex,86sp,669hd，不修改已保存的选曲'
const supportOption = '--support <综合力:integer> 任务活动所需的支援队综合力'
const ptHelp = '默认使用所选活动和歌曲。任务、试炼或 5v5 活动需用 --event 和 --songs 指定，任务活动还需 --support。'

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
            .option('server', '--server <服务器:string> 临时指定已绑定的服务器')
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
        if (!publicQuery && (typeof reply === 'string' || (Array.isArray(reply) && reply.every(item => typeof item === 'string')))) {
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
        .option('server', '--server <服务器:string> 临时指定服务器')
        .option('plan', '--plan <序号:posint> 查看当前活动的指定方案')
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
        .option('skill_level', '-s, --skill_level <等级:integer> 技能等级 1–5，默认 5')
        .option('break_rank', '-b, --break_rank <等级:integer> 突破等级 0–4，默认 4')
        .option('level', '-l, --level <等级:integer> 卡牌实际等级，0 为满级')
        .option('training', '--training <状态:string> 特训状态，1 已特训，0 未特训')
        .option('illust', '--illust <状态:string> 使用特训插画填 1，使用原画填 0')
        .option('episodes', '--episodes <剧情:string> 两段剧情各填 0 或 1，如 10')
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

    bound('开始计算', '选择计算模式，计算最高分队伍、推荐站位和技能顺序', { strictOptions: true })
        .userFields(['authority'])
        .option('save', '-s, --save 将方案和后面的备注上传，需权限等级 5')
        .option('eventId', eventOption)
        .option('solver', '--solver <模式:string> 兼容旧版 auto、exact、fast')
        .option('hitTiming', '-t, --timing 组队后按本次选卡和道具优化站位与击打时机')
        .option('duration', `-d, --duration <秒数:string> 本次计算时限，20 至 ${maxBudget} 秒`)
        .option('mirror', mirrorOption)
        .option('text', '--text 输出文字和可复制的配队参数')
        .option('songs', songsOption)
        .usage(`发送「开始计算」选择模式。组曲可用 auto、fast 或 full 指定组队算法。选队和击打优化默认共用 ${budgetLabel(defaultBudget)}，可用 -d 秒数 指定 20 至 ${maxBudget} 秒。加 --timing 优化击打时机。用 -60 或 -120 设置详情显示帧率。用「击打详情 计算ID」查看谱面。保存方案用 -e 指定活动，-s 后填写备注。`)
        .example('开始计算 full 287')
        .example(`开始计算 fast -d ${defaultBudget} --text`)
        .example('开始计算 fast --timing -60')
        .action(({ session, options, source }, ...args) => run(session, options, async (player, defaultMirror) => {
            // Preserve remarks starting with a mode name, e.g. 开始计算 -s fast 方案.
            const beforeSave = source?.split(/(?:^|\s)(?:-s|--save)(?=\s|$)/, 1)[0]
            const modeBeforeSave = beforeSave?.split(/\s+/).some(isMode)
            if ((source?.match(/(?:^|\s)(?:-d|--duration)(?=\s|=|$)/g)?.length ?? 0) > 1) {
                throw new TeamError('计算时限请只指定一次。')
            }
            const budgetSeconds = options.duration === undefined
                ? defaultBudget : integer(options.duration, '计算时限（秒）', 20, maxBudget)
            const { fps, args: remaining } = frameArguments(args, options.save ? beforeSave ?? '' : undefined)
            args = remaining
            const selected = (options.save ? args.slice(0, modeBeforeSave ? 1 : 0) : args).filter(isMode)
            const mode = selected[0]
            if (selected.length > 1 || (mode && options.solver !== undefined)) return '请只选择一种计算模式。'
            const ids = options.save ? [] : args.filter(arg => !isMode(arg))
            if (ids.length > 1 || (ids.length && options.eventId) || (ids.length && !/^\d+$/.test(ids[0]))) {
                return '用法「开始计算 [auto|fast|full] [活动ID]」，保存备注用 -s。'
            }
            const eventId = options.eventId ?? (ids.length ? integer(ids[0], '活动 ID') : undefined)
            // Preserve direct calls using the legacy options. Never copy save options or remarks to a keyboard.
            if (!mode && options.solver === undefined && !options.save && !options.text && !options.hitTiming && options.songs === undefined) {
                const context = await teamContext(config, { ...player, eventId, ...calculationBinding(session, config) })
                const suffix = (options.duration === undefined ? '' : ` -d ${budgetSeconds}`) +
                    (options.mirror ? ' -m' : '') + accountSuffix(options, player.mainServer, true)
                const panel = modePanel(context, suffix, budgetSeconds, fps, session.stripped?.prefix)
                return replyWithActions(session, config, [], panel, 'team')
            }
            const text = !!options.text || options.songs !== undefined
            if (text && options.save) return '文字和临时选曲模式不上传方案。请先用「选择歌曲」设置曲目，再发送「开始计算 auto -s 备注」。'
            const save = !!options.save && session.user?.authority === 5
            const description = save ? args.slice(mode ? 1 : 0).join(' ').trim() || undefined : undefined
            const songs = temporarySongs(options.songs)
            if (songs && ![1, 3].includes(songs.length)) return '临时选曲请填写一首歌曲或三首组曲。'
            const payload = {
                ...player, ...calculationBinding(session, config), eventId, text, save, description, fps,
                songs, budgetSeconds, hitTiming: !!options.hitTiming, solverPreference: solverPreference(mode ?? options.solver),
            }
            await notifyCalculating(session, budgetSeconds)
            const result = await teamCalculation(config, payload)
            const prefix = session.stripped?.prefix || ''
            const toggle = resolveChartMirrorState(defaultMirror, options.mirror).effectiveMirror !== publicMirror(session)
            if ('result' in result) {
                const hint = `击打详情 ${result.calculationId}${toggle ? ' -m' : ''}`
                return `${formatTeamResult('maximize', result.result)}\n计算 ID ${result.calculationId} · 查看谱面「${prefix}${hint}」`
            }
            if (result.timeoutStage) markTeamCommand(session, '开始计算', result.timeoutStage)
            if (options.save && !save) result.list.unshift('保存方案需要权限等级 5，本次仅计算。\n')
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
        .option('slot', '--slot <曲位:posint> 组曲曲位 1 至 3')
        .option('text', '--text 返回文字版')
        .usage('击打详情 [计算ID] [曲位]。持有计算 ID 即可查看，无需绑定或指定服务器。省略 ID 查看自己最近一次计算。组曲可指定第 1、2 或 3 首。常规结果沿用正常击打得分，不计算按键偏移。记录有效期 24 小时。')
        .example('击打详情')
        .example('击打详情 T0123456789ab 2')
        .example('微操详情 T0123456789ab 2 -m')
        .action(({ session, options }, ...input) => {
            const { args, requested } = chartMirrorArgs(input, options.mirror)
            return showDetail(session, args, { ...options, mirror: requested })
        })

    bound('击打计算', '默认优化击打时机，加 -n 查看正常击打得分和最佳站位', { strictOptions: true })
        .option('eventId', eventOption)
        .option('difficulty', '-d, --difficulty <难度:string> EZ、NM、HD、EX 或 SP')
        .option('slot', '--slot <曲位:posint> 组曲中查看或替换的曲位 1 至 3')
        .option('normal', '-n, --normal 计算正常击打得分，不优化按键时机')
        .option('mirror', mirrorOption)
        .option('text', '--text 返回文字版')
        .usage(microHelp)
        .example('击打计算')
        .example('击打计算 Amore ex -60')
        .example('微操计算 Amore ex -n')
        .example('微操计算 650 sp -m')
        .example('击打计算 801 ex -e 332')
        .action(({ session, options }, ...input) => {
            const { args, requested } = chartMirrorArgs(input, options.mirror)
            if (isCalculationId(args[0])) return showDetail(session, args, { ...options, mirror: requested })
            return run(session, options, async (player, defaultMirror) => {
                const request = microRequest(args, options)
                const chart = chartDisplay(defaultMirror, requested)
                const result = await microCalculation(config, {
                    ...player, ...request, mirror: chart.mirror, ...calculationBinding(session, config),
                })
                if (result.list) return chart.reply(result.list)
                // Live song confirmation stays private and preserves the account.
                const suffix = accountSuffix(options, player.mainServer, true)
                const panel = microPanel(result.eventId, result.choices, { ...request, mirror: requested }, suffix, session.stripped?.prefix)
                return replyWithActions(session, config, [], panel, 'team')
            })
        })

    for (const evaluate of [false, true]) {
        const mode = evaluate ? 'pt-evaluate' : 'pt-maximize'
        const cmd = bound(evaluate ? '队伍PT' : '组队PT', evaluate ? '计算指定队伍的 PT 分布' : '按平均活动 PT 推荐队伍')
            .option('eventId', eventOption)
            .option('songs', songsOption)
            .option('mode', '--mode <模式:string> 自由、组曲、CP、对邦，推荐队伍还支持协力和 5v5')
            .option('rank', '--rank <名次:integer> 对邦或 5v5 的名次，1–5')
            .option('support', supportOption)
            .usage(ptHelp)
        if (evaluate) {
            cmd.option('cards', '--cards <站位:string> 每队 5 个卡牌 ID，用逗号隔开，多队用 | 分隔')
                .option('items', '--items <道具:string> 乐队/属性/杂志，可复制「组队PT」的结果')
                .option('autoPlay', '--auto 使用自动演出')
                .example('队伍PT --cards 1,5,9,13,17 --items 1/cool/performance')
        } else {
            cmd.option('minStat', '--min-stat <综合力:integer> 最低个人综合力')
                .option('mates', '--mates <队友:string> 协力队友综合力/加分百分比/秒数，例 300000/130/7')
                .option('outcome', '--outcome <胜负:string> 5v5 胜或负')
                .example('组队PT 329 --songs 1ex --mode CP')
                .example('组队PT 350 --mode 对邦 --rank 1')
        }
        cmd.action(({ session, options }, ...args) => run(session, options, async player => {
            if (args.length > 1 || (args.length && options.eventId)) return '请只指定一个活动 ID。'
            const eventId = options.eventId ?? (args.length ? integer(args[0], '活动 ID') : undefined)
            const request = ptRequest(options, player.mainServer, evaluate)
            return formatTeamResult(mode, await teamData(config, mode, {
                ...player, eventId, songs: temporarySongs(options.songs), request,
            }))
        }))
    }

    bound('组队控分', '根据卡池和选曲，寻找补到目标 PT 的 Auto 方案')
        .option('eventId', eventOption)
        .option('songs', songsOption)
        .option('support', supportOption)
        .usage('组队控分 <当前PT> <目标总PT>。也可只填待补 PT。' + ptHelp)
        .example('组队控分 99575 100000 -e 329 --songs 20ex,128ex')
        .action(({ session, options }, ...args) => run(session, options, async player => {
            if (!args.length || args.length > 2) return '请发送「组队控分 当前PT 目标总PT」或「组队控分 待补PT」。'
            const currentPt = args.length === 1 ? 0 : integer(args[0], '当前 PT', 0, 2000000000)
            const targetTotalPt = integer(args[args.length - 1], '目标 PT', 1, 2000000000)
            if (currentPt >= targetTotalPt) return '目标总 PT 应高于当前 PT。'
            const request = { currentPt, targetTotalPt, missionSupportPtBonus: supportBonus(options.support), maxResults: 3 }
            return formatTeamResult('score-range', await teamData(config, 'score-range', {
                ...player, eventId: options.eventId, songs: temporarySongs(options.songs), request,
            }))
        }))
}
