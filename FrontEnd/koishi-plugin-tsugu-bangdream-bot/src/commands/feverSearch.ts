export interface FeverSkill {
    scoreUp: number;
    duration: number;
}

const supportedDurations = [3, 3.5, 4, 4.5, 5, 5.5, 5.6, 5.7, 6, 6.2, 6.4, 6.5, 6.8, 7, 7.2, 7.5, 8];
const feverOptionPattern = /(?:^|\s)(?:"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|(--fever|-f)(?=\s|=|$))/gi;
const skillPattern = /^\+?(\d+(?:\.\d+)?)\s*[%％]?\s+(\d+(?:\.\d+)?)(?:\s*(?:秒|s))?$/i;
const skillShorthandPattern = /(?:^|\s)(\+\d+(?:\.\d+)?[%％]\s+\d+(?:\.\d+)?\s*秒)$/;
const usage = '请同时填写 Fever 加成和秒数，例如 --fever 150 7 或 --fever +150% 7秒。';

export const feverSearchOption = '--fever <技能:text> 手动指定 Fever 分数加成和秒数，例如 150 7';

export function parseFeverSearch(text = '', option?: string, allowShortOption = false):
    { ok: true, text: string, feverSkill?: FeverSkill } | { ok: false, error: string } {
    // Koishi's greedy search argument contains any options after the query text.
    const trailingOption = [...text.matchAll(feverOptionPattern)].find(match => {
        const name = match[1]?.toLowerCase();
        // Koishi handles leading options and unwraps a quoted title starting with -f.
        return name === '--fever' || (allowShortOption && name === '-f' && /^\s/.test(match[0]));
    });
    const shorthand = skillShorthandPattern.exec(text);
    if (trailingOption) {
        option = text.slice(trailingOption.index + trailingOption[0].length).replace(/^(?:\s+|=)/, '');
        text = text.slice(0, trailingOption.index).trimEnd();
    } else if (shorthand && option === undefined) {
        option = shorthand[1];
        text = text.slice(0, shorthand.index).trimEnd();
    }
    if (option === undefined) return { ok: true, text };

    const match = skillPattern.exec(option.trim().replace(/^(['"])(.*)\1$/, '$2').trim());
    if (!match) return { ok: false, error: usage };
    const scoreUp = Number(match[1]);
    const duration = Number(match[2]);
    if (!Number.isFinite(scoreUp)) return { ok: false, error: usage };
    if (!supportedDurations.includes(duration)) {
        return { ok: false, error: `Fever 技能秒数支持 ${supportedDurations.join('、')}。` };
    }
    return { ok: true, text, feverSkill: { scoreUp, duration } };
}
