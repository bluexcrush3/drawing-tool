import type { CADElement, HandStroke } from '../types/drawing';
import { FIXTURE_LIBRARY } from '../constants/fixtureLibrary';

export interface DXFExportOptions {
    includeCad: boolean;
    includeRough: boolean;
    drawingTitle?: string;
    scale?: number;
}

// AutoCAD standard lineweights in 1/100 mm (0.01mm)
const STANDARD_LINEWEIGHTS = [
    0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211,
];

/**
 * Maps world mm width to AutoCAD Lineweight (group code 370) in 1/100 mm,
 * taking into account the drawing scale (default 1:100).
 * At 1:100 scale: 120mm on ground = 1.20mm on paper = 120 in 1/100 mm units.
 */
function mmToLineweight(widthMm: number, scale: number = 100): number {
    const s = scale > 0 ? scale : 100;
    const rawVal = widthMm * (100 / s);
    let closest = STANDARD_LINEWEIGHTS[0];
    let minDiff = Math.abs(rawVal - closest);
    for (const lw of STANDARD_LINEWEIGHTS) {
        const diff = Math.abs(rawVal - lw);
        if (diff < minDiff) {
            minDiff = diff;
            closest = lw;
        }
    }
    return closest;
}

/**
 * Maps a HEX color string to AutoCAD Color Index (ACI: 1-9)
 */
function hexToACI(hex?: string): number {
    if (!hex) return 7;
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return 7;
    const r = parseInt(clean.substring(0, 2), 16);
    const g = parseInt(clean.substring(2, 4), 16);
    const b = parseInt(clean.substring(4, 6), 16);

    const colors = [
        { aci: 1, r: 255, g: 0, b: 0 },       // Red
        { aci: 2, r: 255, g: 255, b: 0 },     // Yellow
        { aci: 3, r: 0, g: 255, b: 0 },       // Green
        { aci: 4, r: 0, g: 255, b: 255 },     // Cyan
        { aci: 5, r: 0, g: 0, b: 255 },       // Blue
        { aci: 6, r: 255, g: 0, b: 255 },     // Magenta
        { aci: 7, r: 255, g: 255, b: 255 },   // White / Black
        { aci: 8, r: 128, g: 128, b: 128 },   // Gray
        { aci: 9, r: 192, g: 192, b: 192 },   // Light Gray
    ];

    let closest = 7;
    let minDist = Infinity;
    for (const c of colors) {
        const dr = r - c.r;
        const dg = g - c.g;
        const db = b - c.b;
        const dist = dr * dr + dg * dg + db * db;
        if (dist < minDist) {
            minDist = dist;
            closest = c.aci;
        }
    }
    return closest;
}

/**
 * Generates an AutoCAD 2000 (AC1015) standard ASCII DXF string.
 * Coordinates are in real-world millimeters (mm), directly compatible with Jw_cad & AutoCAD!
 * Fully supports Lineweight (code 370) and constant width LWPOLYLINE (code 43).
 */
export function generateDXF(
    cadElements: CADElement[],
    roughStrokes: HandStroke[],
    options: DXFExportOptions
): string {
    const lines: string[] = [];
    const scale = options.scale || 100;

    function add(code: number | string, val: number | string) {
        lines.push(code.toString());
        lines.push(val.toString());
    }

    // 1. HEADER SECTION
    add(0, 'SECTION');
    add(2, 'HEADER');
    add(9, '$ACADVER');
    add(1, 'AC1015'); // AutoCAD 2000 format (supports Lineweight 370, LWPOLYLINE, universal compatibility)
    add(9, '$INSUNITS');
    add(70, 4); // 4 = Millimeters
    add(9, '$MEASUREMENT');
    add(70, 1); // 1 = Metric
    add(9, '$LWDISPLAY');
    add(70, 1); // 1 = Turn on Lineweight display in CAD
    add(0, 'ENDSEC');

    // 2. TABLES SECTION (Linetype & Layer definitions)
    add(0, 'SECTION');
    add(2, 'TABLES');

    // Linetype table
    add(0, 'TABLE');
    add(2, 'LTYPE');
    add(70, 2);

    add(0, 'LTYPE');
    add(2, 'CONTINUOUS');
    add(70, 0);
    add(3, 'Solid line');
    add(72, 65);
    add(73, 0);
    add(40, 0.0);

    add(0, 'LTYPE');
    add(2, 'DASHED');
    add(70, 0);
    add(3, 'Dashed __ __ __ __ __ __ __ __ __ __');
    add(72, 65);
    add(73, 2);
    add(40, 500.0);
    add(49, 350.0);
    add(49, -150.0);

    add(0, 'ENDTAB');

    // Layer table with default Lineweights (Group code 370)
    add(0, 'TABLE');
    add(2, 'LAYER');
    add(70, 4);

    // Layer WALL (Color 7: White/Black, Lineweight 120: 1.20mm)
    add(0, 'LAYER');
    add(2, 'WALL');
    add(70, 0);
    add(62, 7);
    add(6, 'CONTINUOUS');
    add(370, 120);

    // Layer FIXTURE (Color 3: Green, Lineweight 40: 0.40mm)
    add(0, 'LAYER');
    add(2, 'FIXTURE');
    add(70, 0);
    add(62, 3);
    add(6, 'CONTINUOUS');
    add(370, 40);

    // Layer DIMENSION (Color 1: Red, Lineweight 18: 0.18mm)
    add(0, 'LAYER');
    add(2, 'DIMENSION');
    add(70, 0);
    add(62, 1);
    add(6, 'CONTINUOUS');
    add(370, 18);

    // Layer ROUGH_SKETCH (Color 5: Blue, Lineweight 35: 0.35mm)
    add(0, 'LAYER');
    add(2, 'ROUGH_SKETCH');
    add(70, 0);
    add(62, 5);
    add(6, 'CONTINUOUS');
    add(370, 35);

    add(0, 'ENDTAB');
    add(0, 'ENDSEC');

    // 3. ENTITIES SECTION
    add(0, 'SECTION');
    add(2, 'ENTITIES');

    // Export CAD Elements
    if (options.includeCad) {
        for (const el of cadElements) {
            if (el.type === 'wall') {
                const thickness = el.thickness || 120;
                const lw = mmToLineweight(thickness, scale);
                add(0, 'LWPOLYLINE');
                add(8, 'WALL');
                add(90, 2);
                add(70, 0);
                add(43, thickness); // Constant width in mm
                add(370, lw); // Lineweight in 0.01 mm
                add(10, el.p1.x);
                add(20, -el.p1.y);
                add(10, el.p2.x);
                add(20, -el.p2.y);
            } else if (el.type === 'line') {
                const width = el.width || 40;
                const lw = mmToLineweight(width, scale);
                add(0, 'LWPOLYLINE');
                add(8, 'WALL');
                if (el.color) {
                    add(62, hexToACI(el.color));
                }
                if (el.lineStyle === 'dashed') {
                    add(6, 'DASHED');
                }
                add(90, 2);
                add(70, 0);
                add(43, width); // Constant width in mm
                add(370, lw); // Lineweight in 0.01 mm
                add(10, el.p1.x);
                add(20, -el.p1.y);
                add(10, el.p2.x);
                add(20, -el.p2.y);
            } else if (el.type === 'rect') {
                const strokeWidth = 120;
                const lw = mmToLineweight(strokeWidth, scale);
                add(0, 'LWPOLYLINE');
                add(8, 'WALL');
                if (el.strokeColor) {
                    add(62, hexToACI(el.strokeColor));
                }
                add(90, 4);
                add(70, 1); // 1 = Closed polyline
                add(43, strokeWidth);
                add(370, lw);
                add(10, el.p1.x);
                add(20, -el.p1.y);
                add(10, el.p2.x);
                add(20, -el.p1.y);
                add(10, el.p2.x);
                add(20, -el.p2.y);
                add(10, el.p1.x);
                add(20, -el.p2.y);
            } else if (el.type === 'fixture') {
                const def = FIXTURE_LIBRARY.find((f) => f.id === el.fixtureId);
                if (def) {
                    const rad = (el.rotation * Math.PI) / 180;
                    const cos = Math.cos(rad);
                    const sin = Math.sin(rad);
                    const fx = el.flipH ? -1 : 1;
                    const fy = el.flipV ? -1 : 1;

                    const toWorld = (p: { x: number; y: number }) => {
                        const rx = p.x * el.widthMm * fx;
                        const ry = p.y * el.depthMm * fy;
                        const tx = rx * cos - ry * sin;
                        const ty = rx * sin + ry * cos;
                        return {
                            x: el.position.x + tx,
                            y: -(el.position.y + ty),
                        };
                    };

                    const fixWidth = 40;
                    const fixLw = mmToLineweight(fixWidth, scale);

                    for (const geom of def.geometry) {
                        if (geom.type === 'line' && geom.p1 && geom.p2) {
                            const p1 = toWorld(geom.p1);
                            const p2 = toWorld(geom.p2);
                            add(0, 'LWPOLYLINE');
                            add(8, 'FIXTURE');
                            if (geom.dashed) add(6, 'DASHED');
                            add(90, 2);
                            add(70, 0);
                            add(43, fixWidth);
                            add(370, fixLw);
                            add(10, p1.x);
                            add(20, p1.y);
                            add(10, p2.x);
                            add(20, p2.y);
                        } else if (geom.type === 'rect' && geom.rect) {
                            const r = geom.rect;
                            const pA = toWorld({ x: r.x, y: r.y });
                            const pB = toWorld({ x: r.x + r.w, y: r.y });
                            const pC = toWorld({ x: r.x + r.w, y: r.y + r.h });
                            const pD = toWorld({ x: r.x, y: r.y + r.h });
                            add(0, 'LWPOLYLINE');
                            add(8, 'FIXTURE');
                            add(90, 4);
                            add(70, 1); // Closed polyline
                            add(43, fixWidth);
                            add(370, fixLw);
                            add(10, pA.x);
                            add(20, pA.y);
                            add(10, pB.x);
                            add(20, pB.y);
                            add(10, pC.x);
                            add(20, pC.y);
                            add(10, pD.x);
                            add(20, pD.y);
                        } else if (geom.type === 'arc' && geom.center && geom.radius) {
                            const c = toWorld(geom.center);
                            const radiusMm = geom.radius * el.widthMm;

                            // Calculate DXF angle from canvas local angle
                            // Converts local direction (cosA, sinA) through scale (fx, fy), rotation (cos, sin), and DXF Y-inversion
                            const getDxfAngle = (alpha: number): number => {
                                const cosA = Math.cos(alpha);
                                const sinA = Math.sin(alpha);
                                const rx = cosA * fx;
                                const ry = sinA * fy;
                                const tx = rx * cos - ry * sin;
                                const ty = rx * sin + ry * cos;
                                const vx = tx;
                                const vy = -ty; // DXF Y axis points up, canvas Y points down
                                let deg = (Math.atan2(vy, vx) * 180) / Math.PI;
                                while (deg < 0) deg += 360;
                                while (deg >= 360) deg -= 360;
                                return deg;
                            };

                            const sA = geom.startAngle || 0;
                            const eA = geom.endAngle !== undefined ? geom.endAngle : Math.PI / 2;
                            const degStart = getDxfAngle(sA);
                            const degEnd = getDxfAngle(eA);

                            // In canvas (Y-down), angle increases clockwise.
                            // In DXF (Y-up), angle increases counter-clockwise (CCW).
                            // The transformation determinant is (-1) * (fx * fy).
                            // If det < 0, angle in DXF travels clockwise.
                            // Since DXF ARC is ALWAYS drawn counter-clockwise from 50 to 51,
                            // a clockwise arc from degStart to degEnd must be specified CCW from degEnd to degStart.
                            const det = -fx * fy;
                            let dxfStartAngle: number;
                            let dxfEndAngle: number;
                            if (det < 0) {
                                dxfStartAngle = degEnd;
                                dxfEndAngle = degStart;
                            } else {
                                dxfStartAngle = degStart;
                                dxfEndAngle = degEnd;
                            }

                            add(0, 'ARC');
                            add(8, 'FIXTURE');
                            add(370, mmToLineweight(35, scale));
                            add(10, c.x);
                            add(20, c.y);
                            add(30, 0.0);
                            add(40, radiusMm);
                            add(50, dxfStartAngle);
                            add(51, dxfEndAngle);
                        } else if (geom.type === 'circle' && geom.center && geom.radius) {
                            const c = toWorld(geom.center);
                            const radiusMm = geom.radius * el.widthMm;
                            add(0, 'CIRCLE');
                            add(8, 'FIXTURE');
                            add(370, mmToLineweight(40, scale));
                            add(10, c.x);
                            add(20, c.y);
                            add(30, 0.0);
                            add(40, radiusMm);
                        } else if (geom.type === 'text' && geom.text && geom.center) {
                            const pos = toWorld(geom.center);
                            add(0, 'TEXT');
                            add(8, 'FIXTURE');
                            add(10, pos.x);
                            add(20, pos.y);
                            add(30, 0.0);
                            add(40, 120); // Height mm
                            add(1, geom.text);
                        }
                    }
                }
            } else if (el.type === 'dimension') {
                const dimWidth = 20;
                const lw = mmToLineweight(dimWidth, scale);
                add(0, 'LWPOLYLINE');
                add(8, 'DIMENSION');
                add(90, 2);
                add(70, 0);
                add(43, dimWidth);
                add(370, lw);
                add(10, el.p1.x);
                add(20, -el.p1.y);
                add(10, el.p2.x);
                add(20, -el.p2.y);

                const dx = el.p2.x - el.p1.x;
                const dy = el.p2.y - el.p1.y;
                const len = Math.round(Math.sqrt(dx * dx + dy * dy));
                const mx = (el.p1.x + el.p2.x) / 2;
                const my = -(el.p1.y + el.p2.y) / 2 + 100;

                add(0, 'TEXT');
                add(8, 'DIMENSION');
                add(10, mx);
                add(20, my);
                add(30, 0.0);
                add(40, 150); // Height mm
                add(1, `${len}mm`);
            } else if (el.type === 'room') {
                add(0, 'TEXT');
                add(8, 'WALL');
                add(10, el.position.x);
                add(20, -el.position.y);
                add(30, 0.0);
                add(40, 250); // Text height mm
                add(1, el.name + (el.tatami ? ` (${el.tatami}帖)` : ''));
            }
        }
    }

    // Export Rough Hand-Drawn Strokes as LWPOLYLINE with stroke width
    if (options.includeRough) {
        for (const stroke of roughStrokes) {
            if (stroke.points.length < 2) continue;
            const strokeWidth = stroke.width || 30;
            const lw = mmToLineweight(strokeWidth, scale);
            add(0, 'LWPOLYLINE');
            add(8, 'ROUGH_SKETCH');
            if (stroke.color) {
                add(62, hexToACI(stroke.color));
            }
            add(90, stroke.points.length);
            add(70, 0); // Open polyline
            add(43, strokeWidth); // Constant width in mm
            add(370, lw); // Lineweight in 0.01 mm
            for (const p of stroke.points) {
                add(10, p.x);
                add(20, -p.y);
            }
        }
    }

    add(0, 'ENDSEC');
    add(0, 'EOF');

    return lines.join('\r\n') + '\r\n';
}
