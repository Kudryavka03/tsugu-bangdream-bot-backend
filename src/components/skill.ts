import { Skill } from '@/types/Skill'
import { Image, Canvas } from 'skia-canvas'
import { assetsRootPath } from '@/config'
import { drawTextWithImages } from '@/image/text'
import * as path from 'path'
import { loadImageFromPath } from '@/image/utils';
import { drawCrispImage, getResampleOutputScale, isCrispListScopeActive, runWithResampleScope } from '@/image/resample';
import { LRUCacheAny } from '@/LRUCache';


const skillIconCanvasCache = new LRUCacheAny(256);
const skillIconImageCache = new LRUCacheAny(256);
let skillAssets: Promise<{ life: Image; judge: Image; damage: Image; base: Image }> | undefined;
function getSkillAssets() {
    if (!skillAssets) {
        skillAssets = (async () => {
            const [life, judge, damage, base] = await Promise.all([
                loadImageFromPath(path.join(assetsRootPath, 'Skill/life.png')),
                loadImageFromPath(path.join(assetsRootPath, 'Skill/judge.png')),
                loadImageFromPath(path.join(assetsRootPath, 'Skill/damage.png')),
                loadImageFromPath(path.join(assetsRootPath, 'Card/text.png')),
            ]);
            return { life, judge, damage, base };
        })().catch(error => {
            skillAssets = undefined;
            throw error;
        });
    }
    return skillAssets;
}
// Use the same shorthand for the badge and for its timed skill band.
export function skillScoreLabel(skill: Skill, score = skill.getScoreUpMaxValue()): string {
    const types = skill.getEffectTypes()
    if (types.includes('score_continued_note_judge')) return score + 'G'
    if (types.includes('score_over_life')) return score + (types.includes('score_under_life') ? 'L' : '/')
    if (types.includes('score_under_great_half') || types.includes('score_perfect')) return score + 'P'
    if (types.includes('score_rate_up_with_perfect')) return score + '+0.5*P'
    return String(score)
}

//卡牌Icon右下角的技能描述图标
export async function drawCardIconSkill(skill: Skill, scale = 1): Promise<Canvas> {
    const EffectTypes = skill.getEffectTypes();
    const ScoreUpMaxValue = skill.getScoreUpMaxValue();
    const qualityTag = isCrispListScopeActive() ? ':C' : `:L${getResampleOutputScale()}`;
    const cacheKey = `${scale}:${ScoreUpMaxValue}:${EffectTypes.join(',')}${qualityTag}`;
    const cachedCanvas = skillIconCanvasCache.get(cacheKey) as Canvas | null;
    if (cachedCanvas) return cachedCanvas;
    const content: Array<Image | string> = [];
    //画数字部分
    if (ScoreUpMaxValue != 0) {
        content.push(skillScoreLabel(skill, ScoreUpMaxValue))
    }
    //图标部分
    const assets = await getSkillAssets();
    for (const effectType of EffectTypes) {
        if (effectType === 'judge' || effectType === 'life' || effectType === 'damage') {
            content.push(assets[effectType]);
        }
    }
    const stringWithImage = drawTextWithImages({
        content: content,
        maxWidth: 250 * scale,
        textSize: 27 * scale,
        lineHeight: 30 * scale,
        spacing: 3 * scale,
        color: '#ffffff',
        font: 'old',
    })
    const canvas = new Canvas(stringWithImage.width + Math.round(15 * scale), Math.max(1, Math.round(45 * scale)));
    canvas.gpu = false;
    const ctx = canvas.getContext('2d');
    const baseWidth = Math.max(1, Math.round(assets.base.width * scale));
    const baseHeight = Math.max(1, Math.round(assets.base.height * scale));
    drawCrispImage(ctx, assets.base, canvas.width - baseWidth, 0, baseWidth, baseHeight);
    ctx.drawCanvas(stringWithImage, Math.round(5 * scale), 0);
    skillIconCanvasCache.set(cacheKey, canvas);
    return canvas;
}

/** Pre-rasterized cached skill badge Image for fast direct-to-ctx compositing. */
export async function drawCardIconSkillImage(skill: Skill, scale = 1): Promise<Image> {
    const EffectTypes = skill.getEffectTypes();
    const ScoreUpMaxValue = skill.getScoreUpMaxValue();
    const isCrisp = isCrispListScopeActive();
    const cacheKey = `${scale}:${ScoreUpMaxValue}:${EffectTypes.join(',')}${isCrisp ? ':C' : ':L1'}`;
    const cachedImage = skillIconImageCache.get(cacheKey) as Image | null;
    if (cachedImage) return cachedImage;
    const canvas = !isCrisp && Math.abs(getResampleOutputScale() - 1) > 1e-3
        ? await runWithResampleScope(() => drawCardIconSkill(skill, scale), { crisp: false, outputScale: 1 })
        : await drawCardIconSkill(skill, scale);
    const image = new Image(canvas.toBufferSync('png'));
    skillIconImageCache.set(cacheKey, image);
    return image;
}
