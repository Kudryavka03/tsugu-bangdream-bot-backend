import { Player } from "@/types/Player";
import { Canvas, Image } from 'skia-canvas';
import { drawRoundedRectWithText } from '@/image/drawRect';
import { drawCrispImage } from '@/image/resample';
import { drawTextMeasureText, drawTextWithImages, setFontStyle } from "@/image/text";
import { GUIDE_THEME } from '@/image/theme';
import { Character } from "@/types/Character";
import mainAPI from '@/types/_Main'

interface drawBandDetailsInListOptions {
     [characterId: number]: Array<Canvas | Image | string>
}
//画角色等级（单画布直绘，避免45×3个中间Canvas分配）
async function drawCharacterInList(CharacterDetailsInListOptions: drawBandDetailsInListOptions, key?: string) {
     const keys = Object.keys(CharacterDetailsInListOptions);
     const iconCache = await Promise.all(
          keys.map((id) => new Character(parseInt(id)).getIcon())
     );

     const cellWidth = 76;
     const cellHeight = 100;
     const logoWidth = 50;
     const colsPerRow = 10; // 760 / 76 = 10
     const rowCount = Math.max(1, Math.ceil(keys.length / colsPerRow));
     const gridHeight = keys.length === 0 ? 0 : rowCount * cellHeight;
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
          const content = CharacterDetailsInListOptions[parseInt(keys[idx])];
          const col = idx % colsPerRow;
          const row = Math.floor(idx / colsPerRow);
          const cellX = leftPadding + col * cellWidth;
          const cellY = topOffset + row * cellHeight;

          const icon = iconCache[idx];
          if (icon) {
               const iconHeight = icon.height * logoWidth / icon.width;
               drawCrispImage(ctx, icon, cellX + (cellWidth - logoWidth) / 2, cellY, logoWidth, iconHeight);
          }

          if (content && content.length === 1 && typeof content[0] === 'string') {
               const text = content[0];
               const textW = drawTextMeasureText(text, 40, 'old');
               if (textW <= cellWidth) {
                    ctx.fillText(text, cellX + (cellWidth - textW) / 2, cellY + textBaselineOffset);
                    continue;
               }
          }

          const tempCharacterRankText = drawTextWithImages({
               content,
               maxWidth: cellWidth,
               lineHeight: 40,
          });
          ctx.drawImage(tempCharacterRankText, cellX + (cellWidth - tempCharacterRankText.width) / 2, cellY + 50);
     }

     return canvas;
}

export async function drawCharacterRankInList(player: Player, key?: string) {
     const characterRankMap = player.profile.userCharacterRankMap?.entries
     let CharacterDetailsInListOptions = {}
     for (let i in mainAPI['characters']) {
          if (characterRankMap[i] != undefined) {
               CharacterDetailsInListOptions[i] = [`${characterRankMap[i].rank}`]
          }
          else {
               CharacterDetailsInListOptions[i] = ['?']
          }
     }
     const characterRankInList = await drawCharacterInList(CharacterDetailsInListOptions, key)
     return characterRankInList
}