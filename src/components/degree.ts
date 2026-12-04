import { globalDefaultServer } from "@/config"
import { Degree } from "@/types/Degree"
import { Server, getServerByPriority } from "@/types/Server"
import { Canvas } from 'skia-canvas'

export async function drawDegree(degree: Degree, server: Server, displayedServerList: Server[] = globalDefaultServer): Promise<Canvas> {
    // 如果服务器没有这个牌子，换一个有这个牌子的服务器
    if (degree.degreeName[server] == null) {
        server = getServerByPriority(degree.degreeName, displayedServerList)
    }
    const needExtra = degree.degreeType[server] != "normal" && degree.degreeType[server] != null && degree.degreeId > 12
    const needFrame = needExtra && Boolean(degree.rank[server] && degree.rank[server] != 'none')
    const needIcon = needExtra && degree.degreeType[server] != "try_clear"

    const [degreeImage, frame, icon] = await Promise.all([
        degree.getDegreeImage(server),
        needFrame ? degree.getDegreeFrame(server) : Promise.resolve(null),
        needIcon ? degree.getDegreeIcon(server) : Promise.resolve(null),
    ])

    var canvas = new Canvas(230, 50)
    var ctx = canvas.getContext("2d")
    ctx.drawImage(degreeImage, 0, 0)
    if (frame) ctx.drawImage(frame, 0, 0)
    if (icon) ctx.drawImage(icon, 0, 0)
    return canvas
}
