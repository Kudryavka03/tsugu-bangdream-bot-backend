import { Costume } from "@/types/Costume";
import { Card } from "@/types/Card";
import { Canvas } from 'skia-canvas';
import { drawList } from '@/components/list'

export async function drawSdcharaInList(card: Card): Promise<Canvas> {
    const costume = new Costume(card.costumeId, card.cardId);
    const sdcharaImage = await costume.getSdcharaQuick(card.sdResourceName);
    const frameWidth = 400;
    const frameHeight = 470;
    const width = 190;
    const rowHeight = frameHeight * width / frameWidth;
    const height = Math.round(rowHeight);
    const sdcharaImageList: Canvas[] = [];
    for (let i = 0; i < 4; i++) {
        const canvas = new Canvas(width, height);
        const context = canvas.getContext('2d');
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        const x = (i % 2) * frameWidth;
        const y = 84 + Math.floor(i / 2) * frameHeight;
        context.drawImage(sdcharaImage, x, y, frameWidth, frameHeight, 0, 0, width, height);
        sdcharaImageList.push(canvas);
    }
    return drawList({
        key: '演出缩略图',
        content: sdcharaImageList,
        lineHeight: rowHeight,
        textSize: height,
        spacing: 0
    })
}
