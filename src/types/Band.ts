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
import { logger } from '@/logger';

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
    async getLogo(): Promise<Image> {
        const url = `${Bestdoriurl}/assets/jp/band/logo/${formatNumber(this.bandId, 3)}_rip/logoL.png`
        return loadImageScoped(url, () => downloadFileCache(url))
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


