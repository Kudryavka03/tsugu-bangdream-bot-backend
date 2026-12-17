// Both Bestdori and HHWX use zero-based lanes. Slide controls and hidden
// connections describe the ribbon only and never contribute to combo.
interface Point {
    beat: number;
    lane: number;
    direction?: 'Left' | 'Right';
    width?: number;
    hidden?: boolean;
    flick?: boolean;
    skill?: boolean;
    charge?: boolean;
}
interface Control extends Point {
    position?: 'Front' | 'Back';
}
export type PreviewEvent =
    | { type: 'BPM'; beat: number; bpm: number }
    | { type: 'System'; beat: number; data: string }
    | (Point & { type: 'Single' | 'Directional' })
    | { type: 'Slide' | 'Long'; connections: Point[]; curveControls?: Control[] };

export type FeverRange = { start: number; end: number };

export function getFeverBeats(chart: readonly { type: string; beat?: number; data?: string }[]): FeverRange | undefined {
    let start: number | undefined;
    let end: number | undefined;
    for (const event of chart) {
        if (event?.type !== 'System') continue;
        const { beat, data } = event;
        if (data !== 'cmd_fever_start.wav' && data !== 'cmd_fever_end.wav') continue;
        if (beat == null || !Number.isFinite(beat) || beat < 0) return;
        if (data === 'cmd_fever_start.wav') {
            if (start != null) return;
            start = beat;
        } else {
            if (end != null) return;
            end = beat;
        }
    }
    if (start != null && end != null && start < end) return { start, end };
}

export function feverTimes(beats: FeverRange | undefined, timeAt: (beat: number) => number): FeverRange | undefined {
    if (!beats) return;
    const start = timeAt(beats.start);
    const end = timeAt(beats.end);
    if (start >= 0 && Number.isFinite(end) && start < end) return { start, end };
}

export function isDrawableChart(chart: PreviewEvent[]): boolean {
    if (!Array.isArray(chart)) return false;
    let hasTempo = false;
    let hasNotes = false;
    function isPoint(p: Point, hiddenBend = false) {
        if (!Number.isFinite(p?.beat) || p.beat < 0 || !Number.isFinite(p.lane)) return false;
        // Hidden bends can reach the outer edges of lanes 0 and 6. They
        // shape the ribbon but are never playable notes or combo events.
        if (hiddenBend) return p.lane >= -0.5 && p.lane <= 6.5;
        if (p.lane < 0 || p.lane > 6) return false;
        if (p.direction == null) return true;
        const width = p.width ?? 1;
        if (!Number.isInteger(width) || width < 1) return false;
        return p.direction === 'Left' ? p.lane - width + 1 >= 0 : p.direction === 'Right' && p.lane + width <= 7;
    }
    for (const event of chart) {
        switch (event?.type) {
            case 'BPM':
                if (!Number.isFinite(event.beat) || !Number.isFinite(event.bpm) || event.bpm <= 0) return false;
                hasTempo = true;
                break;
            case 'Single':
            case 'Directional':
                if (!isPoint(event) || (event.type === 'Directional' && !event.direction)) return false;
                if (!event.hidden) hasNotes = true;
                break;
            case 'Long':
            case 'Slide':
                if (!Array.isArray(event.connections) || event.connections.length < (event.type === 'Long' ? 2 : 1)
                    || !event.connections.every((p, i, a) => {
                        const bend = event.type === 'Slide' && i > 0 && i < a.length - 1 && p?.hidden === true;
                        return isPoint(p, bend) && (!i || p.beat >= a[i - 1].beat);
                    })) return false;
                if (event.curveControls != null && (!Array.isArray(event.curveControls)
                    || !event.curveControls.every(p => isPoint(p)))) return false;
                if (event.connections.some(p => !p.hidden)) hasNotes = true;
                break;
            case 'System':
                break;
            default:
                return false;
        }
    }
    return hasTempo && hasNotes;
}

export function mirrorChart(chart: PreviewEvent[]): PreviewEvent[] {
    function mirrorPoint(point: Point) {
        point.lane = 6 - point.lane;
        if (point.direction === 'Left') point.direction = 'Right';
        else if (point.direction === 'Right') point.direction = 'Left';
    }
    // Normal and mirrored requests share the API cache.
    const mirrored = structuredClone(chart);
    for (const event of mirrored) {
        if ('lane' in event) mirrorPoint(event);
        if ('connections' in event) {
            event.connections.forEach(mirrorPoint);
            event.curveControls?.forEach(mirrorPoint);
        }
    }
    return mirrored;
}

type Vertex = { time: number; lane: number };
type Note = Point & { type: 'Single' | 'SingleOff' | 'Directional' | 'Skill' | 'Long' | 'Tick' | 'Flick' };
type Row = { beat: number; time: number; notes: Note[] };

// HHWX evaluates a quadratic in (beat, lane) space. Average samples that
// land on the same 1/48-beat tick, then apply the tempo map to that tick.
function appendCurve(path: Vertex[], start: Point, control: Control, end: Point, timeAt: (beat: number) => number) {
    const first = Math.round(start.beat * 48);
    const last = Math.round(end.beat * 48);
    const middle = Math.round(control.beat * 48);
    let tick = first, laneSum = 0, count = 0;
    const flush = () => {
        if (count) path.push({ time: timeAt(tick / 48), lane: laneSum / count });
        laneSum = 0;
        count = 0;
    };
    for (let i = 1; i < 200; i++) {
        const t = i / 200;
        const a = (1 - t) ** 2, b = 2 * t * (1 - t), c = t ** 2;
        const next = Math.round(a * first + b * middle + c * last);
        if (next <= first || next >= last) continue;
        if (next !== tick) flush();
        tick = next;
        laneSum += a * start.lane + b * control.lane + c * end.lane;
        count++;
    }
    flush();
}

function noteType(point: Point, hold: boolean, middle: boolean): Note['type'] {
    // A sideways tail can also have flick=true. Direction wins.
    if (point.direction) return 'Directional';
    if (point.flick) return 'Flick';
    if (point.skill) return 'Skill';
    if (middle) return 'Tick';
    if (hold) return 'Long';
    return point.beat % 0.5 === 0 ? 'Single' : 'SingleOff';
}

export function preparePreview(input: PreviewEvent[] | { data: { chart: PreviewEvent[] } }, feverBeats?: FeverRange) {
    const chart = Array.isArray(input) ? input : input?.data?.chart;
    if (!Array.isArray(chart)) throw new TypeError('Expected a chart array or HHWX data.chart');
    const tempos = chart.flatMap(event => event.type === 'BPM' ? [{ ...event, time: 0 }] : [])
        .sort((a, b) => a.beat - b.beat);
    if (!tempos.length || tempos.some(p => !Number.isFinite(p.beat) || !Number.isFinite(p.bpm) || p.bpm <= 0)) {
        throw new Error('Chart requires a positive BPM');
    }
    for (let i = 1; i < tempos.length; i++) {
        const prev = tempos[i - 1];
        tempos[i].time = prev.time + (tempos[i].beat - prev.beat) * 60 / prev.bpm;
    }
    function timeAt(beat: number) {
        let low = 0, high = tempos.length;
        while (low + 1 < high) {
            const mid = (low + high) >> 1;
            if (tempos[mid].beat <= beat) low = mid;
            else high = mid;
        }
        const tempo = tempos[low];
        return tempo.time + (beat - tempo.beat) * 60 / tempo.bpm;
    }

    const byBeat = new Map<number, Row>();
    const ribbons: Vertex[][] = [];
    for (const event of chart) {
        if (event.type !== 'Slide' && event.type !== 'Long' && event.type !== 'Single' && event.type !== 'Directional') continue;
        const points = 'connections' in event ? event.connections : [event];
        const controls = 'curveControls' in event ? event.curveControls : undefined;
        const path: Vertex[] = [];
        for (const [i, point] of points.entries()) {
            const time = timeAt(point.beat);
            if (points.length > 1) {
                if (i && controls?.length) {
                    const prev = points[i - 1];
                    // At an equal beat Front sorts before a connection, Back after it.
                    const control = controls.find(p =>
                        (p.beat > prev.beat || (p.beat === prev.beat && p.position !== 'Front')) &&
                        (p.beat < point.beat || (p.beat === point.beat && p.position === 'Front')));
                    if (control) appendCurve(path, prev, control, point, timeAt);
                }
                path.push({ time, lane: point.lane });
            }
            if (point.hidden) continue;
            const row = byBeat.get(point.beat) ?? { beat: point.beat, time, notes: [] };
            const type = noteType(point, points.length > 1, i > 0 && i < points.length - 1);
            row.notes.push({ ...point, type });
            byBeat.set(point.beat, row);
        }
        if (path.length) ribbons.push(path);
    }
    const rows = [...byBeat.values()].sort((a, b) => a.beat - b.beat);
    if (!rows.length) throw new Error('Chart contains no visible notes');
    for (const row of rows) row.notes.sort((a, b) => a.lane - b.lane);
    const fever = feverTimes(feverBeats ?? getFeverBeats(chart), timeAt);
    return { tempos, ribbons, rows, fever };
}
