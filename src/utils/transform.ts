import type { CADElement, HandStroke, PaperOrientation, Point } from '../types/drawing';

/**
 * Rotates a point around a pivot by `angleDeg` degrees (clockwise in canvas coords where Y points down).
 */
export function rotatePoint(pt: Point, pivot: Point, angleDeg: number): Point {
    const normalized = ((angleDeg % 360) + 360) % 360;
    const dx = pt.x - pivot.x;
    const dy = pt.y - pivot.y;

    // Exact arithmetic for cardinal 90-degree multiples to avoid floating-point drift
    if (normalized === 0) return { x: pt.x, y: pt.y };
    if (normalized === 90) return { x: pivot.x - dy, y: pivot.y + dx };
    if (normalized === 180) return { x: pivot.x - dx, y: pivot.y - dy };
    if (normalized === 270) return { x: pivot.x + dy, y: pivot.y - dx };

    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
        x: pivot.x + dx * cos - dy * sin,
        y: pivot.y + dx * sin + dy * cos,
    };
}

/**
 * Computes the world-space axis-aligned bounding box for a set of CAD elements and hand strokes.
 */
export function getSelectionWorldBounds(
    cadElements: CADElement[],
    strokes: HandStroke[]
): { minX: number; maxX: number; minY: number; maxY: number; center: Point } | null {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const expand = (x: number, y: number) => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    };

    for (const el of cadElements) {
        if (el.type === 'wall' || el.type === 'line' || el.type === 'dimension' || el.type === 'rect') {
            expand(el.p1.x, el.p1.y);
            expand(el.p2.x, el.p2.y);
        } else if (el.type === 'fixture') {
            const rad = (el.rotation * Math.PI) / 180;
            const cos = Math.abs(Math.cos(rad));
            const sin = Math.abs(Math.sin(rad));
            const halfW = (el.widthMm * cos + el.depthMm * sin) / 2;
            const halfH = (el.widthMm * sin + el.depthMm * cos) / 2;
            expand(el.position.x - halfW, el.position.y - halfH);
            expand(el.position.x + halfW, el.position.y + halfH);
        } else if (el.type === 'room') {
            expand(el.position.x - 300, el.position.y - 170);
            expand(el.position.x + 300, el.position.y + 170);
        }
    }

    for (const stroke of strokes) {
        for (const pt of stroke.points) {
            expand(pt.x, pt.y);
        }
    }

    if (minX === Infinity) return null;

    return {
        minX,
        maxX,
        minY,
        maxY,
        center: {
            x: (minX + maxX) / 2,
            y: (minY + maxY) / 2,
        },
    };
}

/**
 * Rotates a single CAD element around `pivot` by `angleDeg` degrees clockwise.
 */
export function rotateCadElement(el: CADElement, pivot: Point, angleDeg: number): CADElement {
    const normalized = ((angleDeg % 360) + 360) % 360;
    if (normalized === 0) return el;

    if (el.type === 'wall' || el.type === 'line' || el.type === 'dimension') {
        return {
            ...el,
            p1: rotatePoint(el.p1, pivot, angleDeg),
            p2: rotatePoint(el.p2, pivot, angleDeg),
        };
    }

    if (el.type === 'rect') {
        // RectElement is axis-aligned: rotate center around pivot, and swap width/height on odd 90-deg turns
        const cx = (el.p1.x + el.p2.x) / 2;
        const cy = (el.p1.y + el.p2.y) / 2;
        const w = Math.abs(el.p2.x - el.p1.x);
        const h = Math.abs(el.p2.y - el.p1.y);
        const newCenter = rotatePoint({ x: cx, y: cy }, pivot, angleDeg);
        const swapAxes = Math.round(normalized / 90) % 2 === 1;
        const halfW = (swapAxes ? h : w) / 2;
        const halfH = (swapAxes ? w : h) / 2;
        return {
            ...el,
            p1: { x: newCenter.x - halfW, y: newCenter.y - halfH },
            p2: { x: newCenter.x + halfW, y: newCenter.y + halfH },
        };
    }

    if (el.type === 'fixture') {
        return {
            ...el,
            position: rotatePoint(el.position, pivot, angleDeg),
            rotation: ((el.rotation + angleDeg) % 360 + 360) % 360,
        };
    }

    if (el.type === 'room') {
        return {
            ...el,
            position: rotatePoint(el.position, pivot, angleDeg),
        };
    }

    return el;
}

/**
 * Rotates a hand-drawn stroke around `pivot` by `angleDeg` degrees clockwise.
 */
export function rotateHandStroke(stroke: HandStroke, pivot: Point, angleDeg: number): HandStroke {
    const normalized = ((angleDeg % 360) + 360) % 360;
    if (normalized === 0) return stroke;

    return {
        ...stroke,
        points: stroke.points.map((pt) => {
            const rotated = rotatePoint(pt, pivot, angleDeg);
            return pt.pressure !== undefined ? { ...rotated, pressure: pt.pressure } : rotated;
        }),
    };
}

/**
 * Transforms all drawing content when switching sheet orientation between landscape and portrait.
 *
 * - landscape -> portrait: 90° clockwise: (x, y) -> (anchor - y, x)
 * - portrait -> landscape: 90° counter-clockwise: (x, y) -> (y, anchor - x)
 *
 * `anchor` is snapped down to the sub-grid step of the short edge (`oldHeight` in landscape,
 * `oldWidth` in portrait). Because landscape height === portrait width, both directions use the
 * exact same `anchor`, making landscape -> portrait -> landscape an exact inverse while keeping
 * grid-aligned walls snapped to the grid.
 */
export function transformContentForOrientation(
    cadElements: CADElement[],
    roughStrokes: HandStroke[],
    fromOrientation: PaperOrientation,
    toOrientation: PaperOrientation,
    oldWidthMm: number,
    oldHeightMm: number,
    gridModuleMm: number,
    subDivisions: number
): { cadElements: CADElement[]; roughStrokes: HandStroke[] } {
    if (fromOrientation === toOrientation) {
        return { cadElements, roughStrokes };
    }

    const step = gridModuleMm / (subDivisions > 0 ? subDivisions : 1);
    const toPortrait = fromOrientation === 'landscape' && toOrientation === 'portrait';
    const shortEdgeMm = toPortrait ? oldHeightMm : oldWidthMm;
    const anchor = step > 0 ? Math.floor(shortEdgeMm / step) * step : shortEdgeMm;
    const deltaRotation = toPortrait ? 90 : 270;

    const mapPoint = (pt: Point): Point =>
        toPortrait
            ? { x: anchor - pt.y, y: pt.x }
            : { x: pt.y, y: anchor - pt.x };

    const transformedCad: CADElement[] = cadElements.map((el) => {
        if (el.type === 'wall' || el.type === 'line' || el.type === 'dimension' || el.type === 'rect') {
            return {
                ...el,
                p1: mapPoint(el.p1),
                p2: mapPoint(el.p2),
            };
        }
        if (el.type === 'fixture') {
            return {
                ...el,
                position: mapPoint(el.position),
                rotation: (el.rotation + deltaRotation) % 360,
            };
        }
        if (el.type === 'room') {
            return {
                ...el,
                position: mapPoint(el.position),
            };
        }
        return el;
    });

    const transformedRough: HandStroke[] = roughStrokes.map((stroke) => ({
        ...stroke,
        points: stroke.points.map((pt) => {
            const mapped = mapPoint(pt);
            return pt.pressure !== undefined ? { ...mapped, pressure: pt.pressure } : mapped;
        }),
    }));

    return {
        cadElements: transformedCad,
        roughStrokes: transformedRough,
    };
}
