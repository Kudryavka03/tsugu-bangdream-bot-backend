import type { HitPage } from './timingTypes'
import type { OptimizerResult } from './client'
import type { TeamOrder } from './types'
import { mirrorMicroPoint } from './microChartData'

const signed = (n: number) => n > 0 ? '+' + n : String(n)
export const normalHitNotice = '本次为正常击打出分，不包含击打优化。'

// Detection uses chart time, since the optimized hits can split or reverse a
// chord. Only the ordinary model assumes the skill is triggered first.
export function skillChordHint(page: HitPage) {
    const triggers = page.allRows.filter(note => note.trigger != null && page.allRows.some(other =>
        other.trigger == null && other.lane !== note.lane && Math.abs(other.time - note.time) < 0.001))
        .map(note => note.trigger)
    if (!triggers.length) return
    if (!page.normal) return { label: '基线分', instruction: '按「双押时先按技能键」计算。' }
    return {
        label: '技能双押',
        instruction: `第 ${triggers.join('、')} 次技能触发时，先按技能键，再按另一键。`,
    }
}

export function maxScoreProbability({ maxScorePathCount: paths, totalPathCount: total }: TeamOrder) {
    return `${paths}/${total}（${(100 * paths / total).toFixed(2)}%）`
}

export function placementAdvice(result: OptimizerResult, index: number) {
    const original = result.mainDeck?.cardIds
    const order = result.songs[index].teamOrder
    if (!original || !order || original.every((id, i) => id === order.recommendedTeamCardIds[i])) return
    const { score, originalPlacement } = result.songs[index]
    if (originalPlacement?.score === score && originalPlacement.maxScorePathCount === order.maxScorePathCount) return
    return '您资料卡中的站位非最优，建议按照上述卡牌顺序摆放。'
}

export function timingText(page: HitPage, result: OptimizerResult, mirror = false) {
    const song = result.songs[page.song - 1]
    const baseline = song.baselineScore
    const { recommendedTeamCardIds: ids, skillOrderCardIds } = song.teamOrder
    const order = [...skillOrderCardIds, song.captainCardId].map(id => ids.indexOf(id) + 1)
    const medley = page.songCount > 1
    const title = medley ? ` · 第 ${page.song} 首` : ''
    const heading = page.normal
        ? (page.calculationId ? '击打详情' : '正常击打计算')
        : (page.calculationId ? '击打优化详情' : '击打优化计算')
    const advice = placementAdvice(result, page.song - 1)
    const chord = skillChordHint(page)
    const lines = [
        `${heading}${mirror ? ' · 镜像谱面' : ''} · 活动 ${page.eventId}${title} · #${page.songId} ${page.songName} ${page.difficulty}`,
        ...(page.normal ? [normalHitNotice] : []),
        ...(page.calculationId ? [`计算 ID ${page.calculationId}`] : []),
        ...(medley ? [`连击 ${page.initialCombo}→${page.endCombo} · 入场分 ${page.scoreBefore} · 本曲得分 ${page.score} · 累计分 ${page.scoreAfter} · 组曲总分 ${page.totalScore}`] : []),
        page.normal
            ? `${medley ? '' : '正常击打得分 ' + page.score + ' · '}综合力 ${song.stat}`
            : `基线分 ${baseline ?? '—'}${medley ? '' : ' · 最高分 ' + page.score} · 提升 ${baseline == null ? '—' : signed(page.score - baseline)} · 综合力 ${song.stat}`,
        ...(chord ? [`${chord.label}${page.normal ? ' · ' : ''}${chord.instruction}`] : []),
        `最高分概率 ${maxScoreProbability(song.teamOrder)} · 技能 ${order.join('>')}`,
        `${page.normal ? '最佳站位' : '推荐站位'} ${ids.join(',')} · 队长 ${song.captainCardId}`,
        ...(advice ? [advice] : []),
        `道具 ${result.items.band ?? '未装备'}/${result.items.attribute ?? '未装备'}/${result.items.magazine ?? '未装备'}`,
    ]
    if (page.skills.length) lines.push('技能区间（秒） ' + page.skills.map(s => `${s.start.toFixed(2)}–${s.end.toFixed(2)}`).join(' / '))
    if (page.normal === true) return lines.join('\n')
    lines.push(`优化 ${page.early + page.late} 键 · ${page.fps} 帧/秒 · 负值提前，正值延后`)
    for (const note of page.allRows) {
        if (!note.offset) continue
        const row = mirror ? mirrorMicroPoint(note) : note
        lines.push(`#${row.number} ${row.time.toFixed(3)}s ${row.lane}轨${row.kind} ${signed(row.offset)}f(${row.judgement[0]})`)
    }
    return lines.join('\n')
}
