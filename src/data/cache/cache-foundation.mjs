// Shared acceleration foundation below the four semantic File/Cache pairs.
// It owns request timing and cache receipts; FileBlockStore has its own owner.
export class CacheFoundationSession {
  #openedAt = null;

  #closedAt = null;

  #receipts = new Map();

  constructor({ root } = {}) {
    this.root = root;
    this.#openedAt = performance.now();
  }

  addReceipt(receipt) {
    if (!receipt?.owner) return;
    this.#receipts.set(receipt.owner, {
      owner: receipt.owner,
      state: receipt.state ?? 'unknown',
      ...((receipt.file_count ?? receipt.file_block_count) == null ? {} : { fileCount: receipt.file_count ?? receipt.file_block_count }),
    });
  }

  addReceiptFromBuild(receipts = []) {
    for (const receipt of receipts) this.addReceipt(receipt);
  }

  summary() {
    const owners = [...this.#receipts.values()].filter((receipt) => receipt.state !== 'producer').sort((left, right) => left.owner.localeCompare(right.owner));
    const counts = {
      fresh: 0, rebuilt: 0, fallback: 0, unavailable: 0, unknown: 0,
    };
    for (const receipt of owners) counts[receipt.state] = (counts[receipt.state] ?? 0) + 1;
    return {
      object: 'CacheReceipt',
      root: this.root,
      owners,
      counts,
      elapsedMs: this.#openedAt == null ? 0 : Math.max(0, Math.round((this.#closedAt ?? performance.now()) - this.#openedAt)),
      contract: 'latest FileBlock cache state; source evidence remains live',
    };
  }

  close() {
    if (this.#closedAt !== null) return;
    this.#closedAt = performance.now();
  }
}
