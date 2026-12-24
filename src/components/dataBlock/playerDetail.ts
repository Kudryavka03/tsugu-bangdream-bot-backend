import { Player } from '@/types/Player';
import { drawImageListCenter } from "@/components/list";
import { drawDatablock } from '@/components/dataBlock'
import { drawText, drawTextWithImages } from "@/image/text";
import { Image, Canvas } from 'skia-canvas';
import { drawPlayerDegrees } from '@/components/list/playerDegrees';
import { Card } from '@/types/Card';
import { drawTitle } from '@/components/title';
import { getIcon } from '@/types/Server';
import { drawDecoratedImage, registerLogicalHeight, SURFACE_SHADOW_PADDING } from '@/image/surfaceShadow';
import { drawCrispImage } from '@/image/resample';

export const PLAYER_DETAIL_CANVAS_WIDTH = 1024;
export const PLAYER_DETAIL_CONTENT_OFFSET_X = 12;

export async function drawPlayerDetailBlockWithIllust(player: Player): Promise<Canvas> {
    var list: Array<Canvas | Image> = []

    const userIllustData = player.profile.userIllust
    const illustCard = new Card(userIllustData.cardId)
    const [degrees, illust] = await Promise.all([
        drawPlayerDegrees(player),
        illustCard.getCardTrimImage(userIllustData.trainingStatus),
    ])

    //玩家名
    var playerText = await drawText({
        text: player.profile.userName,
        maxWidth: 800,
        textSize: 75
    })
    list.push(drawImageListCenter([playerText]))
    
    //等级
    var levelText = await drawText({
        text: `等级 ${player.profile.rank}`,
        maxWidth: 800,
        textSize: 35
    })
    list.push(drawImageListCenter([levelText]))
    list.push(new Canvas(1, 25))
    if (degrees.length) {
        const badges = degrees.flatMap((badge, index) => index ? [new Canvas(20, 1), badge] : [badge])
        list.push(drawImageListCenter(badges), new Canvas(1, 25))
    }
    //玩家描述
    var introductionText = await drawText({
        text: player.profile.introduction ?? '',
        maxWidth: 800,
        textSize: 35
    })
    list.push(drawImageListCenter([introductionText]))
    list.push(new Canvas(1, 25))

    //玩家ID与服务器
    let userId: string
    if (player.profile.publishUserIdFlg && player.profile.userId != null) {
        userId = player.profile.userId.toString()
    }
    else {
        userId = 'ID未公开'
    }
    var idText = drawTextWithImages({
        content: [await getIcon(player.server, 35), userId],
        maxWidth: 800,
        textSize: 35
    })
    list.push(drawImageListCenter([idText]))

    var dataBlock = drawDatablock({ list, opacity: 1 })

    //最终绘图
    var titleImage = drawTitle('查询', '玩家信息')
    const [resolvedTitleImage, resolvedDataBlock] = await Promise.all([titleImage, dataBlock])
    const trimSize = PLAYER_DETAIL_CANVAS_WIDTH;
    const nameBlockY = 924;
    const logicalHeight = nameBlockY + resolvedDataBlock.height;
    const shadowOverflow = SURFACE_SHADOW_PADDING;
    var canvas = new Canvas(PLAYER_DETAIL_CANVAS_WIDTH, logicalHeight + shadowOverflow);
    var ctx = canvas.getContext('2d');
    drawCrispImage(ctx, illust, 0, 0, trimSize, trimSize);
    ctx.drawImage(resolvedTitleImage, PLAYER_DETAIL_CONTENT_OFFSET_X, 0);
    drawDecoratedImage(ctx, resolvedDataBlock, PLAYER_DETAIL_CONTENT_OFFSET_X, nameBlockY);

    // Preserve the original layout height while keeping enough transparent
    // pixels for the guide's wider lower shadow to remain visible.
    return registerLogicalHeight(canvas, logicalHeight)
}
