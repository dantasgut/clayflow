import type { AnyBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import { PARTICLE_WALLS, ParticleWallsSchema } from '../schemas/particleWalls';

/**
 * As paredes do domínio das partículas no espaço de trabalho de um solver (spec 050, P4): os cantos da caixa do
 * `ParticlePhysics`, escritos por evento (`write`). Com um `ParticleRegion` na cena, o estágio copia para cá as
 * paredes dele a cada quadro.
 */
export class ParticleWalls implements WorkPart {
    private written = '';

    constructor(private readonly ctx: WorkContext) {
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: PARTICLE_WALLS,
                role: 'uniform',
                schema: ParticleWallsSchema,
                upload: 'never',
            },
        ];
    }

    /** O buffer das paredes, ou `undefined` antes de alocado. */
    get buffer(): AnyBufferSpec | undefined {
        return this.ctx.resources.bufferOf(this.ctx.work, PARTICLE_WALLS);
    }

    /** Escreve as paredes quando mudam (por evento, pelo estágio). */
    write(low: readonly number[], high: readonly number[], open: boolean): void {
        const key = `${low.join(',')}|${high.join(',')}|${open}`;
        if (key === this.written) return;
        this.written = key;
        this.ctx.resources.writeNow(
            this.ctx.work,
            PARTICLE_WALLS,
            ParticleWallsSchema.pack({
                low: [low[0] ?? 0, low[1] ?? 0, low[2] ?? 0, open ? 1 : 0],
                high: [high[0] ?? 0, high[1] ?? 0, high[2] ?? 0, 0],
            }),
        );
    }
}
