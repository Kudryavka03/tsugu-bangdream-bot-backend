import express from 'express'
import { body, param } from 'express-validator'
import { isServer, Server } from '@/types/Server'
import { listToBase64Old } from '@/routers/utils'
import { middleware } from '@/routers/middleware'
import { PlayerDB } from '@/database/playerDB'
import { compositionResultDB } from '@/database/compositionResultDB'
import { CalculationError, CalculationOptions, CalculationMode, calculationModes, requestCalculation } from '@/teamBuilder/client'
import { getPresentEvent } from '@/types/Event'
import { TeamProfileError } from '@/teamBuilder/profile'
import { dataPrepare, preparePayload } from '@/teamBuilder/dataPrepare'
import { drawResult } from '@/view/calcResult'
import { authorizeTeamClient } from '@/teamBuilder/authorization'

const router = express.Router()
router.use(authorizeTeamClient)
const uri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/'
const db = process.env.MONGODB_DATABASE_NAME || 'tsugu-bangdream-bot'
const playerDB = new PlayerDB(uri, db)
const resultDB = new compositionResultDB(uri, db)

const commonChecks = [
    body('playerId').isInt().toInt(),
    body('mainServer').custom(isServer),
    body('eventId').optional().isInt({ min: 1 }).toInt(),
    body('hitTiming').optional().isBoolean().toBoolean(),
    body('solverPreference').optional().isIn(['auto', 'strictExact', 'fastApproximate']),
]

router.post('/', [
    ...commonChecks,
    body('useEasyBG').isBoolean().toBoolean(),
    body('compress').optional().isBoolean().toBoolean(),
    body('save').optional().isBoolean().toBoolean(),
    body('description').optional().isString(),
], middleware, async (req, res) => {
    const { playerId, mainServer, eventId, useEasyBG, compress, save, description, hitTiming, solverPreference } = req.body
    try {
        const reply = await commandCalcResult(playerId, mainServer, useEasyBG, compress, eventId, save,
            description, { hitTiming, solverPreference })
        res.send(listToBase64Old(reply))
    } catch (error) {
        console.error(error)
        res.status(500).send({ status: 'failed', data: '内部错误' })
    }
})

// Structured results include timing witnesses and PT distributions that don't fit a bot image.
router.post('/:mode', [
    ...commonChecks,
    param('mode').isIn([...calculationModes]),
    body('request').optional().isObject(),
    body('songs').optional().isArray({ min: 1, max: 16 }),
    body('songs.*.songId').isInt({ min: 1 }).toInt(),
    body('songs.*.difficulty').isInt({ min: 0, max: 4 }).toInt(),
], middleware, async (req, res) => {
    const mode = req.params.mode as CalculationMode
    const { playerId, mainServer, eventId, songs, hitTiming, solverPreference, request = {} } = req.body
    try {
        const player = songs
            ? await playerDB.getPlayer(playerId)
            : await playerDB.updCurrentEvent(playerId, mainServer, eventId)
        if (songs) {
            // An explicit song list is a one-off calculation, never overwrite the saved selection.
            player.currentEvent = eventId || player.currentEvent || getPresentEvent(mainServer)?.eventId
            if (!player.currentEvent) throw new TeamProfileError('请指定活动序号')
        }
        const payload = await preparePayload(player, mainServer, { hitTiming, solverPreference }, mode, songs)
        const eventType = payload.event.eventType
        const params = {
            liveVariant: eventType === 'medley' ? 'medley' : 'solo',
            ...request,
            eventType,
            songs: payload.player.eventSongs[player.currentEvent],
        }
        const data = await requestCalculation({ ...payload, request: params }, mode)
        res.json({ status: 'ok', data })
    } catch (error) {
        if (error instanceof TeamProfileError || error instanceof CalculationError) {
            res.status(error instanceof CalculationError ? error.status : 400).json({ status: 'error', message: error.message })
            return
        }
        console.error(error)
        res.status(500).json({ status: 'error', message: '内部错误' })
    }
})

export async function commandCalcResult(
    playerId: number, mainServer: Server, useEasyBG: boolean, compress = true,
    eventId?: number, save = false, description?: string, options?: CalculationOptions,
): Promise<Array<Buffer | string>> {
    try {
        const player = await playerDB.updCurrentEvent(playerId, mainServer, eventId)
        const result = await dataPrepare(player, mainServer, options)
        if (save) result.description = description
        const output: Array<Buffer | string> = await drawResult(result, player.currentEvent, useEasyBG, compress)
        if (save) {
            const saved = await resultDB.addResult(player.currentEvent, result)
            output.unshift(`上传成功，当前活动共有${saved.compositionList.length}个方案`)
        }
        return output
    } catch (error) {
        if (error instanceof CalculationError || error instanceof TeamProfileError) return [error.message]
        throw error
    }
}

export { router as calcResultRouter }
