interface PriorityEntry<T> {
  value: T;
  priority: number;
}

/** Higher priorities run first; equal priorities preserve arrival order. */
export class StablePriorityQueue<T> {
  private readonly entries: PriorityEntry<T>[] = [];

  get size(): number {
    return this.entries.length;
  }

  enqueue(value: T, priority = 0): void {
    const entry = { value, priority: Number.isFinite(priority) ? priority : 0 };
    let index = this.entries.length;
    while (index > 0) {
      const previous = this.entries[index - 1];
      if (!previous || previous.priority >= entry.priority) break;
      index -= 1;
    }
    this.entries.splice(index, 0, entry);
  }

  dequeue(): T | undefined {
    return this.entries.shift()?.value;
  }

  remove(value: T): boolean {
    const index = this.entries.findIndex((entry) => entry.value === value);
    if (index < 0) return false;
    this.entries.splice(index, 1);
    return true;
  }
}
