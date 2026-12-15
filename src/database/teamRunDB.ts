import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import { Binary, type Collection, type Db } from 'mongodb'
import { CalculationError, type OptimizerResult } from '@/teamBuilder/client'
import type { TeamRun } from '@/teamBuilder/teamRun'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const lifetime = 24 * 60 * 60 * 1000

interface StoredRun {
    _id: string
    server: number
    playerId: number
    eventId: number
    createdAt: Date
    expiresAt: Date
    snapshot: Binary
    replay?: Binary
}

async function pack(value: unknown) {
    return new Binary(await compress(JSON.stringify(value), { level: 3 }))
}

async function unpack(value: Binary) {
    return JSON.parse((await decompress(value.value())).toString('utf8'))
}

export function newCalculationId() {
    return 'T' + randomBytes(6).toString('hex')
}

// Unlike the live-deck cache, these IDs address immutable team selections.
// Checking expiry in the read itself avoids relying on Mongo's TTL sweep.
export class TeamRunDB {
    private collection: Collection<StoredRun>
    private ready?: Promise<string[]>

    constructor(db: Db) {
        this.collection = db.collection<StoredRun>('teamCalculationRuns')
    }

    async save(server: number, playerId: number, id: string, run: TeamRun) {
        this.ready ??= this.collection.createIndexes([
            { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
            { key: { server: 1, playerId: 1, eventId: 1, createdAt: -1 } },
            { key: { server: 1, playerId: 1, createdAt: -1 } },
        ]).catch(error => { this.ready = undefined; throw error })
        await this.ready
        const snapshot = await pack(run)
        if (snapshot.length() > 15 * 1024 * 1024) throw new CalculationError('方案过大，无法保存击打详情。', 413)
        const createdAt = new Date()
        await this.collection.insertOne({
            _id: id, server, playerId, eventId: run.payload.eventId, snapshot,
            createdAt, expiresAt: new Date(createdAt.getTime() + lifetime),
        })
    }

    findLatest(server: number, playerId: number, eventId?: number) {
        return this.read({ server, playerId }, eventId)
    }

    // A shared code identifies one snapshot. Never search by event alone
    // or substitute the most recent calculation when a code has expired.
    findById(id: string, eventId?: number) {
        if (!/^T[0-9a-f]{12}$/.test(id)) throw new CalculationError('计算 ID 格式无效。')
        return this.read({ _id: id }, eventId)
    }

    private async read(key: { _id: string } | { server: number, playerId: number }, eventId?: number) {
        const row = await this.collection.findOne({
            ...key, expiresAt: { $gt: new Date() }, ...(eventId && { eventId }),
        }, { sort: { createdAt: -1 }, projection: { playerId: 0 } })
        if (!row) throw new CalculationError('_id' in key
            ? '计算 ID 不存在或已过期，请确认 ID 或重新「开始计算」。'
            : '近 24 小时没有对应的组队方案，请先「开始计算」。查询当前主队可用「击打计算」。', 404)
        const run: TeamRun = await unpack(row.snapshot)
        // An older client could request optimized timings for an ordinary
        // selection. Its cached replay does not change the original mode.
        const replay: OptimizerResult | undefined = run.result.hitTiming && row.replay ? await unpack(row.replay) : undefined
        return { id: row._id, server: row.server, run, replay, size: row.snapshot.length() }
    }

    // Fill a missing replay or replace an obsolete placement calculation.
    // The original score, lineup and expiry remain immutable.
    async cacheReplay(id: string, size: number, result: OptimizerResult) {
        const replay = await pack(result)
        if (size + replay.length() > 15 * 1024 * 1024) return
        await this.collection.updateOne({
            _id: id, expiresAt: { $gt: new Date() },
        }, { $set: { replay } })
    }
}
