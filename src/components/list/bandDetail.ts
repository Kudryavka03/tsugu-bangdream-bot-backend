import { Player } from "@/types/Player";
import { Canvas, Image, loadImage } from 'skia-canvas';
import { Band } from "@/types/Band";
import { drawTextMeasureText, drawTextWithImages, setFontStyle } from "@/image/text";
import { starList } from '@/components/list/rarity'
import mainAPI from "@/types/_Main";
import { Bestdoriurl, assetsRootPath } from "@/config";
import * as path from 'path'
import { loadImageFromPath } from '@/image/utils';
import { downloadFileCache } from '@/api/downloadFileCache';
import { drawRoundedRectWithText } from '@/image/drawRect';
import { drawChild, drawCrispImage, resampleLanczosToImage } from '@/image/resample';
import { GUIDE_THEME } from '@/image/theme';
import { LRUCacheAny } from '@/LRUCache';

const sizedBandAssetCache = new LRUCacheAny(64);
function getCachedLanczosAsset(keyPrefix: string, source: Image, width: number, height: number): Image {
    const outW = Math.max(1, Math.round(width));
    const outH = Math.max(1, Math.round(height));
    if (source.width <= 1 || source.height <= 1) return source;
    const cacheKey = `${keyPrefix}:${outW}x${outH}`;
    const cached = sizedBandAssetCache.get(cacheKey) as Image | null;
    if (cached) return cached;
    const resized = resampleLanczosToImage(source, outW, outH);
    sizedBandAssetCache.set(cacheKey, resized);
    return resized;
}


interface drawBandDetailsInListOptions {
    [bandId: number]: Array<Canvas | Image | string>
}
//画乐队详情（单画布直绘）
async function drawBandDetailsInList(BandDetailsInListOptions: drawBandDetailsInListOptions, key?: string) {
    const keys = Object.keys(BandDetailsInListOptions);
    const cellWidth = 152;
    const cellHeight = 112;
    const logoWidth = 130;
    const valueOffsetY = 62;
    const iconCache = await Promise.all(
        keys.map((id) => new Band(parseInt(id)).getLogo(logoWidth))
    );
    const colsPerRow = 5; // 760 / 152 = 5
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
    const textBaselineOffset = valueOffsetY + 40 / 2 + 40 / 3;

    for (let idx = 0; idx < keys.length; idx++) {
        const content = BandDetailsInListOptions[keys[idx]];
        const col = idx % colsPerRow;
        const row = Math.floor(idx / colsPerRow);
        const cellX = leftPadding + col * cellWidth;
        const cellY = topOffset + row * cellHeight;

        const icon = iconCache[idx];
        if (icon) {
            const drawX = Math.round(cellX + (cellWidth - icon.width) / 2);
            const drawY = Math.round(cellY);
            drawCrispImage(ctx, icon, drawX, drawY, icon.width, icon.height);
        }

        if (content && content.length === 1 && typeof content[0] === 'string') {
            const text = content[0];
            const textW = drawTextMeasureText(text, 40, 'old');
            if (textW <= cellWidth) {
                ctx.fillText(text, cellX + (cellWidth - textW) / 2, cellY + textBaselineOffset);
                continue;
            }
        }

        const tempBandRankText = drawTextWithImages({
            content,
            maxWidth: cellWidth,
            lineHeight: 40,
        });
        drawChild(ctx, tempBandRankText, cellX + (cellWidth - tempBandRankText.width) / 2, cellY + valueOffsetY);
    }

    return canvas;
}
//画玩家信息内乐队等级
export async function drawPlayerBandRankInList(player: Player, key?: string): Promise<Canvas> {
    const bandRankMap = player.profile.bandRankMap?.entries
    let BandDetails = {}
    for (let i in mainAPI['bands']) {
        if (bandRankMap[i] != undefined) {
            BandDetails[i] = [bandRankMap[i].toString()]
        }
        else {
            BandDetails[i] = ['?']
        }
    }
    return drawBandDetailsInList(BandDetails, key)
}

var bandIDlist = {//乐队对应的stageChallenge编号
    "1": 1,
    "2": 2,
    "3": 5,
    "4": 3,
    "5": 4,
    "21": 6,
    "18": 7,
}

//画玩家信息内stage challenge等级
export async function drawPlayerStageChallengeRankInList(player: Player, key?: string): Promise<Canvas> {
    const stageChallengeAchievementConditionsMap = player.profile.stageChallengeAchievementConditionsMap.entries;

    const BandDetails = {};
    const cachedStar = starList.normal
        ? getCachedLanczosAsset('stage_star_normal', starList.normal, 40, 40)
        : starList.normal;
    for (const band in mainAPI['bands']) {
        const level = stageChallengeAchievementConditionsMap?.[bandIDlist[band]] || 0;
        BandDetails[band] = [cachedStar, level.toString()];
    }
    return drawBandDetailsInList(BandDetails, key);
}

//画玩家信息内乐队卡组最高等级
const DeckTotalRatingIdList = {
    d: 0,
    c: 1,
    b: 2,
    a: 3,
    s: 4,
    ss: 5,
    sss: 6
}

const rankImage: { [rankImageName: string]: Image } = {}
const rankImagePending: { [rankImageName: string]: Promise<Image> } = {}
async function loadRankImage(rankImageName: string): Promise<Image> {
    if (rankImage[rankImageName] !== undefined) {
        return rankImage[rankImageName]
    }
    if (rankImagePending[rankImageName] === undefined) {
        rankImagePending[rankImageName] = (async () => {
            try {
                const img = await loadImageFromPath(path.join(assetsRootPath, `/Rank/${rankImageName}.png`))
                rankImage[rankImageName] = img
                return img
            } catch (e) {
                const buf = await downloadFileCache(`${Bestdoriurl}/res/icon/${rankImageName}.png`)
                const img = await loadImage(buf)
                rankImage[rankImageName] = img
                return img
            } finally {
                delete rankImagePending[rankImageName]
            }
        })()
    }
    return rankImagePending[rankImageName]
}

export async function drawPlayerDeckTotalRatingInList(player: Player, key?: string) {
    const userDeckTotalRatingMap = player.profile.userDeckTotalRatingMap.entries
    const bandKeys = Object.keys(mainAPI['bands'])
    const entries = await Promise.all(
        bandKeys.map(async (i): Promise<[string, Array<Canvas | string>]> => {
            if (userDeckTotalRatingMap[i] != undefined) {
                const rankName = userDeckTotalRatingMap[i].rank
                let rankId = DeckTotalRatingIdList[rankName]
                const level = userDeckTotalRatingMap[i].level
                const levelRankId = rankId > 4 ? 4 : rankId
                const [baseRankImg, levelImg] = await Promise.all([
                    loadRankImage(`rank_${rankId}`),
                    level != 0 ? loadRankImage(`rank_${levelRankId}_${level}`) : Promise.resolve(null),
                ])
                const width = 60, height = 40
                const scale = width / 150;
                const canvas = new Canvas(width, height)
                const ctx = canvas.getContext('2d')
                const rankWidth = Math.max(1, Math.round(baseRankImg.width * scale));
                const rankHeight = Math.max(1, Math.round(baseRankImg.height * scale));
                const sizedBaseRank = getCachedLanczosAsset(`rank_${rankId}`, baseRankImg, rankWidth, rankHeight);
                drawCrispImage(ctx, sizedBaseRank, Math.round((width - rankWidth) / 2), 0, rankWidth, rankHeight);
                if (levelImg) {
                    const levelHeight = Math.max(1, Math.round(50 * scale));
                    const levelWidth = Math.max(1, Math.round(levelImg.width * levelHeight / levelImg.height));
                    const sizedLevel = getCachedLanczosAsset(`rank_${levelRankId}_${level}`, levelImg, levelWidth, levelHeight);
                    drawCrispImage(ctx, sizedLevel, Math.round((width + rankWidth) / 2 + 2 * scale - levelWidth),
                        Math.round(45 * scale), levelWidth, levelHeight);
                }
                return [i, [canvas]]
            }
            return [i, ['?']]
        })
    )
    const BandDetails = {}
    for (const [bandKey, val] of entries) {
        BandDetails[bandKey] = val
    }

    return drawBandDetailsInList(BandDetails, key)
}
