import { drawRoomListTitle, drawRoonInList } from "@/components/list/room";
import { outputFinalBuffer } from "@/image/output";
import { runWithRenderScope } from "@/image/renderScope";
import { Room } from "@/types/Room";

export async function drawRoomList(roomList: Room[], compress: boolean): Promise<Array<Buffer | string>> {
    if (roomList.length === 0) {
        return ['myc'];
    }
    return runWithRenderScope(async () => {
        const [titleBuffer, roomBuffers] = await Promise.all([
            drawRoomListTitle(),
            Promise.all(roomList.map(room => drawRoonInList(room))),
        ]);
        const all = [titleBuffer, ...roomBuffers];
        const buffer = await outputFinalBuffer({
            imageList: all,
            useEasyBG: true,
            startWithSpace: false,
            compress: compress ?? true,
            highClarity: true,
        });
        return [buffer];
    });
}







