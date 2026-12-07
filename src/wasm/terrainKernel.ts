import { TERRAIN_WASM_BASE64 } from './terrainKernel.wasm';
import type { Terrain } from '../world/heightmap';
import type { Noise2 } from '../world/noise';

interface Exports {
  memory: WebAssembly.Memory;
  alloc(bytes: number): number;
  init(dem: number, w: number, h: number, mpp: number, routeDist: number,
    dPerm: number, dGx: number, dGy: number, cPerm: number, cGx: number, cGy: number): void;
  demAt(x: number, z: number): number;
  detailAt(x: number, z: number): number;
  buildGrid(x0: number, z0: number, d: number, n: number, detailed: number, pos: number, nor: number, col: number, heights: number): number;
}

export interface ChunkGrid {
  pos: Float32Array;
  nor: Float32Array;
  col: Float32Array;
  heights: Float32Array;
}

function decode(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * The terrain mesher's inner loop in WebAssembly (wasm/terrain.c): DEM sampling,
 * procedural detail, normals, colour and relief shading for a whole chunk grid in one
 * call. It holds its own copy of the DEM, the route-distance mask and the noise tables.
 */
export class TerrainKernel {
  private scratch = { ptr: 0, verts: 0 };

  private constructor(private x: Exports) {}

  static async create(terrain: Terrain, colorNoise: Noise2): Promise<TerrainKernel> {
    const { instance } = await WebAssembly.instantiate(decode(TERRAIN_WASM_BASE64), {});
    return TerrainKernel.setup(instance.exports as unknown as Exports, terrain, colorNoise);
  }

  /** Synchronous variant for tests and workers (main-thread browsers cap sync compiles). */
  static createSync(terrain: Terrain, colorNoise: Noise2): TerrainKernel {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(decode(TERRAIN_WASM_BASE64)), {});
    return TerrainKernel.setup(instance.exports as unknown as Exports, terrain, colorNoise);
  }

  private static setup(x: Exports, terrain: Terrain, colorNoise: Noise2): TerrainKernel {
    const copy = <T extends Uint8Array | Uint16Array | Float32Array>(src: T): number => {
      const ptr = x.alloc(src.byteLength);
      if (!ptr) throw new Error('terrain kernel: out of memory');
      new Uint8Array(x.memory.buffer, ptr, src.byteLength).set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength));
      return ptr;
    };
    const { dem, routeDist, detailNoise } = terrain.kernelInputs();
    const d = detailNoise.tables(), c = colorNoise.tables();
    x.init(copy(dem), terrain.width, terrain.height, terrain.mpp, copy(routeDist),
      copy(d.perm), copy(d.gx), copy(d.gy), copy(c.perm), copy(c.gx), copy(c.gy));
    return new TerrainKernel(x);
  }

  demAt(x: number, z: number) {
    return this.x.demAt(x, z);
  }
  detailAt(x: number, z: number) {
    return this.x.detailAt(x, z);
  }

  /** Build an n*n vertex grid. The returned arrays are fresh copies. */
  buildGrid(x0: number, z0: number, d: number, n: number, detailed: boolean): ChunkGrid {
    const verts = n * n;
    if (verts > this.scratch.verts) {
      // Bump allocator: grow only, reuse the largest block.
      this.scratch = { ptr: this.x.alloc(verts * 40), verts };
      if (!this.scratch.ptr) throw new Error('terrain kernel: out of memory');
    }
    const p = this.scratch.ptr;
    const pos = p, nor = p + verts * 12, col = p + verts * 24, hts = p + verts * 36;
    this.x.buildGrid(x0, z0, d, n, detailed ? 1 : 0, pos, nor, col, hts);
    const buf = this.x.memory.buffer;
    return {
      pos: new Float32Array(buf, pos, verts * 3).slice(),
      nor: new Float32Array(buf, nor, verts * 3).slice(),
      col: new Float32Array(buf, col, verts * 3).slice(),
      heights: new Float32Array(buf, hts, verts).slice(),
    };
  }
}
