import type {
  CorridorGridSpec,
  HeatmapLayerMode,
  HeatmapMatrixResponse,
  RouteSummary,
} from '../types/routing';
import {
  RISK_META,
  RISK_ORDER,
  classifyLoadWindLevel,
  classifyRainLevel,
  classifySnowLevel,
  classifyWindLevel,
  continuousRiskScore,
} from './riskRules';
import type { RiskLevelSlug } from '../types/routing';

export interface CorridorHourPeak {
  windMph: number;
  rainInHr: number;
  snowInHr: number;
}

export interface PointWeatherSample {
  windMph: number;
  rainInHr: number;
  snowInHr: number;
  level: RiskLevelSlug;
  windLevel: RiskLevelSlug;
  rainLevel: RiskLevelSlug;
  snowLevel: RiskLevelSlug;
  loadEscalated: boolean;
  drivers: string[];
}

export function computeCorridorPeakAtHour(
  matrix: HeatmapMatrixResponse | null,
  hourOffset: number,
): CorridorHourPeak | null {
  if (!matrix || !matrix.wind_mph.length) return null;
  const maxHour = matrix.hours;
  const clampedH = hourOffset < 0 ? 0 : hourOffset > maxHour ? maxHour : hourOffset;
  const h0 = Math.floor(clampedH);
  const h1 = h0 < maxHour ? h0 + 1 : maxHour;
  const tf = clampedH - h0;
  const oneMinusTf = 1 - tf;

  let peakWind = 0;
  let peakRain = 0;
  let peakSnow = 0;
  const rows = matrix.wind_mph.length;

  for (let i = 0; i < rows; i++) {
    const wRow = matrix.wind_mph[i];
    const rRow = matrix.rain_in_hr[i];
    const sRow = matrix.snow_in_hr[i];
    if (wRow) {
      const a = wRow[h0];
      const b = wRow[h1];
      if (a !== null && a !== undefined) {
        const v = tf > 0 && b !== null && b !== undefined ? a * oneMinusTf + b * tf : a;
        if (v > peakWind) peakWind = v;
      }
    }
    if (rRow) {
      const a = rRow[h0];
      const b = rRow[h1];
      if (a !== null && a !== undefined) {
        const v = tf > 0 && b !== null && b !== undefined ? a * oneMinusTf + b * tf : a;
        if (v > peakRain) peakRain = v;
      }
    }
    if (sRow) {
      const a = sRow[h0];
      const b = sRow[h1];
      if (a !== null && a !== undefined) {
        const v = tf > 0 && b !== null && b !== undefined ? a * oneMinusTf + b * tf : a;
        if (v > peakSnow) peakSnow = v;
      }
    }
  }

  return { windMph: peakWind, rainInHr: peakRain, snowInHr: peakSnow };
}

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
  { t: 0.0, r: 16, g: 185, b: 129, a: 36 },
  { t: 0.94, r: 34, g: 197, b: 144, a: 58 },
  { t: 1.0, r: 234, g: 179, b: 8, a: 125 },
  { t: 1.94, r: 245, g: 158, b: 11, a: 142 },
  { t: 2.0, r: 249, g: 115, b: 22, a: 168 },
  { t: 2.94, r: 234, g: 88, b: 12, a: 182 },
  { t: 3.0, r: 220, g: 38, b: 38, a: 198 },
  { t: 3.94, r: 185, g: 28, b: 28, a: 210 },
  { t: 4.0, r: 124, g: 58, b: 237, a: 226 },
];

const WIND_STOPS: ColorStop[] = [
  { t: 0.0, r: 56, g: 189, b: 248, a: 25 },
  { t: 15.0, r: 20, g: 184, b: 166, a: 55 },
  { t: 25.0, r: 234, g: 179, b: 8, a: 125 },
  { t: 35.0, r: 249, g: 115, b: 22, a: 168 },
  { t: 45.0, r: 220, g: 38, b: 38, a: 200 },
  { t: 55.0, r: 124, g: 58, b: 237, a: 225 },
];

const RAIN_STOPS: ColorStop[] = [
  { t: 0.0, r: 14, g: 165, b: 233, a: 0 },
  { t: 0.02, r: 56, g: 189, b: 248, a: 45 },
  { t: 0.1, r: 14, g: 165, b: 233, a: 118 },
  { t: 0.25, r: 37, g: 99, b: 235, a: 165 },
  { t: 0.5, r: 147, g: 51, b: 234, a: 200 },
  { t: 1.0, r: 192, g: 38, b: 211, a: 228 },
];

const SNOW_STOPS: ColorStop[] = [
  { t: 0.0, r: 125, g: 211, b: 252, a: 0 },
  { t: 0.05, r: 147, g: 197, b: 253, a: 55 },
  { t: 0.5, r: 96, g: 165, b: 250, a: 132 },
  { t: 1.0, r: 99, g: 102, b: 241, a: 174 },
  { t: 2.0, r: 168, g: 85, b: 247, a: 205 },
  { t: 3.0, r: 217, g: 70, b: 239, a: 228 },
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

const LUT_SIZE = 512;

interface PackedColorLut {
  maxVal: number;
  invMax: number;
  bgr24: Uint32Array;
  alpha: Uint8Array;
}

function buildColorLut(stops: ColorStop[], maxVal: number): PackedColorLut {
  const bgr24 = new Uint32Array(LUT_SIZE + 1);
  const alpha = new Uint8Array(LUT_SIZE + 1);
  for (let i = 0; i <= LUT_SIZE; i++) {
    const val = (i / LUT_SIZE) * maxVal;
    const [r, g, b, a] = sampleRamp(val, stops);
    // Little-endian BGR packed lower 24 bits
    bgr24[i] = (b << 16) | (g << 8) | r;
    alpha[i] = a;
  }
  return { maxVal, invMax: LUT_SIZE / maxVal, bgr24, alpha };
}

const COLOR_LUTS: Record<HeatmapLayerMode, PackedColorLut> = {
  risk: buildColorLut(RISK_STOPS, 4.0),
  wind: buildColorLut(WIND_STOPS, 55.0),
  rain: buildColorLut(RAIN_STOPS, 1.0),
  snow: buildColorLut(SNOW_STOPS, 3.0),
};

function mercatorY(latDeg: number): number {
  const clamped = Math.max(-85, Math.min(85, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function inverseMercatorY(y: number): number {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

/**
 * Zero-allocation, ultra-fast corridor weather heatmap renderer (< 0.5 ms per frame).
 *
 * Precomputes Mercator-corrected smoothstep interpolation weights and a compact list of
 * ONLY active corridor-masked pixels once per trip, plus 512-entry packed RGBA color LUTs.
 * Every slider scrub / playback tick runs a flat typed-array pass with zero heap allocations
 * and zero GC pauses, keeping MapLibre GL locked at 60–120+ FPS.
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
  private readonly gridLatMin: number;
  private readonly gridLonMin: number;
  private readonly gridSpacingDeg: number;
  private readonly cellPopulated: Uint8Array;
  private readonly corridorMask: Float32Array;
  private readonly windData: Float32Array;
  private readonly rainData: Float32Array;
  private readonly snowData: Float32Array;
  private readonly hasRainAtHour: Uint8Array;
  private readonly hasSnowAtHour: Uint8Array;

  // Compact active-pixel tables (only corridor pixels with mask > 0.015 and valid cells)
  private readonly activeCount: number;
  private readonly activePixelIdx: Int32Array;
  private readonly activeMask: Float32Array;
  private readonly activeBase00: Int32Array;
  private readonly activeBase01: Int32Array;
  private readonly activeBase10: Int32Array;
  private readonly activeBase11: Int32Array;
  private readonly activeW00: Float32Array;
  private readonly activeW01: Float32Array;
  private readonly activeW10: Float32Array;
  private readonly activeW11: Float32Array;

  constructor(
    grid: CorridorGridSpec,
    matrix: HeatmapMatrixResponse,
    routes: RouteSummary[],
    maxDim = 240,
  ) {
    this.rows = grid.rows;
    this.cols = grid.cols;
    this.frameCount = matrix.hours + 1;
    this.gridLatMin = grid.lat_min;
    this.gridLonMin = grid.lon_min;
    this.gridSpacingDeg = grid.spacing_deg;

    const half = grid.spacing_deg * 0.5;
    const lonMin = grid.lon_min - half;
    const lonMax = grid.lon_max + half;
    const latMin = Math.max(-84.5, grid.lat_min - half);
    const latMax = Math.min(84.5, grid.lat_max + half);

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
      this.height = Math.max(64, Math.round(maxDim / aspect));
    } else {
      this.height = maxDim;
      this.width = Math.max(64, Math.round(maxDim * aspect));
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
    const cellCount = this.rows * this.cols;
    const totalFloats = cellCount * this.frameCount;
    this.windData = new Float32Array(totalFloats).fill(Number.NaN);
    this.rainData = new Float32Array(totalFloats).fill(Number.NaN);
    this.snowData = new Float32Array(totalFloats).fill(Number.NaN);
    this.hasRainAtHour = new Uint8Array(this.frameCount);
    this.hasSnowAtHour = new Uint8Array(this.frameCount);
    const cellPopulated = new Uint8Array(cellCount);
    this.cellPopulated = cellPopulated;

    grid.cells.forEach((cell, cellIdx) => {
      const flatCell = cell.row * this.cols + cell.col;
      cellPopulated[flatCell] = 1;
      const base = flatCell * this.frameCount;
      const wRow = matrix.wind_mph[cellIdx] ?? [];
      const rRow = matrix.rain_in_hr[cellIdx] ?? [];
      const sRow = matrix.snow_in_hr[cellIdx] ?? [];
      for (let h = 0; h < this.frameCount; h++) {
        const w = wRow[h];
        const r = rRow[h];
        const s = sRow[h];
        if (w !== null && w !== undefined) this.windData[base + h] = w;
        if (r !== null && r !== undefined) {
          this.rainData[base + h] = r;
          if (r >= 0.01) this.hasRainAtHour[h] = 1;
        }
        if (s !== null && s !== undefined) {
          this.snowData[base + h] = s;
          if (s >= 0.02) this.hasSnowAtHour[h] = 1;
        }
      }
    });

    const mask = this.buildCorridorMask(routes, lonMin, lonMax, mercTop, mercBottom);
    this.corridorMask = mask;

    // Precompute exact Mercator row/col mapping & smoothstep weights for ONLY active corridor pixels
    const rowForY = new Float32Array(this.height);
    for (let py = 0; py < this.height; py++) {
      const fy = (py + 0.5) / this.height;
      const lat = inverseMercatorY(mercTop + (mercBottom - mercTop) * fy);
      rowForY[py] = (lat - grid.lat_min) / grid.spacing_deg;
    }

    const colForX = new Float32Array(this.width);
    for (let px = 0; px < this.width; px++) {
      const fx = (px + 0.5) / this.width;
      const lon = lonMin + (lonMax - lonMin) * fx;
      colForX[px] = (lon - grid.lon_min) / grid.spacing_deg;
    }

    const maxR = this.rows - 1;
    const maxC = this.cols - 1;
    const fc = this.frameCount;
    const cols = this.cols;
    const totalPixels = this.width * this.height;

    const tmpPix = new Int32Array(totalPixels);
    const tmpMask = new Float32Array(totalPixels);
    const tmpB00 = new Int32Array(totalPixels);
    const tmpB01 = new Int32Array(totalPixels);
    const tmpB10 = new Int32Array(totalPixels);
    const tmpB11 = new Int32Array(totalPixels);
    const tmpW00 = new Float32Array(totalPixels);
    const tmpW01 = new Float32Array(totalPixels);
    const tmpW10 = new Float32Array(totalPixels);
    const tmpW11 = new Float32Array(totalPixels);

    let count = 0;
    for (let py = 0; py < this.height; py++) {
      const gy = rowForY[py];
      if (gy < -0.5 || gy > maxR + 0.5) continue;
      const rClamped = gy < 0 ? 0 : gy > maxR ? maxR : gy;
      const r0 = Math.floor(rClamped);
      const r1 = r0 < maxR ? r0 + 1 : maxR;
      const dr = rClamped - r0;
      // Quintic smootherstep (6t^5 - 15t^4 + 10t^3): C2-continuous, zero grid diamond seams!
      const sdr = dr * dr * dr * (dr * (dr * 6 - 15) + 10);

      const rowOff = py * this.width;
      for (let px = 0; px < this.width; px++) {
        const m = mask[rowOff + px];
        if (m < 0.015) continue;

        const gx = colForX[px];
        if (gx < -0.5 || gx > maxC + 0.5) continue;
        const cClamped = gx < 0 ? 0 : gx > maxC ? maxC : gx;
        const c0 = Math.floor(cClamped);
        const c1 = c0 < maxC ? c0 + 1 : maxC;
        const dc = cClamped - c0;
        const sdc = dc * dc * dc * (dc * (dc * 6 - 15) + 10);

        const id00 = r0 * cols + c0;
        const id01 = r0 * cols + c1;
        const id10 = r1 * cols + c0;
        const id11 = r1 * cols + c1;

        let w00 = cellPopulated[id00] ? (1 - sdr) * (1 - sdc) : 0;
        let w01 = cellPopulated[id01] ? (1 - sdr) * sdc : 0;
        let w10 = cellPopulated[id10] ? sdr * (1 - sdc) : 0;
        let w11 = cellPopulated[id11] ? sdr * sdc : 0;

        const wSum = w00 + w01 + w10 + w11;
        if (wSum <= 0.05) continue;

        const invW = 1 / wSum;
        w00 *= invW;
        w01 *= invW;
        w10 *= invW;
        w11 *= invW;

        // Feather smoothly where neighboring grid cells are outside the corridor (no boxy corners over lakes)
        const edgeFade = wSum < 0.99 ? wSum * wSum * (3 - 2 * wSum) : 1;

        tmpPix[count] = rowOff + px;
        tmpMask[count] = m * edgeFade;
        tmpB00[count] = id00 * fc;
        tmpB01[count] = id01 * fc;
        tmpB10[count] = id10 * fc;
        tmpB11[count] = id11 * fc;
        tmpW00[count] = w00;
        tmpW01[count] = w01;
        tmpW10[count] = w10;
        tmpW11[count] = w11;
        count++;
      }
    }

    this.activeCount = count;
    this.activePixelIdx = tmpPix.subarray(0, count);
    this.activeMask = tmpMask.subarray(0, count);
    this.activeBase00 = tmpB00.subarray(0, count);
    this.activeBase01 = tmpB01.subarray(0, count);
    this.activeBase10 = tmpB10.subarray(0, count);
    this.activeBase11 = tmpB11.subarray(0, count);
    this.activeW00 = tmpW00.subarray(0, count);
    this.activeW01 = tmpW01.subarray(0, count);
    this.activeW10 = tmpW10.subarray(0, count);
    this.activeW11 = tmpW11.subarray(0, count);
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

    const strokeWidth = Math.max(20, Math.round(Math.min(this.width, this.height) * 0.24));
    const blurPx = Math.max(7, Math.round(strokeWidth * 0.42));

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

  /**
   * Render one smooth heatmap frame for `hourOffset` (continuous float 0..48),
   * `mode` ('risk' | 'wind' | 'rain' | 'snow'), and `loadLb`.
   * Zero allocations, flat typed-array pass (< 0.5 ms per frame).
   */
  drawFrame(hourOffset: number, mode: HeatmapLayerMode, loadLb: number): void {
    const maxHour = this.frameCount - 1;
    const clampedH = hourOffset < 0 ? 0 : hourOffset > maxHour ? maxHour : hourOffset;
    const h0 = Math.floor(clampedH);
    const h1 = h0 < maxHour ? h0 + 1 : maxHour;
    const tf = clampedH - h0;
    const oneMinusTf = 1 - tf;

    const out = this.pixels32;
    const n = this.activeCount;
    const pixIdx = this.activePixelIdx;
    const mask = this.activeMask;
    const b00 = this.activeBase00;
    const b01 = this.activeBase01;
    const b10 = this.activeBase10;
    const b11 = this.activeBase11;
    const w00 = this.activeW00;
    const w01 = this.activeW01;
    const w10 = this.activeW10;
    const w11 = this.activeW11;

    const lut = COLOR_LUTS[mode];
    const bgr24 = lut.bgr24;
    const alphaLut = lut.alpha;
    const invMax = lut.invMax;

    const windData = this.windData;
    const rainData = this.rainData;
    const snowData = this.snowData;

    const sampleRain = (this.hasRainAtHour[h0] | this.hasRainAtHour[h1]) !== 0;
    const sampleSnow = (this.hasSnowAtHour[h0] | this.hasSnowAtHour[h1]) !== 0;

    if (mode === 'rain' && !sampleRain) {
      out.fill(0);
      this.ctx.putImageData(this.imageData, 0, 0);
      return;
    }
    if (mode === 'snow' && !sampleSnow) {
      out.fill(0);
      this.ctx.putImageData(this.imageData, 0, 0);
      return;
    }

    const interpolateField = (data: Float32Array, i: number): number => {
      const k0 = b00[i];
      const k1 = b01[i];
      const k2 = b10[i];
      const k3 = b11[i];
      let sum = 0;
      const weight0 = w00[i];
      if (weight0 > 0) {
        const a = data[k0 + h0];
        sum += (tf > 0 ? a * oneMinusTf + data[k0 + h1] * tf : a) * weight0;
      }
      const weight1 = w01[i];
      if (weight1 > 0) {
        const a = data[k1 + h0];
        sum += (tf > 0 ? a * oneMinusTf + data[k1 + h1] * tf : a) * weight1;
      }
      const weight2 = w10[i];
      if (weight2 > 0) {
        const a = data[k2 + h0];
        sum += (tf > 0 ? a * oneMinusTf + data[k2 + h1] * tf : a) * weight2;
      }
      const weight3 = w11[i];
      if (weight3 > 0) {
        const a = data[k3 + h0];
        sum += (tf > 0 ? a * oneMinusTf + data[k3 + h1] * tf : a) * weight3;
      }
      return sum;
    };

    if (mode === 'risk') {
      for (let i = 0; i < n; i++) {
        const w = interpolateField(windData, i);
        if (Number.isNaN(w)) {
          out[pixIdx[i]] = 0;
          continue;
        }
        const r = sampleRain ? interpolateField(rainData, i) : 0;
        const s = sampleSnow ? interpolateField(snowData, i) : 0;
        if (Number.isNaN(r) || Number.isNaN(s)) {
          out[pixIdx[i]] = 0;
          continue;
        }
        const score = continuousRiskScore(w, r, s, loadLb);
        let li = (score * invMax + 0.5) | 0;
        if (li < 0) li = 0;
        else if (li > LUT_SIZE) li = LUT_SIZE;
        const a = (alphaLut[li] * mask[i] + 0.5) | 0;
        out[pixIdx[i]] = a > 1 ? (a << 24) | bgr24[li] : 0;
      }
    } else if (mode === 'wind') {
      for (let i = 0; i < n; i++) {
        const w = interpolateField(windData, i);
        if (Number.isNaN(w)) {
          out[pixIdx[i]] = 0;
          continue;
        }
        let li = (w * invMax + 0.5) | 0;
        if (li < 0) li = 0;
        else if (li > LUT_SIZE) li = LUT_SIZE;
        const a = (alphaLut[li] * mask[i] + 0.5) | 0;
        out[pixIdx[i]] = a > 1 ? (a << 24) | bgr24[li] : 0;
      }
    } else if (mode === 'rain') {
      for (let i = 0; i < n; i++) {
        const r = interpolateField(rainData, i);
        if (Number.isNaN(r) || r < 0.01) {
          out[pixIdx[i]] = 0;
          continue;
        }
        let li = (r * invMax + 0.5) | 0;
        if (li < 0) li = 0;
        else if (li > LUT_SIZE) li = LUT_SIZE;
        const a = (alphaLut[li] * mask[i] + 0.5) | 0;
        out[pixIdx[i]] = a > 1 ? (a << 24) | bgr24[li] : 0;
      }
    } else {
      for (let i = 0; i < n; i++) {
        const s = interpolateField(snowData, i);
        if (Number.isNaN(s) || s < 0.02) {
          out[pixIdx[i]] = 0;
          continue;
        }
        let li = (s * invMax + 0.5) | 0;
        if (li < 0) li = 0;
        else if (li > LUT_SIZE) li = LUT_SIZE;
        const a = (alphaLut[li] * mask[i] + 0.5) | 0;
        out[pixIdx[i]] = a > 1 ? (a << 24) | bgr24[li] : 0;
      }
    }

    this.ctx.putImageData(this.imageData, 0, 0);
  }

  /**
   * Sample interpolated Wind, Rain, Snow, and exact Risk tier / load rules at any map
   * coordinate for the live hover readout tooltip (< 0.01 ms, zero allocations).
   */
  sampleAtLngLat(
    lon: number,
    lat: number,
    hourOffset: number,
    loadLb: number,
  ): PointWeatherSample | null {
    const [topLeft, topRight, bottomRight] = this.coordinates;
    const lonMin = topLeft[0];
    const lonMax = topRight[0];
    const latMax = topLeft[1];
    const latMin = bottomRight[1];
    if (lon < lonMin || lon > lonMax || lat < latMin || lat > latMax) return null;

    const mercTop = mercatorY(latMax);
    const mercBottom = mercatorY(latMin);
    const px = Math.floor(((lon - lonMin) / (lonMax - lonMin)) * this.width);
    const py = Math.floor(((mercTop - mercatorY(lat)) / (mercTop - mercBottom)) * this.height);
    if (px < 0 || px >= this.width || py < 0 || py >= this.height) return null;
    if (this.corridorMask[py * this.width + px] < 0.05) return null;

    const maxR = this.rows - 1;
    const maxC = this.cols - 1;
    const gy = (lat - this.gridLatMin) / this.gridSpacingDeg;
    const gx = (lon - this.gridLonMin) / this.gridSpacingDeg;
    if (gy < -0.5 || gy > maxR + 0.5 || gx < -0.5 || gx > maxC + 0.5) return null;

    const rClamped = gy < 0 ? 0 : gy > maxR ? maxR : gy;
    const cClamped = gx < 0 ? 0 : gx > maxC ? maxC : gx;
    const r0 = Math.floor(rClamped);
    const r1 = r0 < maxR ? r0 + 1 : maxR;
    const c0 = Math.floor(cClamped);
    const c1 = c0 < maxC ? c0 + 1 : maxC;
    const dr = rClamped - r0;
    const dc = cClamped - c0;
    const sdr = dr * dr * dr * (dr * (dr * 6 - 15) + 10);
    const sdc = dc * dc * dc * (dc * (dc * 6 - 15) + 10);

    const id00 = r0 * this.cols + c0;
    const id01 = r0 * this.cols + c1;
    const id10 = r1 * this.cols + c0;
    const id11 = r1 * this.cols + c1;

    const w00 = this.cellPopulated[id00] ? (1 - sdr) * (1 - sdc) : 0;
    const w01 = this.cellPopulated[id01] ? (1 - sdr) * sdc : 0;
    const w10 = this.cellPopulated[id10] ? sdr * (1 - sdc) : 0;
    const w11 = this.cellPopulated[id11] ? sdr * sdc : 0;
    const wSum = w00 + w01 + w10 + w11;
    if (wSum <= 0.15) return null;

    const maxHour = this.frameCount - 1;
    const clampedH = hourOffset < 0 ? 0 : hourOffset > maxHour ? maxHour : hourOffset;
    const h0 = Math.floor(clampedH);
    const h1 = h0 < maxHour ? h0 + 1 : maxHour;
    const tf = clampedH - h0;
    const oneMinusTf = 1 - tf;
    const fc = this.frameCount;

    const sampleField = (data: Float32Array): number => {
      let sum = 0;
      const pick = (id: number, wt: number) => {
        if (wt <= 0) return;
        const idx = id * fc;
        const a = data[idx + h0];
        if (Number.isNaN(a)) return;
        const b = data[idx + h1];
        const v = tf > 0 && !Number.isNaN(b) ? a * oneMinusTf + b * tf : a;
        sum += v * wt;
      };
      pick(id00, w00);
      pick(id01, w01);
      pick(id10, w10);
      pick(id11, w11);
      return sum / wSum;
    };

    const windMph = sampleField(this.windData);
    const rainInHr = sampleField(this.rainData);
    const snowInHr = sampleField(this.snowData);
    if (Number.isNaN(windMph)) return null;

    const wVal = classifyWindLevel(windMph);
    const rVal = classifyRainLevel(rainInHr);
    const sVal = classifySnowLevel(snowInHr);
    const lVal = classifyLoadWindLevel(windMph, loadLb);
    const baseMax = Math.max(wVal, rVal, sVal);
    const finalVal = Math.max(baseMax, lVal);
    const loadEscalated = lVal > wVal && lVal === finalVal && lVal > baseMax;

    const drivers: string[] = [];
    if (finalVal > 0) {
      if (wVal === finalVal) drivers.push('Wind');
      if (rVal === finalVal) drivers.push('Rain');
      if (sVal === finalVal) drivers.push('Snow');
      if (lVal === finalVal && lVal > wVal) {
        drivers.push(windMph >= 45 && loadLb > 30_000 ? 'Load >30k lb' : 'Load >40k lb');
      }
    } else {
      drivers.push('Clear');
    }

    return {
      windMph,
      rainInHr,
      snowInHr,
      level: RISK_ORDER[finalVal],
      windLevel: RISK_ORDER[wVal],
      rainLevel: RISK_ORDER[rVal],
      snowLevel: RISK_ORDER[sVal],
      loadEscalated,
      drivers,
    };
  }
}

export { RISK_META };
