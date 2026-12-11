import type { ConsumerResolver, ResolveContext } from '../../../scene/consumers/ConsumerResolver';
import type { ResolvedSource } from '../../../scene/consumers/ResolvedSource';
import { firstResourceOf } from '../../../scene/consumers/strategies/firstResourceOf';
import { PoolResolver } from '../../../scene/consumers/strategies/PoolResolver';
import { sourceOfDescriptor } from '../../../scene/consumers/strategies/sourceOfDescriptor';
import type { Schema } from '../../../scene/descriptors/Schema';
import type { FrameDatum } from '../../../scene/flows/frameAccess';
import { collisionPoolConsumer } from '../colliders/colliderResources';
import { CollisionScene } from './CollisionScene';

/**
 * Fonte de um pool lido junto com a cena de colisão (spec 046, R1): o pool `poolKey` quando a cena o tem; senão, o
 * buffer mínimo que o `CollisionScene` guarda para ele (`empty:<chave>`) — a cena sem caixas, ou sem corpo rígido,
 * continua com a ligação válida. Sem `CollisionScene` na cena, o pipeline espera.
 */
export class CollisionPoolResolver implements ConsumerResolver {
    readonly name: string;
    readonly typeName: string;
    private readonly pool: PoolResolver;

    /**
     * @param poolKey - Chave do pool.
     * @param schema - Schema do elemento do pool.
     */
    constructor(
        private readonly poolKey: string,
        schema: Schema,
    ) {
        this.name = collisionPoolConsumer(poolKey);
        this.typeName = schema.wgslName;
        this.pool = new PoolResolver(poolKey, schema);
    }

    /** O dado do quadro: o pool (spec 043). */
    get datum(): FrameDatum {
        return this.pool.datum;
    }

    resolve(ctx: ResolveContext): ResolvedSource | undefined {
        const pooled = this.pool.resolve(ctx);
        if (pooled !== undefined) return pooled;
        const id = `empty:${this.poolKey}`;
        const scene = firstResourceOf(ctx.world, CollisionScene.schema, 'counts');
        return scene === undefined ? undefined : sourceOfDescriptor(ctx.resources, scene, id);
    }
}
