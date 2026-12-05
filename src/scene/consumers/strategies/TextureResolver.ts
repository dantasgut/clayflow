import type { Resource } from '../../contracts/Resource';
import type { Schema } from '../../descriptors/Schema';
import type { ConsumerResolver, ResolveContext } from '../ConsumerResolver';
import type { ResolvedSource } from '../ResolvedSource';
import { descriptorDatum, type FrameDatum } from '../../flows/frameAccess';
import { firstResourceOf } from './firstResourceOf';
import { sourceOfDescriptor } from './sourceOfDescriptor';

/**
 * Fonte de uma textura (view) alocada pela C2 para o descritor `descId` do primeiro recurso com `schema` (ex.: a
 * profundidade do `ShadowMap`, a cor da cena em `FrameTargets`). `typeName` é o tipo WGSL do binding
 * (ex.: `texture_depth_2d`); `name` é o nome do fornecedor (`{ consumer }`).
 */
export class TextureResolver implements ConsumerResolver {
    /**
     * @param name - Nome do fornecedor (`{ consumer }`).
     * @param typeName - Tipo WGSL do binding (ex.: `texture_depth_2d`).
     * @param schema - Schema do Resource dono da textura.
     * @param descId - Id do descritor de textura no Resource.
     * @param select - Filtro do Resource (padrão: o primeiro com o schema).
     */
    constructor(
        /** Nome do fornecedor (`{ consumer }`). */
        readonly name: string,
        /** Tipo WGSL do binding (ex.: `texture_depth_2d`). */
        readonly typeName: string,
        private readonly schema: Schema,
        private readonly descId: string,
        private readonly select?: (resource: Resource) => boolean,
    ) {}

    /** O dado do quadro: o descritor de textura do Resource (spec 043). */
    get datum(): FrameDatum {
        return descriptorDatum(this.schema.name, this.descId);
    }

    resolve(ctx: ResolveContext): ResolvedSource | undefined {
        const resource = firstResourceOf(ctx.world, this.schema, this.descId, this.select);
        return resource === undefined
            ? undefined
            : sourceOfDescriptor(ctx.resources, resource, this.descId);
    }
}
