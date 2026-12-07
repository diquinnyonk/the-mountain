// Terrain meshing worker: holds its own WebAssembly kernel and builds chunk grids on request.
import { TerrainKernel, type KernelData } from './terrainKernel';

let kernel: TerrainKernel | null = null;

(self as unknown as { onmessage: (e: MessageEvent) => void }).onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    kernel = TerrainKernel.fromData(m.data as KernelData);
    return;
  }
  if (m.type === 'build') {
    try {
      const g = kernel!.buildGrid(m.x0, m.z0, m.d, m.n, m.detailed);
      (self as unknown as Worker).postMessage({ id: m.id, grid: g }, [g.pos.buffer, g.nor.buffer, g.col.buffer, g.heights.buffer]);
    } catch (err) {
      (self as unknown as Worker).postMessage({ id: m.id, error: String(err) });
    }
  }
};
