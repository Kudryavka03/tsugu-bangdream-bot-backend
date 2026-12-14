import { parentPort, threadId,isMainThread  } from'worker_threads';
if (!isMainThread && parentPort) {
    console.log = (...args) => {
      parentPort!.postMessage({
        type: 'log',
        threadId,
        args
      });
    };
  }

export function formatLogTime(timestamp: number = Date.now()): string {
    const d = new Date(timestamp);
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const seconds = String(d.getSeconds()).padStart(2, '0');
    const millis = String(d.getMilliseconds()).padStart(3, '0');
    return `${hours}:${minutes}:${seconds}.${millis}`;
}

export function logger(type: string, message: any) {
    const timeString = formatLogTime();
    console.log(`[${timeString}] [${type}] ${message}`);
}