import { difficultyColorList, difficultyNameList } from "@/types/Song"
import { drawRoundedRectWithText } from "@/image/drawRect"
import { Canvas, Image } from 'skia-canvas';
import { drawTextMeasureText, drawTextWithImages, setFontStyle } from "@/image/text";
import { GUIDE_THEME } from '@/image/theme';
import { Player } from "@/types/Player";

interface drawDifficultyDetailInListOptions {
    [difficultyId: number]: Array<Canvas | Image | string>
}

const difficultyPillCache: { [difficultyId: string]: Canvas } = {};
function getDifficultyPill(difficultyId: string): Canvas {
    if (!difficultyPillCache[difficultyId]) {
        difficultyPillCache[difficultyId] = drawRoundedRectWithText({
            text: difficultyNameList[difficultyId].toUpperCase(),
            width: 140,
            textSize: 30,
            radius: 5,
            color: difficultyColorList[difficultyId]
        });
    }
    return difficultyPillCache[difficultyId];
}

//画难度详情（单画布直绘 + 难度胶囊复用）
function DifficultyDetailInList(DifficultyDetailInListOptions: drawDifficultyDetailInListOptions, key?: string) {
    const keys = Object.keys(DifficultyDetailInListOptions);
    const cellWidth = 152;
    const logoWidth = 140;
    const colsPerRow = 5; // 760 / 152 = 5

    // Pre-measure cell heights (lineHeight: 40 -> 40 + 50 = 90)
    const defaultTextHeight = 40;
    const cellHeights: number[] = [];
    const fallbackTexts: Array<Canvas | null> = [];
    for (let idx = 0; idx < keys.length; idx++) {
        const content = DifficultyDetailInListOptions[keys[idx]];
        if (content && content.length === 1 && typeof content[0] === 'string' && drawTextMeasureText(content[0], 40, 'old') <= cellWidth) {
            fallbackTexts.push(null);
            cellHeights.push(defaultTextHeight + 50);
        } else {
            const tempText = drawTextWithImages({
                content,
                maxWidth: cellWidth,
                lineHeight: 40,
            });
            fallbackTexts.push(tempText);
            cellHeights.push(tempText.height + 50);
        }
    }

    const rowHeight = cellHeights[0] ?? 90;
    const rowCount = Math.max(1, Math.ceil(keys.length / colsPerRow));
    const gridHeight = keys.length === 0 ? 0 : rowCount * rowHeight;
    const gridWidth = keys.length < colsPerRow ? Math.max(1, keys.length * cellWidth) : colsPerRow * cellWidth;

    const keyImage = key === undefined ? undefined : drawRoundedRectWithText({
        text: key,
        textSize: 30,
    });

    const leftPadding = 20;
    const topOffset = keyImage ? keyImage.height + 10 : 0;
    const canvasWidth = keyImage ? 800 : leftPadding + gridWidth;
    const canvasHeight = keyImage ? topOffset + gridHeight : Math.max(1, gridHeight);

    const canvas = new Canvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');
    if (keyImage) {
        ctx.drawImage(keyImage, 0, 0);
    }

    ctx.textBaseline = 'alphabetic';
    setFontStyle(ctx, 40, 'old');
    ctx.fillStyle = GUIDE_THEME.text;
    const textBaselineOffset = 50 + 40 / 2 + 40 / 3;

    for (let idx = 0; idx < keys.length; idx++) {
        const diffId = keys[idx];
        const content = DifficultyDetailInListOptions[diffId];
        const col = idx % colsPerRow;
        const row = Math.floor(idx / colsPerRow);
        const cellX = leftPadding + col * cellWidth;
        const cellY = topOffset + row * rowHeight;

        const pill = getDifficultyPill(diffId);
        ctx.drawImage(pill, cellX + (cellWidth - logoWidth) / 2, cellY);

        const fb = fallbackTexts[idx];
        if (!fb) {
            const text = content[0] as string;
            const textW = drawTextMeasureText(text, 40, 'old');
            ctx.fillText(text, cellX + (cellWidth - textW) / 2, cellY + textBaselineOffset);
        } else {
            ctx.drawImage(fb, cellX + (cellWidth - fb.width) / 2, cellY + 50);
        }
    }

    return canvas;
}
//画玩家信息内不同类型的玩家详情
export function drawPlayerDifficultyDetailInList(player: Player, type: 'clearedMusicCount' | 'fullComboMusicCount' | 'allPerfectMusicCount', key?: string) {
    let DifficultyDetailInListOptions = {}
    const userMusicClearInfoMap = player.profile.userMusicClearInfoMap.entries
    for (const difficultyName in userMusicClearInfoMap) {
        if (Object.prototype.hasOwnProperty.call(userMusicClearInfoMap, difficultyName)) {
            const element = userMusicClearInfoMap[difficultyName];
            const difficultyId = difficultyNameList.indexOf(difficultyName)
            const content = [element[type].toString()]
            DifficultyDetailInListOptions[difficultyId] = content
        }
    }
    return DifficultyDetailInList(DifficultyDetailInListOptions, key)
}