import { HHWX_Url } from '@/config'
import { isDrawableChart, type PreviewEvent } from '@/components/previewChart'
import type { Song } from '@/types/Song'
import { callAPIAndCacheResponse, existLocalCache } from './getApi'

interface HhwxChartResponse {
    success: boolean
    data?: { songId: number, difficulty: string, chart: PreviewEvent[] }
}

// Chart URLs are stable. Reuse the downloader's LRU, disk cache and pending
// requests without scheduling a background refresh. Only retry a bad cache
// without its ETag, otherwise a 304 can return the same broken chart.
export async function readChart(url: string, extract: (body: object) => PreviewEvent[] | undefined,
    attempts = 1): Promise<PreviewEvent[] | undefined> {
    // The downloader writes fresh responses to disk before returning them.
    // Checking afterwards would retry the same response on a cold miss.
    // A cache probe is only needed to decide whether a repair is safe.
    const hadCache = await existLocalCache?.(url)
    try {
        const chart = extract(await callAPIAndCacheResponse(url, Infinity, attempts, true))
        if (chart) return chart
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
    }
    if (hadCache) return extract(await callAPIAndCacheResponse(url, 0, 1, false, 2))
}

// Bestdori omits SPECIAL curve controls and slide-tail directions.
export async function getSpecialChart(songId: number): Promise<PreviewEvent[] | undefined> {
    const url = `${HHWX_Url}/api/bandori/charts/${songId}/special`
    const extract = (response: HhwxChartResponse) => {
        const data = response?.data
        if (response?.success === true && data?.songId === Number(songId)
            && data.difficulty === 'special' && Array.isArray(data.chart) && data.chart.length) return data.chart
    }
    let timer: ReturnType<typeof setTimeout>
    try {
        const chart = await Promise.race([
            readChart(url, extract),
            new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 5000) }),
        ])
        // An unsupported gesture doesn't mean the file is corrupted.
        if (chart && isDrawableChart(chart)) return chart
    } catch {
        // Keep the original chart available on timeout or download failure.
    } finally {
        clearTimeout(timer)
    }
}

export async function getPreviewChart(song: Song, difficulty: number,
    accept?: (chart: PreviewEvent[]) => boolean): Promise<PreviewEvent[] | null> {
    if (difficulty === 4) {
        const chart = await getSpecialChart(song.songId)
        if (chart && (!accept || accept(chart))) return chart
    }
    return song.getSongChart(difficulty)
}
