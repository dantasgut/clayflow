import type { Frame, StorageBufferSpec, UniformBufferSpec } from '../../../scene/contracts/gpu';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { AttributeDomain, AttributeLayout } from '../../../scene/graph/AttributeLayout';
import type { SetNodeContext } from '../../../scene/graph/SetNode';
import { bindPoints, type BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { setCount } from '../../gpu/compute/shaders';
import { setCommon, setResources as R } from './shaders';
import type { SetNodeKernels } from './SetNodeKernels';

// O mapa de origem e o transporte dos atributos (spec 049, D3): o nó que muda a quantidade de elementos (juntar, apagar,
// subdividir, converter em pontos, distribuir) escreve, para cada elemento novo, de onde ele veio — até três elementos
// da entrada, com pesos —, e um programa gerado do layout do grafo leva todos os atributos do domínio pelo mapa. O nó
// não conhece os atributos.

/**
 * A origem de um elemento novo: os elementos `a`, `b` e `c` da entrada `source` (0 ou 1) com os pesos `wa`, `wb` e
 * `wc`. Os atributos de número, vetor e cor são a soma pesada; os inteiros e os de verdadeiro ou falso são os de `a`.
 */
export const SetOriginSchema = new StructSchema('SetOrigin', {
    a: FieldType.u32,
    b: FieldType.u32,
    c: FieldType.u32,
    source: FieldType.u32,
    wa: FieldType.f32,
    wb: FieldType.f32,
    wc: FieldType.f32,
    pad: FieldType.f32,
});

/** Parâmetros do transporte: o registro de contagem dos elementos de saída. */
export const TransferParamsSchema = new StructSchema(
    'TransferParams',
    { elements_slot: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const DOMAINS = ['point', 'face', 'instance'] as const;

const originOut = Object.freeze(
    Object.fromEntries(
        DOMAINS.map((domain) => [
            domain,
            wgslResource({
                name: `${domain}_origin_out`,
                binding: { storage: 'read_write' },
                type: { schema: SetOriginSchema, array: true },
                frequency: 'stage',
                provider: 'private',
            }),
        ]),
    ) as Record<AttributeDomain, WgslResource>,
);

/**
 * O ponto em que o programa de um nó escreve a origem do elemento `i` do domínio: `set_write_<domínio>_origin(i, o)`.
 * Pronto: nada a escrever (sem atributos no domínio).
 */
export const originWrite: Readonly<Record<AttributeDomain, BindablePoint>> = Object.freeze(
    Object.fromEntries(
        DOMAINS.map((domain) => [
            domain,
            Object.freeze({
                name: `set_write_${domain}_origin`,
                ready: wgslModule({
                    name: `set_write_${domain}_origin_ready`,
                    source: `// Sem atributos por ${domain} no grafo: a origem não é guardada (spec 049).\nfn set_write_${domain}_origin(i: u32, o: SetOrigin) {}`,
                    structs: [SetOriginSchema],
                }),
            }),
        ]),
    ) as Record<AttributeDomain, BindablePoint>,
);

const originWriter = Object.freeze(
    Object.fromEntries(
        DOMAINS.map((domain) => [
            domain,
            wgslModule({
                name: `set_write_${domain}_origin_buffer`,
                source: `// A origem do elemento \`i\` (${domain}) no mapa de origem (spec 049).\nfn set_write_${domain}_origin(i: u32, o: SetOrigin) { ${domain}_origin_out[i] = o; }`,
                requires: [originOut[domain]],
                structs: [SetOriginSchema],
            }),
        ]),
    ) as Record<AttributeDomain, WgslModule>,
);

const transferParams = wgslResource({
    name: 'transfer',
    binding: { uniform: true },
    type: { schema: TransferParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

const transferOrigin = wgslResource({
    name: 'transfer_origin',
    binding: { storage: 'read' },
    type: { schema: SetOriginSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

interface TransferKernel {
    readonly shader: WgslModule;
    readonly sources: readonly WgslResource[];
    readonly out: WgslResource;
}

const kernels = new Map<string, TransferKernel>();

/** O programa gerado que leva os atributos do domínio pelo mapa de origem, de `sources` entradas (1 ou 2). */
export function transferKernel(
    layout: AttributeLayout,
    domain: AttributeDomain,
    sources: number,
): TransferKernel | undefined {
    const schema = layout.schema(domain);
    if (schema === undefined) return undefined;
    const key = `${schema.name}:${domain}:${sources}`;
    let kernel = kernels.get(key);
    if (kernel === undefined) {
        const buffer = (name: string, access: 'read' | 'read_write'): WgslResource =>
            wgslResource({
                name,
                binding: { storage: access },
                type: { schema, array: true },
                frequency: 'stage',
                provider: 'private',
            });
        const inputs = Array.from({ length: sources }, (_, k) =>
            buffer(`transfer_in_${k}`, 'read'),
        );
        const out = buffer('transfer_out', 'read_write');
        const mix = (input: string): string[] => [
            `        let x = ${input}[o.a];`,
            `        let y = ${input}[o.b];`,
            `        let z = ${input}[o.c];`,
            ...layout
                .domain(domain)
                .map((a) =>
                    a.type === 'i32' || a.type === 'bool'
                        ? `        r.${a.name} = x.${a.name};`
                        : `        r.${a.name} = x.${a.name} * o.wa + y.${a.name} * o.wb + z.${a.name} * o.wc;`,
                ),
        ];
        const source = [
            `// O transporte dos atributos por ${domain} pelo mapa de origem (spec 049, D3): cada elemento novo recebe a soma`,
            '// pesada dos atributos dos elementos de origem (os inteiros e os de verdadeiro ou falso, os do primeiro). Gerado',
            '// do layout do grafo.',
            '@compute @workgroup_size(SCAN_GROUP)',
            'fn transfer_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
            '    let i = set_invocation(gid, nwg);',
            '    if (i >= set_count_level(transfer.elements_slot, 0u)) { return; }',
            '    let o = transfer_origin[i];',
            `    var r: ${schema.name};`,
            ...(sources === 1
                ? ['    {', ...mix('transfer_in_0'), '    }']
                : [
                      '    if (o.source == 0u) {',
                      ...mix('transfer_in_0'),
                      '    } else {',
                      ...mix('transfer_in_1'),
                      '    }',
                  ]),
            '    transfer_out[i] = r;',
            '}',
        ].join('\n');
        kernel = {
            shader: wgslModule({
                name: `set_transfer_${key.replace(/[^A-Za-z0-9_]/g, '_')}`,
                source,
                requires: [setCommon, setCount, transferParams, transferOrigin, ...inputs, out],
                structs: [TransferParamsSchema, SetOriginSchema, schema],
            }),
            sources: inputs,
            out,
        };
        kernels.set(key, kernel);
    }
    return kernel;
}

interface Lane {
    readonly domain: AttributeDomain;
    readonly origin: StorageBufferSpec;
    readonly params: UniformBufferSpec;
    readonly slot: number;
    readonly kernel: string;
}

/**
 * O transporte dos atributos de um nó que muda a quantidade de elementos (spec 049, D3). Para cada domínio com
 * atributos no grafo, um mapa de origem próprio (uma `SetOrigin` por elemento da saída) e o programa que leva os
 * atributos das entradas `sources` (uma ou duas portas) para a saída `port`. O nó liga o escritor do mapa aos seus
 * programas (`bind`) e grava o transporte depois deles (`record`).
 */
export class OriginTransfer {
    private readonly lanes: Lane[] = [];

    /**
     * @param elements O conjunto de saída de cada domínio transportado (ex.: `{ point: 'vertices', face: 'triangles' }`).
     */
    constructor(
        c: SetNodeContext,
        private readonly k: SetNodeKernels,
        port: string,
        sources: readonly string[],
        elements: Readonly<Partial<Record<AttributeDomain, string>>>,
    ) {
        for (const domain of DOMAINS) {
            const set = elements[domain];
            const out = set === undefined ? undefined : c.attributes('output', port, domain);
            const inputs = sources.map((s) => c.attributes('input', s, domain));
            const kernel = transferKernel(c.layout, domain, sources.length);
            if (set === undefined || out === undefined || kernel === undefined) continue;
            if (inputs.some((b) => b === undefined)) continue;
            const origin = k.storage(`origin_${domain}`, out.capacity * SetOriginSchema.stride);
            const params = k.uniform(`transfer_${domain}`, TransferParamsSchema);
            const name = `transfer_${domain}`;
            k.kernel(name, kernel.shader, 'transfer_main', [
                [transferParams, params],
                [R.countsRead, c.counts],
                [transferOrigin, origin],
                ...kernel.sources.map((r, n) => [r, inputs[n]!.buffer] as const),
                [kernel.out, out.buffer],
            ]);
            this.lanes.push({
                domain,
                origin,
                params,
                slot: c.output(port, set).slot,
                kernel: name,
            });
        }
    }

    /** Os domínios com transporte. */
    get domains(): readonly AttributeDomain[] {
        return this.lanes.map((l) => l.domain);
    }

    /** O programa `shader` com o escritor do mapa de origem dos domínios `domains` ligado, e as fontes dele. */
    bind(
        shader: WgslModule,
        ...domains: readonly AttributeDomain[]
    ): { shader: WgslModule; bindings: (readonly [WgslResource, BindingSource])[] } {
        const points = new Map<BindablePoint, WgslModule>();
        const bindings: (readonly [WgslResource, BindingSource])[] = [];
        for (const lane of this.lanes) {
            if (!domains.includes(lane.domain)) continue;
            points.set(originWrite[lane.domain], originWriter[lane.domain]);
            bindings.push([originOut[lane.domain], lane.origin]);
        }
        return { shader: points.size === 0 ? shader : bindPoints(shader, points), bindings };
    }

    /** Escreve os parâmetros (fora da gravação). */
    update(): void {
        for (const lane of this.lanes)
            this.k.writeTo(lane.params, TransferParamsSchema, { elements_slot: lane.slot });
    }

    /** Grava o transporte de cada domínio (depois dos programas do nó que escrevem o mapa e as contagens). */
    record(frame: Frame, label: string): void {
        for (const lane of this.lanes)
            this.k.indirect(frame, `${label}.transfer.${lane.domain}`, lane.kernel, lane.slot);
    }
}
