// The checkpoint store (docs/06-checkpoints.md). Owned by work package M3 (docs/13-milestones.md).
export { PagedCheckpointStore, LEAF_PAGES, LEAF_BYTES } from './store.ts';
export type { CheckpointStoreOptions, StoreStats, TakeReport, RestoreReport, RestoreStrategy, CheckpointInfo } from './store.ts';
export { PAGE_SIZE, DEFAULT_SLAB_BYTES } from './slabs.ts';
