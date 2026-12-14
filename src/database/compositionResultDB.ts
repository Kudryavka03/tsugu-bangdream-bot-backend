import { MongoClient } from 'mongodb'
import type { buildResult, cardInfo } from '@/teamBuilder/types'

export class compositionResultDB {
    private collection

    constructor(uri: string, dbName: string) {
        this.collection = new MongoClient(uri).db(dbName).collection('compositionResults')
    }

    private find(eventId: number, projection?: Record<string, number>) {
        return this.collection.findOne(
            { _id: { $in: [eventId, String(eventId)] } }, { sort: { _id: 1 }, projection },
        )
    }

    async addResult(eventId: number, result: buildResult): Promise<{ compositionList: buildResult[] }> {
        // A Card contains master data. /searchComposition only needs its ID to restore it.
        const compact = ({ card, ...growth }: cardInfo) => ({ ...growth, card: { cardId: card.cardId } })
        const saved = {
            ...result,
            team: result.team.map(team => team.map(compact)),
            capital: result.capital.map(compact),
        }
        // Separate Tsugu instances can finish jobs for the same event concurrently.
        const previous = await this.find(eventId, { _id: 1 })
        return this.collection.findOneAndUpdate(
            { _id: previous?._id ?? eventId },
            { $push: { compositionList: saved } },
            { upsert: true, returnDocument: 'after' },
        )
    }

    async getEvent(eventId: number): Promise<{ compositionList: buildResult[] }> {
        return await this.find(eventId) ?? { compositionList: [] }
    }
}
