import type { HitPage } from './timingTypes'
import type { buildResult, playerDetail } from './types'
import type { Server } from '@/types/Server'

export interface MicroSummary {
    page: HitPage
    team: buildResult
    baseline: number | null
    placementAdvice?: string
    player: Pick<playerDetail, 'characterBouns'>
    mainServer: Server
    useEasyBG: boolean
    mirror?: boolean
    width: number
}
