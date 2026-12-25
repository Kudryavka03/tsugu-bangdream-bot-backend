import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import pLimit from 'p-limit';

export type QueryListCheckpoint = () => Promise<void> | void;

export const DEFAULT_QUERY_LIST_TIME_SLICE_MS = 8;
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
        timeout.unref?.();
        foregroundWaiters.add(resume);
    });
    await setImmediate();
}

export function createTimeSlicedCheckpoint(
    timeSliceMs: number = DEFAULT_QUERY_LIST_TIME_SLICE_MS,
): QueryListCheckpoint {
    let lastYieldMs = performance.now();
    const waitQueue: Array<() => void> = [];
    let pumpScheduled = false;

    const schedulePump = (): void => {
        pumpScheduled = true;
        void (async () => {
            await yieldToForegroundQueries();
            lastYieldMs = performance.now();
            while (waitQueue.length > 0) {
                const wakeNext = waitQueue.shift()!;
                wakeNext();
                // Yield one microtask turn so the woken caller executes its synchronous drawing
                // before we measure elapsed slice time for the next queued waiter.
                await Promise.resolve();
                if (activeForegroundQueries > 0 || performance.now() - lastYieldMs >= timeSliceMs) {
                    if (waitQueue.length > 0) {
                        schedulePump();
                        return;
                    }
                    break;
                }
            }
            pumpScheduled = false;
        })();
    };

    return (): Promise<void> | void => {
        if (!pumpScheduled && activeForegroundQueries === 0 && performance.now() - lastYieldMs < timeSliceMs) {
            return;
        }
        return new Promise<void>(resolve => {
            waitQueue.push(resolve);
            if (!pumpScheduled) {
                schedulePump();
            }
        });
    };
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
        const checkpoint = createTimeSlicedCheckpoint();
        const result = await render(checkpoint);
        // Give small queries a turn before the route packs the large response.
        await yieldToForegroundQueries();
        return result;
    });
}
