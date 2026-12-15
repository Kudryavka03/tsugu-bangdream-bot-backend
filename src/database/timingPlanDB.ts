import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import { Binary, type Collection, type Db } from 'mongodb'
import { createTimingPlan, type TimingPlan } from '@/teamBuilder/timingPlan'
import { CalculationError, hasStandardBaseline } from '@/teamBuilder/client'

const compress = promisify(gzip)
const decompress = promisify(gunzip)
const lifetime = 24 * 60 * 60 * 1000

interface SavedPlan {
    _id: string
    inputHash: string
    expiresAt: Date
    replay: Binary
}

function inputHash(payload: TimingPlan['payload']) {
    // Old ties depended on which order the five cards arrived in.
    return createHash('sha256').update('canonical-placements-v1\0').update(JSON.stringify(payload)).digest('hex')
}

// Viewing another song in a medley should not require solving the three
// teams again. Only the displayed slot and presentation options can change.
export class TimingPlanDB {
    private collection: Collection<SavedPlan>
    private ready?: Promise<string>

    constructor(db: Db) {
        this.collection = db.collection<SavedPlan>('teamTimingPlans')
    }

    async match(server: number, playerId: number, payload: TimingPlan['payload']) {
        const row = await this.collection.findOne({
            _id: `${server}:${playerId}`, inputHash: inputHash(payload), expiresAt: { $gt: new Date() },
        })
        if (!row) return
        const result = JSON.parse((await decompress(row.replay.value())).toString('utf8'))
        if (!hasStandardBaseline(result)) return
        try {
            return await createTimingPlan(payload, result)
        } catch (error) {
            if (!(error instanceof CalculationError) || error.status !== 502) throw error
            // An old model revision is a miss, not a usable replay.
        }
    }

    async save(server: number, playerId: number, plan: TimingPlan) {
        if (plan.result.hitTiming.rangeRestrictions || !hasStandardBaseline(plan.result)) return
        this.ready ??= this.collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
            .catch(error => { this.ready = undefined; throw error })
        await this.ready
        const replay = new Binary(await compress(JSON.stringify(plan.result), { level: 3 }))
        if (replay.length() > 15 * 1024 * 1024) return
        await this.collection.replaceOne({ _id: `${server}:${playerId}` }, {
            replay, inputHash: inputHash(plan.payload), expiresAt: new Date(Date.now() + lifetime),
        }, { upsert: true })
    }
}
