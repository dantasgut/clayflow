import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import colorSource from '../../gpu/wgsl/kernels/constraint_color.wgsl?raw';
import { random } from '../../gpu/shaders/math';
import { NONE } from '../../../scene/shaders/engineConstants';
import { colorPick } from '../../gpu/compute/shaders';

/** Quem fornece as restrições ou as faixas: um slot do estágio ou um pool da cena. */
type Provider = { readonly slot: string } | { readonly pool: string };

/** Um tipo de restrição a colorir na GPU (spec 045, T074). */
export interface ColoringSpec {
    /** O nome único da instância (os recursos e o pipeline). */
    readonly key: string;
    /** O registro da restrição e quem o fornece (lido e reescrito em ordem de cor). */
    readonly schema: StructSchema;
    readonly records: Provider;
    /** Os campos dos nós no registro (2 ou 4) e o da cor. */
    readonly nodes: readonly string[];
    readonly color: string;
    /** O registro da faixa dos corpos, quem o fornece, e os campos do começo, de quantas e das cores. */
    readonly rangeSchema: StructSchema;
    readonly ranges: Provider;
    readonly first: string;
    readonly count: string;
    readonly colors: string;
    /** A condição (WGSL, sobre a faixa `r`) dos corpos deste solver. */
    readonly filter: string;
    /** O teto das cores (as do solver: a fila de cores do grupo de trabalho dele). */
    readonly maxColors: number;
}

/** Uma instância: o pipeline e os recursos que o estágio liga aos buffers da peça de trabalho. */
export interface ColoringKernel {
    readonly pipeline: PipelineDescriptor;
    /** O rascunho das restrições (o mesmo registro). */
    readonly scratch: WgslResource;
}

/** As marcas dos nós (a disputa e as cores ocupadas: três palavras por partícula), comuns às instâncias. */
export const coloringMarks = wgslResource({
    name: 'cc_marks',
    binding: { storage: 'read_write' },
    type: { wgsl: 'atomic<u32>', array: true },
    frequency: 'stage',
    provider: 'private',
});

/** Monta a instância do kernel de coloração para um tipo de restrição. */
export function coloringKernel(spec: ColoringSpec): ColoringKernel {
    const records = wgslResource({
        name: `cc_${spec.key}_records`,
        binding: { storage: 'read_write' },
        type: { schema: spec.schema, array: true },
        frequency: 'stage',
        provider: spec.records,
    });
    const ranges = wgslResource({
        name: `cc_${spec.key}_ranges`,
        binding: { storage: 'read_write' },
        type: { schema: spec.rangeSchema, array: true },
        frequency: 'stage',
        provider: spec.ranges,
    });
    const scratch = wgslResource({
        name: `cc_${spec.key}_scratch`,
        binding: { storage: 'read_write' },
        type: { schema: spec.schema, array: true },
        frequency: 'stage',
        provider: 'private',
    });
    const entry = `cc_${spec.key}_main`;
    const source = colorSource
        .replaceAll('{{MAX}}', String(spec.maxColors))
        .replaceAll('{{K}}', String(spec.nodes.length))
        .replaceAll('{{NODES}}', spec.nodes.map((n) => `r.${n}`).join(', '))
        .replaceAll('{{RECORDS}}', records.name)
        .replaceAll('{{SCRATCH}}', scratch.name)
        .replaceAll('{{RANGES}}', ranges.name)
        .replaceAll('{{FIRST}}', spec.first)
        .replaceAll('{{COUNT}}', spec.count)
        .replaceAll('{{COLORS}}', spec.colors)
        .replaceAll('{{COLOR}}', spec.color)
        .replaceAll('{{FILTER}}', spec.filter)
        .replaceAll('{{ENTRY}}', entry);
    const module = wgslModule({
        name: `constraint_color_${spec.key}`,
        source,
        requires: [random, colorPick, NONE.module, records, ranges, scratch, coloringMarks],
        structs: [spec.schema, spec.rangeSchema],
    });
    return {
        pipeline: { id: `cc_${spec.key}`, role: 'compute', shader: module, entryPoints: [entry] },
        scratch,
    };
}
