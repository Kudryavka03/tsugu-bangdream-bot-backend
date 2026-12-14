import express, { RequestHandler } from 'express'
import { body } from 'express-validator'
import { middleware } from '@/routers/middleware'
import { listToBase64Old } from '@/routers/utils'
import { PlayerDB } from '@/database/playerDB'
import { TeamProfileError, importMainBand } from '@/teamBuilder/profile'
import { drawTeamBuildDetail } from '@/view/teamBuildDetail'
import { Player } from '@/types/Player'
import { getReferenceCharacterBonusCaps } from '@/types/CharacterBonusReference'
import { Server, isServer } from '@/types/Server'
import { AreaItem } from '@/types/AreaItem'
import mainAPI from '@/types/_Main'
import { explicitCardIds, matchTeamCards } from '@/teamBuilder/cardFilter'
import { authorizeTeamClient } from '@/teamBuilder/authorization'

const router = express.Router()
router.use(authorizeTeamClient)
const playerDB = new PlayerDB(process.env.MONGODB_URI ?? 'mongodb://localhost:27017/', process.env.MONGODB_DATABASE_NAME || 'tsugu-bangdream-bot')

interface TeamRequest {
    playerId: number
    mainServer: Server
    eventId?: number
    useEasyBG: boolean
    compress?: boolean
}

function profileRoute<T extends object>(
    path: string,
    checks: RequestHandler[],
    update?: (data: TeamRequest & T) => Promise<void>
) {
    router.post(path, [
        body('playerId').isInt().toInt(),
        body('mainServer').custom(isServer),
        body('useEasyBG').isBoolean().toBoolean(),
        body('compress').optional().isBoolean().toBoolean(),
        ...checks,
    ], middleware, async (req, res) => {
        const { playerId, mainServer, useEasyBG, compress, eventId, page } = req.body
        let updated = false
        try {
            await update?.(req.body)
            updated = !!update
            const result = await commandTeamBuildDetail(playerId, mainServer, useEasyBG, compress,
                path === '/' ? eventId : undefined, path === '/' ? page : 1)
            res.send(listToBase64Old(result))
        } catch (error) {
            if (error instanceof TeamProfileError) {
                res.send(listToBase64Old([updated ? `配置已更新。${error.message}` : error.message]))
                return
            }
            console.error(error)
            if (updated) {
                res.send(listToBase64Old(['配置已更新，但未能生成预览。请用「组队计算」查看。']))
                return
            }
            res.status(500).send({ status: 'failed', data: '内部错误' })
        }
    })
}

profileRoute('/', [
    body('eventId').optional().isInt({ min: 1 }).toInt(),
    body('page').optional().isInt({ min: 1 }).toInt(),
])

profileRoute('/importPlayerData', [], async ({ playerId, mainServer }) => {
    const player = new Player(playerId, mainServer)
    await player.initFull(false, 3)
    if (player.initError) await player.initFull(false, 0)
    if (player.initError || !player.isExist) throw new TeamProfileError('查询玩家时发生错误')

    const profile = await importMainBand(player.profile)
    await playerDB.updateProfile(playerId, profile)
    if (!profile.areaItems) {
        throw new TeamProfileError('已导入主乐队卡牌。无法获取区域道具信息，请公开显示主乐队综合能力')
    }
})

profileRoute<{ id?: number, slot?: number, songId?: number, songName?: string, difficulty: number }>('/updateSong', [
    // The standalone plugin also used -1 to indicate all three slots.
    body('id').optional().isInt({ min: -1, max: 7 }).toInt(),
    body('slot').optional().isInt({ min: 0, max: 2 }).toInt(),
    body('songId').if(body('songName').not().exists()).isInt({ min: 1 }).toInt(),
    body('songName').optional().isString().trim().notEmpty().custom((_, { req }) => req.body.songId === undefined),
    body('difficulty').isInt({ min: 0, max: 4 }).toInt(),
], async ({ playerId, mainServer, id, slot, songId, songName, difficulty }) => {
    // An omitted position must remain distinct from an explicit legacy 0 (first slot).
    const mask = slot !== undefined ? 1 << slot : id === -1 ? 7 : id === 0 ? 1 : id
    if (songName) {
        const { resolveSongsForQuery } = await import('@/routers/searchTextInfo')
        const match = await resolveSongsForQuery([mainServer, Server.jp], songName, mainServer)
        if (match.ok === false) throw new TeamProfileError(match.error)
        if (match.songs.length !== 1) {
            const ids = match.songs.slice(0, 8).map(song => song.songId).join('、')
            throw new TeamProfileError(`匹配到 ${match.songs.length} 首歌曲（${ids}），请改用歌曲 ID。选曲未修改。`)
        }
        songId = match.songs[0].songId
    }
    await playerDB.updateSong(playerId, mask, songId, difficulty)
})

profileRoute('/resetSong', [], async ({ playerId, mainServer }) => {
    await playerDB.updCurrentEvent(playerId, mainServer, undefined, true)
})

async function setBonuses({ playerId, mainServer }: TeamRequest, max: boolean) {
    const caps = getReferenceCharacterBonusCaps(mainServer)
    const allStats = (value: number) => ({ performance: value, technique: value, visual: value })
    const potential = max ? (caps.potential || 50) / 1000 : 0
    const task = max ? (caps.mission || 60) / 1000 : 0
    await playerDB.updateProfile(playerId, {
        areaItems: Object.keys(mainAPI['areaItems']).map(Number).map(id => ({
            id,
            level: max ? new AreaItem(id).level[mainServer] ?? 0 : 0,
        })),
        bonuses: Object.keys(mainAPI['characters']).map(Number).map(characterId => ({
            characterId,
            potential: allStats(potential),
            characterTask: allStats(task),
        })),
    })
}

profileRoute('/levelUp', [], data => setBonuses(data, true))
profileRoute('/levelReset', [], data => setBonuses(data, false))

interface AddCardRequest {
    text: string
    skill_level: number
    break_rank: number
    level?: number
    training?: boolean
    illustTrainingStatus?: boolean
    episodes?: [boolean, boolean]
}

profileRoute<AddCardRequest>('/addCard', [
    body('skill_level').isInt({ min: 1, max: 5 }).toInt(),
    body('break_rank').isInt({ min: 0, max: 4 }).toInt(),
    body('text').isString().trim().notEmpty(),
    body('level').optional().isInt({ min: 0, max: 255 }).toInt(),
    body('training').optional().isBoolean().toBoolean(),
    body('illustTrainingStatus').optional().isBoolean().toBoolean(),
    body('episodes').optional().isArray({ min: 2, max: 2 }),
    body('episodes.*').isBoolean().toBoolean(),
], async ({ playerId, mainServer, skill_level, break_rank, text, level, training, illustTrainingStatus, episodes }) => {
    const cards = matchTeamCards(text, mainServer).map(card => {
        if (level && level > card.getMaxLevel()) {
            throw new TeamProfileError(`卡牌 ${card.cardId} 的最高等级为 ${card.getMaxLevel()}`)
        }
        return {
            id: card.cardId,
            illustTrainingStatus: illustTrainingStatus ?? training ?? true,
            limitBreakRank: break_rank,
            skillLevel: skill_level,
            ...(level !== undefined && { level }),
            ...(training !== undefined && { training }),
            ...(episodes && { episodes }),
        }
    })
    if (!cards.length) throw new TeamProfileError('没有搜索到符合条件的卡牌')
    await playerDB.updateProfile(playerId, { cards })
})

profileRoute<{ text: string }>('/delCard', [body('text').isString().trim().notEmpty()], async ({ playerId, mainServer, text }) => {
    if (/^(?:all|>0|&gt;0)$/i.test(text)) {
        await playerDB.clearCards(playerId)
        return
    }
    const ids = explicitCardIds(text) ?? matchTeamCards(text, mainServer).map(card => card.cardId)
    if (!ids.length) throw new TeamProfileError('没有搜索到符合条件的卡牌')
    await playerDB.delCard(playerId, ids)
})

export async function commandTeamBuildDetail(playerId: number, mainServer: Server, useEasyBG: boolean, compress: boolean, eventId?: number, page = 1) {
    const player = await playerDB.updCurrentEvent(playerId, mainServer, eventId)
    return drawTeamBuildDetail(player, mainServer, useEasyBG, compress, page)
}

export { router as teamBuildDetailRouter }
