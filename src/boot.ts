import os from 'os';

const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
const defaultSkiaThreads = Math.min(8, Math.max(4, Math.floor(cpuCount / 2)));

process.env.UV_THREADPOOL_SIZE ||= '8';
process.env.SKIA_CANVAS_THREADS ||= String(defaultSkiaThreads);

import { Canvas } from "skia-canvas";

// 修复bat下设置skia渲染线程的问题，并在Worker创建前移除环境变量防止Rayon全局池重复初始化崩溃
const threads = new Canvas(1, 1).engine.threads;
console.log(`[Skia] threads=${threads}`);
delete process.env.SKIA_CANVAS_THREADS;

require('./app');