import { Card } from "@/types/Card";
import { Player } from "@/types/Player";
import { Canvas } from 'skia-canvas';
import { drawCardIcon } from "@/components/card";
import {drawList} from '@/components/list'

export async function drawPlayerCardInList(player: Player,key?:string,cardIdVisible = false,lineHeight = 184): Promise<Canvas> {
    let textSize: number;
    let spacing: number;
    if (cardIdVisible) {
        // 180:210 === 6:7; unit * 6 = exact integer width, unit * 7 = exact integer height
        const unit = Math.max(1, Math.round((lineHeight * 0.9) / 7));
        textSize = unit * 7; // For default lineHeight=184: unit=24 -> width=144, height=168 (5*144 + 4*9 = 756 <= 760)
        const maxFitSpacing = Math.floor((760 - 5 * (unit * 6)) / 4);
        spacing = Math.max(2, Math.min(Math.round(lineHeight / 200 * 13), maxFitSpacing));
    } else {
        textSize = Math.max(1, Math.round(lineHeight / 200 * 180));
        spacing = Math.max(2, Math.round(lineHeight / 200 * 13));
    }
    const cardWidth = cardIdVisible ? textSize * 6 / 7 : textSize;
    lineHeight = Math.round(lineHeight);
    const promiseList: Promise<Canvas>[] = [];
    const tempCardDataList = player.profile.mainDeckUserSituations.entries
    //将tempCardDataList调整顺序，为3,1,0,2,4
    const defaultCardSort = [3, 1, 0, 2, 4]
    const cardDataList = []
    for (let i = 0; i < defaultCardSort.length; i++) {
        const tempCardData = tempCardDataList[defaultCardSort[i]];
        cardDataList.push(tempCardData)
    }
    const cardIconList: Array<Canvas> = []
    for (let i in cardDataList) {
        const tempCardData = cardDataList[i]
        promiseList.push(drawCardIcon({
            card: new Card(tempCardData.situationId),
            trainingStatus: tempCardData.trainingStatus == 'done',
            illustTrainingStatus: tempCardData.illust == 'after_training',
            limitBreakRank: tempCardData.limitBreakRank,
            cardIdVisible: cardIdVisible,
            skillTypeVisible: true,
            cardTypeVisible: false,
            skillLevel: tempCardData.skillLevel,
        }, cardWidth))
    }
    var result = await Promise.all(promiseList)
    for(var r of result){
        cardIconList.push(r)
    }

    return drawList({
        key: key,
        content: cardIconList,
        textSize: textSize,
        lineHeight: lineHeight,
        spacing: spacing
    })
}
