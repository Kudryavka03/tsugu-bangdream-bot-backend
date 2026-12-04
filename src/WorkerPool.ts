import Piscina from 'piscina';
import path from 'path';
import { isMainThread } from 'worker_threads';

let mainApiSyncPayload: { mainAPI: object; otherFix: object; version: number } | null = null;
let syncedWorkerVersion = -1;

export function updateWorkerSyncState(mainAPI: object, otherFix: object) {
    mainApiSyncPayload = {
        mainAPI,
        otherFix,
        version: (mainApiSyncPayload?.version ?? 0) + 1,
    };
}

function createLazyDrawListPool() {
    const rawPool = new Piscina({
        filename: path.resolve(__dirname, './worker/drawSongList.worker.js'),
        minThreads: 0,
        maxThreads: 1,
        concurrentTasksPerWorker: 4,
        idleTimeout: 60000,
        execArgv: [],
        env: { ...process.env },
    });

    rawPool.on('message', (msg) => {
        if (msg && msg.type === 'log') {
            console.log(`[drawList Worker ${msg.threadId}]`, ...msg.args);
        }
    });

    const origRun = rawPool.run.bind(rawPool);
    let syncingPromise: Promise<void> | null = null;

    rawPool.run = (async (task: any, options?: any) => {
        const taskName = options?.name;
        if (taskName === 'setMainApiToWorker' || taskName === 'setOtherFixToWorker' || taskName === 'initWorker' || taskName === 'warmup') {
            return origRun(task, options);
        }
        const hadThreads = rawPool.threads.length > 0;
        if (!hadThreads) {
            syncedWorkerVersion = -1;
        }
        if (mainApiSyncPayload && syncedWorkerVersion !== mainApiSyncPayload.version) {
            if (!syncingPromise) {
                const targetPayload = mainApiSyncPayload;
                syncingPromise = (async () => {
                    await origRun({ data: targetPayload.mainAPI }, { name: 'setMainApiToWorker' });
                    await origRun({ data: targetPayload.otherFix }, { name: 'setOtherFixToWorker' });
                    if (!hadThreads) {
                        await origRun({}, { name: 'initWorker' });
                    }
                    syncedWorkerVersion = targetPayload.version;
                })().finally(() => {
                    syncingPromise = null;
                });
            }
            await syncingPromise;
        }
        return origRun(task, options);
    }) as typeof rawPool.run;

    return rawPool;
}

export const piscina = isMainThread
    ? {
          drawList: createLazyDrawListPool(),
      }
    : null;