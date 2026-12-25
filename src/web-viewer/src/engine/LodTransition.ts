import { tileParent, type Tile } from "./Catalog";
import type { TileScene } from "./Features";

interface Split {
    parent: TileScene;
    fraction: number;
    last: number;
    // Only needed while merging back to the parent.
    outgoing?: TileScene[];
}

function branches(cut: Set<TileScene>) {
    const result = new Map<Tile,TileScene[]>();
    for (const scene of cut) {
        for (let p = tileParent.get(scene.tile); p; p = tileParent.get(p)) {
            const branch = result.get(p);
            if (branch) branch.push(scene);
            else result.set(p,[scene]);
        }
    }
    return result;
}

// REPLACE remains atomic for picking. The draw list can temporarily retain the old
// cut, with disjoint screen samples assigned to parent and descendants. Reversing
// the wheel reverses the same transition instead of restarting it at an endpoint.
export class LodTransition {
    private splits = new Map<Tile,Split>();
    private previous = new Set<TileScene>();

    constructor(private duration = 180) {}

    get active() { return this.splits.size; }

    clear() {
        this.splits.clear();
        this.previous = new Set();
    }

    draw(current: Set<TileScene>, now: number, immediate = false) {
        const draw = new Set(current);
        if (immediate || !this.duration) this.clear();
        if (this.previous.size && (this.splits.size || current.size !== this.previous.size ||
            [...current].some(s=>!this.previous.has(s)))) {
            const before = branches(this.previous);
            const after = branches(current);
            for (const s of this.previous) {
                if (!after.has(s.tile) || this.splits.has(s.tile)) continue;
                this.splits.set(s.tile,{ parent:s, fraction:0, last:now });
            }
            for (const s of current) {
                const outgoing = before.get(s.tile);
                // A missing sibling can force immediate fallback to a complete parent.
                if (!outgoing || s.tile.refined) continue;
                const split = this.splits.get(s.tile) ?? { parent:s, fraction:1, last:now };
                split.outgoing = outgoing;
                this.splits.set(s.tile,split);
            }
            for (const [tile,split] of this.splits) {
                const refining = after.has(tile);
                if (refining) split.outgoing = undefined;
                if (!refining && (!current.has(split.parent) || tile.refined || !split.outgoing)) {
                    this.splits.delete(tile);
                    continue;
                }
                const delta = Math.max(0,now-split.last)/this.duration;
                split.last = now;
                split.fraction = Math.min(1,Math.max(0,split.fraction + (refining ? delta : -delta)));
                if (split.fraction === (refining ? 1 : 0)) {
                    this.splits.delete(tile);
                    continue;
                }
                draw.add(split.parent);
                if (split.outgoing) for (const s of split.outgoing) draw.add(s);
            }
        }
        this.previous = current;
        const smooth = (x: number) => x*x*(3-2*x);
        for (const scene of draw) {
            let end = 1;
            if (this.active) {
                for (let p = tileParent.get(scene.tile); p; p = tileParent.get(p)) {
                    const parent = this.splits.get(p);
                    if (parent) end *= smooth(parent.fraction);
                }
            }
            const split = this.splits.get(scene.tile);
            scene.coverage.set(split ? end*smooth(split.fraction) : 0,end);
        }
        return draw;
    }
}
