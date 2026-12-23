import * as path from 'path';
import mainAPI from '@/types/_Main';
import { parentPort, threadId, isMainThread } from 'worker_threads';
import { Character } from '@/types/Character';
import { Image } from 'skia-canvas'
import { downloadFileCache } from '@/api/downloadFileCache';
import { formatNumber } from '@/types/utils';
import { assetsRootPath, Bestdoriurl } from "@/config"
import { assetErrorImage, loadImageFromPath, loadSizedSvgImage } from '@/image/utils'
import { loadImageScoped } from '@/image/renderScope'
import { resampleLanczosToImage } from '@/image/resample'
import { LRUCacheAny } from '@/LRUCache'
import { logger } from '@/logger';

const bandLogoSizedCache = new LRUCacheAny(64);
const bandLogoSizedPending = new Map<string, Promise<Image>>();

export const AVE_MUJICA_BAND_ID = 46;
export const AVE_MUJICA_ICON_PATH = path.join(assetsRootPath, 'res', 'icon', 'band_46.png');

export class Band {
    bandId: number;
    isExist: boolean = false;
    data: object;
    bandName: Array<string | null>;
    members: Array<Character | null>;
    private _membersLoaded: boolean = false;
    hasIcon: boolean = false;
    constructor(bandId: number) {
        this.bandId = bandId
        const bandData = mainAPI['singer'][bandId.toString()]
        if (mainAPI['bands'][bandId.toString()] != undefined || bandId === AVE_MUJICA_BAND_ID) {
            this.hasIcon = true;
        }
        if (bandData == undefined) {
            this.isExist = false;
            return
        }
        this.isExist = true;
        this.data = bandData
        this.bandName = this.data['bandName']
        Object.defineProperty(this, 'members', {
            configurable: true,
            enumerable: true,
            get: () => {
                if (!this._membersLoaded) {
                    this.getMembers();
                }
                return this._membersCache;
            },
            set: (val: Array<Character | null>) => {
                this._membersCache = val;
                this._membersLoaded = true;
            },
        });
    }
    private _membersCache: Array<Character | null> = [];
    getMembers() {
        var members = []
        var characterList = mainAPI['characters']
        for (var characterID in characterList) {
            var character = new Character(parseInt(characterID))
            if (character.bandId == this.bandId) {
                members.push(character)
            }
        }
        this._membersCache = members
        this._membersLoaded = true
        return members
    }
    async getIcon(targetWidth = 100): Promise<Image> {
        return getBandIcon(this.bandId, targetWidth)
    }
    async getLogo(targetWidth?: number, targetHeight?: number): Promise<Image> {
        const url = `${Bestdoriurl}/assets/jp/band/logo/${formatNumber(this.bandId, 3)}_rip/logoL.png`
        if (targetWidth == null && targetHeight == null) {
            return loadImageScoped(url, () => downloadFileCache(url))
        }
        const reqKey = targetWidth != null && targetHeight != null
            ? `${this.bandId}:${Math.max(1, Math.round(targetWidth))}x${Math.max(1, Math.round(targetHeight))}`
            : targetWidth != null
                ? `${this.bandId}:w${Math.max(1, Math.round(targetWidth))}`
                : `${this.bandId}:h${Math.max(1, Math.round(targetHeight!))}`
        const cachedDirect = bandLogoSizedCache.get(reqKey) as Image | null
        if (cachedDirect) return cachedDirect
        const inflightDirect = bandLogoSizedPending.get(reqKey)
        if (inflightDirect) return inflightDirect

        const task = (async () => {
            const rawLogo = await loadImageScoped(url, () => downloadFileCache(url))
            if (rawLogo === (await assetErrorImage) || rawLogo.width <= 1 || rawLogo.height <= 1) {
                return rawLogo
            }
            let outW: number
            let outH: number
            if (targetWidth != null && targetHeight != null) {
                outW = Math.max(1, Math.round(targetWidth))
                outH = Math.max(1, Math.round(targetHeight))
            } else if (targetWidth != null) {
                outW = Math.max(1, Math.round(targetWidth))
                outH = Math.max(1, Math.round(rawLogo.height * outW / rawLogo.width))
            } else {
                outH = Math.max(1, Math.round(targetHeight!))
                outW = Math.max(1, Math.round(rawLogo.width * outH / rawLogo.height))
            }
            const dimKey = `${this.bandId}:${outW}x${outH}`
            const cachedByDim = bandLogoSizedCache.get(dimKey) as Image | null
            if (cachedByDim) {
                bandLogoSizedCache.set(reqKey, cachedByDim)
                return cachedByDim
            }
            const resized = resampleLanczosToImage(rawLogo, outW, outH)
            bandLogoSizedCache.set(dimKey, resized)
            if (reqKey !== dimKey) {
                bandLogoSizedCache.set(reqKey, resized)
            }
            return resized
        })().finally(() => {
            bandLogoSizedPending.delete(reqKey)
        })
        bandLogoSizedPending.set(reqKey, task)
        return task
    }
}


let aveMujicaIcon: Image | undefined

export async function getBandIcon(bandId: number, targetWidth = 100): Promise<Image> {
    if (bandId === AVE_MUJICA_BAND_ID) {
        if (aveMujicaIcon) return aveMujicaIcon
        const image = await loadImageFromPath(AVE_MUJICA_ICON_PATH)
        if (image !== (await assetErrorImage)) {
            aveMujicaIcon = image
            logger('getBandIcon', 'Load Built-in Ave Mujica Icon Successful.')
        }
        return image
    }
    const svgUrl = `${Bestdoriurl}/res/icon/band_${bandId}.svg`
    return loadSizedSvgImage(svgUrl, targetWidth, () => downloadFileCache(svgUrl))
}


