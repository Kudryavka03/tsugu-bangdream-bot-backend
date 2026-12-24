import { Canvas, Image } from 'skia-canvas'
import { outputFinalBuffer } from '@/image/output'
import { Server } from '@/types/Server'
import { Player } from '@/types/Player';
import { drawPlayerDetailBlockWithIllust, PLAYER_DETAIL_CANVAS_WIDTH } from '@/components/dataBlock/playerDetail'
import { assetsRootPath, serverNameFullList } from '@/config'
import * as path from 'path'
import { drawPlayerCardInList } from '@/components/list/playerCardIconList'
import { line, drawList } from '@/components/list'
import { drawCharacterBonusList, drawStatInList } from '@/components/list/stat';
import { drawDatablock } from '@/components/dataBlock';
import { drawPlayerBandRankInList, drawPlayerStageChallengeRankInList, drawPlayerDeckTotalRatingInList } from '@/components/list/bandDetail'
import { drawPlayerDifficultyDetailInList } from '@/components/list/difficultyDetail'
import { drawCharacterRankInList } from '@/components/list/characterDetail'
import { loadImageFromPath } from '@/image/utils';
import { runWithRenderScope } from '@/image/renderScope';
import { drawChild } from '@/image/resample';
import { inheritSurfaceDecorations } from '@/image/surfaceShadow';
import { Stat } from '@/types/Card';

let BGDefaultImage: Image
async function loadImageOnce() {
    BGDefaultImage = await loadImageFromPath(path.join(assetsRootPath, "/BG/common.png"));
}
loadImageOnce()

export async function drawPlayerDetail(playerId: number, mainServer: Server, useEasyBG: boolean, compress: boolean): Promise<Array<Buffer | string>> {
    return runWithRenderScope(async () => {
        let result = []
        var player = new Player(playerId, mainServer)
        //尽可能不使用缓存查询。若等待时间过长，则使用缓存查询
        // 260914: 使用最新数据
        await player.initFull(false, 3)

        if (player.initError) {
            result.push(`错误: 查询玩家时发生错误, 正在使用可用缓存`)
            //使用缓存查询，如果失败则返回失败
            player = new Player(playerId, mainServer)
            await player.initFull(false, 0)
            if (player.initError || !player.isExist) {
                return [`错误: 查询玩家时发生错误: ${playerId}`]
            }
        } else if (player.cache) {
            result.push(`接口繁忙，正在返回可用缓存；如需获取最新数据，请再查一次。`)
        }

        //检查玩家信息是否存在
        if (!player.isExist) {
            return [`错误: 该服务器 (${serverNameFullList[mainServer]}) 不存在该玩家ID: ${playerId}`]
        }

        const list: Array<Canvas | Image> = []
        const drawPlayerDetailBlockWithIllustTask = drawPlayerDetailBlockWithIllust(player).catch(err => {
            console.error('drawPlayerDetailBlockWithIllust error:', err);
            return null;
        });
        //卡组
        const drawPlayerCardInListTask = drawPlayerCardInList(player, '卡牌信息', true).catch(err => {
            console.error('drawPlayerCardInList error:', err);
            return null;
        });

        //综合力 & 角色加成（非阻塞并发启动，保持原有模块顺序）
        let calcStatPromise: Promise<Stat> | null = null;
        let TotalDeckPowerFlg = null;
        let CharacterBonusFlg = null;
        if (player.profile.publishTotalDeckPowerFlg) {
            calcStatPromise = player.calcStat();
            TotalDeckPowerFlg = calcStatPromise
                .then(stat => drawStatInList(stat))
                .catch(err => {
                    console.error('drawStatInList error:', err);
                    return null;
                });
            CharacterBonusFlg = calcStatPromise
                .then(() => drawCharacterBonusList(player.eachCardStat))
                .catch(err => {
                    console.error('drawCharacterBonusList error:', err);
                    return null;
                });
        }
        //难度完成信息
        let MusicClearedFlg = null
        if (player.profile.publishMusicClearedFlg) {
            MusicClearedFlg = Promise.resolve().then(() => drawPlayerDifficultyDetailInList(player, 'clearedMusicCount', '完成歌曲数'))
        }
        let MusicFullComboFlg = null
        if (player.profile.publishMusicFullComboFlg) {
            MusicFullComboFlg = Promise.resolve().then(() => drawPlayerDifficultyDetailInList(player, 'fullComboMusicCount', 'FullCombo 歌曲数'))
        }
        let MusicAllPerfectFlg = null
        if (player.profile.publishMusicAllPerfectFlg) {
            MusicAllPerfectFlg = Promise.resolve().then(() => drawPlayerDifficultyDetailInList(player, 'allPerfectMusicCount', 'AllPerfect 歌曲数'))
        }
        //乐队等级
        let BandRankFlg = null
        if (player.profile.publishBandRankFlg) {
            BandRankFlg = drawPlayerBandRankInList(player, "乐队等级").catch(err => {
                console.error('drawPlayerBandRankInList error:', err);
                return null;
            });
        }
        //stageChallenge完成情况
        let StageChallengeAchievementConditionsFlg = null
        if (player.profile.publishStageChallengeAchievementConditionsFlg && player.profile.publishStageChallengeFriendRankingFlg) {
            StageChallengeAchievementConditionsFlg = drawPlayerStageChallengeRankInList(player, '舞台挑战 达成情况').catch(err => {
                console.error('drawPlayerStageChallengeRankInList error:', err);
                return null;
            });
        }

        //乐队编成等级
        let DeckRankFlg = null;
        if (player.profile.publishDeckRankFlg) {
            DeckRankFlg = drawPlayerDeckTotalRatingInList(player, '乐队编成等级').catch(err => {
                console.error('drawPlayerDeckTotalRatingInList error:', err);
                return null;
            });
        }
        //hsr
        let HighScoreRatingFlg = null;
        if (player.profile.publishHighScoreRatingFlg) {
            HighScoreRatingFlg = Promise.resolve().then(() => drawList({
                key: 'High Score Rating',
                text: player.calcHSR().toString()
            }))
        }
        let CharacterRankFlg = null;
        if (player.profile.publishCharacterRankFlg) {
            CharacterRankFlg = drawCharacterRankInList(player, '角色等级').catch(err => {
                console.error('drawCharacterRankInList error:', err);
                return null;
            });
        }

        const taskAll = [
            drawPlayerDetailBlockWithIllustTask,
            drawPlayerCardInListTask,
            TotalDeckPowerFlg,
            MusicClearedFlg,
            MusicFullComboFlg,
            MusicAllPerfectFlg,
            BandRankFlg,
            StageChallengeAchievementConditionsFlg,
            DeckRankFlg,
            HighScoreRatingFlg,
            CharacterRankFlg,
            CharacterBonusFlg,
        ].filter(Boolean)

        const results = await Promise.all(taskAll)

        for (let n = 1; n < results.length; n++) {
            if (results[n]) {
                list.push(results[n])
                list.push(line)
            }
        }

        if (list.length > 0 && list[list.length - 1] === line) {
            list.pop()
        }
        const all: Array<Canvas | Image> = []
        if (results[0]) {
            all.push(results[0])
        }
        const listImage = await drawDatablock({ list })
        if (listImage.width < PLAYER_DETAIL_CANVAS_WIDTH) {
            const wrapped = new Canvas(PLAYER_DETAIL_CANVAS_WIDTH, listImage.height)
            const offsetX = Math.round((PLAYER_DETAIL_CANVAS_WIDTH - listImage.width) / 2)
            drawChild(wrapped.getContext('2d'), listImage, offsetX, 0)
            inheritSurfaceDecorations(wrapped, listImage, offsetX, 0)
            all.push(wrapped)
        } else {
            all.push(listImage)
        }
        const buffer = await outputFinalBuffer({
            imageList: all,
            useEasyBG: useEasyBG,
            text: ' ',
            BGimage: BGDefaultImage,
            compress: compress,
            jpegQuality: 0.95,
            force444: true,
            releaseCanvasAfterEncode: true,
        })
        result.push(buffer)
        return result
    });
}
