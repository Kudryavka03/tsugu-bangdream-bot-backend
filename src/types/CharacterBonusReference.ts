import { getObservedCharacterBonusPermille, type PlayerCardCharacterBonuses } from '@/types/CharacterBonuses'
import { Server } from '@/types/Server'

type StatVector = readonly [performance: number, technique: number, visual: number]

interface ReferenceCard {
    playerId: number
    base: StatVector
    potential: StatVector
    mission: StatVector
}

interface BonusCaps {
    potential: number
    mission: number
}

// Public player-status snapshots from 2026-11-28. Base values include the
// card's master rank. The other values are the actual appended stat amounts.
const referenceCards: Partial<Record<Server, ReferenceCard>> = {
    [Server.cn]: { // Card 2331
        playerId: 1005375675, base: [12310, 11428, 14929],
        potential: [677, 628, 821], mission: [738, 685, 895]
    },
    [Server.jp]: { // Card 1924
        playerId: 115845638, base: [12848, 12251, 13509],
        potential: [706, 673, 742], mission: [770, 735, 810]
    },
    [Server.tw]: { // Card 2184
        playerId: 8552079, base: [11268, 15529, 11873],
        potential: [619, 854, 653], mission: [676, 931, 712]
    },
    [Server.en]: { // Card 1868
        playerId: 17221958, base: [12723, 12752, 13196],
        potential: [636, 637, 659], mission: [763, 765, 791]
    }
}

const observedCaps = new Map<Server, BonusCaps>()

export function getReferenceCharacterBonusCaps(server: Server): Readonly<BonusCaps> {
    const observed = observedCaps.get(server)
    if (observed) return observed

    const reference = referenceCards[server]
    if (!reference) return { potential: 0, mission: 0 }
    const maximum = (amounts: StatVector) => Math.max(...amounts.map((amount, i) =>
        getObservedCharacterBonusPermille(amount, reference.base[i])
    ))
    return { potential: maximum(reference.potential), mission: maximum(reference.mission) }
}

export function recordReferenceCharacterBonuses(server: Server, playerId: number, bonuses: readonly PlayerCardCharacterBonuses[]) {
    if (referenceCards[server]?.playerId !== Number(playerId) || bonuses.length === 0) return

    const previous = getReferenceCharacterBonusCaps(server)
    const potential = Math.round(Math.max(...bonuses.flatMap(bonus => Object.values(bonus.potential))) * 1000)
    const mission = Math.round(Math.max(...bonuses.flatMap(bonus => Object.values(bonus.characterTask))) * 1000)
    observedCaps.set(server, {
        potential: Math.max(previous.potential, potential),
        mission: Math.max(previous.mission, mission)
    })
}
