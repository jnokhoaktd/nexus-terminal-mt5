/**
 * Fixed-capacity ring buffers backed by typed arrays.
 * Writers (WebSocket handlers) push at network rate; readers (Canvas rAF loops) iterate
 * at 60 FPS without allocating, so GC never stalls the render loop.
 */
export class RingBuffer {
  readonly capacity: number;
  readonly data: Float64Array;
  private head = 0;
  private count = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.data = new Float64Array(capacity);
  }

  push(v: number): void {
    this.data[this.head] = v;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  get length(): number {
    return this.count;
  }

  /** i = 0 is the oldest retained element. */
  get(i: number): number {
    const start = (this.head - this.count + this.capacity) % this.capacity;
    return this.data[(start + i) % this.capacity];
  }

  last(offset = 0): number {
    return this.data[(this.head - 1 - offset + this.capacity * 2) % this.capacity];
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }
}

/**
 * Struct-of-arrays ring buffer: several parallel numeric columns sharing one cursor.
 * Used for trades (time, price, qty, side) and depth history snapshots.
 */
export class ColumnRing<K extends string> {
  readonly capacity: number;
  readonly cols: Record<K, Float64Array>;
  private head = 0;
  private count = 0;
  /** Monotonic write counter (lets readers detect new rows cheaply). */
  version = 0;

  constructor(capacity: number, keys: readonly K[]) {
    this.capacity = capacity;
    this.cols = {} as Record<K, Float64Array>;
    for (const k of keys) this.cols[k] = new Float64Array(capacity);
  }

  push(row: Record<K, number>): void {
    for (const k in this.cols) this.cols[k][this.head] = row[k];
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
    this.version++;
  }

  get length(): number {
    return this.count;
  }

  /** Physical index of logical row i (0 = oldest). */
  idx(i: number): number {
    return (this.head - this.count + i + this.capacity * 2) % this.capacity;
  }

  /** Physical index counting back from newest (0 = newest). */
  idxFromEnd(i: number): number {
    return (this.head - 1 - i + this.capacity * 2) % this.capacity;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
    this.version++;
  }
}
