import type { ChunkGrid, KernelData } from './terrainKernel';

/**
 * A few workers, each with its own WebAssembly terrain kernel, that build chunk grids off
 * the main thread so walking into new terrain never stalls a frame.
 */
export class MeshWorkerPool {
  private workers: { w: Worker; busy: number }[] = [];
  private next = 1;
  private waiting = new Map<number, { resolve: (g: ChunkGrid) => void; reject: (e: unknown) => void; worker: number }>();
  private readonly perWorker = 2;

  constructor(makeWorker: () => Worker, data: KernelData, count: number) {
    for (let i = 0; i < count; i++) {
      const w = makeWorker();
      w.postMessage({ type: 'init', data });
      w.onmessage = (e) => {
        const p = this.waiting.get(e.data.id);
        if (!p) return;
        this.waiting.delete(e.data.id);
        this.workers[p.worker].busy--;
        if (e.data.error) p.reject(new Error(e.data.error));
        else p.resolve(e.data.grid as ChunkGrid);
      };
      w.onerror = (e) => console.warn('terrain mesh worker error', e.message);
      this.workers.push({ w, busy: 0 });
    }
  }

  hasCapacity() {
    return this.workers.some((w) => w.busy < this.perWorker);
  }

  build(x0: number, z0: number, d: number, n: number, detailed: boolean): Promise<ChunkGrid> {
    let wi = 0;
    for (let i = 1; i < this.workers.length; i++) if (this.workers[i].busy < this.workers[wi].busy) wi = i;
    const id = this.next++;
    this.workers[wi].busy++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, worker: wi });
      this.workers[wi].w.postMessage({ type: 'build', id, x0, z0, d, n, detailed });
    });
  }
}
