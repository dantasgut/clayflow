import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import { FieldType } from '../../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

type Vec3 = readonly [number, number, number];

/** Opções de uma `RayQuery`. */
export interface RayQueryOptions {
    /** De onde o raio sai (mundo). */
    readonly origin: Vec3;
    /** Para onde (não precisa vir normalizada). */
    readonly direction: Vec3;
    /** Até onde procurar (m). Padrão 100. */
    readonly maxDistance?: number;
    /** O raio da esfera lançada (m): 0 (padrão) é um raio; maior que zero, a consulta de forma (uma esfera varrida). */
    readonly radius?: number;
    /**
     * As camadas dos colisores que a consulta vê (bits; spec 046, R16): um colisor conta quando a camada dele cruza a
     * máscara. Padrão: todas.
     */
    readonly mask?: number;
}

/** Dado de uma `RayQuery` (layout de `RayQuery.schema`). */
export interface RayQueryData {
    /** A origem (`xyz`) e o alcance (`w`). */
    origin: number[];
    /** A direção unitária (`xyz`) e o raio da esfera lançada (`w`). */
    direction: number[];
    /** As camadas dos colisores que a consulta vê (bits). */
    mask: number;
}

/** O que a consulta acertou, como `app.resources.read(query, 'hit')` devolve. */
export interface RayQueryHit {
    /** O ponto em que o raio (ou o centro da esfera) para, no bloco da origem; em `w`, a distância — negativa sem acerto. */
    point: number[];
    /** A normal da superfície no ponto (`xyz`); em `w`, 1 com acerto. */
    normal: number[];
    /**
     * A entidade acertada (C17): o `EntityId` da raiz do colisor (`app.world.rootOf(entity)`); `NONE` (2³² − 1) sem
     * acerto.
     */
    entity: number;
    /** O tipo da forma acertada (`COLLISION_SHAPE`: plano, caixa, esfera…); `NONE` sem acerto. */
    shape: number;
}

function unit(v: Vec3): [number, number, number] {
    const length = Math.hypot(v[0], v[1], v[2]);
    if (!(length > 0) || !Number.isFinite(length))
        throw new RangeError(`RayQuery: direction [${v.join(', ')}] não tem comprimento.`);
    return [v[0] / length, v[1] / length, v[2] / length];
}

/**
 * Consulta espacial contra os colliders da cena (P9): um raio — ou, com `radius`, uma esfera varrida — lançado de
 * `origin` em `direction`. O `SpatialQueryFlow` a resolve na GPU a cada quadro de física contra planos, caixas, esferas,
 * superfícies e malhas, parados ou de corpos rígidos, e grava o acerto no descritor `hit`: o ponto, a distância, a
 * normal, a entidade do colisor acertado e o tipo da forma. A leitura é assíncrona (`await app.resources.read(query, 'hit')`): o resultado é o do último quadro
 * simulado. A origem e a direção podem mudar a qualquer momento (`origin`, `direction`): a consulta acompanha.
 */
export class RayQuery extends Entity<RayQueryData> implements Resource {
    /** O registro da consulta no pool. */
    static readonly schema = new StructSchema(
        'RayQuery',
        {
            origin: FieldType.vec4f,
            direction: FieldType.vec4f,
            // A origem em duas partes (spec 044): o bloco, dividido no empacotamento.
            block: FieldType.vec4i,
            mask: FieldType.u32,
        },
        { blocks: { origin: 'block' } },
    );

    /** O registro do acerto, que a GPU escreve. */
    static readonly hitSchema = new StructSchema('RayQueryHit', {
        point: FieldType.vec4f,
        normal: FieldType.vec4f,
        entity: FieldType.u32,
        shape: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
    });

    state: ResourceState = ResourceState.Uninitialized;

    constructor(options: RayQueryOptions) {
        super();
        const reach = options.maxDistance ?? 100;
        const radius = options.radius ?? 0;
        if (!(reach > 0)) throw new RangeError(`RayQuery: maxDistance ${reach} ≤ 0.`);
        if (!(radius >= 0)) throw new RangeError(`RayQuery: radius ${radius} < 0.`);
        const mask = options.mask ?? 0xffffffff;
        if (!Number.isInteger(mask) || mask < 0 || mask > 0xffffffff)
            throw new RangeError(`RayQuery: mask ${mask} fora de [0, 2³² − 1].`);
        this.data = {
            origin: [...options.origin, reach],
            direction: [...unit(options.direction), radius],
            mask,
        };
    }

    /** De onde o raio sai (mundo). */
    get origin(): Vec3 {
        const o = this.data.origin;
        return [o[0]!, o[1]!, o[2]!];
    }

    set origin(value: Vec3) {
        this.data.origin = [...value, this.data.origin[3]!];
    }

    /** As camadas dos colisores que a consulta vê (bits). */
    get mask(): number {
        return this.data.mask;
    }

    set mask(value: number) {
        if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
            throw new RangeError(`RayQuery: mask ${value} fora de [0, 2³² − 1].`);
        this.data.mask = value;
    }

    /** A direção, unitária. */
    get direction(): Vec3 {
        const d = this.data.direction;
        return [d[0]!, d[1]!, d[2]!];
    }

    set direction(value: Vec3) {
        this.data.direction = [...unit(value), this.data.direction[3]!];
    }

    /** A consulta (enviada quando muda) e o acerto (só a GPU escreve), no mesmo slot de dois pools. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'query', role: 'storage-ro', schema: RayQuery.schema, storage: 'pool' },
            {
                id: 'hit',
                role: 'storage-rw',
                schema: RayQuery.hitSchema,
                storage: 'pool',
                upload: 'never',
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
