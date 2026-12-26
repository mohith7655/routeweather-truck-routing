import type {
  CorridorGridSpec,
  HeatmapLayerMode,
  HeatmapMatrixResponse,
  RouteSummary,
} from '../types/routing';
import { continuousRiskScore } from './riskRules';

export interface ColorStop {
  t: number;
  r: number;
  g: number;
  b: number;
  a: number; // 0..255
}

// Band-faithful risk color stops: every pixel inside [1.0, 2.0) stays unmistakably Moderate amber,
// [2.0, 3.0) stays High orange, [3.0, 4.0) stays Severe crimson, and 4.0 is No Travel violet.
const RISK_STOPS: ColorStop[] = [
  { t: 0.0, r: 16, g: 185, b: 129, a: 36 },   // Low (soft emerald wash)
  { t: 0.94, r: 34, g: 197, b: 144, a: 58 },  // Upper Low
  { t: 1.0, r: 234, g: 179, b: 8, a: 125 },   // Moderate start (amber)
  { t: 1.94, r: 245, g: 158, b: 11, a: 142 }, // Upper Moderate (deep amber, still yellow-amber)
  { t: 2.0, r: 249, g: 115, b: 22, a: 168 },  // High start (orange)
  { t: 2.94, r: 234, g: 88, b: 12, a: 182 },  // Upper High
  { t: 3.0, r: 220, g: 38, b: 38, a: 198 },   // Severe start (crimson)
  { t: 3.94, r: 185, g: 28, b: 28, a: 210 },  // Upper Severe
  { t: 4.0, r: 124, g: 58, b: 237, a: 226 },  // No Travel (electric violet)
];

const WIND_STOPS: ColorStop[] = [
  { t: 0.0, r: 56, g: 189, b: 248, a: 25 },   // 0 mph
  { t: 15.0, r: 20, g: 184, b: 166, a: 55 },  // 15 mph
  { t: 25.0, r: 234, g: 179, b: 8, a: 125 },  // 25 mph (Moderate)
  { t: 35.0, r: 249, g: 115, b: 22, a: 168 }, // 35 mph (High)
  { t: 45.0, r: 220, g: 38, b: 38, a: 200 },  // 45 mph (Severe)
  { t: 55.0, r: 124, g: 58, b: 237, a: 225 }, // 55+ mph (No Travel)
];

const RAIN_STOPS: ColorStop[] = [
  { t: 0.0, r: 14, g: 165, b: 233, a: 0 },
  { t: 0.02, r: 56, g: 189, b: 248, a: 45 },
  { t: 0.10, r: 14, g: 165, b: 233, a: 118 }, // Moderate
  { t: 0.25, r: 37, g: 99, b: 235, a: 165 },  // High
  { t: 0.50, r: 147, g: 51, b: 234, a: 200 }, // Severe
  { t: 1.00, r: 192, g: 38, b: 211, a: 228 }, // No Travel
];

const SNOW_STOPS: ColorStop[] = [
  { t: 0.0, r: 125, g: 211, b: 252, a: 0 },
  { t: 0.05, r: 147, g: 197, b: 253, a: 55 },
  { t: 0.50, r: 96, g: 165, b: 250, a: 132 }, // Moderate
  { t: 1.00, r: 99, g: 102, b: 241, a: 174 }, // High
  { t: 2.00, r: 168, g: 85, b: 247, a: 205 }, // Severe
  { t: 3.00, r: 217, g: 70, b: 239, a: 228 }, // No Travel
];

export function sampleRamp(val: number, stops: ColorStop[]): [number, number, number, number] {
  if (val <= stops[0].t) {
    const s = stops[0];
    return [s.r, s.g, s.b, s.a];
  }
  const last = stops[stops.length - 1];
  if (val >= last.t) {
    return [last.r, last.g, last.b, last.a];
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (val >= a.t && val <= b.t) {
      const f = (val - a.t) / (b.t - a.t);
      return [
        Math.round(a.r + (b.r - a.r) * f),
        Math.round(a.g + (b.g - a.g) * f),
        Math.round(a.b + (b.b - a.b) * f),
        Math.round(a.a + (b.a - a.a) * f),
      ];
    }
  }
  return [last.r, last.g, last.b, last.a];
}

function mercatorY(latDeg: number): number {
  const clamped = Math.max(-85, Math.min(85, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function inverseMercatorY(y: number): number {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

/**
 * High-speed client-side corridor weather heatmap renderer.
 *
 * Pre-unpacks all 49 hourly frames into flat Float32Arrays, precomputes Web Mercator
 * row mappings + a smooth feathered highway corridor mask once per trip, then writes
 * RGBA pixels directly via Uint32Array in ~1-2 ms per frame for effortless 60 FPS
 * slider scrubbing and playback.
 */
export class CorridorHeatmapRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly coordinates: [[number, number], [number, number], [number, number], [number, number]];

  private readonly ctx: CanvasRenderingContext2D;
  private readonly imageData: ImageData;
  private readonly pixels32: Uint32Array;

  private readonly rows: number;
  private readonly cols: number;
  private readonly frameCount: number;
  private readonly windData: Float32Array;
  private readonly rainData: Float32Array;
  private readonly snowData: Float32Array;

  // Precomputed Mercator-corrected grid row per canvas pixel y, and grid col per x
  private readonly gridRowForY: Float32Array;
  private readonly gridColForX: Float32Array;
  // Smooth feathered corridor mask [0..1] hugging all routes
  private readonly corridorMask: Float32Array;

  constructor(
    grid: CorridorGridSpec,
    matrix: HeatmapMatrixResponse,
    routes: RouteSummary[],
    maxDim = 420,
  ) {
    this.rows = grid.rows;
    this.cols = grid.cols;
    this.frameCount = matrix.hours + 1;

    // Geographic bounds cover full cell extents (pad by half-spacing around cell centers)
    const half = grid.spacing_deg * 0.5;
    const lonMin = grid.lon_min - half;
    const lonMax = grid.lon_max + half;
    const latMin = Math.max(-84.5, grid.lat_min - half);
    const latMax = Math.min(84.5, grid.lat_max + half);

    // MapLibre GL image/canvas coordinates order: [top-left, top-right, bottom-right, bottom-left]
    this.coordinates = [
      [lonMin, latMax],
      [lonMax, latMax],
      [lonMax, latMin],
      [lonMin, latMin],
    ];

    const mercTop = mercatorY(latMax);
    const mercBottom = mercatorY(latMin);
    const lonSpan = Math.max(0.01, lonMax - lonMin);
    const mercHeightDegEquiv = Math.max(0.01, ((mercTop - mercBottom) * 180) / Math.PI);
    const aspect = lonSpan / mercHeightDegEquiv;

    if (aspect >= 1) {
      this.width = maxDim;
      this.height = Math.max(72, Math.round(maxDim / aspect));
    } else {
      this.height = maxDim;
      this.width = Math.max(72, Math.round(maxDim * aspect));
    }

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: false });
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context for heatmap.');
    }
    this.ctx = ctx;
    this.imageData = ctx.createImageData(this.width, this.height);
    this.pixels32 = new Uint32Array(this.imageData.data.buffer);

    // Unpack sparse corridor cells into dense [row * cols * frameCount] Float32Arrays
    const totalFloats = this.rows * this.cols * this.frameCount;
    this.windData = new Float32Array(totalFloats).fill(Number.NaN);
    this.rainData = new Float32Array(totalFloats).fill(Number.NaN);
    this.snowData = new Float32Array(totalFloats).fill(Number.NaN);

    grid.cells.forEach((cell, cellIdx) => {
      const base = (cell.row * this.cols + cell.col) * this.frameCount;
      const wRow = matrix.wind_mph[cellIdx] ?? [];
      const rRow = matrix.rain_in_hr[cellIdx] ?? [];
      const sRow = matrix.snow_in_hr[cellIdx] ?? [];
      for (let h = 0; h < this.frameCount; h++) {
        const w = wRow[h];
        const r = rRow[h];
        const s = sRow[h];
        if (w !== null && w !== undefined) this.windData[base + h] = w;
        if (r !== null && r !== undefined) this.rainData[base + h] = r;
        if (s !== null && s !== undefined) this.snowData[base + h] = s;
      }
    });

    // Precompute exact Mercator -> grid coordinate lookup tables
    this.gridRowForY = new Float32Array(this.height);
    for (let py = 0; py < this.height; py++) {
      const fy = (py + 0.5) / this.height;
      const merc = mercTop + (mercBottom - mercTop) * fy;
      const lat = inverseMercatorY(merc);
      this.gridRowForY[py] = (lat - grid.lat_min) / grid.spacing_deg;
    }

    this.gridColForX = new Float32Array(this.width);
    for (let px = 0; px < this.width; px++) {
      const fx = (px + 0.5) / this.width;
      const lon = lonMin + (lonMax - lonMin) * fx;
      this.gridColForX[px] = (lon - grid.lon_min) / grid.spacing_deg;
    }

    // Build feathered corridor alpha mask hugging all 3 routes
    this.corridorMask = this.buildCorridorMask(routes, lonMin, lonMax, mercTop, mercBottom);
  }

  private buildCorridorMask(
    routes: RouteSummary[],
    lonMin: number,
    lonMax: number,
    mercTop: number,
    mercBottom: number,
  ): Float32Array {
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = this.width;
    maskCanvas.height = this.height;
    const mctx = maskCanvas.getContext('2d');
    const mask = new Float32Array(this.width * this.height);
    if (!mctx) {
      mask.fill(1);
      return mask;
    }

    const strokeWidth = Math.max(24, Math.round(Math.min(this.width, this.height) * 0.24));
    const blurPx = Math.max(8, Math.round(strokeWidth * 0.42));

    mctx.clearRect(0, 0, this.width, this.height);
    mctx.filter = `blur(${blurPx}px)`;
    mctx.strokeStyle = '#ffffff';
    mctx.lineWidth = strokeWidth;
    mctx.lineCap = 'round';
    mctx.lineJoin = 'round';

    const lonSpan = Math.max(1e-6, lonMax - lonMin);
    const mercSpan = Math.max(1e-6, mercTop - mercBottom);

    for (const route of routes) {
      mctx.beginPath();
      let started = false;
      for (const cp of route.checkpoints) {
        const pts = cp.segment_coords.length ? cp.segment_coords : [[cp.lon, cp.lat]];
        for (const [lon, lat] of pts) {
          const x = ((lon - lonMin) / lonSpan) * this.width;
          const y = ((mercTop - mercatorY(lat)) / mercSpan) * this.height;
          if (!started) {
            mctx.moveTo(x, y);
            started = true;
          } else {
            mctx.lineTo(x, y);
          }
        }
      }
      mctx.stroke();
    }

    const alphaPixels = mctx.getImageData(0, 0, this.width, this.height).data;
    const edgePadX = Math.max(8, this.width * 0.1);
    const edgePadY = Math.max(8, this.height * 0.1);
    for (let py = 0; py < this.height; py++) {
      const distY = Math.min(py, this.height - 1 - py);
      const fy = distY < edgePadY ? distY / edgePadY : 1;
      const smoothY = fy * fy * (3 - 2 * fy);
      const rowOff = py * this.width;
      for (let px = 0; px < this.width; px++) {
        const i = rowOff + px;
        const raw = alphaPixels[i * 4 + 3] / 255;
        if (raw <= 0.004) continue;
        const distX = Math.min(px, this.width - 1 - px);
        const fx = distX < edgePadX ? distX / edgePadX : 1;
        const smoothX = fx * fx * (3 - 2 * fx);
        const boosted = Math.min(1, raw * 1.45);
        mask[i] = boosted * boosted * (3 - 2 * boosted) * smoothX * smoothY;
      }
    }
    return mask;
  }

  private sampleSmooth(
    data: Float32Array,
    r0: number,
    r1: number,
    c0: number,
    c1: number,
    dr: number,
    dc: number,
    h0: number,
    h1: number,
    tf: number,
  ): number {
    const fc = this.frameCount;
    const cols = this.cols;
    const maxR = this.rows - 1;
    const maxC = cols - 1;

    const sampleCell = (r: number, c: number): number => {
      const rr = r < 0 ? 0 : r > maxR ? maxR : r;
      const cc = c < 0 ? 0 : c > maxC ? maxC : c;
      const idx = (rr * cols + cc) * fc;
      const v0 = data[idx + h0];
      if (Number.isNaN(v0)) return Number.NaN;
      if (tf === 0 || h0 === h1) return v0;
      const v1 = data[idx + h1];
      if (Number.isNaN(v1)) return v0;
      return v0 + (v1 - v0) * tf;
    };

    // Fast 2x2 neighborhood first; use monotonic cubic Catmull-Rom when interior 4x4 is valid
    const v00 = sampleCell(r0, c0);
    const v01 = sampleCell(r0, c1);
    const v10 = sampleCell(r1, c0);
    const v11 = sampleCell(r1, c1);

    // Smoothstep easing removes diamond crease artifacts along coarse grid lines
    const sdr = dr * dr * (3 - 2 * dr);
    const sdc = dc * dc * (3 - 2 * dc);

    if (
      !Number.isNaN(v00) &&
      !Number.isNaN(v01) &&
      !Number.isNaN(v10) &&
      !Number.isNaN(v11)
    ) {
      const localMin = Math.min(v00, v01, v10, v11);
      const localMax = Math.max(v00, v01, v10, v11);

      // Bicubic Catmull-Rom along rows/cols, strictly clamped to [localMin, localMax]
      // so the heatmap stays radar-smooth while NEVER overshooting nearby forecasts
      const catmull = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
        const a0 = Number.isNaN(p0) ? p1 : p0;
        const a3 = Number.isNaN(p3) ? p2 : p3;
        const t2 = t * t;
        const t3 = t2 * t;
        return (
          0.5 *
          (2 * p1 +
            (-a0 + p2) * t +
            (2 * a0 - 5 * p1 + 4 * p2 - a3) * t2 +
            (-a0 + 3 * p1 - 3 * p2 + a3) * t3)
        );
      };

      const rowVal = (r: number, mid1: number, mid2: number): number =>
        catmull(sampleCell(r, c0 - 1), mid1, mid2, sampleCell(r, c1 + 1), dc);

      const q1 = rowVal(r0, v00, v01);
      const q2 = rowVal(r1, v10, v11);
      const rm1 = sampleCell(r0 - 1, c0);
      const rm2 = sampleCell(r0 - 1, c1);
      const rp1 = sampleCell(r1 + 1, c0);
      const rp2 = sampleCell(r1 + 1, c1);

      const q0 =
        !Number.isNaN(rm1) && !Number.isNaN(rm2)
          ? rowVal(r0 - 1, rm1, rm2)
          : q1;
      const q3 =
        !Number.isNaN(rp1) && !Number.isNaN(rp2)
          ? rowVal(r1 + 1, rp1, rp2)
          : q2;

      const val = catmull(q0, q1, q2, q3, dr);
      return val < localMin ? localMin : val > localMax ? localMax : val;
    }

    // Fallback weighted smoothstep blend at corridor edges where some neighbors are out-of-corridor
    let sum = 0;
    let wSum = 0;
    const w00 = (1 - sdr) * (1 - sdc);
    const w01 = (1 - sdr) * sdc;
    const w10 = sdr * (1 - sdc);
    const w11 = sdr * sdc;

    if (!Number.isNaN(v00)) {
      sum += v00 * w00;
      wSum += w00;
    }
    if (!Number.isNaN(v01)) {
      sum += v01 * w01;
      wSum += w01;
    }
    if (!Number.isNaN(v10)) {
      sum += v10 * w10;
      wSum += w10;
    }
    if (!Number.isNaN(v11)) {
      sum += v11 * w11;
      wSum += w11;
    }

    return wSum > 0.05 ? sum / wSum : Number.NaN;
  }

  /**
   * Render one smooth heatmap frame for `hourOffset` (continuous float 0..48),
   * `mode` ('risk' | 'wind' | 'rain' | 'snow'), and `loadLb`.
   */
  drawFrame(hourOffset: number, mode: HeatmapLayerMode, loadLb: number): void {
    const maxHour = this.frameCount - 1;
    const clampedH = Math.max(0, Math.min(maxHour, hourOffset));
    const h0 = Math.floor(clampedH);
    const h1 = Math.min(maxHour, h0 + 1);
    const tf = clampedH - h0;

    const w = this.width;
    const h = this.height;
    const maxR = this.rows - 1;
    const maxC = this.cols - 1;
    const out = this.pixels32;
    const mask = this.corridorMask;

    out.fill(0);

    for (let py = 0; py < h; py++) {
      const gy = this.gridRowForY[py];
      if (gy < -0.5 || gy > maxR + 0.5) continue;
      const rClamped = Math.max(0, Math.min(maxR, gy));
      const r0 = Math.floor(rClamped);
      const r1 = Math.min(maxR, r0 + 1);
      const dr = rClamped - r0;

      const rowOffset = py * w;
      for (let px = 0; px < w; px++) {
        const m = mask[rowOffset + px];
        if (m < 0.015) continue;

        const gx = this.gridColForX[px];
        if (gx < -0.5 || gx > maxC + 0.5) continue;
        const cClamped = Math.max(0, Math.min(maxC, gx));
        const c0 = Math.floor(cClamped);
        const c1 = Math.min(maxC, c0 + 1);
        const dc = cClamped - c0;

        let rgba: [number, number, number, number] | null = null;

        if (mode === 'risk') {
          const wind = this.sampleSmooth(this.windData, r0, r1, c0, c1, dr, dc, h0, h1, tf);
          const rain = this.sampleSmooth(this.rainData, r0, r1, c0, c1, dr, dc, h0, h1, tf);
          const snow = this.sampleSmooth(this.snowData, r0, r1, c0, c1, dr, dc, h0, h1, tf);
          if (Number.isNaN(wind) || Number.isNaN(rain) || Number.isNaN(snow)) continue;
          const score = continuousRiskScore(wind, rain, snow, loadLb);
          rgba = sampleRamp(score, RISK_STOPS);
        } else if (mode === 'wind') {
          const wind = this.sampleSmooth(this.windData, r0, r1, c0, c1, dr, dc, h0, h1, tf);
          if (Number.isNaN(wind)) continue;
          rgba = sampleRamp(wind, WIND_STOPS);
        } else if (mode === 'rain') {
          const rain = this.sampleSmooth(this.rainData, r0, r1, c0, c1, dr, dc, h0, h1, tf);
          if (Number.isNaN(rain) || rain < 0.01) continue;
          rgba = sampleRamp(rain, RAIN_STOPS);
        } else {
          const snow = this.sampleSmooth(this.snowData, r0, r1, c0, c1, dr, dc, h0, h1, tf);
          if (Number.isNaN(snow) || snow < 0.02) continue;
          rgba = sampleRamp(snow, SNOW_STOPS);
        }

        const alpha = Math.round(rgba[3] * m);
        if (alpha <= 1) continue;
        // Little-endian ABGR packed pixel write
        out[rowOffset + px] = (alpha << 24) | (rgba[2] << 16) | (rgba[1] << 8) | rgba[0];
      }
    }

    this.ctx.putImageData(this.imageData, 0, 0);
  }
}
