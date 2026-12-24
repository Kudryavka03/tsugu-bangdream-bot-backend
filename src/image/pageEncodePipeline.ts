import { Canvas } from 'skia-canvas';

let cachedSkiaThreads: number | undefined;

function getSkiaThreads(): number {
    if (cachedSkiaThreads !== undefined) return cachedSkiaThreads;
    try {
        const detected = new Canvas(1, 1).engine.threads;
        if (typeof detected === 'number' && Number.isFinite(detected) && detected >= 1) {
            cachedSkiaThreads = Math.floor(detected);
            return cachedSkiaThreads;
        }
    } catch {
        // Fallback below if the native engine probe fails.
    }
    cachedSkiaThreads = 4;
    return cachedSkiaThreads;
}

/**
 * Resolves bounded multi-page encode concurrency.
 * Keeps Rayon headroom for decoding/raster strips and bounds peak transient RGBA memory.
 */
export function resolvePageEncodeConcurrency(override?: number, skiaThreads?: number): number {
    if (override !== undefined && Number.isSafeInteger(override) && override >= 1) {
        return override;
    }
    const envRaw = process.env.TSUGU_MULTI_PAGE_ENCODE_CONCURRENCY?.trim();
    if (envRaw && /^\d+$/.test(envRaw)) {
        const parsed = Number(envRaw);
        if (Number.isSafeInteger(parsed) && parsed >= 1) {
            return parsed;
        }
    }
    const threads = skiaThreads ?? getSkiaThreads();
    if (!Number.isFinite(threads) || threads <= 1) return 1;
    const normalized = Math.floor(threads);
    if (normalized === 2) return 2;
    return Math.min(4, normalized - 1);
}

export interface PageEncodePipelineOptions {
    maxConcurrency?: number;
}

export interface PageEncodePipeline<T = Buffer> {
    readonly maxConcurrency: number;
    waitForSlot(): Promise<void>;
    enqueue(task: () => Promise<T>, cleanup?: () => void): Promise<T>;
    drain(): Promise<void>;
    finish(): Promise<T[]>;
}

/**
 * Bounded-concurrency pipeline that overlaps JS page drawing with Rayon-backed `toBuffer` encoding,
 * preserves exact submission order, and runs per-page cleanup strictly after each encode settles.
 */
export function createPageEncodePipeline<T = Buffer>(
    options: PageEncodePipelineOptions = {},
): PageEncodePipeline<T> {
    const maxConcurrency = resolvePageEncodeConcurrency(options.maxConcurrency);
    const promises: Array<Promise<T>> = [];
    const queue: Array<() => void> = [];
    const slotWaiters: Array<() => void> = [];
    const firstError: { hasError: boolean; error: unknown } = {
        hasError: false,
        error: undefined,
    };
    let activeCount = 0;

    const notifyWaiters = () => {
        if (firstError.hasError || activeCount + queue.length < maxConcurrency) {
            const waiters = slotWaiters.splice(0, slotWaiters.length);
            for (const wake of waiters) wake();
        }
    };

    const pump = () => {
        while (queue.length > 0 && (firstError.hasError || activeCount < maxConcurrency)) {
            const next = queue.shift()!;
            next();
        }
        notifyWaiters();
    };

    const waitForSlot = async (): Promise<void> => {
        if (firstError.hasError) {
            throw firstError.error;
        }
        while (activeCount + queue.length >= maxConcurrency && !firstError.hasError) {
            await new Promise<void>(resolve => {
                slotWaiters.push(resolve);
            });
        }
        if (firstError.hasError) {
            throw firstError.error;
        }
    };

    const enqueue = (task: () => Promise<T>, cleanup?: () => void): Promise<T> => {
        let resolveEntry!: (value: T) => void;
        let rejectEntry!: (reason: unknown) => void;
        const entry = new Promise<T>((resolve, reject) => {
            resolveEntry = resolve;
            rejectEntry = reject;
        });
        // Prevent UnhandledPromiseRejection when an earlier task fails before finish()/drain().
        // Promise.allSettled(promises) still inspects the original rejected entry.
        entry.catch(() => {});
        promises.push(entry);

        const startTask = () => {
            activeCount++;
            let taskPromise: Promise<T>;
            try {
                taskPromise = Promise.resolve(task());
            } catch (err) {
                taskPromise = Promise.reject(err);
            }
            taskPromise.then(
                value => {
                    try {
                        cleanup?.();
                    } finally {
                        activeCount--;
                        pump();
                    }
                    resolveEntry(value);
                },
                err => {
                    if (!firstError.hasError) {
                        firstError.hasError = true;
                        firstError.error = err;
                    }
                    try {
                        cleanup?.();
                    } finally {
                        activeCount--;
                        pump();
                    }
                    rejectEntry(err);
                },
            );
        };

        if (firstError.hasError) {
            try {
                cleanup?.();
            } finally {
                rejectEntry(firstError.error);
            }
            return entry;
        }

        if (activeCount < maxConcurrency) {
            startTask();
        } else {
            queue.push(() => {
                if (firstError.hasError) {
                    try {
                        cleanup?.();
                    } finally {
                        rejectEntry(firstError.error);
                    }
                    return;
                }
                startTask();
            });
        }
        return entry;
    };

    const drain = async (): Promise<void> => {
        await Promise.allSettled(promises);
    };

    const finish = async (): Promise<T[]> => {
        const settled = await Promise.allSettled(promises);
        const results: T[] = [];
        for (const result of settled) {
            if (result.status === 'rejected') {
                throw result.reason;
            }
            results.push(result.value);
        }
        return results;
    };

    return {
        get maxConcurrency() {
            return maxConcurrency;
        },
        waitForSlot,
        enqueue,
        drain,
        finish,
    };
}
