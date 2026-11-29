import { defaultSongMetaSkill, Song, SongMetaSkill } from '@/types/Song'

const supportedSkillDurations = new Set([3, 3.5, 4, 4.5, 5, 5.5, 5.6, 5.7, 6, 6.2, 6.4, 6.5, 6.8, 7, 7.2, 7.5, 8])

export function isSongMetaSkill(value: unknown): value is SongMetaSkill {
    if (typeof value !== 'object' || value === null) return false
    const { scoreUp, duration } = value as Partial<SongMetaSkill>
    return typeof scoreUp === 'number' && Number.isFinite(scoreUp) && scoreUp >= 0
        && typeof duration === 'number' && supportedSkillDurations.has(duration)
}

export function getSongMetaReference(withFever: boolean, skill: SongMetaSkill = defaultSongMetaSkill) {
    return { ...skill, referenceMeta: new Song(306).calcMeta(withFever, 3, skill.scoreUp, skill.duration) }
}

export function songQueryMetaLabel(withFever: boolean, { scoreUp, duration }: SongMetaSkill = defaultSongMetaSkill): string {
    return `${withFever ? '有 Fever' : '无 Fever'} +${scoreUp}% ${duration} 秒`
}
