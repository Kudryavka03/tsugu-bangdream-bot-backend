type ServerValues = (string | number | null)[];

export interface EventCatalogEntry {
    eventType?: string;
    assetBundleName?: string;
    eventName?: string[];
    startAt?: ServerValues;
    endAt?: ServerValues;
    [key: string]: unknown;
}

export type EventCatalog = Record<string, EventCatalogEntry>;

function isTimestamp(value: unknown): boolean {
    return (typeof value === 'number' || typeof value === 'string') &&
        Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

function mergeTimes(primary: EventCatalogEntry, supplement: EventCatalogEntry) {
    const count = Math.max(primary.startAt?.length ?? 0, primary.endAt?.length ?? 0,
        supplement.startAt.length, supplement.endAt.length);
    const startAt = Array.from({ length: count }, (_, server) => primary.startAt?.[server] ?? null);
    const endAt = Array.from({ length: count }, (_, server) => primary.endAt?.[server] ?? null);
    for (let server = 0; server < count; server++) {
        const start = startAt[server] ?? supplement.startAt?.[server];
        const end = endAt[server] ?? supplement.endAt?.[server];
        if (isTimestamp(start) && isTimestamp(end) && Number(start) > Number(end)) continue;
        if (startAt[server] == null && isTimestamp(start)) startAt[server] = start;
        if (endAt[server] == null && isTimestamp(end)) endAt[server] = end;
    }
    return { startAt, endAt };
}

export function mergeEventCatalog(primary: EventCatalog, supplement: EventCatalog): EventCatalog {
    const merged = { ...primary };
    for (const [id, entry] of Object.entries(supplement)) {
        if (!/^[1-9]\d*$/.test(id) || !entry || typeof entry !== 'object') continue;
        if (!Array.isArray(entry.startAt) || !Array.isArray(entry.endAt)) continue;

        const original = primary[id];
        const times = mergeTimes(original ?? {}, entry);
        if (!original && (!entry.eventType || !times.startAt.some((start, server) =>
            start != null && times.endAt[server] != null))) continue;

        merged[id] = {
            ...original,
            ...times,
            eventType: original?.eventType ?? entry.eventType,
            assetBundleName: original?.assetBundleName ?? entry.assetBundleName,
            eventName: times.startAt.map((_, server) => original?.eventName?.[server] ?? entry.eventName?.[server] ?? null),
        };
    }
    return merged;
}
