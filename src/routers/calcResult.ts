import express from 'express'
import { body, param } from 'express-validator'
import { isServer, Server } from '@/types/Server'
import { listToBase64Old } from '@/routers/utils'
import { middleware } from '@/routers/middleware'
import { newCalculationId, type TeamRunDB } from '@/database/teamRunDB'
import { calculateTeamRun, matchesSelection, selectedPayload, teamTextResult, timeSelectedTeams, type TeamRun } from '@/teamBuilder/teamRun'
import { adaptPtResult, calculatePtTeam, missionSupport, ptMaximizeRequest, requireTeammates, type PtDisplay } from '@/teamBuilder/ptMaximize'
import { adaptScoreRange, scoreRangeRequest } from '@/teamBuilder/scoreRange'
import { PlayerDB } from '@/database/playerDB'
import { compositionResultDB } from '@/database/compositionResultDB'
import { CalculationError, CalculationOptions, CalculationMode, calculationModes, requestCalculation, teamDeadline, validTeamBudget } from '@/teamBuilder/client'
import { Event, getPresentEvent } from '@/types/Event'
import { TeamProfileError } from '@/teamBuilder/profile'
import { adaptResult, checkCard, preparePayload } from '@/teamBuilder/dataPrepare'
import { drawPtResult, drawResult, drawScoreRange } from '@/view/calcResult'
import { drawHitTiming, microOutputWidth } from '@/view/hitTiming'
import { createTimingPlan, timingPage, type TimingPlan } from '@/teamBuilder/timingPlan'
import { regularPage } from '@/teamBuilder/regularChart'
import { selectMicroSongs, microSongName, type MicroRequest } from '@/teamBuilder/microSongs'
import type { buildResult, playerDetail } from '@/teamBuilder/types'
import { ptLiveVariants } from '@/teamBuilder/types'
import { placementAdvice, timingText } from '@/teamBuilder/timingText'
import { Song } from '@/types/Song'
import { authorizeTeamClient } from '@/teamBuilder/authorization'
import { loadMainDeck } from '@/teamBuilder/mainDeck'

const router = express.Router()
router.use(authorizeTeamClient)
const uri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/'
const db = process.env.MONGODB_DATABASE_NAME || 'tsugu-bangdream-bot'
const playerDB = new PlayerDB(uri, db)
const resultDB = new compositionResultDB(uri, db)

type Binding = { platform: string, userId: string }

// Koishi validates its own binding database. When the same backend also
// hosts the remote binding store, independently check that exact pair.
async function checkBinding(playerId: number, server: Server, binding?: Binding) {
    if (binding !== undefined) {
        if (typeof binding?.platform !== 'string' || !binding.platform ||
            typeof binding.userId !== 'string' || !binding.userId) throw new TeamProfileError('玩家绑定信息不完整。')
        if (process.env.LOCAL_DB === 'true') {
            await playerDB.verifyBinding(binding.platform, binding.userId, server, playerId)
        }
    }
}

async function useMainDeck(selection: playerDetail, server: Server) {
    const main = await loadMainDeck(server, selection.playerId)
    main.currentEvent = selection.currentEvent
    main.eventSongs = selection.eventSongs
    return main
}

async function maximize(payload: Awaited<ReturnType<typeof preparePayload>>) {
    const result = await requestCalculation(payload)
    const composition = adaptResult(payload, result)
    const plan = payload.options.hitTiming ? await createTimingPlan(payload, result) : undefined
    return { composition, plan }
}

async function microReply(plan: TimingPlan, team: buildResult, player: Pick<playerDetail, 'characterBouns'>, mainServer: Server,
    position: number, options: MicroRequest, calculationId?: string) {
    const { songId, baselineScore } = plan.result.songs[position - 1]
    if (!team.orders[position - 1] || plan.result.hitTiming.songs[position - 1].input.skills.length !== 6) {
        throw new CalculationError('缺少技能触发顺序，请检查计算服务版本。', 502)
    }
    const page = await timingPage(plan, { action: 'view', song: position, fps: options.fps ?? 120 },
        microSongName(new Song(songId), mainServer))
    if (calculationId) page.calculationId = calculationId
    if (options.text) return timingText(page, plan.result, options.mirror)
    return drawHitTiming({
        page, team, baseline: Number.isSafeInteger(baselineScore) ? baselineScore : null,
        placementAdvice: placementAdvice(plan.result, position - 1),
        player: { characterBouns: player.characterBouns }, mainServer, width: microOutputWidth,
        useEasyBG: options.useEasyBG ?? true, mirror: options.mirror,
    }, plan.payload.charts[position - 1].data, options.compress ?? true,
    plan.result.hitTiming.songs[position - 1].input.skills)
}

async function normalReply(run: Pick<TeamRun, 'payload' | 'result'>, mainServer: Server,
    position: number, options: MicroRequest, calculationId?: string) {
    const { payload, result } = run
    const team = adaptResult(payload, result)
    const song = new Song(result.songs[position - 1].songId)
    const page = regularPage(run, position, microSongName(song, mainServer), calculationId)
    if (options.text) return timingText(page, result, options.mirror)
    return drawHitTiming({
        page, team, baseline: null, player: { characterBouns: payload.player.characterBouns },
        placementAdvice: placementAdvice(result, position - 1),
        mainServer, width: microOutputWidth, useEasyBG: options.useEasyBG ?? true, mirror: options.mirror,
    }, payload.charts[position - 1].data, options.compress ?? true)
}

const commonChecks = [
    body('playerId').isInt().toInt(),
    body('mainServer').custom(isServer),
    body('eventId').optional().isInt({ min: 1 }).toInt(),
    body('hitTiming').optional().isBoolean().toBoolean(),
    body('solverPreference').optional().isIn(['auto', 'strictExact', 'fastApproximate']),
]

router.post('/', [
    ...commonChecks,
    body('mirror').optional().isBoolean().toBoolean(),
    body('useEasyBG').isBoolean().toBoolean(),
    body('compress').optional().isBoolean().toBoolean(),
    body('save').optional().isBoolean().toBoolean(),
    body('description').optional().isString(),
], middleware, async (req, res) => {
    const { playerId, mainServer, eventId, useEasyBG, compress, save, description, hitTiming, solverPreference } = req.body
    try {
        const reply = await commandCalcResult(playerId, mainServer, useEasyBG, compress, eventId, save,
            description, { hitTiming, solverPreference }, req.body.binding, req.body.mirror)
        res.send(listToBase64Old(reply))
    } catch (error) {
        console.error(error)
        res.status(500).send({ status: 'failed', data: '内部错误' })
    }
})

// Retire the edit endpoint even for clients which still have old buttons.
router.post('/timing', (_req, res) => {
    res.status(410).json({ status: 'error', message: '偏移编辑暂时关闭，请使用「击打计算」查看完整谱面。' })
})

router.post('/micro', [
    body('playerId').isInt({ min: 1, max: Number.MAX_SAFE_INTEGER }).toInt(),
    body('mainServer').custom(isServer),
    body('eventId').optional().isInt({ min: 1 }).toInt(),
    body('songId').optional().isInt({ min: 1 }).toInt(),
    body('songName').optional().isString().trim().notEmpty().custom((_, { req }) => req.body.songId === undefined),
    body('difficulty').optional().isInt({ min: 0, max: 4 }).toInt(),
    body('slot').optional().isInt({ min: 1, max: 3 }).toInt(),
    body('normal').optional().isBoolean().toBoolean(),
    body('mirror').optional().isBoolean().toBoolean(),
    body('fps').optional().isInt().toInt().isIn([60, 120]),
    body('text').optional().isBoolean().toBoolean(),
    body('useEasyBG').optional().isBoolean().toBoolean(),
    body('compress').optional().isBoolean().toBoolean(),
], middleware, async (req, res) => {
    const { playerId, mainServer } = req.body
    try {
        await checkBinding(playerId, mainServer, req.body.binding)
        const selection = await selectMicroSongs(mainServer, req.body)
        if ('choices' in selection) {
            res.json({ status: 'ok', data: selection })
            return
        }
        // Never change the account's active event, songs or difficulty. A
        // selection card is resolved before database access or a solver job.
        const player = await loadMainDeck(mainServer, playerId)
        player.currentEvent = selection.event.eventId
        const normal = req.body.normal === true
        const payload = await preparePayload(player, mainServer, normal ? { normalMainDeck: true } : { hitTiming: true }, 'maximize',
            selection.songs, selection.event)
        if (normal) {
            // A live score uses the actual equipped items and profile stats.
            // Never read or replace a cached timing-optimized medley here.
            const result = await requestCalculation(payload)
            const output = await normalReply({ payload, result }, mainServer, selection.slot, req.body)
            res.json({ status: 'ok', data: { items: listToBase64Old([output]) } })
            return
        }
        const medley = selection.songs.length === 3
        const cached = medley && await playerDB.timingPlans.match(mainServer, playerId, payload)
        const { composition, plan } = cached
            ? { composition: adaptResult(payload, cached.result), plan: cached }
            : await maximize(payload)
        const output = await microReply(plan, composition, player, mainServer, selection.slot, req.body)
        if (medley && !cached) await playerDB.timingPlans.save(mainServer, playerId, plan)
        res.json({ status: 'ok', data: { items: listToBase64Old([output]) } })
    } catch (error) {
        if (error instanceof CalculationError || error instanceof TeamProfileError) {
            res.status(error instanceof CalculationError ? error.status : 400).json({ status: 'error', message: error.message })
            return
        }
        console.error(error)
        res.status(500).json({ status: 'error', message: '击打计算失败，请稍后重试。' })
    }
})

const runChecks = [
    body('playerId').isInt({ min: 1, max: Number.MAX_SAFE_INTEGER }).toInt(),
    body('mainServer').custom(isServer),
    body('eventId').optional().isInt({ min: 1 }).toInt(),
]
const displayChecks = [
    body('text').optional().isBoolean().toBoolean(),
    body('useEasyBG').optional().isBoolean().toBoolean(),
    body('compress').optional().isBoolean().toBoolean(),
]

async function ptImage(display: PtDisplay, input: { useEasyBG?: boolean, compress?: boolean }) {
    return listToBase64Old(await drawPtResult(display, input.useEasyBG ?? true, input.compress ?? true))
}

function runEndpoint(handler: (body: express.Request['body']) => Promise<unknown>,
    { publicById = false } = {}): express.RequestHandler {
    return async (req, res) => {
        try {
            const { playerId, mainServer, binding } = req.body
            if (!publicById || !req.body.calculationId) await checkBinding(playerId, mainServer, binding)
            res.json({ status: 'ok', data: await handler(req.body) })
        } catch (error) {
            if (error instanceof TeamProfileError || error instanceof CalculationError) {
                res.status(error instanceof CalculationError ? error.status : 400).json({ status: 'error', message: error.message })
                return
            }
            console.error(error)
            res.status(500).json({ status: 'error', message: '读取或计算组队方案失败，请稍后重试。' })
        }
    }
}

// A menu lookup must not create a profile, modify the saved event or select songs.
router.post('/context', runChecks, middleware, runEndpoint(({ playerId, mainServer, eventId }) =>
    playerDB.calculationContext(playerId, mainServer, eventId)))

router.post('/team', [
    ...runChecks, ...displayChecks,
    body('mode').optional().isIn(['maximize', 'pt-maximize']),
    body('request').optional().isObject(),
    body('budgetSeconds').optional().custom(validTeamBudget).withMessage('计算时限应为 20 至 300 之间的整数秒。'),
    body('hitTiming').optional().isBoolean().toBoolean(),
    body('solverPreference').optional().isIn(['auto', 'strictExact', 'fastApproximate']),
    body('fps').optional().isInt().toInt().isIn([60, 120]),
    body('save').optional().isBoolean().toBoolean(),
    body('description').optional().isString(),
    body('songs').optional().isArray({ min: 1, max: 3 }),
    body('songs.*.songId').isInt({ min: 1 }).toInt(),
    body('songs.*.difficulty').isInt({ min: 0, max: 4 }).toInt(),
], middleware, runEndpoint(async input => {
    const { playerId, mainServer, eventId, songs, hitTiming, solverPreference, fps = 120, mode = 'maximize' } = input
    if (mode === 'pt-maximize' && (hitTiming || input.save || solverPreference)) {
        throw new CalculationError('PT 最大化不支持最高分求解方式、击打优化或上传方案。')
    }
    if (mode !== 'pt-maximize' && input.request !== undefined) throw new CalculationError('演出参数仅适用于 PT 最大化。')
    const player = songs ? await playerDB.getPlayer(playerId) : await playerDB.updCurrentEvent(playerId, mainServer, eventId)
    if (songs) {
        player.currentEvent = eventId || player.currentEvent || getPresentEvent(mainServer)?.eventId
        if (!player.currentEvent) throw new TeamProfileError('请指定活动序号')
    }
    const payload = await preparePayload(player, mainServer, { hitTiming, solverPreference }, mode, songs)
    if (mode === 'pt-maximize') {
        // A distribution has no unique skill path. Do not overwrite the latest
        // score run or advertise a replay ID for a PT recommendation.
        const { supportBand } = input
        const request = ptMaximizeRequest(payload.event.eventType, payload.player.eventSongs[payload.eventId], input.request, supportBand)
        const { result, display } = await calculatePtTeam(payload, request, { deadline: teamDeadline(input.budgetSeconds), supportBand })
        const meta = { mode, eventId: result.eventId, songCount: result.songs.length }
        if (input.text) return { ...meta, result: { ...result, rewards: display.rewards } }
        return { ...meta, items: await ptImage(display, input) }
    }
    const { result, composition, plan } = await calculateTeamRun(payload, input.budgetSeconds)
    const calculationId = newCalculationId()
    const meta = { calculationId, eventId: payload.eventId, songCount: result.songs.length, fps, hitTiming: !!result.hitTiming,
        ...(result.timedOut && { timedOut: true, timeoutStage: result.timeoutStage }) }
    if (input.save) composition.description = input.description
    const output: Array<Buffer | string> = input.text ? [] : await drawResult(composition, payload.eventId,
        input.useEasyBG ?? true, input.compress ?? true, calculationId)
    await playerDB.teamRuns.save(mainServer, playerId, calculationId, {
        payload: selectedPayload(payload, result), result, fps,
    })
    if (input.save) {
        // Published compositions contain no account key, share code or chart replay.
        const saved = await resultDB.addResult(payload.eventId, composition)
        output.unshift(`上传成功，当前活动共有${saved.compositionList.length}个方案`)
    }
    return {
        ...meta,
        ...(input.text && { result: teamTextResult(result, plan) }),
        ...(output.length && { items: listToBase64Old(output) }),
    }
}))

// Older optimized runs may require a replay migration. Ordinary results
// never enter the timing solver, even if an old detail cached a replay.
const pendingReplays = new Map<string, Promise<TimingPlan>>()
async function teamReplay(saved: Awaited<ReturnType<TeamRunDB['findById']>>) {
    const { id, run: { payload, result }, replay, size } = saved
    if (!result.hitTiming) throw new CalculationError('正常击打方案不使用优化回放。', 500)
    // Older runs could embed a fixed-layout result in the snapshot itself.
    // Prefer the corrected replay without replacing the original selection.
    if (replay && matchesSelection(result, replay)) {
        return createTimingPlan({ ...payload, options: { ...payload.options, hitTiming: true } }, replay)
    }
    if (matchesSelection(result, result)) return createTimingPlan(payload, result)
    if (!pendingReplays.has(id)) {
        const task = timeSelectedTeams(payload, result).then(async ({ plan }) => {
            await playerDB.teamRuns.cacheReplay(id, size, plan.result)
            return plan
        }).finally(() => pendingReplays.delete(id))
        pendingReplays.set(id, task)
    }
    return pendingReplays.get(id)
}

router.post('/detail', [
    ...displayChecks,
    body('mirror').optional().isBoolean().toBoolean(),
    body('calculationId').optional().isString().matches(/^T[0-9a-f]{12}$/i),
    body('playerId').if(body('calculationId').not().exists()).isInt({ min: 1, max: Number.MAX_SAFE_INTEGER }).toInt(),
    body('mainServer').if(body('calculationId').not().exists()).custom(isServer),
    body('eventId').optional().isInt({ min: 1 }).toInt(),
    body('slot').optional().isInt({ min: 1, max: 3 }).toInt(),
], middleware, runEndpoint(async input => {
    const { eventId, slot } = input
    const id = input.calculationId && 'T' + input.calculationId.slice(1).toLowerCase()
    const saved = id ? await playerDB.teamRuns.findById(id, eventId)
        : await playerDB.teamRuns.findLatest(input.mainServer, input.playerId, eventId)
    const mainServer = saved.server
    const { result, fps } = saved.run
    const meta = { calculationId: saved.id, eventId: result.eventId, songCount: result.songs.length, fps, hitTiming: !!result.hitTiming,
        ...(result.timedOut && { timedOut: true, timeoutStage: result.timeoutStage }) }
    if (!slot && meta.songCount === 3) {
        const choices = result.songs.map(({ songId, difficulty }, i) =>
            ({ songId, difficulty, slot: i + 1, name: microSongName(new Song(songId), mainServer) }))
        return { ...meta, choices }
    }
    if (slot > meta.songCount) throw new CalculationError('该方案只有一首歌曲，请选择第 1 首。')
    const position = slot ?? 1
    if (!result.hitTiming) {
        const output = await normalReply(saved.run, mainServer, position, input, saved.id)
        return { ...meta, slot: position, items: listToBase64Old([output]) }
    }
    const plan = await teamReplay(saved)
    const composition = adaptResult(plan.payload, plan.result)
    const output = await microReply(plan, composition, plan.payload.player, mainServer,
        position, { ...input, fps }, saved.id)
    return { ...meta, slot: position, items: listToBase64Old([output]) }
}, { publicById: true }))

// Structured callers keep the original kernel response unless they opt into a PT image.
router.post('/:mode', [
    ...commonChecks, ...displayChecks,
    param('mode').isIn([...calculationModes]),
    body('image').optional().isBoolean().toBoolean(),
    body('budgetSeconds').optional().custom(validTeamBudget).withMessage('计算时限应为 20 至 300 之间的整数秒。'),
    body('request').optional().isObject(),
    body('songs').optional().isArray({ min: 1, max: 16 }),
    body('songs.*.songId').isInt({ min: 1 }).toInt(),
    body('songs.*.difficulty').isInt({ min: 0, max: 4 }).toInt(),
], middleware, async (req, res) => {
    const mode = req.params.mode as CalculationMode
    const { playerId, mainServer, eventId, songs, hitTiming, solverPreference, request = {} } = req.body
    try {
        const timed = mode === 'maximize' && hitTiming
        const ptImageRequested = mode !== 'maximize' && req.body.image
        if (timed || ptImageRequested) await checkBinding(playerId, mainServer, req.body.binding)
        if (mode === 'score-range') {
            const player = await playerDB.getPlayer(playerId)
            player.currentEvent = eventId || player.currentEvent || getPresentEvent(mainServer)?.eventId
            if (!player.currentEvent) throw new TeamProfileError('请指定活动序号')
            const event = new Event(player.currentEvent)
            if (!event.isExist) throw new CalculationError('活动不存在')
            if (!ptLiveVariants.has(event.eventType)) throw new CalculationError(`活动 ${player.currentEvent} 不支持该计算模式`)
            const cardError = checkCard(player, event.eventType, true)
            if (cardError) throw new CalculationError(cardError)
            const rangeReq = scoreRangeRequest(event.eventType, mainServer, request, req.body.supportBand)
            const payload = await preparePayload(player, mainServer, {}, mode, songs, event)
            const result = await requestCalculation(
                { ...payload, request: rangeReq.kernel },
                mode,
                teamDeadline(req.body.budgetSeconds ?? 180),
            )
            if (ptImageRequested) {
                const display = adaptScoreRange(payload, rangeReq.display, result, req.body.supportBand)
                const items = listToBase64Old(await drawScoreRange(display, req.body.useEasyBG ?? true, req.body.compress ?? true))
                res.json({ status: 'ok', data: { items } })
                return
            }
            res.json({ status: 'ok', data: result })
            return
        }
        const selection = songs
            ? await playerDB.getPlayer(playerId)
            : await playerDB.updCurrentEvent(playerId, mainServer, eventId)
        const player = timed ? await useMainDeck(selection, mainServer) : selection
        if (songs) {
            // An explicit song list is a one-off calculation, never overwrite the saved selection.
            player.currentEvent = eventId || player.currentEvent || getPresentEvent(mainServer)?.eventId
            if (!player.currentEvent) throw new TeamProfileError('请指定活动序号')
        }
        const payload = await preparePayload(player, mainServer, { hitTiming, solverPreference }, mode, songs)
        if (timed) {
            const { plan } = await maximize(payload)
            res.json({ status: 'ok', data: plan.result })
            return
        }

        const eventType = payload.event.eventType
        const { supportBand } = req.body
        const deadline = req.body.budgetSeconds !== undefined
            ? teamDeadline(req.body.budgetSeconds)
            : (mode === 'pt-maximize' ? teamDeadline(180) : undefined)
        const params = mode === 'pt-maximize'
            ? ptMaximizeRequest(
                eventType,
                payload.player.eventSongs[player.currentEvent],
                request,
                supportBand,
                {
                    liveVariant: eventType === 'medley'
                        ? 'medley'
                        : request.cooperative !== undefined
                            ? 'cooperative'
                            : request.versus !== undefined
                                ? 'versus'
                                : request.festival !== undefined
                                    ? 'festival'
                                    : 'solo',
                    minimumPersonalStat: undefined,
                },
            )
            : {
                liveVariant: eventType === 'medley' ? 'medley' : 'solo',
                ...request,
                ...(mode !== 'maximize' && { missionSupportPtBonus: missionSupport(eventType, supportBand, request.missionSupportPtBonus) }),
                eventType,
                songs: payload.player.eventSongs[player.currentEvent],
            }
        if (ptImageRequested) {
            const display = mode === 'pt-evaluate'
                ? adaptPtResult(payload, params.liveVariant, await requestCalculation({ ...payload, request: params }, mode), supportBand, params)
                : (await calculatePtTeam(payload, params, { deadline, supportBand })).display
            res.json({ status: 'ok', data: { items: await ptImage(display, req.body) } })
            return
        }
        const data = await requestCalculation({ ...payload, request: params }, mode, deadline)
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
    eventId?: number, save = false, description?: string, options?: CalculationOptions, binding?: Binding, mirror = false,
): Promise<Array<Buffer | string>> {
    try {
        if (options?.hitTiming) await checkBinding(playerId, mainServer, binding)
        const selection = await playerDB.updCurrentEvent(playerId, mainServer, eventId)
        const player = options?.hitTiming ? await useMainDeck(selection, mainServer) : selection
        const payload = await preparePayload(player, mainServer, options)
        const { composition: result, plan } = await maximize(payload)
        if (save && !plan) result.description = description
        const output: Array<Buffer | string> = []
        if (plan) {
            // Keep --timing compatible with the existing saved team selection.
            for (let i = 0; i < result.songList.length; i++) {
                output.push(await microReply(plan, result, player, mainServer, i + 1, { useEasyBG, compress, mirror }))
            }
        } else {
            output.push(...await drawResult(result, player.currentEvent, useEasyBG, compress))
        }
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
