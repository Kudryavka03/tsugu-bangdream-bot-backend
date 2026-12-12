import { drawList } from '@/components/list'
import { drawCardIcon } from '@/components/card'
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
    //cardList排序，稀有度高的在前面，其中cardId低的在前面
    var typeList = ['kirafes','dreamfes','limited','birthday']//用于排序
    cardList.sort((a, b) => {
        if (a.rarity == b.rarity) {
            if(typeList.includes(a.type) && !typeList.includes(b.type)){
                return -1
            }
            else if(!typeList.includes(a.type) && typeList.includes(b.type)){
                return 1
            }
            else if(typeList.indexOf(a.type) != -1 && typeList.indexOf(b.type) != -1){
                return typeList.indexOf(a.type) - typeList.indexOf(b.type)
            }
            
            return a.cardId - b.cardId
        }
        return b.rarity - a.rarity
    })
    const leaderIndex = cardList.findIndex(card => card.cardId === leaderCardId)
    if (leaderIndex !== -1) {
        const centerIndex = Math.floor(cardList.length / 2)
        const [leader] = cardList.splice(leaderIndex, 1)
        cardList.splice(centerIndex, 0, leader)
    }
    let textSize: number;
    let spacing = Math.max(1, Math.round(lineHeight / 200 * 13));
    if (cardIdVisible) {
        const rawHeight = lineHeight / 200 * 180;
        const unit = Math.max(1, Math.round(rawHeight / 7));
        textSize = unit * 7; // lineHeight=200 -> 156x182 (4/row); lineHeight=180 -> 138x161 (5/row=738<=760); lineHeight=156 -> 120x140!
    } else {
        textSize = Math.max(1, Math.round(lineHeight / 200 * 180));
    }
    const cardWidth = cardIdVisible ? textSize * 6 / 7 : textSize;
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
