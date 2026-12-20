export enum ControlScoreEventType {
    mission = 1,
    cp = 2,
    ex = 3,
    team = 4,
    medley = 5,
    match = 6,
}

export const CONTROL_SCORE_EVENT_TYPE_NAME: Record<ControlScoreEventType, string> = {
    [ControlScoreEventType.mission]: '任务Live',
    [ControlScoreEventType.cp]: 'CP Live',
    [ControlScoreEventType.ex]: 'EX Live',
    [ControlScoreEventType.team]: '5v5 Live',
    [ControlScoreEventType.medley]: '组曲Live',
    [ControlScoreEventType.match]: '对邦Live',
}

const BESTDORI_EVENT_TYPE_MAP: Record<string, ControlScoreEventType> = {
    mission_live: ControlScoreEventType.mission,
    challenge: ControlScoreEventType.cp,
    live_try: ControlScoreEventType.ex,
    festival: ControlScoreEventType.team,
    medley: ControlScoreEventType.medley,
    versus: ControlScoreEventType.match,
}

const SCORE_MAX: Record<ControlScoreEventType, number> = {
    [ControlScoreEventType.mission]: 3500000,
    [ControlScoreEventType.cp]: 3500000,
    [ControlScoreEventType.ex]: 3500000,
    [ControlScoreEventType.team]: 3500000,
    [ControlScoreEventType.medley]: 2500000,
    [ControlScoreEventType.match]: 3500000,
}

const SCORE_MIN_DEATH = 0
const MAX_BONUS_RATE = 425
const POINT_BONUS_BASE_BP = 10000n
const FIRE_RATES = [1, 5, 10, 15] as const
const FIRE_LABEL: Record<number, string> = {
    1: '0火',
    5: '1火',
    10: '2火',
    15: '3火',
}

export interface ControlScoreOptions {
    targetPt: number
    bonusRate: number
    supportBand: number
    cpClear: boolean
    isWin: boolean
    easyMode: boolean
}

export interface ControlScorePlan {
    kind: 'ok' | 'warn' | 'error'
    label: string
    scoreMin: number
    scoreMax: number
    actualPt: number
    detail: string
    tooLarge?: boolean
    usesBonus?: boolean
}

export interface ControlScoreAlternative {
    rate: number
    fireRate: number
    fire: number
    scoreMin: number
    scoreMax: number
    actualPt: number
}

export interface ControlScoreCalculation {
    eventType: ControlScoreEventType
    eventTypeName: string
    targetPt: number
    bonusRate: number
    supportBand: number
    cpClear: boolean
    isWin: boolean
    easyMode: boolean
    ptMin: number
    scoreMax: number
    formula: string
    plans: ControlScorePlan[]
    alternatives: ControlScoreAlternative[]
    error?: string
}

export function getControlScoreEventType(eventType: string): ControlScoreEventType | undefined {
    return BESTDORI_EVENT_TYPE_MAP[eventType]
}

export function calculateControlScore(
    eventType: ControlScoreEventType,
    options: ControlScoreOptions,
): ControlScoreCalculation {
    switch (eventType) {
        case ControlScoreEventType.mission:
            return buildCalculation(
                eventType,
                options,
                calculateMission(options.targetPt, options.bonusRate, options.supportBand),
            )
        case ControlScoreEventType.cp:
            return buildCalculation(
                eventType,
                options,
                options.cpClear
                    ? calculateCpClear(options.targetPt)
                    : calculateCpNormal(options.targetPt, options.bonusRate),
            )
        case ControlScoreEventType.ex:
            return buildCalculation(eventType, options, calculateEx(options.targetPt, options.bonusRate))
        case ControlScoreEventType.team:
            return buildCalculation(
                eventType,
                options,
                calculateTeam(options.targetPt, options.bonusRate, options.isWin, options.easyMode),
            )
        case ControlScoreEventType.medley:
            return buildCalculation(eventType, options, calculateMedley(options.targetPt))
        case ControlScoreEventType.match:
            return buildCalculation(eventType, options, calculateMatch(options.targetPt, options.easyMode))
    }
}

interface CalculationCore {
    ptMin: number
    scoreMax: number
    formula: string
    plans: ControlScorePlan[]
    alternatives?: ControlScoreAlternative[]
    error?: string
}

function buildCalculation(
    eventType: ControlScoreEventType,
    options: ControlScoreOptions,
    core: CalculationCore,
): ControlScoreCalculation {
    return {
        eventType,
        eventTypeName: CONTROL_SCORE_EVENT_TYPE_NAME[eventType],
        targetPt: options.targetPt,
        bonusRate: options.bonusRate,
        supportBand: options.supportBand,
        cpClear: options.cpClear,
        isWin: options.isWin,
        easyMode: options.easyMode,
        ptMin: core.ptMin,
        scoreMax: core.scoreMax,
        formula: core.formula,
        plans: core.plans,
        alternatives: core.alternatives ?? [],
        error: core.error,
    }
}

function toBasisPoints(bonusRate: number): bigint {
    return BigInt(Math.round(bonusRate * 100))
}

function applyPointBonus(basePt: number, rateBp: bigint): number {
    return Number((BigInt(basePt) * (POINT_BONUS_BASE_BP + rateBp)) / POINT_BONUS_BASE_BP)
}

function divCeilBigInt(value: bigint, divisor: bigint): bigint {
    return (value + divisor - 1n) / divisor
}

function bonusScoreInterval(
    basePoints: number,
    fixed: number,
    divisor: number,
    rateBp: bigint,
): { scoreMin: number; scoreMax: number } | null {
    if (!Number.isSafeInteger(basePoints) || basePoints < fixed) return null
    const pts = BigInt(basePoints)
    const fixedBig = BigInt(fixed)
    const divBig = BigInt(divisor)
    const multiplier = POINT_BONUS_BASE_BP + rateBp
    const innerMin = divCeilBigInt(pts * POINT_BONUS_BASE_BP, multiplier)
    const innerMaxExclusive = divCeilBigInt((pts + 1n) * POINT_BONUS_BASE_BP, multiplier)
    const innerMax = innerMaxExclusive - 1n
    if (innerMax < fixedBig) return null
    const clampedMin = innerMin > fixedBig ? innerMin : fixedBig
    if (clampedMin > innerMax) return null
    return {
        scoreMin: Number((clampedMin - fixedBig) * divBig),
        scoreMax: Number((innerMax - fixedBig + 1n) * divBig - 1n),
    }
}

function selectPlans(candidates: ControlScorePlan[]): ControlScorePlan[] {
    const valid = candidates.filter((plan) => !plan.tooLarge)
    if (valid.length > 0) return valid
    if (candidates.length === 0) return []
    const lowestScorePlan = candidates.reduce((best, plan) =>
        plan.scoreMin < best.scoreMin ? plan : best,
    )
    return [lowestScorePlan]
}

interface BonusSolveParams {
    targetPt: number
    bonusRate: number
    basicScore: number
    baseNum: number
    supportNum: number
    scoreMax: number
    labelPrefix: string
    detailBuilder: (fireRate: number) => string
}

function solveBonusCandidates(params: BonusSolveParams): ControlScorePlan[] {
    const {
        targetPt,
        bonusRate,
        basicScore,
        baseNum,
        supportNum,
        scoreMax,
        labelPrefix,
        detailBuilder,
    } = params
    const rateBp = toBasisPoints(bonusRate)
    const candidates: ControlScorePlan[] = []

    for (const fireRate of FIRE_RATES) {
        if (targetPt % fireRate !== 0) continue
        const basePt = targetPt / fireRate
        const needed = basePt - supportNum
        const interval = bonusScoreInterval(needed, basicScore, baseNum, rateBp)
        if (!interval) continue

        const quotient = Math.floor(interval.scoreMin / baseNum)
        const actualPt = (applyPointBonus(basicScore + quotient, rateBp) + supportNum) * fireRate
        const tooLarge = interval.scoreMin > scoreMax

        candidates.push({
            kind: tooLarge ? 'warn' : 'ok',
            label: `${labelPrefix} · ${FIRE_LABEL[fireRate]}`,
            scoreMin: interval.scoreMin,
            scoreMax: interval.scoreMax,
            actualPt,
            detail: detailBuilder(fireRate),
            tooLarge,
            usesBonus: true,
        })
    }

    return candidates
}

function buildBonusCore(
    targetPt: number,
    bonusRate: number,
    basicScore: number,
    baseNum: number,
    supportNum: number,
    scoreMax: number,
    formula: string,
    labelPrefix: string,
    detailBuilder: (fireRate: number) => string,
    noAltError: string,
): CalculationCore {
    const rateBp = toBasisPoints(bonusRate)
    const ptMinAbsolute = basicScore + supportNum
    const ptMin = applyPointBonus(basicScore, rateBp) + supportNum
    const candidates = solveBonusCandidates({
        targetPt,
        bonusRate,
        basicScore,
        baseNum,
        supportNum,
        scoreMax,
        labelPrefix,
        detailBuilder,
    })
    const plans = selectPlans(candidates)

    if (plans.length > 0 && plans.every((plan) => !plan.tooLarge)) {
        return { ptMin, scoreMax, formula, plans }
    }

    if (targetPt < ptMinAbsolute) {
        return {
            ptMin,
            scoreMax,
            formula,
            plans: [],
            error: `目标PT (${formatNumber(targetPt)}) 低于最低可获取PT (${formatNumber(ptMin)})。`,
        }
    }

    const alternatives = findAlternativeRates(targetPt, basicScore, baseNum, supportNum, scoreMax)
    if (plans.length > 0) {
        return { ptMin, scoreMax, formula, plans, alternatives }
    }
    if (alternatives.length > 0) {
        return { ptMin, scoreMax, formula, plans: [], alternatives }
    }

    const error = targetPt < ptMin
        ? `目标PT (${formatNumber(targetPt)}) 低于当前加成下的最低可获取PT (${formatNumber(ptMin)}，0% 加成最低 ${formatNumber(ptMinAbsolute)})，且没有可行的替代加成倍率。`
        : noAltError
    return { ptMin, scoreMax, formula, plans: [], error }
}

function calculateMission(targetPt: number, bonusRate: number, supportBand: number): CalculationCore {
    const supportNum = Math.floor(supportBand / 3000)
    const scoreMax = SCORE_MAX[ControlScoreEventType.mission]
    const formula = 'PT = (floor((floor(分数 / 15000) + 120) × (1 + 加成%)) + floor(支援综合力 / 3000)) × 火倍率'

    return buildBonusCore(
        targetPt,
        bonusRate,
        120,
        15000,
        supportNum,
        scoreMax,
        formula,
        '任务Live',
        (fireRate) => `加成 ${formatNumber(bonusRate)}% · 支援综合力 ${formatNumber(supportBand)} · ${FIRE_LABEL[fireRate]}`,
        '目标PT不可达，且没有可行的替代加成倍率。',
    )
}

function calculateEx(targetPt: number, bonusRate: number): CalculationCore {
    const scoreMax = SCORE_MAX[ControlScoreEventType.ex]
    const formula = 'PT = floor((floor(分数 / 26000) + 130) × (1 + 加成%)) × 火倍率'

    return buildBonusCore(
        targetPt,
        bonusRate,
        130,
        26000,
        0,
        scoreMax,
        formula,
        'EX Live',
        (fireRate) => `加成 ${formatNumber(bonusRate)}% · ${FIRE_LABEL[fireRate]}`,
        '目标PT不可达，且没有可行的替代加成倍率。',
    )
}

function calculateCpNormal(targetPt: number, bonusRate: number): CalculationCore {
    const scoreMax = SCORE_MAX[ControlScoreEventType.cp]
    const formula = '自由模式：PT = floor((floor(分数 / 50000) + 70) × (1 + 加成%)) × 火倍率'

    return buildBonusCore(
        targetPt,
        bonusRate,
        70,
        50000,
        0,
        scoreMax,
        formula,
        'CP Live · 自由',
        (fireRate) => `加成 ${formatNumber(bonusRate)}% · ${FIRE_LABEL[fireRate]}`,
        '目标PT不可达，自由模式下没有可行的替代加成倍率。',
    )
}

function calculateCpClear(targetPt: number): CalculationCore {
    const cpRates = [1, 2, 4, 8]
    const basicSingleScore = 3250
    const baseSingleNum = 450
    const ptMin = basicSingleScore
    const scoreMax = SCORE_MAX[ControlScoreEventType.cp]
    const formula = '清CP：PT = (floor(分数 / 450) + 3250) × CP倍率'

    if (targetPt < ptMin) {
        return {
            ptMin,
            scoreMax,
            formula,
            plans: [],
            error: `目标PT (${formatNumber(targetPt)}) 低于清CP最低可获取PT (${formatNumber(ptMin)})。`,
        }
    }

    const candidates: ControlScorePlan[] = []
    for (const cpRate of cpRates) {
        if (targetPt % cpRate !== 0) continue
        const quotient = targetPt / cpRate - basicSingleScore
        if (quotient < 0) continue

        const scoreMin = quotient * baseSingleNum
        const tooLarge = scoreMin > scoreMax

        candidates.push({
            kind: tooLarge ? 'warn' : 'ok',
            label: `CP Live · 清CP (${cpRate * 200}CP)`,
            scoreMin,
            scoreMax: scoreMin + baseSingleNum - 1,
            actualPt: (quotient + basicSingleScore) * cpRate,
            detail: `消耗 ${cpRate * 200} CP`,
            tooLarge,
            usesBonus: false,
        })
    }

    const plans = selectPlans(candidates)
    if (plans.length === 0) {
        return {
            ptMin,
            scoreMax,
            formula,
            plans: [],
            error: '目标PT不可达，任何CP消耗量都无法精确匹配。',
        }
    }
    return { ptMin, scoreMax, formula, plans }
}

function calculateTeam(targetPt: number, bonusRate: number, isWin: boolean, easyMode: boolean): CalculationCore {
    const bonusScore = isWin ? 125 : 0
    const teamContribute = [125, 117, 110, 105, 100]
    const extraNum = 50
    const baseNum = 6500
    const rateBp = toBasisPoints(bonusRate)
    const ptMinSolo = applyPointBonus(80, rateBp)
    const ptMinMulti = extraNum + bonusScore + teamContribute[4]
    const ptMin = Math.min(ptMinSolo, ptMinMulti)
    const ptMinAbsolute = Math.min(80, ptMinMulti)
    const scoreMax = SCORE_MAX[ControlScoreEventType.team]
    const formula = '自由：floor((floor(分/14000)+80)×(1+加成%))×火；对战：(floor(分/6500)+50+胜负+排名)×火'

    if (targetPt < ptMinAbsolute) {
        return {
            ptMin,
            scoreMax,
            formula,
            plans: [],
            error: `目标PT (${formatNumber(targetPt)}) 低于最低可获取PT (${formatNumber(ptMin)})。`,
        }
    }

    const candidates: ControlScorePlan[] = solveBonusCandidates({
        targetPt,
        bonusRate,
        basicScore: 80,
        baseNum: 14000,
        supportNum: 0,
        scoreMax,
        labelPrefix: '5v5 · 自由演出',
        detailBuilder: (fireRate) => `自由演出 · 加成 ${formatNumber(bonusRate)}% · ${FIRE_LABEL[fireRate]}`,
    })

    for (const fireRate of FIRE_RATES) {
        if (targetPt % fireRate !== 0) continue
        const basePt = targetPt / fireRate

        for (let i = 0; i < teamContribute.length; i++) {
            if (easyMode && i !== 0 && i !== 4) continue

            const rank = i + 1
            const contribution = teamContribute[i]
            const fixed = extraNum + bonusScore + contribution
            const quotient = basePt - fixed
            if (quotient < 0) continue

            const scoreMin = quotient * baseNum
            const tooLarge = scoreMin > scoreMax

            candidates.push({
                kind: tooLarge ? 'warn' : 'ok',
                label: `5v5 · ${isWin ? '胜利' : '失败'} · 队内第${rank}名 · ${FIRE_LABEL[fireRate]}`,
                scoreMin,
                scoreMax: scoreMin + baseNum - 1,
                actualPt: (quotient + fixed) * fireRate,
                detail: `队伍成绩 ${isWin ? '胜利' : '失败'} · 队内第${rank}名 (+${contribution}) · ${FIRE_LABEL[fireRate]}`,
                tooLarge,
                usesBonus: false,
            })
        }
    }

    const plans = selectPlans(candidates)
    if (plans.length > 0 && plans.every((plan) => !plan.tooLarge)) {
        return { ptMin, scoreMax, formula, plans }
    }

    const alternatives = findAlternativeRates(targetPt, 80, 14000, 0, scoreMax)
    if (plans.length > 0) {
        return { ptMin, scoreMax, formula, plans, alternatives }
    }
    if (alternatives.length > 0) {
        return { ptMin, scoreMax, formula, plans: [], alternatives }
    }

    return {
        ptMin,
        scoreMax,
        formula,
        plans: [],
        error: targetPt < ptMin
            ? `目标PT (${formatNumber(targetPt)}) 低于当前加成下的最低可获取PT (${formatNumber(ptMin)})，且没有可行的自由演出替代加成。`
            : '目标PT不可达，自由演出和对战模式均无法精确匹配。',
    }
}

function calculateMedley(targetPt: number): CalculationCore {
    const basicScore = [30, 65, 100]
    const baseNum = 18500
    const ptMin = basicScore[0]
    const scoreMaxPerSong = SCORE_MAX[ControlScoreEventType.medley]
    const formula = 'PT = (floor(总分 / 18500) + 曲数基础分(30/65/100)) × 总火倍率(曲数×单曲火倍率)'

    if (targetPt < ptMin) {
        return {
            ptMin,
            scoreMax: scoreMaxPerSong,
            formula,
            plans: [],
            error: `目标PT (${formatNumber(targetPt)}) 低于最低可获取PT (${formatNumber(ptMin)})。`,
        }
    }

    const perSongFires = [
        { fire: 0, rate: 1 },
        { fire: 1, rate: 5 },
        { fire: 2, rate: 10 },
        { fire: 3, rate: 15 },
    ]
    const rankedCandidates: Array<{ plan: ControlScorePlan; totalFire: number; songs: number }> = []

    for (const perSong of perSongFires) {
        for (let songIdx = 0; songIdx < 3; songIdx++) {
            const songs = songIdx + 1
            const totalMult = songs * perSong.rate
            if (targetPt % totalMult !== 0) continue

            const basic = basicScore[songIdx]
            const quotient = targetPt / totalMult - basic
            if (quotient < 0) continue

            const scoreMin = quotient * baseNum
            const tooLarge = scoreMin > scoreMaxPerSong * songs
            const totalFire = songs * perSong.fire

            rankedCandidates.push({
                totalFire,
                songs,
                plan: {
                    kind: tooLarge ? 'warn' : 'ok',
                    label: songs === 1
                        ? `组曲Live · 1首 · ${perSong.fire}火`
                        : `组曲Live · ${songs}首 · 每首${perSong.fire}火`,
                    scoreMin,
                    scoreMax: scoreMin + baseNum - 1,
                    actualPt: (quotient + basic) * totalMult,
                    detail: `完成 ${songs} 首${songs < 3 ? '后退出' : '（完走）'} · 共耗 ${totalFire} 火 (×${totalMult}) · 分数为${songs === 1 ? '首曲' : `${songs}首总`}分`,
                    tooLarge,
                    usesBonus: false,
                },
            })
        }
    }

    rankedCandidates.sort((a, b) =>
        Number(Boolean(a.plan.tooLarge)) - Number(Boolean(b.plan.tooLarge))
        || a.totalFire - b.totalFire
        || a.songs - b.songs
        || a.plan.scoreMin - b.plan.scoreMin,
    )

    const plans = selectPlans(rankedCandidates.map((entry) => entry.plan))
    if (plans.length === 0) {
        return {
            ptMin,
            scoreMax: scoreMaxPerSong,
            formula,
            plans: [],
            error: '目标PT不可达，所有歌曲数与火倍率组合均无法精确匹配。',
        }
    }
    return { ptMin, scoreMax: scoreMaxPerSong, formula, plans }
}

function calculateMatch(targetPt: number, easyMode: boolean): CalculationCore {
    const rankingScore = [200, 173, 146, 123, 100]
    const baseNum = 6500
    const baseSingleNum = 9750
    const basicSingleNum = 100
    const ptMinFree = basicSingleNum
    const ptMatchMin = rankingScore[4]
    const ptMin = Math.min(ptMinFree, ptMatchMin)
    const scoreMax = SCORE_MAX[ControlScoreEventType.match]
    const formula = '自由：(floor(分数 / 9750) + 100) × 火倍率；对邦：(floor(分数 / 6500) + 排名奖励) × 火倍率'

    if (targetPt < ptMin) {
        return {
            ptMin,
            scoreMax,
            formula,
            plans: [],
            error: `目标PT (${formatNumber(targetPt)}) 低于最低可获取PT (${formatNumber(ptMin)})。`,
        }
    }

    const candidates: ControlScorePlan[] = []
    for (const fireRate of FIRE_RATES) {
        if (targetPt % fireRate !== 0) continue
        const basePt = targetPt / fireRate

        const freeQuotient = basePt - basicSingleNum
        if (freeQuotient >= 0) {
            const scoreMin = freeQuotient * baseSingleNum
            const tooLarge = scoreMin > scoreMax
            candidates.push({
                kind: tooLarge ? 'warn' : 'ok',
                label: `对邦 · 自由演出 · ${FIRE_LABEL[fireRate]}`,
                scoreMin,
                scoreMax: scoreMin + baseSingleNum - 1,
                actualPt: (freeQuotient + basicSingleNum) * fireRate,
                detail: `自由演出 · 活动加成计入得分，仅需控制最终分数 · ${FIRE_LABEL[fireRate]}`,
                tooLarge,
                usesBonus: false,
            })
        }

        for (let i = 0; i < rankingScore.length; i++) {
            if (easyMode && i !== 0 && i !== 4) continue

            const rank = i + 1
            const rankScore = rankingScore[i]
            const quotient = basePt - rankScore
            if (quotient < 0) continue

            const scoreMin = quotient * baseNum
            const tooLarge = scoreMin > scoreMax
            candidates.push({
                kind: tooLarge ? 'warn' : 'ok',
                label: `对邦 · 排名第${rank}名 · ${FIRE_LABEL[fireRate]}`,
                scoreMin,
                scoreMax: scoreMin + baseNum - 1,
                actualPt: (quotient + rankScore) * fireRate,
                detail: `对邦模式 · 第${rank}名 (+${rankScore}) · ${FIRE_LABEL[fireRate]}`,
                tooLarge,
                usesBonus: false,
            })
        }
    }

    const plans = selectPlans(candidates)
    if (plans.length === 0) {
        return {
            ptMin,
            scoreMax,
            formula,
            plans: [],
            error: '目标PT不可达，自由模式和对邦模式均无法精确匹配。',
        }
    }
    return { ptMin, scoreMax, formula, plans }
}

function findAlternativeRates(
    targetPt: number,
    basicScore: number,
    baseNum: number,
    supportNum: number,
    scoreMax: number,
    rateMaxConfig: number = MAX_BONUS_RATE,
): ControlScoreAlternative[] {
    const maxN = Math.floor(scoreMax / baseNum)
    const alternatives: ControlScoreAlternative[] = []
    const fireByRate: Record<number, number> = { 1: 0, 5: 1, 10: 2, 15: 3 }

    for (const fireRate of FIRE_RATES) {
        if (targetPt % fireRate !== 0) continue

        const basePt = targetPt / fireRate
        const effectiveTarget = basePt - supportNum
        if (effectiveTarget < basicScore) continue

        const eff = BigInt(effectiveTarget)
        for (let n = 0; n <= maxN; n++) {
            const bonus = n + basicScore
            if (bonus <= 0) continue

            const bonusBig = BigInt(bonus)
            const multMin = divCeilBigInt(eff * 100n, bonusBig)
            const multMax = ((eff + 1n) * 100n - 1n) / bonusBig
            const rateStart = Math.max(0, Number(multMin - 100n))
            const rateEnd = Math.min(rateMaxConfig, Number(multMax - 100n))

            for (let rate = rateStart; rate <= rateEnd; rate++) {
                if (applyPointBonus(bonus, BigInt(rate) * 100n) !== effectiveTarget) continue

                const scoreFinal = n * baseNum
                if (scoreFinal < SCORE_MIN_DEATH || scoreFinal > scoreMax) continue

                alternatives.push({
                    rate,
                    fireRate,
                    fire: fireByRate[fireRate],
                    scoreMin: scoreFinal,
                    scoreMax: scoreFinal + baseNum - 1,
                    actualPt: (effectiveTarget + supportNum) * fireRate,
                })
            }
        }
    }

    alternatives.sort((a, b) => a.fire - b.fire || a.scoreMin - b.scoreMin || a.rate - b.rate)
    return alternatives
}

function formatNumber(value: number): string {
    return value.toLocaleString('zh-CN')
}
