import { FieldType } from '../../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { poolArenaReader } from '../../../scene/shaders/poolArena';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { FieldFunction } from '../../extension/FieldFunction';
import { positionBlock } from '../../gpu/shaders/math';
import type { GasVolume } from '../../particles/gas/GasVolume';

/**
 * Um nó da grade de um campo de gás (pool `GasFieldGrid`, na arena da GPU): a velocidade (m/s) e a densidade da
 * fumaça do gás ali, amostradas do estado do `GasVolume` pelo estágio `VolumeFieldFlow` — os nós de cada campo,
 * contíguos.
 */
export const GasFieldGridSchema = new StructSchema('GasFieldGrid', {
    velocity: FieldType.vec3f,
    density: FieldType.f32,
});

/** A leitura da grade dos campos de gás pela arena da GPU (`gas_field_grid[i]`). */
export const gasFieldGrid = poolArenaReader({
    name: 'gas_field_grid',
    pool: GasFieldGridSchema.name,
    schema: GasFieldGridSchema,
    arena: 'gpu',
});

/** O que a função do campo de gás usa: a grade e a posição em duas partes. */
const gasFieldModule = wgslModule({
    name: 'gas_field',
    source: `// O campo de gás (spec 047, T061): a velocidade do gás pela arena da GPU.
`,
    requires: [gasFieldGrid, positionBlock],
    structs: [GasFieldGridSchema],
});

/**
 * A função do campo: a aceleração que leva a velocidade de quem está no ponto à do gás ali (a interpolação trilinear
 * dos oito nós em volta), no ritmo do arrasto. Fora da caixa do volume, ou antes de a grade ser copiada (`ready` 0),
 * nada.
 */
const GAS_FIELD_CODE = `
fn field_fn(x: WorldPoint, v: vec3f, time: f32, body: FieldBody, data: FieldFnParams) -> vec3f {
    if (data.ready == 0u) { return vec3f(0.0); }
    let n = data.size;
    let last = vec3f(n - vec3u(1u));
    let q = relative_point(x.block, x.local, data.block, data.center);
    let u = (q / (2.0 * data.extent) + 0.5) * last;
    if (any(u < vec3f(0.0)) || any(u > last)) { return vec3f(0.0); }
    let cell = min(vec3u(floor(u)), n - vec3u(2u));
    let f = u - vec3f(cell);
    var wind = vec3f(0.0);
    for (var k = 0u; k < 8u; k++) {
        let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
        let c = cell + o;
        let t = mix(vec3f(1.0) - f, f, vec3f(o));
        wind += gas_field_grid[data.first + c.x + n.x * (c.y + n.y * c.z)].velocity * (t.x * t.y * t.z);
    }
    return data.drag * (wind - v);
}`;

/** Opções de um `GasField`. */
export interface GasFieldOptions {
    /** O volume de gás lido. */
    readonly gas: GasVolume;
    /**
     * O arrasto (1/s): a velocidade de quem está no gás chega à dele em 1/arrasto segundos. Com o passo da física em
     * 1/60 s, até 60. Padrão 10.
     */
    readonly drag?: number;
    /**
     * Os nós por eixo da grade em que a velocidade do gás é amostrada para o campo (cobrem a caixa de ponta a ponta).
     * Padrão: os da grade do volume de névoa do gás.
     */
    readonly size?: readonly [number, number, number];
}

/**
 * O gás lido como campo de força (spec 047, US3, T061): dentro da caixa de um `GasVolume`, tudo o que os campos de
 * força movem (as partículas de efeito, os corpos, os fluidos) é arrastado pela velocidade do gás — as partículas viram
 * traçadores: fagulhas e cinzas que sobem com a fumaça e giram nos redemoinhos. Com um `ParticleDeposit` no mesmo gás,
 * fecha o ciclo: as partículas alimentam o gás e o gás as carrega. A velocidade lida é a do passo anterior do gás (uma
 * cópia feita no começo da física). Uma entidade própria: `world.insert(new GasField({ gas }))`.
 */
export class GasField extends FieldFunction {
    /** O volume de gás lido. */
    readonly gas: GasVolume;
    /** Os nós por eixo da grade do campo. */
    readonly size: readonly [number, number, number];

    constructor(options: GasFieldOptions) {
        const size =
            options.size
            ?? (options.gas.volume.data.gridSize.slice(0, 3) as [number, number, number]);
        if (!size.every((n) => Number.isInteger(n) && n >= 2))
            throw new RangeError('GasField: a grade do campo pede ao menos 2 nós por eixo.');
        const drag = options.drag ?? 10;
        if (!(Number.isFinite(drag) && drag >= 0))
            throw new RangeError(`GasField: drag ${drag} deve ser ≥ 0.`);
        super({
            code: GAS_FIELD_CODE,
            params: {
                // O lugar da grade no pool e se ela já foi copiada (escritos pelo estágio do campo).
                first: 'u32',
                ready: 'u32',
                size: 'vec3u',
                // O centro da caixa do gás em duas partes e as meias-medidas dela.
                block: 'vec3i',
                center: 'vec3f',
                extent: 'vec3f',
                drag: 'f32',
            },
            values: { drag },
            requires: [gasFieldModule],
        });
        this.gas = options.gas;
        this.size = [size[0], size[1], size[2]];
    }

    /** Os nós da grade do campo. */
    get nodes(): number {
        return this.size[0] * this.size[1] * this.size[2];
    }

    /** O registro dos parâmetros e os nós da grade no pool dos campos de gás (escritos na GPU). */
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            ...super.getDescriptors(),
            {
                id: 'grid',
                role: 'storage-rw',
                schema: GasFieldGridSchema,
                storage: 'pool',
                upload: 'never',
                count: this.nodes,
            },
        ];
    }
}
