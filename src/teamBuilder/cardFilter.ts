import { checkRelationList, fuzzySearch, type FuzzySearchResult } from '@/fuzzySearch'
import { Server } from '@/types/Server'
import { matchCardList } from '@/view/cardList'
import { TeamProfileError } from './profile'

const cardFields = new Set(['_number', '_relationStr', 'characterId', 'bandId', 'attribute', 'rarity', 'type', 'skillType', 'scoreUpMaxValue'])

// Explicit IDs can remove cards that have disappeared from the master catalog.
export function explicitCardIds(text: string): number[] | undefined {
    if (!/^\d+(?:[\s,，]+\d+)*$/.test(text)) return
    const ids = [...new Set(text.split(/[\s,，]+/).map(Number))]
    if (ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw new TeamProfileError('卡牌 ID 必须是正整数')
    return ids
}

export function matchTeamCards(text: string, server: Server) {
    const servers = [server, Server.jp]
    const ids = explicitCardIds(text)
    if (ids) return matchCardList({ cardId: ids }, servers)
    const filters: FuzzySearchResult = {}
    const unknown: string[] = []
    // Search normally ignores unrecognised words. For writes, "typo >0" must
    // not silently select the whole catalog. Keep quoted names as one term.
    const tokens = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/([<>＜＞=＝≥≤][=＝]?\d+)/g, ' $1')
        .match(/["“”『』「」][^"“”『』「」]+["“”『』「」]|\S+/g) ?? []
    for (const token of tokens) {
        const fields = Object.entries(fuzzySearch(token, true)).filter(([key]) => cardFields.has(key))
        if (!fields.length) unknown.push(token)
        for (const [name, values] of fields) {
            // The general matcher treats _number as an OR fallback. A list of
            // IDs in a write should narrow other filters, never broaden them.
            const key = name === '_number' ? 'cardId' : name
            filters[key] ??= []
            filters[key].push(...values)
        }
    }
    if (unknown.length && tokens.length > 1 && !/["“”『』「」<>＜＞=＝≥≤&]/.test(text)) {
        // Koishi can strip the quotes around a multiword alias (e.g. Poppin Party).
        const phrase = Object.entries(fuzzySearch(`"${text}"`)).filter(([key]) => cardFields.has(key))
        if (phrase.length) return matchCardList(Object.fromEntries(phrase), servers)
    }
    if (!Object.keys(filters).length) {
        // Preserve the regular title search when the entire input is a name.
        if (!tokens.length || /^all$/i.test(text)) return []
        return matchCardList({ _all: [text.replace(/^["“”『』「」]|["“”『』「」]$/g, '')] }, servers)
    }
    if (unknown.length) throw new TeamProfileError(`无法识别筛选条件「${unknown[0]}」，未修改卡牌`)
    const cards = matchCardList(filters, servers)
    const bounds = filters._relationStr?.map(String).filter(value => /^[<>]/.test(value)) ?? []
    // The general search combines ranges with OR. A lower and upper bound
    // together must not accidentally turn a bounded edit into a catalog wipe.
    return bounds.length < 2 ? cards :
        cards.filter(card => bounds.every(bound => checkRelationList(card.cardId, [bound])))
}
