import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface EventSettlementPlayerSnapshot {
    name?: string;
    introduction?: string;
    rank?: number;
    sid?: number;
    strained?: 0 | 1;
    degrees: number[];
    publishUserId?: boolean;
    capturedAt: number;
}

export interface EventSettlementRecord {
    playerId: string;
    ranking: number;
    pt: number;
    signature?: string;
    profile?: EventSettlementPlayerSnapshot;
}

export class EventSettlementStore {
    private static readonly pendingWrites = new Map<string, Promise<boolean>>();
    private readonly dataDirectory: string;

    constructor(dataDirectory: string) {
        this.dataDirectory = path.resolve(dataDirectory);
    }

    async list(groupId: string, eventId: number): Promise<EventSettlementRecord[]> {
        const records = await this.read(this.filePath(groupId, eventId));
        return records.sort((a, b) => a.ranking - b.ranking || a.playerId.localeCompare(b.playerId));
    }

    async upsert(groupId: string, eventId: number, record: EventSettlementRecord, force: boolean): Promise<boolean> {
        return this.update(this.filePath(groupId, eventId), (records) => {
            const index = records.findIndex((entry) => entry.playerId === record.playerId);
            if (index === -1) {
                records.push(record);
            } else if (force) {
                records[index] = { ...record, profile: records[index].profile ?? record.profile };
            } else {
                return false;
            }
            return true;
        });
    }

    async saveProfile(
        groupId: string, eventId: number, playerId: string, profile: EventSettlementPlayerSnapshot, force: boolean,
    ): Promise<EventSettlementPlayerSnapshot | undefined> {
        let savedProfile: EventSettlementPlayerSnapshot | undefined;
        await this.update(this.filePath(groupId, eventId), (records) => {
            const record = records.find(entry => entry.playerId === playerId);
            if (!record) return false;
            if (record.profile && !force) {
                savedProfile = record.profile;
                if (typeof savedProfile.publishUserId === 'boolean' || typeof profile.publishUserId !== 'boolean') {
                    return false;
                }
                savedProfile = { ...savedProfile, publishUserId: profile.publishUserId };
            } else {
                savedProfile = profile;
            }
            record.profile = savedProfile;
            return true;
        });
        return savedProfile;
    }

    async remove(groupId: string, eventId: number, playerId: string): Promise<boolean> {
        return this.update(this.filePath(groupId, eventId), (records) => {
            const index = records.findIndex((entry) => entry.playerId === playerId);
            if (index === -1) return false;
            records.splice(index, 1);
            return true;
        });
    }

    private filePath(groupId: string, eventId: number): string {
        if (!Number.isSafeInteger(eventId) || eventId < 1) {
            throw new RangeError('无效的活动 ID');
        }
        const groupKey = createHash('sha256').update(groupId).digest('hex');
        return path.join(this.dataDirectory, groupKey, `${eventId}.json`);
    }

    private async read(file: string): Promise<EventSettlementRecord[]> {
        let content: string;
        try {
            content = await fs.readFile(file, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
        const records = JSON.parse(content);
        if (!Array.isArray(records)) throw new Error(`结榜成绩文件格式错误：${file}`);
        return records;
    }

    private async update(file: string, change: (records: EventSettlementRecord[]) => boolean): Promise<boolean> {
        const { pendingWrites } = EventSettlementStore;
        const previous = pendingWrites.get(file) ?? Promise.resolve();
        const write = previous.catch(() => undefined).then(async () => {
            const records = await this.read(file);
            if (!change(records)) return false;
            await this.write(file, records);
            return true;
        });
        pendingWrites.set(file, write);
        try {
            return await write;
        } finally {
            if (pendingWrites.get(file) === write) pendingWrites.delete(file);
        }
    }

    private async write(file: string, records: EventSettlementRecord[]): Promise<void> {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const tempFile = `${file}.${randomUUID()}.tmp`;
        try {
            await fs.writeFile(tempFile, `${JSON.stringify(records, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
            await fs.rename(tempFile, file);
        } catch (error) {
            await fs.rm(tempFile, { force: true }).catch(() => undefined);
            throw error;
        }
    }
}
