import { drawList } from '@/components/list'
import { drawCardIcon } from '@/components/card'
import { Card } from '@/types/Card'
import { Server } from '@/types/Server'
import { drawRoundedRectWithText } from '@/image/drawRect'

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
    var textSize = lineHeight / 200 * 180
    var spacing = lineHeight / 200 * 13
    if (cardIdVisible) {
        textSize / 180 * 30
        lineHeight / 200 * 230
    }
    const list = await Promise.all(cardList.flatMap(card => {
        const trainingStates = trainingStatus == null ? card.getTrainingStatusList() : [trainingStatus]
        return trainingStates.map(async state => {
            const icon = await drawCardIcon({ card, trainingStatus: state, cardIdVisible, skillTypeVisible, cardTypeVisible, server })
            if (card.cardId === leaderCardId) {
                const badge = drawRoundedRectWithText({ text: '队长', textSize: 20 })
                icon.getContext('2d').drawImage(badge, (icon.width - badge.width) / 2, 5)
            }
            return icon
        })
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
