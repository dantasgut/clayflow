import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import piecesSource from '../../gpu/wgsl/kernels/body_pieces.wgsl?raw';
import { SoftBodyRangeSchema } from '../energy/schemas';
import { componentLabel } from './componentLabel';

/** O contador de estouro dos pedaços (spec 045, T091): o maior número de pedaços visto acima do teto de um corpo. */
export const PiecesOverflowSchema = new StructSchema('PiecesOverflow', {
    pieces: FieldType.atomicU32,
});

const work = (name: string, type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: 'read_write' },
        type,
        frequency: 'stage',
        provider: 'private',
    });

/**
 * Os buffers dos pedaços, comuns às instâncias (a peça de trabalho do estágio os liga): o rótulo de cada partícula e a
 * cópia dele (a rotulagem comum, `component_label.wgsl`), as ligações rompidas que a última numeração viu por faixa, e
 * o contador de estouro.
 */
export const piecesResources = Object.freeze({
    labels: work('pc_labels', { wgsl: 'atomic<u32>', array: true }),
    before: work('pc_before', { wgsl: 'u32', array: true }),
    seen: work('pc_seen', { wgsl: 'u32', array: true }),
    overflow: work('pc_overflow', { schema: PiecesOverflowSchema }),
});

const P = piecesResources;

/** A rotulagem dos pedaços: a mesma conta das ilhas dos corpos rígidos, sobre os rótulos das partículas. */
const pcLabel = componentLabel('pc', P.labels, P.before);

/** Um solver cujos corpos partem: as partículas, as faixas e as ligações dele (`pieces_bond_*`). */
export interface PiecesSpec {
    readonly key: string;
    readonly particles: WgslResource;
    readonly ranges: WgslResource;
    /** A condição (WGSL, sobre a faixa `r`) dos corpos deste solver. */
    readonly filter: string;
    /** O módulo das ligações do solver (`pieces_bond_count`, `pieces_bond_broken`, `pieces_bond_link`). */
    readonly bonds: WgslModule;
}

/** Monta o kernel dos pedaços de um solver (`body_pieces.wgsl`). */
export function piecesKernel(spec: PiecesSpec): PipelineDescriptor {
    const entry = `pc_${spec.key}_main`;
    const module = wgslModule({
        name: `body_pieces_${spec.key}`,
        source: piecesSource
            .replaceAll('{{PARTICLES}}', spec.particles.name)
            .replaceAll('{{RANGES}}', spec.ranges.name)
            .replaceAll('{{FILTER}}', spec.filter)
            .replaceAll('{{ENTRY}}', entry),
        requires: [
            spec.particles,
            spec.ranges,
            P.labels,
            P.before,
            P.seen,
            P.overflow,
            pcLabel,
            spec.bonds,
        ],
        structs: [SoftBodyRangeSchema, PiecesOverflowSchema],
    });
    return { id: `pc_${spec.key}`, role: 'compute', shader: module, entryPoints: [entry] };
}

/** O módulo das ligações de um solver: a fonte e o que ela lê. */
export function piecesBonds(
    key: string,
    source: string,
    requires: readonly WgslModule[],
    structs: readonly StructSchema[],
): WgslModule {
    return wgslModule({
        name: `body_pieces_bonds_${key}`,
        source,
        requires: [...requires, pcLabel],
        structs: [SoftBodyRangeSchema, ...structs],
    });
}
