import type { SearchHit } from "./Catalog";

export function decodeLeaf(bytes: Uint8Array, expectedPage: number): {
    datasetId: string;
    revision: string;
    page: number;
    data: { rows: { term: string; hit: SearchHit }[] };
};
export function inflateLeaf(buffer: ArrayBuffer, signal: AbortSignal): Promise<Uint8Array>;
