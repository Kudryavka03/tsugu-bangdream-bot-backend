import { setImmediate } from 'node:timers/promises';
import pLimit from 'p-limit';

export type QueryListCheckpoint = () => Promise<void>;

const defaultLowPriorityListMinCount = 2;
const maxForegroundWaitMs = 100;
const largeLists = pLimit(1);
const foregroundWaiters = new Set<() => void>();
let activeForegroundQueries = 0;

export async function runForegroundQuery<T>(render: () => Promise<T>): Promise<T> {
    activeForegroundQueries++;
    try {
        return await render();
    } finally {
        if (--activeForegroundQueries === 0) {
            for (const resume of foregroundWaiters) resume();
        }
    }
}

async function yieldToForegroundQueries(): Promise<void> {
    await setImmediate();
    if (activeForegroundQueries === 0) return;

    await new Promise<void>(resolve => {
        const resume = () => {
            clearTimeout(timeout);
            foregroundWaiters.delete(resume);
            resolve();
        };
        // Give a large list occasional turns during sustained small-query traffic.
        const timeout = setTimeout(resume, maxForegroundWaitMs);
        foregroundWaiters.add(resume);
    });
    await setImmediate();
}

export function scheduleQueryList<T>(
    count: number,
    render: (checkpoint?: QueryListCheckpoint) => Promise<T>,
): Promise<T> {
    const configuredMinCount = Number(process.env.TSUGU_LOW_PRIORITY_LIST_MIN_COUNT);
    const minCount = Number.isSafeInteger(configuredMinCount) && configuredMinCount >= defaultLowPriorityListMinCount
        ? configuredMinCount
        : defaultLowPriorityListMinCount;
    if (count < minCount) return runForegroundQuery(() => render());

    return largeLists(async () => {
        await yieldToForegroundQueries();
        const result = await render(yieldToForegroundQueries);
        // Give small queries a turn before the route packs the large response.
        await yieldToForegroundQueries();
        return result;
    });
}
