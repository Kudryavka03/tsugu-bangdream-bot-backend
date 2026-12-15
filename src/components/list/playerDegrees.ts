import type { Canvas } from 'skia-canvas'
import { drawDegree } from '@/components/degree'
import { Degree } from '@/types/Degree'
import type { Player } from '@/types/Player'

// A player can equip a new title before the local degree catalogue includes
// it. Each badge is optional, and failure of one must not discard its siblings.
export async function drawPlayerDegrees(player: Player, height = 50): Promise<Canvas[]> {
    const entries = player.profile.userProfileDegreeMap?.entries
    if (!entries) return []
    const badges = await Promise.allSettled(Object.values(entries).map(async entry => {
        const id = Number(entry?.degreeId)
        if (!Number.isSafeInteger(id) || id <= 0) return
        const degree = new Degree(id)
        if (!degree.isExist) return
        return drawDegree(degree, player.server, undefined, height)
    }))
    return badges.flatMap(badge => badge.status === 'fulfilled' && badge.value ? [badge.value] : [])
}
