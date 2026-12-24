import { drawList } from '@/components/list'
import { drawCardIcon } from '@/components/card'
import { getCardIconMetrics } from './cardIconLayout'
import { Card } from '@/types/Card'
import { Server } from '@/types/Server'

interface CardIconInListOptions {
    key?: string;
    cardList: Array<Card>;
    cardIdVisible?: boolean;
    skillTypeVisible?: boolean;
    cardTypeVisible?: boolean;
    trainingStatus?: boolean;
    lineHeight?: number;
    leftPadding?: number;
    maxWidth?: number;
    leaderCardId?: number;
    server?: Server;
}

const CARD_ICON_PRIORITY_TYPES = ['kirafes', 'dreamfes', 'limited', 'birthday'];

export function sortCardListForIconList(cardList: readonly Card[], leaderCardId?: number): Card[] {
    // 稀有度高的在前面，其中指定卡池类型优先、cardId 低的在前面
    const sorted = [...cardList].sort((a, b) => {
        if (a.rarity == b.rarity) {
            const aIdx = CARD_ICON_PRIORITY_TYPES.indexOf(a.type);
            const bIdx = CARD_ICON_PRIORITY_TYPES.indexOf(b.type);
            if (aIdx !== -1 && bIdx === -1) return -1;
            if (aIdx === -1 && bIdx !== -1) return 1;
            if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
            return a.cardId - b.cardId;
        }
        return b.rarity - a.rarity;
    });
    if (leaderCardId !== undefined) {
        const leaderIndex = sorted.findIndex(card => card.cardId === leaderCardId);
        if (leaderIndex !== -1) {
            const centerIndex = Math.floor(sorted.length / 2);
            const [leader] = sorted.splice(leaderIndex, 1);
            sorted.splice(centerIndex, 0, leader);
        }
    }
    return sorted;
}

export async function drawCardListInList({
    key,
    cardList,
    cardIdVisible = false,
    skillTypeVisible = true,
    cardTypeVisible = true,
    trainingStatus,
    lineHeight = 200,
    leftPadding = 20,
    maxWidth,
    leaderCardId,
    server,
}: CardIconInListOptions) {
    const sorted = sortCardListForIconList(cardList, leaderCardId);
    cardList.splice(0, cardList.length, ...sorted);
    const { textSize, cardWidth, spacing } = getCardIconMetrics(lineHeight, cardIdVisible);
    lineHeight = Math.round(lineHeight);
    const list = await Promise.all(cardList.flatMap(card => {
        const trainingStates = trainingStatus == null ? card.getTrainingStatusList() : [trainingStatus]
        return trainingStates.map(state => drawCardIcon({
            card, trainingStatus: state, cardIdVisible, skillTypeVisible, cardTypeVisible, server,
            leader: card.cardId === leaderCardId,
        }, cardWidth));
    }))
    return drawList({
        key: key,
        content: list,
        textSize: textSize,
        lineHeight: lineHeight,
        spacing: spacing,
        leftPadding,
        maxWidth,
    })
}
