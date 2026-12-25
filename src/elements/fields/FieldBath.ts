import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { FluidBody } from '../physics/bodies/FluidBody';

/** Opções de um `FieldBath`. Unidades do SI. */
export interface FieldBathOptions {
    /** O corpo de fluido da região das partículas (o da `ParticleRegion` da cena). */
    readonly body: FluidBody;
    /**
     * A água de fora: o módulo WGSL com `fn field_bath_level(xz: vec2f) -> vec2f` — no ponto do plano (mundo), a altura
     * da superfície e a do chão (sem água ali: a do chão nas duas).
     */
    readonly level: WgslModule;
    /** A largura (m) da faixa em volta das paredes da região que o campo cobre. */
    readonly margin: number;
    /** O maior meio lado (m) da região. */
    readonly radius: number;
    /** A maior profundidade (m) da água de fora na região. */
    readonly depth: number;
}

/** Dado de um `FieldBath` (layout de `FieldBath.schema`). */
export interface FieldBathData {
    /** A âncora do domínio das partículas em metros (xyz) e a largura da faixa (w). */
    shift: [number, number, number, number];
    /** Os blocos da caixa de marcação por eixo (xyz) e o corpo no campo (w): escritos pelo estágio do campo. */
    dims: [number, number, number, number];
}

/**
 * A água em volta da região das partículas, para o campo da superfície dos fluidos (spec 050, T076): com ele na cena, o
 * `FluidFieldFlow` põe no campo, numa faixa em volta das paredes da `ParticleRegion`, a água de fora dada por altura —
 * a superfície das partículas se junta à dela sem parede, e o campo acaba onde a malha da água de fora começa. Um por
 * cena.
 */
export class FieldBath extends Entity<FieldBathData> implements Resource {
    static readonly schema = new StructSchema(
        'FieldBath',
        { shift: FieldType.vec4f, dims: FieldType.vec4u },
        { addressSpace: 'uniform' },
    );

    state: ResourceState = ResourceState.Uninitialized;

    readonly body: FluidBody;
    readonly level: WgslModule;
    readonly radius: number;
    readonly depth: number;

    /** @throws RangeError com valores não positivos. */
    constructor(options: FieldBathOptions) {
        super();
        for (const name of ['margin', 'radius', 'depth'] as const)
            if (!(options[name] > 0) || !Number.isFinite(options[name]))
                throw new RangeError(`FieldBath: ${name} ${options[name]} tem de ser positivo.`);
        this.body = options.body;
        this.level = options.level;
        this.radius = options.radius;
        this.depth = options.depth;
        this.data = { shift: [0, 0, 0, options.margin], dims: [1, 1, 1, 0] };
    }

    /** A largura da faixa (m). */
    get margin(): number {
        return this.rawData.shift[3];
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [{ id: 'params', role: 'uniform', schema: FieldBath.schema }];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
