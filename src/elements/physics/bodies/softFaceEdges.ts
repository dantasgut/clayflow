import type { World } from '../../../scene/world/World';
import { SoftBody, type SoftBodyAlgorithm } from './SoftBody';

/**
 * A menor e a maior aresta de repouso dos triângulos de autocontato dos corpos moles do algoritmo `algorithm` na cena
 * (spec 046, T075): a espessura e a célula do autocontato do solver. Por evento (a entrada e a saída de corpos).
 */
export function softFaceEdges(world: World, algorithm: SoftBodyAlgorithm): [number, number] {
    let lo = Infinity;
    let hi = 0;
    for (const record of world.allRecords())
        for (const r of record.resources)
            if (r instanceof SoftBody && r.algorithm === algorithm && r.faceCount > 0) {
                lo = Math.min(lo, r.faceEdges[0]);
                hi = Math.max(hi, r.faceEdges[1]);
            }
    return [Number.isFinite(lo) ? lo : 0, hi];
}
