import { BODY_FLAG } from './schemas/BodyRecordSchema';
import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';

/**
 * Como um corpo se move (spec 045, T043): `dynamic` — o solver o move pelas forças e contatos; `kinematic` — o
 * movimento vem de fora (a pose escrita pelo autor ou por uma função), empurra os outros e não é empurrado; `static` —
 * não se move e não entra em nenhuma fase do solver, só é obstáculo. Massa zero continua valendo como fixo.
 */
export type BodyMotion = 'dynamic' | 'kinematic' | 'static';

/** As marcas de movimento de um corpo (`BODY_FLAG`, no registro dele) pelo tipo de movimento. */
export function motionFlags(motion: BodyMotion | undefined): number {
    if (motion === undefined || motion === 'dynamic') return 0;
    if (motion !== 'kinematic' && motion !== 'static')
        throw new RangeError(`PhysicsBody: motion '${String(motion)}' desconhecido.`);
    return motion === 'kinematic' ? BODY_FLAG.kinematic : BODY_FLAG.fixed;
}

/**
 * Base abstrata dos physics bodies. Data class pura: armazena estado em
 * `data` governado pelo schema escolhido na instanciação. O algoritmo
 * integrador vive no Flow (importa o WGSL kernel); o body apenas declara
 * descriptors de buffer/pool. Roteamento body→flow é por `schema.name`
 * (pool key) que casa com `Flow.bodyType` registrado no FlowRegistry.
 * `TData` tipa o `data` (ver `Entity`).
 */
export abstract class PhysicsBody<TData extends object = Record<string, unknown>>
    extends Entity<TData>
    implements Resource
{
    state: ResourceState = ResourceState.Uninitialized;

    abstract getDescriptors(): readonly GPUDescriptor[];

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
