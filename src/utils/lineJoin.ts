import type { Point } from '../types/drawing';

export interface StyledSegment {
    p1: Point;
    p2: Point;
    width: number;
    color: string;
    dashed?: boolean;
}

export interface JoinedPolyline {
    points: Point[];
    closed: boolean;
    width: number;
    color: string;
    dashed: boolean;
}

export interface CornerFillPolygon {
    points: Point[];
    color: string;
}

export interface JunctionFillDot {
    center: Point;
    radius: number;
    color: string;
}

export interface JoinedLineGeometry {
    polylines: JoinedPolyline[];
    cornerFills: CornerFillPolygon[];
    junctionDots: JunctionFillDot[];
}

export const LINE_JOIN_MITER_LIMIT = 6;
const ENDPOINT_SNAP_EPS_MM = 1.0;
const COLLINEAR_TOLERANCE_RAD = 0.02; // ~1.1 deg

interface ClusteredSegment {
    v1: number;
    v2: number;
    width: number;
    color: string;
    dashed: boolean;
}

interface IncidentEdge {
    segIdx: number;
    endIdx: 0 | 1; // 0 = p1/v1, 1 = p2/v2
    otherVertex: number;
    angle: number; // [0, 2*PI)
    width: number;
}

function normalizeAngle(rad: number): number {
    let a = rad % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    return a;
}

function clusterVertices(
    segments: StyledSegment[],
    eps: number
): { vertices: Point[]; clustered: ClusteredSegment[] } {
    const vertices: Point[] = [];
    const findOrAddVertex = (pt: Point): number => {
        let bestIdx = -1;
        let bestDist = eps;
        for (let i = 0; i < vertices.length; i++) {
            const d = Math.hypot(pt.x - vertices[i].x, pt.y - vertices[i].y);
            if (d <= bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        if (bestIdx !== -1) return bestIdx;
        vertices.push({ x: pt.x, y: pt.y });
        return vertices.length - 1;
    };

    const clustered: ClusteredSegment[] = [];
    const seen = new Set<string>();

    for (const seg of segments) {
        if (Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y) < 1e-6) {
            continue;
        }
        const v1 = findOrAddVertex(seg.p1);
        const v2 = findOrAddVertex(seg.p2);
        if (v1 === v2) continue;

        const lo = Math.min(v1, v2);
        const hi = Math.max(v1, v2);
        const dedupKey = `${lo}|${hi}|${seg.color}|${seg.width}|${seg.dashed ? 1 : 0}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        clustered.push({
            v1,
            v2,
            width: seg.width,
            color: seg.color,
            dashed: Boolean(seg.dashed),
        });
    }

    return { vertices, clustered };
}

function endKey(segIdx: number, endIdx: 0 | 1): string {
    return `${segIdx}:${endIdx}`;
}

/**
 * Chains segments of identical visual style into continuous polylines and closed loops
 * so that miter joins cleanly eliminate corner protrusions at any angle (including diagonal joins),
 * while using butt caps on free ends and T-junction branches.
 */
function buildStyleGroupPolylines(
    segments: StyledSegment[]
): { polylines: JoinedPolyline[]; junctionDots: JunctionFillDot[] } {
    if (segments.length === 0) return { polylines: [], junctionDots: [] };

    const { vertices, clustered } = clusterVertices(segments, ENDPOINT_SNAP_EPS_MM);
    if (clustered.length === 0) return { polylines: [], junctionDots: [] };

    const width = clustered[0].width;
    const color = clustered[0].color;
    const dashed = clustered[0].dashed;

    // Build incident half-edges per vertex
    const adjacency: IncidentEdge[][] = Array.from({ length: vertices.length }, () => []);
    for (let i = 0; i < clustered.length; i++) {
        const s = clustered[i];
        const p1 = vertices[s.v1];
        const p2 = vertices[s.v2];
        adjacency[s.v1].push({
            segIdx: i,
            endIdx: 0,
            otherVertex: s.v2,
            angle: normalizeAngle(Math.atan2(p2.y - p1.y, p2.x - p1.x)),
            width: s.width,
        });
        adjacency[s.v2].push({
            segIdx: i,
            endIdx: 1,
            otherVertex: s.v1,
            angle: normalizeAngle(Math.atan2(p1.y - p2.y, p1.x - p2.x)),
            width: s.width,
        });
    }

    // Determine edge-end pairings at each vertex
    const partners = new Map<string, { segIdx: number; endIdx: 0 | 1 }>();
    const junctionDots: JunctionFillDot[] = [];

    const pairEdges = (a: IncidentEdge, b: IncidentEdge) => {
        partners.set(endKey(a.segIdx, a.endIdx), { segIdx: b.segIdx, endIdx: b.endIdx });
        partners.set(endKey(b.segIdx, b.endIdx), { segIdx: a.segIdx, endIdx: a.endIdx });
    };

    for (let vIdx = 0; vIdx < adjacency.length; vIdx++) {
        const inc = adjacency[vIdx];
        const k = inc.length;
        if (k < 2) continue;

        inc.sort((a, b) => a.angle - b.angle);

        if (k === 2) {
            const diff = Math.abs(inc[1].angle - inc[0].angle);
            const minDiff = Math.min(diff, Math.PI * 2 - diff);
            // Only avoid pairing overlapping rays pointing in virtually the exact same direction
            if (minDiff > 0.01) {
                pairEdges(inc[0], inc[1]);
            }
            continue;
        }

        // k >= 3: check angular gaps around vertex
        let reflexIdx = -1;
        for (let i = 0; i < k; i++) {
            const nextIdx = (i + 1) % k;
            let gap = inc[nextIdx].angle - inc[i].angle;
            if (nextIdx === 0) gap += Math.PI * 2;
            if (gap > Math.PI + 1e-4) {
                reflexIdx = i;
                break;
            }
        }

        if (reflexIdx !== -1) {
            // Pair the two boundary edges of the unique reflex (> 180 deg) gap.
            // All remaining interior edges terminate cleanly inside the union with butt caps.
            const a = inc[reflexIdx];
            const b = inc[(reflexIdx + 1) % k];
            pairEdges(a, b);
        } else {
            // All angular gaps <= 180 deg: butt caps never protrude.
            // Pair collinear opposite pairs (e.g. straight-through walls at T- or +-junctions)
            // to prevent subpixel anti-aliasing seams.
            const usedAtVertex = new Set<number>();
            let pairedAny = false;
            for (let i = 0; i < k; i++) {
                if (usedAtVertex.has(i)) continue;
                let bestJ = -1;
                let bestErr = COLLINEAR_TOLERANCE_RAD;
                for (let j = i + 1; j < k; j++) {
                    if (usedAtVertex.has(j)) continue;
                    const diff = Math.abs(inc[j].angle - inc[i].angle);
                    const err = Math.abs(diff - Math.PI);
                    if (err < bestErr) {
                        bestErr = err;
                        bestJ = j;
                    }
                }
                if (bestJ !== -1) {
                    usedAtVertex.add(i);
                    usedAtVertex.add(bestJ);
                    pairEdges(inc[i], inc[bestJ]);
                    pairedAny = true;
                }
            }
            // For pure Y-junctions (k >= 3, all gaps < 180 deg, no collinear pair),
            // add a small interior dot to prevent any subpixel pinhole at the center vertex.
            if (!pairedAny && !dashed) {
                junctionDots.push({
                    center: vertices[vIdx],
                    radius: width * 0.45,
                    color,
                });
            }
        }
    }

    const polylines: JoinedPolyline[] = [];
    const visited = new Set<number>();

    const getVertexOfEnd = (segIdx: number, endIdx: 0 | 1): number =>
        endIdx === 0 ? clustered[segIdx].v1 : clustered[segIdx].v2;

    // Pass 1: Trace open chains starting from any unpaired segment-end
    for (let s = 0; s < clustered.length; s++) {
        if (visited.has(s)) continue;
        for (const startEnd of [0, 1] as const) {
            if (visited.has(s)) break;
            if (partners.has(endKey(s, startEnd))) continue;

            const points: Point[] = [vertices[getVertexOfEnd(s, startEnd)]];
            let curSeg = s;
            let entryEnd: 0 | 1 = startEnd;

            while (!visited.has(curSeg)) {
                visited.add(curSeg);
                const exitEnd: 0 | 1 = entryEnd === 0 ? 1 : 0;
                points.push(vertices[getVertexOfEnd(curSeg, exitEnd)]);

                const next = partners.get(endKey(curSeg, exitEnd));
                if (!next || visited.has(next.segIdx)) break;
                curSeg = next.segIdx;
                entryEnd = next.endIdx;
            }

            if (points.length >= 2) {
                polylines.push({ points, closed: false, width, color, dashed });
            }
        }
    }

    // Pass 2: Trace closed loops from remaining unvisited segments
    for (let s = 0; s < clustered.length; s++) {
        if (visited.has(s)) continue;

        const startSeg = s;
        const startEntryEnd: 0 | 1 = 0;
        const points: Point[] = [vertices[getVertexOfEnd(startSeg, startEntryEnd)]];
        let curSeg = startSeg;
        let entryEnd: 0 | 1 = startEntryEnd;
        let isClosed = false;

        while (!visited.has(curSeg)) {
            visited.add(curSeg);
            const exitEnd: 0 | 1 = entryEnd === 0 ? 1 : 0;
            const next = partners.get(endKey(curSeg, exitEnd));

            if (next && next.segIdx === startSeg && next.endIdx === startEntryEnd) {
                isClosed = true;
                break;
            }

            points.push(vertices[getVertexOfEnd(curSeg, exitEnd)]);
            if (!next || visited.has(next.segIdx)) break;
            curSeg = next.segIdx;
            entryEnd = next.endIdx;
        }

        if (points.length >= 2) {
            polylines.push({ points, closed: isClosed, width, color, dashed });
        }
    }

    return { polylines, junctionDots };
}

/**
 * Generates exact miter fill polygons where solid segments of the same color
 * but different widths (e.g., 150mm exterior wall and 120mm interior wall)
 * meet at a reflex (> 180 deg) outer corner.
 */
function buildCrossWidthCornerFills(segments: StyledSegment[]): CornerFillPolygon[] {
    const solidByColor = new Map<string, StyledSegment[]>();
    for (const seg of segments) {
        if (seg.dashed) continue;
        const list = solidByColor.get(seg.color);
        if (list) list.push(seg);
        else solidByColor.set(seg.color, [seg]);
    }

    const fills: CornerFillPolygon[] = [];

    for (const [color, colorSegs] of solidByColor) {
        // Quick check: skip if all segments of this color have the same width
        const firstWidth = colorSegs[0]?.width;
        if (colorSegs.every((s) => s.width === firstWidth)) continue;

        const { vertices, clustered } = clusterVertices(colorSegs, ENDPOINT_SNAP_EPS_MM);
        const adjacency: IncidentEdge[][] = Array.from({ length: vertices.length }, () => []);

        for (let i = 0; i < clustered.length; i++) {
            const s = clustered[i];
            const p1 = vertices[s.v1];
            const p2 = vertices[s.v2];
            adjacency[s.v1].push({
                segIdx: i,
                endIdx: 0,
                otherVertex: s.v2,
                angle: normalizeAngle(Math.atan2(p2.y - p1.y, p2.x - p1.x)),
                width: s.width,
            });
            adjacency[s.v2].push({
                segIdx: i,
                endIdx: 1,
                otherVertex: s.v1,
                angle: normalizeAngle(Math.atan2(p1.y - p2.y, p1.x - p2.x)),
                width: s.width,
            });
        }

        for (let vIdx = 0; vIdx < adjacency.length; vIdx++) {
            const inc = adjacency[vIdx];
            const k = inc.length;
            if (k < 2) continue;

            inc.sort((a, b) => a.angle - b.angle);

            let reflexIdx = -1;
            for (let i = 0; i < k; i++) {
                const nextIdx = (i + 1) % k;
                let gap = inc[nextIdx].angle - inc[i].angle;
                if (nextIdx === 0) gap += Math.PI * 2;
                if (gap > Math.PI + 1e-4) {
                    reflexIdx = i;
                    break;
                }
            }
            if (reflexIdx === -1) continue;

            const a = inc[reflexIdx];
            const b = inc[(reflexIdx + 1) % k];
            if (a.width === b.width) continue;

            const v = vertices[vIdx];
            const ua = { x: Math.cos(a.angle), y: Math.sin(a.angle) };
            const ub = { x: Math.cos(b.angle), y: Math.sin(b.angle) };
            const ha = a.width / 2;
            const hb = b.width / 2;

            // Normals pointing into the reflex gap (increasing angle from a, decreasing angle from b)
            const na = { x: -ua.y, y: ua.x };
            const nb = { x: ub.y, y: -ub.x };

            const pa = { x: v.x + ha * na.x, y: v.y + ha * na.y };
            const pb = { x: v.x + hb * nb.x, y: v.y + hb * nb.y };

            const denom = ua.x * ub.y - ua.y * ub.x;
            if (Math.abs(denom) <= 1e-6) continue;

            const t = ((pb.x - pa.x) * ub.y - (pb.y - pa.y) * ub.x) / denom;
            const miterPt = { x: pa.x + t * ua.x, y: pa.y + t * ua.y };
            const miterDist = Math.hypot(miterPt.x - v.x, miterPt.y - v.y);

            if (miterDist <= LINE_JOIN_MITER_LIMIT * Math.max(ha, hb)) {
                fills.push({ points: [v, pa, miterPt, pb], color });
            } else {
                fills.push({ points: [v, pa, pb], color });
            }
        }
    }

    return fills;
}

/**
 * Converts a flat list of line/wall segments into seamlessly joined polylines,
 * cross-width miter corner fills, and Y-junction center dots.
 */
export function buildJoinedLineGeometry(segments: StyledSegment[]): JoinedLineGeometry {
    const groups = new Map<string, StyledSegment[]>();
    for (const seg of segments) {
        const key = `${seg.color}|${seg.width}|${seg.dashed ? 'dashed' : 'solid'}`;
        const list = groups.get(key);
        if (list) list.push(seg);
        else groups.set(key, [seg]);
    }

    const polylines: JoinedPolyline[] = [];
    const junctionDots: JunctionFillDot[] = [];

    for (const groupSegs of groups.values()) {
        const res = buildStyleGroupPolylines(groupSegs);
        polylines.push(...res.polylines);
        junctionDots.push(...res.junctionDots);
    }

    const cornerFills = buildCrossWidthCornerFills(segments);

    return { polylines, cornerFills, junctionDots };
}
