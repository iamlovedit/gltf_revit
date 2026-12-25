import * as THREE from "three";

// A face casts a convex volume behind it. The entire candidate box must be
// strictly inside one such volume. We never use a tile's bounds as an occluder.
type Face = THREE.Vector3[];
export interface OcclusionSource {
    box: THREE.Box3;
    faces: Face[];
    score: number;
    releaseFaces(): void;
}

// Collect actual triangles. Two consecutive triangles can form a single convex
// patch only if they share an oppositely oriented diagonal and form a parallelogram.
export function opaqueFaces(positions: THREE.BufferAttribute, index: THREE.BufferAttribute | null,
    offset: number, count: number): Face[] {
    if (count > 192) return [];
    const point = (i:number) => new THREE.Vector3().fromBufferAttribute(positions,offset+(index ? index.getX(i) : i));
    const result: Face[] = [];
    for (let i=0; i+2<count; i+=3) {
        let face = [point(i),point(i+1),point(i+2)];
        if (i+5<count) {
            const next = [point(i+3),point(i+4),point(i+5)];
            for (let j=0;j<3;j++) {
                const a = face[j], b = face[(j+1)%3], c = face[(j+2)%3];
                const k = next.findIndex(p=>p.equals(c));
                if (k<0 || !next[(k+1)%3].equals(b)) continue;
                const d = next[(k+2)%3];
                if (!a.clone().add(d).equals(b.clone().add(c))) continue;
                face = [a,b,d,c];
                i+=3;
                break;
            }
        }
        result.push(face);
    }
    return result;
}

const MAX_SOURCES = 8;
const MAX_VOLUMES = 20;
const margin = .0005;

export class Occlusion {
    private closest: OcclusionSource[] = [];
    private previous: OcclusionSource[] = [];
    private volumes: THREE.Plane[][] = [];
    private used = 0;
    private eye = new THREE.Vector3();
    private forward = new THREE.Vector3();
    private temp = new THREE.Vector3();

    begin(camera: THREE.Camera, origin: THREE.Vector3) {
        this.closest.length = this.used = 0;
        this.eye.copy(camera.position).sub(origin);
        camera.getWorldDirection(this.forward);
    }

    consider(source: OcclusionSource) {
        const distance = source.box.distanceToPoint(this.eye);
        source.score = source.box.getSize(this.temp).lengthSq() / (.01 + distance*distance);
        const sorted = this.closest;
        let pos = sorted.length;
        while (pos && sorted[pos-1].score < source.score) pos--;
        if (pos>=MAX_SOURCES) return;
        sorted.splice(pos,0,source);
        if (sorted.length>MAX_SOURCES) sorted.pop();
    }

    build(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
        for (const source of this.previous) if (!this.closest.includes(source)) source.releaseFaces();
        this.previous = this.closest.slice();
        const perspective = camera instanceof THREE.PerspectiveCamera;
        // A perspective face further from the eye than every point of the near
        // plane cannot be clipped on any ray to a visible target behind it.
        const p = camera.projectionMatrix.elements;
        const near = camera.near*Math.hypot(1,(1+Math.abs(p[8]))/p[0],(1+Math.abs(p[9]))/p[5]);
        for (const source of this.closest) for (const face of source.faces) {
            const planes = this.volumes[this.used] ??= Array.from({length:5},()=>new THREE.Plane());
            const front = planes[0].setFromCoplanarPoints(face[0],face[1],face[2]);
            // Use front-facing, depth-writing geometry only. Degenerate faces,
            // near-plane intersections and uncertain boundaries stay visible.
            if (perspective) {
                if (!(front.distanceToPoint(this.eye)>near+margin)) continue;
            } else if (!(front.normal.dot(this.forward)<-1e-6) ||
                face.some(v=>this.temp.subVectors(v,this.eye).dot(this.forward)<=camera.near+margin)) continue;
            let valid = true;
            for (let i=0;i<face.length;i++) {
                const a=face[i], b=face[(i+1)%face.length];
                const edge = planes[i+1].setFromCoplanarPoints(a,b,
                    perspective ? this.eye : this.temp.copy(a).sub(this.forward));
                const side = edge.distanceToPoint(face[(i+2)%face.length]);
                if (!(Math.abs(side)>margin)) { valid=false; break; }
                if (side>0) edge.negate();
            }
            if (!valid) continue;
            if (face.length===3) planes[4].copy(front);
            if (++this.used===MAX_VOLUMES) return;
        }
    }

    hidden(box: THREE.Box3) {
        const {min,max} = box;
        outer: for (let i=0;i<this.used;i++) {
            for (const plane of this.volumes[i]) {
                const {x,y,z} = plane.normal;
                // Farthest corner along the normal. Touching the plane is visible.
                const d = x*(x>0?max.x:min.x)+y*(y>0?max.y:min.y)+z*(z>0?max.z:min.z)+plane.constant;
                if (!(d < -margin)) continue outer;
            }
            return true;
        }
        return false;
    }
}
