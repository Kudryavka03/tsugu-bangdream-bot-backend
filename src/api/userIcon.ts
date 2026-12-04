import * as path from 'path';
import { assetsRootPath } from "@/config";
import { Image, loadImage } from 'skia-canvas';
import { downloadFile } from '@/api/downloadFile'
import { loadImageFromPath } from '@/image/utils';

let userIconCache = {};
const ENABLE_CACHE = false
const iconUndefinedPath = path.join(assetsRootPath, 'iconUndefined.png');
let iconUndefined: Image | undefined;
const iconUndefinedPromise: Promise<Image> = loadImageFromPath(iconUndefinedPath).then((image) => {
    iconUndefined = image;
    return image;
});

export async function getUserIcon(avatarUrl?:string): Promise<Image> {
    if (!avatarUrl) {
        return iconUndefined ?? await iconUndefinedPromise;
    }
    if (userIconCache[avatarUrl]) {
        return userIconCache[avatarUrl];
    }

    try {
        const iconBuffer = await downloadFile(avatarUrl,false,true);
        const icon = new Image(iconBuffer);
        if(ENABLE_CACHE) userIconCache[avatarUrl] = icon;
        return icon;
    } catch (e) {
        console.log(e)
        return iconUndefined ?? await iconUndefinedPromise;
    }
}

