import { Argv } from 'koishi'
import { isCalculationId, TeamError, type MicroChoice, type TeamRun } from '../api/teamBuilder'
import type { QQPanel } from './qqActions'
import { difficultyId, integer } from './teamInput'

const levels = ['EZ', 'NM', 'HD', 'EX', 'SP']

export const normalHitNotice = '本次为正常击打出分，不包含击打优化。'
export const scoreTimingNotice = '在分数最大化的基础上微调按键时机，不更换已选的卡牌和道具。'
export const deckTimingNotice = '固定当前阵容的五张卡和道具，在分数最大化的基础上微调按键时机。'
export const timingTimeoutNotice = '击打优化超时，按键时机微调未完成，已返回分数最大化阶段的正常击打结果。'

export const microHelp = [
    `「击打计算」默认开启击打优化：${deckTimingNotice}无需导入卡池，多首歌榜曲时先选歌。`,
    '加 -n 或 --normal 只计算正常击打得分和最佳站位，不优化按键时机。例如「微操计算 Amore ex -n」。',
    '加 -m、--mirror、镜像或反转可切换本次谱面方向。已开启「默认镜像谱面」时，加 -m 查看原谱。文字版同步切换轨道和滑动方向。',
    '从左到右查看推荐站位，第三张为队长。若需调整站位，会提示摆放建议。',
    '持有计算 ID 即可用「击打详情 计算ID [曲位]」或「击打计算 计算ID [曲位]」查看公开谱面，无需指定服务器。',
    '普通计算的详情保留正常击打得分和最佳站位，不会补算按键偏移。',
    '用「击打计算 ex」指定歌榜曲难度，也可用「击打计算 Amore hd」「击打计算 801 ex」临时选曲。',
    '组曲按前序曲目累计连击，计算选中的一首。自选组外歌曲默认替换第一首，可用 --slot 2 或 --slot 3 更换曲位。',
    '击打优化中，负值提前，正值延后。默认按 120 帧/秒显示。-60 可显示半帧偏移，-120 使用原始帧数。正常击打不显示偏移。',
    '用 -e 指定活动，--server 日服 或 -i 2 切换账号。本次选曲不会修改组队配置。',
].join('\n')

export interface MicroOptions {
    difficulty?: string
    eventId?: number
    slot?: number
    text?: boolean
    normal?: boolean
    mirror?: boolean
}

export function microPlayerArgs(input: string[], source: string) {
    // strictOptions keeps -pid positional. Check the original token order, so an option
    // consumed by Koishi between -pid and a song ID cannot turn that song ID into a player ID.
    const index = input.indexOf('-pid')
    if (index === -1) return { args: input }
    const { tokens } = Argv.parse(source)
    const flags = tokens.flatMap((token, i) => !token.quoted && token.content === '-pid' ? [i] : [])
    if (!flags.length) return { args: input }
    if (flags.length > 1) throw new TeamError('玩家 ID 请只指定一次。')
    const value = tokens[flags[0] + 1]?.content
    if (value !== input[index + 1]) throw new TeamError('请提供有效的玩家 ID。')
    const playerId = integer(value, '玩家 ID', 1, Number.MAX_SAFE_INTEGER)
    return { playerId, args: [...input.slice(0, index), ...input.slice(index + 2)] }
}

export function frameArguments(args: string[]) {
    // Koishi splits short options into individual characters. strictOptions
    // leaves these numeric flags intact as arguments, in either position.
    const frameFlags = args.filter(arg => /^--?(?:\d|fps\b)/i.test(arg))
    if (frameFlags.some(flag => flag !== '-60' && flag !== '-120')) throw new TeamError('显示帧率只支持 -60 或 -120。')
    if (frameFlags.length > 1) throw new TeamError('帧率请只指定一次，使用 -60 或 -120。')
    const index = args.indexOf(frameFlags[0])
    if (index === -1) return { args, fps: undefined }
    return { fps: Number(frameFlags[0].slice(1)), args: args.filter((_, i) => i !== index) }
}

export function microRequest(input: string[], options: MicroOptions) {
    const { slot, eventId, text } = options
    const { args, fps = 120 } = frameArguments(input)
    if (slot !== undefined) integer(slot, '组曲曲位', 1, 3)
    if (args.some(arg => /^--|^-[a-z]$/i.test(arg))) {
        throw new TeamError('请用「击打计算 [曲名或 ID] [难度]」，发送「help 击打计算」查看选项。')
    }
    let title = args.join(' ').trim()
    let difficulty: number | undefined
    if (options.difficulty !== undefined) {
        difficulty = difficultyId(options.difficulty)
        if (difficulty < 0) throw new TeamError('难度请填 EZ、NM、HD、EX 或 SP。')
    } else {
        // A lone 1–4 is a song ID. The same digit following an ID is a difficulty.
        const last = args.at(-1) ?? ''
        const level = difficultyId(last)
        const compact = /^(\d+)(ez|nm|hd|ex|sp|easy|normal|hard|expert|special)$/i.exec(title)
        if (compact) {
            title = compact[1]
            difficulty = difficultyId(compact[2])
        } else if (level >= 0 && (args.length > 1 || !/^\d+$/.test(last))) {
            title = args.slice(0, -1).join(' ').trim()
            difficulty = level
        } else if (args.length === 2 && /^\d+$/.test(args[0])) {
            throw new TeamError('难度请填 EZ、NM、HD、EX 或 SP。')
        }
    }
    const song = !title ? {} : /^\d+$/.test(title) ? { songId: integer(title, '歌曲 ID') } : { songName: title }
    return { ...song, eventId, difficulty, slot, fps, text, ...(options.normal && { normal: true }) }
}

export function detailRequest(args: string[], options: MicroOptions) {
    if (options.normal) throw new TeamError('击打详情沿用原计算模式。请去掉 -n 或 --normal，或用「击打计算 [曲名或 ID] [难度] -n」重新计算。')
    if (options.difficulty !== undefined || args.length > 2 || (args[1] !== undefined && options.slot !== undefined)) {
        throw new TeamError('请用「击打详情 [计算ID] [曲位]」，按本次计算的歌曲、难度和帧率展示。')
    }
    if (args.length && !isCalculationId(args[0])) {
        throw new TeamError('计算 ID 无效，请复制「开始计算」结果中的 ID。')
    }
    const calculationId = args.length ? 'T' + args[0].slice(1).toLowerCase() : undefined
    const position = options.slot ?? args[1]
    const slot = position === undefined ? undefined : integer(position, '组曲曲位', 1, 3)
    return { calculationId, slot, text: options.text, eventId: options.eventId }
}

export function detailPanel(run: TeamRun, prefix = '', choices?: MicroChoice[], text = false, mirror = false): QQPanel {
    const { calculationId, songCount, hitTiming } = run
    const title = `击打详情 · ${calculationId}`
    const mode = run.timeoutStage === 'selection' ? '组曲计算超时，当前最佳队伍按正常击打出分，未确认全局最优。'
        : run.timeoutStage === 'timing' ? timingTimeoutNotice
        : hitTiming === undefined ? '' : hitTiming ? `本次已启用击打优化。${scoreTimingNotice}` : normalHitNotice
    const prompt = songCount === 3 ? '请选择曲位，连击和分数按组曲顺序累计。'
        : hitTiming ? '查看最佳站位和逐键击打时机。' : '查看本次得分和最佳站位。'
    const description = [mode, prompt].filter(Boolean).join('\n')
    const rows: QQPanel['rows'] = []
    const lines = [title, description]
    const buttons = Array.from({ length: songCount }, (_, i) => {
        const slot = songCount === 3 ? ` ${i + 1}` : ''
        const command = `击打详情 ${calculationId}${slot}${mirror ? ' -m' : ''}${text ? ' --text' : ''}`
        let label = songCount === 3 ? `第 ${i + 1} 首` : '击打详情'
        if (choices) {
            const { name, difficulty, songId } = choices[i]
            const clean = name.replace(/[\s\p{Cc}]+/gu, ' ').trim() || `#${songId}`
            label = `${i + 1}. ${[...clean].slice(0, 14).join('')} ${levels[difficulty]}`
            lines.push(`${i + 1}. ${clean} ${levels[difficulty]}「${prefix}${command}」`)
        } else {
            lines.push(`「${prefix}${command}」`)
        }
        return { label, command }
    })
    if (choices) rows.push(...buttons.map(button => [button]))
    else rows.push(buttons)
    return { title, description, rows, replyCommand: '击打详情', fallback: lines.join('\n') }
}

export function microPanel(eventId: number, choices: MicroChoice[], options: {
    fps: number, text?: boolean, normal?: boolean, mirror?: boolean, manualSelection?: boolean,
}, suffix: string, prefix = ''): QQPanel {
    // QQ keyboards support five rows. For broad name searches keep the first
    // ten choices accessible and suggest narrowing the query.
    const visible = choices.slice(0, 10)
    const columns = visible.length > 5 ? 2 : 1
    const rows: QQPanel['rows'] = []
    const title = `${options.normal ? '正常击打' : '击打优化'} · 第 ${eventId} 期活动`
    const limit = choices.length > visible.length ? '这里只列出前 10 首，可用更完整的曲名或歌曲 ID 缩小范围。' : ''
    const prompt = options.manualSelection
        ? `请在原指令中换成所选歌曲的 ID 和难度，保留其他参数，并使用 -e ${eventId}。若该曲列出 --slot，请一并带上。${limit}`
        : limit ? `请选择要展示的谱面。${limit}` : '请选择要展示的曲目和难度，确认后开始计算。'
    const description = (options.normal ? normalHitNotice : deckTimingNotice) + '\n' + prompt
    const lines = [title, description]
    visible.forEach(({ songId, name, difficulty, slot }, i) => {
        const level = levels[difficulty]
        const clean = name.replace(/[\s\p{Cc}]+/gu, ' ').trim() || `#${songId}`
        if (options.manualSelection) {
            lines.push(`${i + 1}. ${clean} ${level}（歌曲 ID ${songId}${slot === undefined ? '' : `，--slot ${slot}`}）`)
            return
        }
        const chars = [...clean]
        const max = columns === 2 ? 8 : 14
        const short = chars.length > max ? chars.slice(0, max - 1).join('') + '…' : clean
        const label = `${i + 1}. ${short} ${level}`
        const command = `击打计算 ${songId} ${level.toLowerCase()} -e ${eventId}` +
            (slot === undefined ? '' : ` --slot ${slot}`) +
            (options.normal ? ' -n' : '') +
            (options.mirror ? ' -m' : '') +
            (options.fps === 60 ? ' -60' : '') + (options.text ? ' --text' : '') + suffix
        if (i % columns === 0) rows.push([])
        rows.at(-1).push({ label, command })
        lines.push(`${i + 1}. ${clean} ${level}「${prefix}${command}」`)
    })
    return { title, description, rows, replyCommand: '击打计算', personal: true, fallback: lines.join('\n') }
}
