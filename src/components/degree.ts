import { globalDefaultServer } from "@/config"
import { Degree } from "@/types/Degree"
import { Server, getServerByPriority } from "@/types/Server"
import { Canvas, Image } from 'skia-canvas'
import { drawCrispImage } from '@/image/resample'

export async function drawDegree(
    degree: Degree, server: Server, displayedServerList: Server[] = globalDefaultServer, targetHeight = 50,
): Promise<Canvas> {
    // 如果服务器没有这个牌子，换一个有这个牌子的服务器
    if (degree.degreeName[server] == null) {
        server = getServerByPriority(degree.degreeName, displayedServerList)
    }
    const needExtra = degree.degreeType[server] != "normal" && degree.degreeType[server] != null && degree.degreeId > 12
    const needFrame = needExtra && Boolean(degree.rank[server] && degree.rank[server] != 'none')
    const needIcon = needExtra && degree.degreeType[server] != "try_clear"

    const targetH = Math.max(1, Math.round(targetHeight));
    const scale = targetH / 50;
    const [degreeImage, frame, icon] = await Promise.all([
        degree.getDegreeImage(server, scale),
        needFrame ? degree.getDegreeFrame(server) : Promise.resolve(null),
        needIcon ? degree.getDegreeIcon(server) : Promise.resolve(null),
    ])

    const canvas = new Canvas(Math.max(1, Math.round(230 * scale)), targetH);
    const ctx = canvas.getContext('2d');
    for (const layer of [degreeImage, frame, icon]) {
        if (layer instanceof Image) {
            drawCrispImage(ctx, layer, 0, 0,
                Math.max(1, Math.round(layer.width * scale)),
                Math.max(1, Math.round(layer.height * scale)));
        } else if (layer) {
            ctx.drawImage(layer, 0, 0);
        }
    }
    return canvas
}
