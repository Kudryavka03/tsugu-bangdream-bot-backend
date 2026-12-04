import { Canvas, CanvasRenderingContext2D, Image } from 'skia-canvas';
import { drawTextMeasureText, drawTextToCtx } from "@/image/text";
import { drawList } from "@/components/list";
import { stackImage } from '@/components/utils'
import { drawRoundedRectWithText } from "@/image/drawRect";
import { drawCrispImage } from "@/image/resample";
import { Card, Stat, limitBreakRankStat } from "@/types/Card";
import { eachCardStat } from '@/types/Player';
import { Character } from '@/types/Character';
import { GUIDE_THEME } from '@/image/theme';

export const statConfig = {
    performance: { color: '#f76da1', name: '演出' },
    technique: { color: '#4fb9eb', name: '技巧' },
    visual: { color: '#fbc74f', name: '形象' },
}

function fillLegacyRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
    color: string,
    opacity = 0.9,
) {
    if (width <= 0 || height <= 0) return;
    const r = Math.min(radius, width / 2, height / 2);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    if (opacity !== 1) ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
}

export async function drawCardStatInList(card: Card) {
    const stat = await card.calcStat()
    const limitBreakstat = limitBreakRankStat(card.rarity)
    const limitBreakstatTotal = limitBreakstat.performance + limitBreakstat.technique + limitBreakstat.visual
    const statTotal = stat.performance + stat.technique + stat.visual
    const statImage = await drawCardStatDivided(stat, statTotal, limitBreakstat)
    const list = []
    list.push(await drawList({
        key: '综合力', content: [`综合力: ${statTotal} + (${limitBreakstatTotal * 4})`]
    }))
    list.push(new Canvas(1, 5))
    list.push(statImage)
    return stackImage(list)
}

export async function drawStatInList(stat: Stat) {
    const statTotal = Math.floor(stat.performance + stat.technique + stat.visual);
    const statImage = await drawCardStatDivided(stat, statTotal);
    const list = [];
    list.push(await drawList({
        key: '综合力', content: [`综合力: ${statTotal}`]
    }))
    list.push(new Canvas(1, 5));
    list.push(statImage);
    return stackImage(list);
}

async function drawCardStatDivided(stat: Stat, statTotal: number, limitBreakstat?: Stat): Promise<Canvas> {
    const widthMax = 800
    const keys = Object.keys(stat).filter((k) => Object.prototype.hasOwnProperty.call(stat, k))
    const canvas = new Canvas(widthMax, Math.max(1, keys.length * 70))
    const ctx = canvas.getContext('2d')

    for (let idx = 0; idx < keys.length; idx++) {
        const key = keys[idx]
        const value = stat[key]
        const rowY = idx * 70
        let text = `${statConfig[key].name}: ${Math.floor(value)}`
        if (limitBreakstat) {
            text += ` + (${limitBreakstat[key] * 4})`
        }
        drawTextToCtx(ctx, 20, rowY, {
            text,
            maxWidth: widthMax,
            textSize: 30,
            lineHeight: 30,
        })
        const barWidth = statTotal > 0 ? widthMax * value / statTotal * 2 : 0
        if (barWidth > 0) {
            fillLegacyRoundedRect(ctx, 20, rowY + 35, barWidth, 30, 15, statConfig[key].color, 0.9)
        }
    }
    return canvas
}

function formatStatPercent(value: number): string {
    return `${(value * 100).toFixed(1)}%`
}

const STAT_KEYS = Object.keys(statConfig) as Array<keyof typeof statConfig>

function renderEachCardStatRow(
    ctx: CanvasRenderingContext2D,
    ecs: eachCardStat,
    icon: Image | null,
    rowY: number,
) {
    const widthMax = 760
    const leftWidth = 60
    const iconPadding = 4
    const panelWidth = widthMax - leftWidth - 10
    const height = 110

    if (icon) {
        const iconHeight = 56
        const iconWidth = icon.width * iconHeight / icon.height
        drawCrispImage(
            ctx,
            icon,
            iconPadding + (leftWidth - iconWidth) / 2,
            rowY + (height - iconHeight) / 2,
            iconWidth,
            iconHeight,
        )
    }

    const drawSection = (title: string, stat: Stat, secY: number) => {
        const secX = leftWidth + 6
        const { width: titleWidth } = drawTextToCtx(ctx, secX + 8, rowY + secY + 12, {
            text: title,
            textSize: 18,
            maxWidth: 120,
            lineHeight: 18,
            color: GUIDE_THEME.muted,
            forceSingleLine: true,
        })

        const statGap = 8
        const chipWidth = (panelWidth - 8 - titleWidth - 12 - statGap * 2) / 3
        const actualChipWidth = Math.max(90, chipWidth)
        const chipHeight = 24
        let chipX = secX + titleWidth + 20
        const chipY = rowY + secY + 9

        for (const key of STAT_KEYS) {
            fillLegacyRoundedRect(ctx, chipX, chipY, actualChipWidth, chipHeight, chipHeight / 2, statConfig[key].color, 0.96)
            const chipText = `${statConfig[key].name}: ${formatStatPercent(stat[key])}`
            const textW = drawTextMeasureText(chipText, 16, 'old')
            drawTextToCtx(ctx, chipX + (actualChipWidth - textW) / 2, chipY + (chipHeight - 16) / 2 + 1, {
                text: chipText,
                textSize: 16,
                maxWidth: actualChipWidth - 12,
                lineHeight: 16,
                color: '#ffffff',
                forceSingleLine: true,
            })
            chipX += chipWidth + statGap
        }
    }

    drawSection('潜能解放加成', ecs.potential, 8)
    drawSection('角色任务加成', ecs.characterTask, 58)
}

export async function drawEachCardStatFrames(ecs: eachCardStat[]): Promise<Canvas> {
    if (ecs.length === 0) {
        return new Canvas(760, 1)
    }
    const icons = await Promise.all(
        ecs.map((item) => {
            const tempCharacter = new Character(item.characterId)
            return tempCharacter.isExist ? tempCharacter.getIcon() : Promise.resolve(null)
        })
    )
    const canvas = new Canvas(760, ecs.length * 110)
    const ctx = canvas.getContext('2d')
    for (let i = 0; i < ecs.length; i++) {
        renderEachCardStatRow(ctx, ecs[i], icons[i], i * 110)
    }
    return canvas
}

export async function drawCharacterBonusList(ecs: eachCardStat[], key: string = '角色加成'): Promise<Canvas> {
    const data = await drawEachCardStatFrames(ecs)
    const keyImage = drawRoundedRectWithText({
        text: key,
        textSize: 30,
    })
    const canvas = new Canvas(800, keyImage.height + 10 + data.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(keyImage, 0, 0)
    ctx.drawImage(data, 20, keyImage.height + 10)
    return canvas
}

export async function drawEachCardStatDetail(ecs: eachCardStat): Promise<Canvas> {
    const tempCharacter = new Character(ecs.characterId)
    const icon = tempCharacter.isExist ? await tempCharacter.getIcon() : null
    const canvas = new Canvas(760, 110)
    const ctx = canvas.getContext('2d')
    renderEachCardStatRow(ctx, ecs, icon, 0)
    return canvas
}
