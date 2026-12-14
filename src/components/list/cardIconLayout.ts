/** A portrait with its ID has a 6:7 aspect ratio. Keep both dimensions integral. */
export function getCardIconMetrics(lineHeight: number, cardIdVisible: boolean) {
    const rawHeight = lineHeight / 200 * 180;
    const textSize = cardIdVisible
        ? Math.max(1, Math.round(rawHeight / 7)) * 7
        : Math.max(1, Math.round(rawHeight));
    const cardWidth = cardIdVisible ? textSize * 6 / 7 : textSize;
    const spacing = Math.max(1, Math.round(lineHeight / 200 * 13));
    return { textSize, cardWidth, spacing };
}
