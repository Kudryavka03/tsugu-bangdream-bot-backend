import { AsyncLocalStorage } from 'async_hooks';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Image, loadImage } from 'skia-canvas';
import { cacheRootPath } from '@/config';
import { ResampleScopeOptions, runWithResampleScope } from './resample';

interface RenderScopeStore {
    images: Map<string, Promise<Image>>;
}

const renderScopeStorage = new AsyncLocalStorage<RenderScopeStore>();
const inFlightGlobalImages = new Map<string, Promise<Image>>();
/**
 * Runs an async image-generation pipeline inside a request-scoped decoded Image & resample pool.
 * Defaults to WebAssembly-SIMD128 Lanczos-2; pass `{ crisp: true }` for multi-item List views.
 */
export function runWithRenderScope<T>(fn: () => Promise<T>, options?: ResampleScopeOptions): Promise<T> {
    const wrapped = () => runWithResampleScope(fn, options);
    if (renderScopeStorage.getStore()) {
        return wrapped();
    }
    return renderScopeStorage.run({ images: new Map() }, wrapped);
}

export function getScopedImage(key: string): Promise<Image> | undefined {
    return renderScopeStorage.getStore()?.images.get(key);
}

export function loadImageScoped(key: string, loadBuffer: () => Promise<Buffer>): Promise<Image> {
    const store = renderScopeStorage.getStore();
    const scopedHit = store?.images.get(key);
    if (scopedHit) return scopedHit;

    let pending = inFlightGlobalImages.get(key);
    if (!pending) {
        pending = (async () => {
            const buffer = await loadBuffer();
            return loadImage(buffer);
        })().finally(() => {
            inFlightGlobalImages.delete(key);
        });
        inFlightGlobalImages.set(key, pending);
    }

    if (store) {
        store.images.set(key, pending);
        pending.catch(() => {
            if (store.images.get(key) === pending) {
                store.images.delete(key);
            }
        });
    }

    return pending;
}

function getThumbPath(category: string, rawKey: string): { dir: string; filePath: string } {
    // Short SHA-1 filename avoids Windows Server 2012 R2 260-char MAX_PATH limits
    const hash = crypto.createHash('sha1').update(rawKey).digest('hex').slice(0, 24);
    const dir = path.join(cacheRootPath, '_thumbs', category);
    return { dir, filePath: path.join(dir, `${hash}.png`) };
}

export async function loadOrCreateDiskImage(
    category: string,
    rawKey: string,
    buildPng: () => Promise<Buffer>,
): Promise<Image> {
    const { dir, filePath } = getThumbPath(category, rawKey);
    try {
        return await loadImage(await fs.promises.readFile(filePath));
    } catch {
        const buffer = await buildPng();
        const image = await loadImage(buffer);
        // Workers share the disk cache. Only publish a complete PNG.
        const tempFile = path.join(dir, `.${crypto.randomBytes(8).toString('hex')}.tmp`);
        void fs.promises.mkdir(dir, { recursive: true })
            .then(() => fs.promises.writeFile(tempFile, buffer))
            .then(() => fs.promises.rename(tempFile, filePath))
            .catch(() => fs.promises.unlink(tempFile).catch(() => {}));
        return image;
    }
}
