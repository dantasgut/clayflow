import { FieldType } from '../../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { poolArenaReader } from '../../../scene/shaders/poolArena';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { FieldFunction } from '../../extension/FieldFunction';
import { positionBlock } from '../../gpu/shaders/math';
import type { FogVolume } from '../../media/FogVolume';

/**
 * Um nó da grade de um campo de volume (pool `VolumeFieldGrid`, na arena da GPU): a densidade relativa e a temperatura
 * (K) do nó da grade do `FogVolume`, copiadas pelo estágio `VolumeFieldFlow` — os nós de cada campo, contíguos.
 */
export const VolumeFieldGridSchema = new StructSchema('VolumeFieldGrid', {
    density: FieldType.f32,
    temperature: FieldType.f32,
});

/** A leitura da grade dos campos de volume pela arena da GPU (`volume_field_grid[i]`). */
export const volumeFieldGrid = poolArenaReader({
    name: 'volume_field_grid',
    pool: VolumeFieldGridSchema.name,
    schema: VolumeFieldGridSchema,
    arena: 'gpu',
});

/** O que a função do campo de volume usa: a grade e a posição em duas partes. */
const volumeFieldModule = wgslModule({
    name: 'volume_field',
    source: `// O campo de volume (spec 047, T050): a grade do volume pela arena da GPU.
`,
    requires: [volumeFieldGrid, positionBlock],
    structs: [VolumeFieldGridSchema],
});

/**
 * A função do campo: a aceleração no ponto pela grade do volume — contra o gradiente da densidade (o gradiente exato da
 * interpolação trilinear dos oito nós em volta) e, pela temperatura média deles pelo peso da densidade, para cima. Fora
 * da caixa do volume, ou antes de a grade ser copiada (`ready` 0), nada.
 */
const VOLUME_FIELD_CODE = `
fn field_fn(x: WorldPoint, v: vec3f, time: f32, body: FieldBody, data: FieldFnParams) -> vec3f {
    if (data.ready == 0u) { return vec3f(0.0); }
    let n = data.size;
    let last = vec3f(n - vec3u(1u));
    let q = relative_point(x.block, x.local, data.block, data.center);
    let u = (q / (2.0 * data.extent) + 0.5) * last;
    if (any(u < vec3f(0.0)) || any(u > last)) { return vec3f(0.0); }
    let cell = min(vec3u(floor(u)), n - vec3u(2u));
    let f = u - vec3f(cell);
    var gradient = vec3f(0.0);
    var heat = 0.0;
    var weight = 0.0;
    for (var k = 0u; k < 8u; k++) {
        let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
        let c = cell + o;
        let node = volume_field_grid[data.first + c.x + n.x * (c.y + n.y * c.z)];
        let t = mix(vec3f(1.0) - f, f, vec3f(o));
        let side = vec3f(o) * 2.0 - 1.0;
        gradient += node.density * side * vec3f(t.y * t.z, t.x * t.z, t.x * t.y);
        let w = t.x * t.y * t.z * max(node.density, 0.0);
        heat += w * node.temperature;
        weight += w;
    }
    // O gradiente em unidades da grade → por metro.
    var a = -data.strength * gradient * last / (2.0 * data.extent);
    if (weight > 0.0) { a.y += data.lift * max(heat / weight - data.ambient, 0.0); }
    return a;
}`;

/** Opções de um `VolumeField`. */
export interface VolumeFieldOptions {
    /** O volume lido: a densidade dele por grade (`density: { grid }`). */
    readonly volume: FogVolume;
    /**
     * A força contra o gradiente da densidade: a aceleração (m/s²) por unidade de densidade relativa por metro — o que
     * está no volume é empurrado do denso para o ralo (a fumaça que se espalha). Padrão 0.
     */
    readonly strength?: number;
    /**
     * O empuxo pela temperatura: a aceleração para cima (m/s²) por kelvin acima de `ambient` (o ar quente que sobe).
     * Só na grade com temperatura. Padrão 0.
     */
    readonly lift?: number;
    /** A temperatura ambiente (K). Padrão 293. */
    readonly ambient?: number;
}

/**
 * O volume lido como campo de força (spec 047, US7, T050): dentro da caixa de um `FogVolume` de densidade por grade,
 * tudo o que os campos de força movem (corpos rígidos, moles, fluidos, partículas de efeito) é acelerado contra o
 * gradiente da densidade do volume e, pela temperatura das células, para cima. Com um `ParticleDeposit` no mesmo
 * volume, fecha o ciclo: as partículas fazem a fumaça e a fumaça as empurra. A grade lida é a do quadro anterior (uma
 * cópia feita no começo do quadro). Uma entidade própria: `world.insert(new VolumeField({ volume }))`.
 */
export class VolumeField extends FieldFunction {
    /** O volume lido. */
    readonly volume: FogVolume;

    constructor(options: VolumeFieldOptions) {
        if (options.volume.data.grid.length === 0)
            throw new RangeError(
                'VolumeField: o volume precisa da densidade por grade (density: { grid }).',
            );
        super({
            code: VOLUME_FIELD_CODE,
            params: {
                // O lugar da grade no pool e se ela já foi copiada (escritos pelo estágio do campo).
                first: 'u32',
                ready: 'u32',
                size: 'vec3u',
                // O centro do volume em duas partes e as meias-medidas da caixa.
                block: 'vec3i',
                center: 'vec3f',
                extent: 'vec3f',
                strength: 'f32',
                lift: 'f32',
                ambient: 'f32',
            },
            values: {
                strength: options.strength ?? 0,
                lift: options.lift ?? 0,
                ambient: options.ambient ?? 293,
            },
            requires: [volumeFieldModule],
        });
        this.volume = options.volume;
    }

    /** Os nós da grade do volume. */
    get nodes(): number {
        const [nx, ny, nz] = this.volume.data.gridSize as [number, number, number];
        return nx * ny * nz;
    }

    /** O registro dos parâmetros e os nós da grade no pool dos campos de volume (escritos na GPU). */
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            ...super.getDescriptors(),
            {
                id: 'grid',
                role: 'storage-rw',
                schema: VolumeFieldGridSchema,
                storage: 'pool',
                upload: 'never',
                count: this.nodes,
            },
        ];
    }
}
