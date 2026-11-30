import { Card, Stat, statSum } from '@/types/Card'
import type { Event } from '@/types/Event'
import { getMaxEventTeamPower } from '@/types/EventTeamPower'
import mainAPI, { eventCharacterParameterBonusFix } from '@/types/_Main'
import type { Server } from '@/types/Server'
import type { Skill } from '@/types/Skill'

const eventTeamSize = 5
const fullLife = 1000
const recommendationLimit = 4

interface EventTopTeamMember {
    card: Card
    totalPower: number
}

export interface EventScoreLeader extends EventTopTeamMember {
    scoreUp: number
    duration: number
}

export interface EventTopTeam {
    leader: EventScoreLeader
    members: EventTopTeamMember[]
    totalPower: number
}

interface CardSummary {
    characterId: number | string
    attribute: Card['attribute']
    rarity: number
    releasedAt: (number | string | null)[]
    skillId: number
}

interface GachaSummary {
    type: string
    publishedAt: (number | string | null)[]
    closedAt: (number | string | null)[]
    newCards?: (number | string)[]
}

interface ScoreSkillActivation {
    activateEffectTypes?: Record<string, { activateEffectValue?: (number | null)[]; activateConditionLife?: number }>
    unificationActivateEffectValue?: number
    unificationActivateConditionBandId?: number
    unificationActivateConditionType?: string
}

type EventRoster = NonNullable<ReturnType<typeof getEventRoster>>

function parseTimestamp(value: number | string | null | undefined): number | undefined {
    const timestamp = Number(value)
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : undefined
}

function getFeaturedCardIds(event: Event, server: Server, startAt: number, endAt: number, eligibleCards: Map<number, CardSummary>): Set<number> {
    const members: Event['members'] = event.members?.length ? event.members : mainAPI['events']?.[event.eventId]?.members
    if (members?.length) return new Set(members.map(member => Number(member.situationId)))

    // Older event records lack member-card bonuses. Their gacha summaries still list the new cards.
    const regular: number[] = []
    const fes: number[] = []
    const earliest = startAt - 24 * 60 * 60 * 1000
    for (const gacha of Object.values<GachaSummary>(mainAPI['gacha'] ?? {})) {
        const isRegular = gacha.type === 'permanent' || gacha.type === 'limited'
        if (!isRegular && gacha.type !== 'dreamfes' && gacha.type !== 'kirafes') continue
        const publishedAt = Number(gacha.publishedAt?.[server] ?? NaN)
        const closedAt = Number(gacha.closedAt?.[server] ?? NaN)
        if (!(publishedAt >= earliest && publishedAt <= endAt && closedAt >= startAt)) continue

        for (const rawCardId of gacha.newCards ?? []) {
            const cardId = Number(rawCardId)
            const card = eligibleCards.get(cardId)
            if (card && Number(card.releasedAt[server]) >= earliest) {
                (isRegular ? regular : fes).push(cardId)
            }
        }
    }
    return new Set(regular.length ? regular : fes)
}

function getLeaderSkill(skill: Skill, card: Card, roster: EventRoster) {
    const activation: ScoreSkillActivation = skill.data?.['activationEffect']
    const effects = activation?.activateEffectTypes ?? {}
    if ('score_rate_up_with_perfect' in effects) return undefined

    // Evaluate the LIFE branch at full health and exclude streak-dependent boosts.
    const scoreValues = Object.entries(effects)
        .filter(([type, effect]) => {
            if (type === 'score_over_life') return effect.activateConditionLife != null && effect.activateConditionLife <= fullLife
            if (type === 'score_under_life') return effect.activateConditionLife == null || fullLife < effect.activateConditionLife
            return type.startsWith('score') && type !== 'score_continued_note_judge'
        })
        .flatMap(([, effect]) => effect.activateEffectValue ?? [])
        .filter(value => Number.isFinite(value))
    const scoreUp = Math.max(0, ...scoreValues)
    const duration = Math.max(0, ...(skill.duration ?? []).filter(value => Number.isFinite(value)))
    if (scoreUp <= 0 || duration <= 0) return undefined

    const uniformScore = activation?.unificationActivateEffectValue
    const hasUniformCondition = activation?.unificationActivateConditionBandId != null || activation?.unificationActivateConditionType != null
    if (hasUniformCondition && Number.isFinite(uniformScore) && uniformScore > scoreUp && getTeammateOptions(roster, card, activation)) {
        return { scoreUp: uniformScore, duration, condition: activation }
    }
    return { scoreUp, duration }
}

function matchesUniformTeam(card: CardSummary, activation: ScoreSkillActivation): boolean {
    const { unificationActivateConditionBandId: band, unificationActivateConditionType: attribute } = activation
    return (band == null || mainAPI['characters']?.[card.characterId]?.bandId === band)
        && (attribute == null || card.attribute === attribute.toLowerCase())
}

function getSpecializedPower(stat: Stat, specialization: Partial<Stat>): number {
    return stat.performance * (specialization.performance ?? 0)
        + stat.technique * (specialization.technique ?? 0)
        + stat.visual * (specialization.visual ?? 0)
}

function getEventRoster(event: Event, server: Server) {
    const summary = mainAPI['events']?.[event.eventId]
    // Event details can remain cached after the regional schedule has changed.
    const startAt = parseTimestamp(summary?.startAt?.[server]) ?? parseTimestamp(event.startAt?.[server])
    const endAt = parseTimestamp(summary?.endAt?.[server]) ?? parseTimestamp(event.endAt?.[server])
    if (startAt == null || endAt == null || endAt < startAt) return undefined

    const attributes = new Map(event.attributes.filter(bonus => bonus.percent > 0).map(bonus => [bonus.attribute, bonus.percent]))
    const characters = new Map(event.characters.filter(bonus => bonus.percent > 0).map(bonus => [Number(bonus.characterId), bonus.percent]))
    const eligibleCards = new Map<number, CardSummary>()
    for (const [id, card] of Object.entries<CardSummary>(mainAPI['cards'] ?? {})) {
        const releasedAt = parseTimestamp(card.releasedAt?.[server])
        if (releasedAt != null && releasedAt < endAt && characters.has(Number(card.characterId)) && attributes.has(card.attribute)) {
            eligibleCards.set(Number(id), card)
        }
    }

    const featuredCardIds = getFeaturedCardIds(event, server, startAt, endAt, eligibleCards)
    const fixedCardIds = new Set<number>()
    const fixedCharacters = new Set<number>()
    const featuredCharacters = new Set<number>()
    for (const id of featuredCardIds) {
        const card = eligibleCards.get(id)
        if (!card) continue
        const characterId = Number(card.characterId)
        featuredCharacters.add(characterId)
        // Team Live Fes can use another card for a featured four-star character.
        if (event.eventType === 'festival' && card.rarity === 4) continue
        fixedCardIds.add(id)
        fixedCharacters.add(characterId)
    }
    const rosterEntries = [...eligibleCards].filter(([id, card]) => {
        const characterId = Number(card.characterId)
        return fixedCardIds.has(id) || (!fixedCharacters.has(characterId)
            && (featuredCharacters.has(characterId) || featuredCharacters.size < eventTeamSize))
    })
    const specialization: Partial<Stat> = {
        ...eventCharacterParameterBonusFix?.[event.eventId],
        ...summary?.eventCharacterParameterBonus,
        ...event.eventCharacterParameterBonus
    }
    return { summary, attributes, characters, fixedCardIds, featuredCharacters, rosterEntries, specialization }
}

function getTeammateOptions(roster: EventRoster, leader: Card, condition?: ScoreSkillActivation) {
    if (condition && !matchesUniformTeam(leader, condition)) return undefined

    const leaderCharacter = Number(leader.characterId)
    const options = roster.rosterEntries.filter(([, card]) => Number(card.characterId) !== leaderCharacter
        && (!condition || matchesUniformTeam(card, condition)))
    const characters = new Set(options.map(([, card]) => Number(card.characterId)))
    if (characters.size < eventTeamSize - 1) return undefined
    // A pool with more than five featured characters must choose five of them.
    if (roster.featuredCharacters.size <= eventTeamSize && [...roster.featuredCharacters].some(id => id !== leaderCharacter && !characters.has(id))) {
        return undefined
    }
    return options
}

async function rankEventLeaders(event: Event, eventRoster: EventRoster): Promise<EventScoreLeader[]> {
    const { summary, attributes, characters, rosterEntries, specialization } = eventRoster
    const combinedBonus = Number(event.eventAttributeAndCharacterBonus?.parameterPercent ?? summary?.eventAttributeAndCharacterBonus?.parameterPercent ?? 0)
    const candidates = await Promise.all(rosterEntries.map(async ([id, cardSummary]) => {
        const characterId = Number(cardSummary.characterId)
        if (!mainAPI['skills']?.[cardSummary.skillId]) return

        const card = new Card(id)
        const skill = getLeaderSkill(card.getSkill(), card, eventRoster)
        if (!skill) return

        const stat = await card.calcStat()
        const totalPower = statSum(stat)
        const generalBonus = Number(attributes.get(cardSummary.attribute)) + Number(characters.get(characterId)) + combinedBonus
        const specializedPower = getSpecializedPower(stat, specialization)
        const eventPower = (totalPower * (100 + generalBonus) + specializedPower) / 100
        return { card, scoreUp: skill.scoreUp, duration: skill.duration, totalPower, eventPower }
    }))

    const bestForCharacter = new Map<number, EventScoreLeader & { eventPower: number }>()
    for (const candidate of candidates) {
        if (!candidate) continue
        const characterId = Number(candidate.card.characterId)
        const current = bestForCharacter.get(characterId)
        const gain = current && (candidate.scoreUp - current.scoreUp
            || candidate.eventPower - current.eventPower
            || candidate.totalPower - current.totalPower)
        if (!current || gain > 0) bestForCharacter.set(characterId, candidate)
    }

    return [...bestForCharacter.values()].sort((a, b) =>
        b.scoreUp - a.scoreUp || b.totalPower - a.totalPower || a.card.cardId - b.card.cardId
    )
}

export async function getEventScoreLeaders(event: Event, server: Server): Promise<EventScoreLeader[]> {
    const roster = getEventRoster(event, server)
    if (!roster) return []
    const ordered = await rankEventLeaders(event, roster)
    const highestScore = ordered[0]?.scoreUp
    const runnerUpIndex = ordered.findIndex(({ scoreUp }) => scoreUp < highestScore)
    if (runnerUpIndex === -1) return ordered.slice(0, recommendationLimit)

    // Keep room for the second tier even when four or more cards share the highest rate.
    const highest = ordered.slice(0, Math.min(runnerUpIndex, recommendationLimit - 1))
    const runnerUpScore = ordered[runnerUpIndex].scoreUp
    const runnersUp = ordered.slice(runnerUpIndex).filter(({ scoreUp }) => scoreUp === runnerUpScore)
    return [...highest, ...runnersUp].slice(0, recommendationLimit)
}

export async function getEventTopTeam(event: Event, server: Server, leader?: EventScoreLeader): Promise<EventTopTeam | undefined> {
    const roster = getEventRoster(event, server)
    if (!roster) return undefined

    const { fixedCardIds, featuredCharacters, rosterEntries, specialization } = roster
    const candidate = leader && rosterEntries.some(([id]) => id === leader.card.cardId)
        ? leader
        : (await rankEventLeaders(event, roster))[0]
    if (!candidate) return undefined

    const skill = getLeaderSkill(candidate.card.getSkill(), candidate.card, roster)
    if (!skill) return undefined
    const selectedLeader = { ...candidate, scoreUp: skill.scoreUp, duration: skill.duration }
    const leaderCharacter = Number(selectedLeader.card.characterId)
    const teammates = getTeammateOptions(roster, selectedLeader.card, skill.condition)
    if (!teammates) return undefined
    const rankedMembers = await Promise.all(teammates.map(async ([id]) => {
        const card = new Card(id)
        const stat = await card.calcStat()
        const fixed = fixedCardIds.has(id)
        const featured = featuredCharacters.has(Number(card.characterId))
        const fes = card.rarity === 5 && (card.type === 'dreamfes' || card.type === 'kirafes')
        // Within a featured character's slot or the Fes tier, compare total power.
        const specializedPower = featured || fes ? 0 : getSpecializedPower(stat, specialization)
        return { card, totalPower: statSum(stat), fixed, featured, fes, specializedPower }
    }))
    rankedMembers.sort((a, b) => Number(b.fixed) - Number(a.fixed)
        || Number(b.featured) - Number(a.featured)
        || Number(b.fes) - Number(a.fes)
        || b.specializedPower - a.specializedPower || b.totalPower - a.totalPower || a.card.cardId - b.card.cardId)

    const members = new Map<number, EventTopTeamMember>([[leaderCharacter, selectedLeader]])
    for (const { card, totalPower } of rankedMembers) {
        if (members.size === eventTeamSize) break
        const character = Number(card.characterId)
        if (!members.has(character)) members.set(character, { card, totalPower })
    }
    const teamMembers = [...members.values()]
    const totalPower = await getMaxEventTeamPower(teamMembers.map(member => member.card), server)
    return { leader: selectedLeader, members: teamMembers, totalPower }
}
