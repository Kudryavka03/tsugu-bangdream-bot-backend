import type { Command, Context, Session, User } from 'koishi'
import type { Config } from '../index'
import { getUser } from './user'
import { getUserPlayerByUser } from '../database/userDB'
import { getFuzzySearchResult, serverNameFuzzySearchResult } from '../api/fuzzySearch'
import { getServerByName, isServer } from '../types/Server'
import { serverNameFullList } from '../config'
import { paresMessageList } from '../utils'
import { TeamError, teamData, teamReply } from '../api/teamBuilder'
import { cardGrowth, difficultyId, integer, ptRequest, solverPreference, songMask, supportBonus, temporarySongs } from './teamInput'
import { formatTeamResult } from './teamResults'

const guide = [
    '组队与组曲 · 先用「绑定玩家」绑定游戏账号',
    '① 组队计算 287　选活动并查看配置，-p 2 翻页',
    '② 导入配置　导入公开主乐队，可换队后重复导入',
    '③ 添加卡牌 2164 2165 2168 -s 5 -b 4',
    '　 删除卡牌 2164　或「删除卡牌 all」清空卡池',
    '　 一键升级 / 重置等级　调整道具和角色加成',
    '④ 对邦、挑战用「选择歌曲 801 ex」',
    '　 组曲用「选择歌曲 1 232 ex」，曲位也可填 13 或 all',
    '　 重置歌曲　恢复活动歌榜曲',
    '⑤ 开始计算　可加 --timing、--solver exact 或 --text',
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
    } else if (index !== undefined) {
        mainServer = Number(user?.userPlayerList?.[index]?.server)
    }
    if (!isServer(mainServer)) throw new TeamError('无法确定服务器，请用「玩家状态列表」检查绑定序号。')
    if (publicQuery) return { mainServer }
    if (!user?.userPlayerList?.length) throw new TeamError('请先使用「绑定玩家」绑定游戏账号，再进行组队。')
    let player
    try {
        player = getUserPlayerByUser(user, mainServer, index)
    } catch {
        throw new TeamError(`没有绑定${serverNameFullList[mainServer]}账号，请发送「绑定玩家 ${serverNameFullList[mainServer]}」。`)
    }
    const playerId = Number(player?.playerId)
    if (!Number.isSafeInteger(playerId) || playerId < 1 || Number(player?.server) !== mainServer) {
        throw new TeamError('绑定序号无效或与指定服务器不符，请用「玩家状态列表」查看。')
    }
    return { playerId, mainServer }
}

const eventOption = '-e, --event <活动ID:posint> 指定活动'
const songsOption = '--songs <曲目:string> 临时选曲，如 232ex,86sp,669hd，不修改已保存的选曲'
const supportOption = '--support <综合力:integer> 任务活动所需的支援队综合力'
const ptHelp = '默认使用所选活动和歌曲。任务、试炼或 5v5 活动需用 --event 和 --songs 指定，任务活动还需 --support。'

export function registerTeamBuilderCommands(config: Config, settings: Command.Config, register: Context['command']) {
    function command(name: keyof typeof aliases, description: string) {
        const path = name === '组队计算' ? name : `组队计算/${name}`
        const cmd = register(`${path} [...args:string]`, description, { ...settings, captureQuote: false })
        // Koishi normalizes Latin letters in the command name.
        const extra = aliases[name].filter(alias => alias.toLowerCase() !== name.toLowerCase())
        if (extra.length) cmd.alias(...new Set(extra.map(alias => alias.toLowerCase())))
        return cmd
    }
    function bound(name: keyof typeof aliases, description: string) {
        return command(name, description)
            .userFields(['tsugu'])
            .option('server', '--server <服务器:string> 临时指定已绑定的服务器')
            .option('index', '-i, --index <序号:posint> 临时使用玩家状态列表中的账号')
    }
    type Reply = ReturnType<typeof paresMessageList> | string
    async function run(session: Session<'tsugu'>, options: AccountOptions,
        action: (player: Awaited<ReturnType<typeof account>>) => Promise<Reply>, publicQuery = false) {
        try {
            return await action(await account(config, session, options, publicQuery))
        } catch (error) {
            if (error instanceof TeamError) return error.message
            throw error
        }
    }
    async function picture(path: Parameters<typeof teamReply>[1], payload: object) {
        return paresMessageList(await teamReply(config, path, payload))
    }

    bound('组队计算', '选择活动、查看卡池和组队配置')
        .usage(guide)
        .option('page', '-p, --page <页码:posint> 查看指定页的卡牌，每页 60 张')
        .example('组队计算 287')
        .action(({ session, options }, ...args) => {
            if (args[0] === '帮助' || args[0] === 'help') return guide
            if (args.length > 1) return '用法「组队计算 [活动ID] [-p 页码]」。'
            return run(session, options, player => picture('/teamBuildDetail', {
                ...player, eventId: args.length ? integer(args[0], '活动 ID') : undefined, page: options.page,
            }))
        })
    command('组队帮助', '查看组队计算步骤和示例').action(() => guide)

    command('查组队', '查看已上传的组队方案，无需绑定')
        .userFields(['tsugu'])
        .option('server', '--server <服务器:string> 临时指定服务器')
        .usage('查组队 [活动ID] [方案序号]，默认查看当前活动的第 1 个方案。')
        .example('查组队 287 2')
        .action(({ session, options }, ...args) => {
            if (args.length > 2) return '用法「查组队 [活动ID] [方案序号]」。'
            return run(session, options, player => picture('/searchComposition', {
                ...player, eventId: args.length ? integer(args[0], '活动 ID') : undefined,
                id: args.length > 1 ? integer(args[1], '方案序号') : undefined,
            }), true)
        })

    for (const [name, path, description] of [
        ['导入配置', '/teamBuildDetail/importPlayerData', '合并导入公开主乐队的卡牌、培养、角色加成和区域道具'],
        ['重置歌曲', '/teamBuildDetail/resetSong', '将当前活动的选曲还原为歌榜曲目'],
        ['一键升级', '/teamBuildDetail/levelUp', '将区域道具和角色加成升至本服上限'],
        ['重置等级', '/teamBuildDetail/levelReset', '清零区域道具和角色加成，保留卡池'],
    ] as const) {
        bound(name, description).action(({ session, options }, ...args) => {
            if (args.length) return `「${name}」无需填写玩家 ID。切换绑定请使用 -i 序号。`
            return run(session, options, player => picture(path, player))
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
            return picture('/teamBuildDetail/updateSong', { ...player, id, ...selection, difficulty })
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
            return picture('/teamBuildDetail/addCard', { ...player, ...cardGrowth(options), text })
        }))
    bound('删除卡牌', '按关键词或 ID 移除卡牌，all 清空全部卡牌')
        .example('删除卡牌 2164 2165 2168')
        .action(({ session, options }, ...args) => run(session, options, player => {
            const text = args.join(' ').trim()
            if (!text) throw new TeamError('请填写要删除的卡牌 ID 或筛选条件。')
            return picture('/teamBuildDetail/delCard', { ...player, text })
        }))

    bound('开始计算', '计算最高分队伍、推荐站位和技能顺序')
        .userFields(['authority'])
        .option('save', '-s, --save 将方案和后面的备注上传，需权限等级 5')
        .option('eventId', eventOption)
        .option('solver', '--solver <模式:string> 组曲求解方式 auto、exact、fast')
        .option('hitTiming', '-t, --timing 开启击打优化，可能耗时数分钟')
        .option('text', '--text 输出文字和可复制的配队参数')
        .option('songs', songsOption)
        .usage('开始计算 [活动ID]。默认返回图片，临时选曲返回文字。存方案时可用 -e 指定活动，-s 后的文字作为备注。')
        .example('开始计算 -e 287 --solver exact -s 组曲方案')
        .action(({ session, options }, ...args) => run(session, options, async player => {
            if (!options.save && (args.length > 1 || (args.length && options.eventId))) return '用法「开始计算 [活动ID]」，保存备注用 -s。'
            const eventId = options.eventId ?? (!options.save && args.length ? integer(args[0], '活动 ID') : undefined)
            const payload = { ...player, eventId, hitTiming: !!options.hitTiming, solverPreference: solverPreference(options.solver) }
            if (options.text || options.songs !== undefined) {
                if (options.save) return '文字和临时选曲模式不上传方案。请先用「选择歌曲」设置曲目，再发送「开始计算 -s 备注」。'
                return formatTeamResult('maximize', await teamData(config, 'maximize', { ...payload, songs: temporarySongs(options.songs) }))
            }
            const save = !!options.save && session.user?.authority === 5
            const replies = await picture('/calcResult', { ...payload, save, description: save ? args.join(' ').trim() || undefined : undefined })
            if (options.save && !save) replies.unshift('保存方案需要权限等级 5，本次仅计算。\n')
            return replies
        }))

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
