import { drawList } from '@/components/list'
import { drawCardIconCached } from '@/components/card'
import { Card } from '@/types/Card'
import { Server } from '@/types/Server'
import { drawRoundedRectWithText } from '@/image/drawRect'
import { Canvas } from 'skia-canvas'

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
    lineHeight = Math.round(lineHeight);
    const list = await Promise.all(cardList.flatMap(card => {
        const trainingStates = trainingStatus == null ? card.getTrainingStatusList() : [trainingStatus]
        return trainingStates.map(async state => {
            if (card.cardId === leaderCardId) {
                const baseIcon = await drawCardIconCached({ card, trainingStatus: state, cardIdVisible, skillTypeVisible, cardTypeVisible, server })
                const icon = new Canvas(baseIcon.width, baseIcon.height)
                const ctx = icon.getContext('2d')
                ctx.drawImage(baseIcon, 0, 0)
                const badge = drawRoundedRectWithText({ text: '队长', textSize: 20 })
                ctx.drawImage(badge, (icon.width - badge.width) / 2, 5)
                return icon
            }
            return drawCardIconCached({ card, trainingStatus: state, cardIdVisible, skillTypeVisible, cardTypeVisible, server })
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
