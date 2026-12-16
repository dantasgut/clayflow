import { bodyMaterialResources } from '../material/shaders';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { slot } from '../../../scene/flows/slots';
import bodySleepSource from '../../gpu/wgsl/kernels/body_sleep.wgsl?raw';
import bodySleepingSource from '../../gpu/wgsl/math/body_sleeping.wgsl?raw';
import bodySleepMarkSource from '../../gpu/wgsl/kernels/body_sleep_mark.wgsl?raw';
import bodySleepMarkRigidSource from '../../gpu/wgsl/kernels/body_sleep_mark_rigid.wgsl?raw';
import { poolLive } from '../../gpu/compute/shaders';
import { timeResource } from '../../scene/resources';
import {
    BodyRecordSchema,
    BodySleepRequestSchema,
    BodySleepSchema,
} from '../bodies/schemas/BodyRecordSchema';

/**
 * Parâmetros do sono (uniform, uma região por pool de partículas e a das passadas por registro): os registros dos corpos,
 * e as partículas do pool da marca. A duração do quadro sai do relógio (`time`). Sem fatia anterior (o canal novo), o
 * estado lido é o zerado: acordado e sem tempo parado.
 */
export const BodySleepParamsSchema = new StructSchema(
    'BodySleepParams',
    {
        records: FieldType.u32,
        particles: FieldType.u32,
        /**
         * A folga da velocidade de sono do pool (m/s; C29): a que a partícula parada carrega — no MPM, a gravidade de um
         * subpasso da grade; zero nos outros.
         */
        allowance: FieldType.f32,
        _pad0: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** Os slots do canal do sono (quem escreve e quem lê). */
export const bodySleepSlots = Object.freeze({
    sleep: slot.poolChannel(BodySleepSchema.name),
});

const sleepChannel = (name: string, lag: number, access: 'read' | 'read_write'): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { schema: BodySleepSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'sleep', lag },
    });

/** Os recursos do estágio do sono. */
export const bodySleepResources = Object.freeze({
    params: wgslResource({
        name: 'body_sleep_params',
        binding: { uniform: true },
        type: { schema: BodySleepParamsSchema },
        // Uma região por pool e a dos registros, no uniforme por região do Resource de trabalho (offset dinâmico).
        frequency: 'draw',
        provider: { slot: 'work', descriptor: 'body_sleep_params' },
    }),
    /** Os registros dos corpos (o mesmo recurso do material por corpo). */
    records: bodyMaterialResources.records,
    requests: wgslResource({
        name: 'body_sleep_requests',
        binding: { storage: 'read' },
        type: { schema: BodySleepRequestSchema, array: true },
        frequency: 'stage',
        provider: { pool: BodySleepRequestSchema.name },
    }),
    moving: wgslResource({
        name: 'body_sleep_moving',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: 'work', descriptor: 'body_sleep_moving' },
    }),
    current: sleepChannel('body_sleep', 0, 'read_write'),
    previous: sleepChannel('body_sleep_previous', 1, 'read'),
    /**
     * A fatia do quadro anterior, para os solvers: o estágio do sono roda depois deles no quadro (a leitura com atraso
     * não cria dependência de ordem).
     */
    latest: sleepChannel('body_sleep_latest', 1, 'read'),
});
const R = bodySleepResources;

/**
 * Os limiares do sono, os mesmos em todo corpo (spec 045, T047): o tempo seguido parado até dormir (s) e a velocidade
 * abaixo da qual a partícula ou o corpo rígido está parado (m/s) — a que, passada à partícula de um corpo que dorme por
 * quem a empurra (a grade, a colisão), o acorda (T096).
 */
export const BODY_SLEEP_TIME = sharedConstant('BODY_SLEEP_TIME', 0.5, 'f32');
export const BODY_SLEEP_SPEED = sharedConstant('BODY_SLEEP_SPEED', 0.05, 'f32');

/** As passadas por registro do estágio do sono (a limpeza e a decisão). */
export const bodySleep = wgslModule({
    name: 'body_sleep_passes',
    source: bodySleepSource,
    requires: [
        WORKGROUP_SIZE.module,
        BODY_SLEEP_TIME.module,
        timeResource,
        R.params,
        R.records,
        R.requests,
        R.moving,
        R.current,
        R.previous,
    ],
    structs: [BodySleepParamsSchema, BodyRecordSchema, BodySleepRequestSchema, BodySleepSchema],
});

/**
 * A marca de movimento sobre o pool do slot `slotName`: as partículas (o struct `schema`, com `vel` e `block`); ou, com
 * `rigid`, a cópia do sono dos corpos rígidos (`LCPSchema`: decidido pela ilha do solver) para a fatia atual do canal.
 * `flowing` é a expressão WGSL, sobre a partícula `p`, da partícula que escoa sem velocidade que conte (padrão: nunca);
 * no MPM sólido, a marca do escoamento plástico que o G2P deixa em `C_col0.w` (spec 045, T085).
 */
export function sleepMark(
    schema: StructSchema,
    slotName: string,
    rigid = false,
    flowing = 'false',
): WgslModule {
    const source = rigid
        ? bodySleepMarkRigidSource
        : `${bodySleepMarkSource}\nfn sleep_particle_flowing(p: ${schema.wgslName}) -> bool {\n    return ${flowing};\n}\n`;
    return wgslModule({
        name: `body_sleep_mark_${slotName}`,
        source,
        requires: [
            BODY_SLEEP_SPEED.module,
            WORKGROUP_SIZE.module,
            R.params,
            rigid ? R.current : R.moving,
            poolLive,
            wgslResource({
                name: rigid ? 'sleep_bodies' : 'sleep_particles',
                binding: { storage: 'read' },
                type: { schema, array: true },
                frequency: 'stage',
                provider: { slot: slotName },
            }),
            wgslResource({
                name: 'sleep_live',
                binding: { storage: 'read' },
                type: { wgsl: 'u32', array: true },
                frequency: 'stage',
                provider: { slot: slotName, part: 'live' },
            }),
        ],
        structs: rigid
            ? [BodySleepParamsSchema, schema, BodySleepSchema]
            : [BodySleepParamsSchema, schema],
    });
}

/** O corpo do registro `record` dorme? (a fatia mais recente do canal; os solvers a leem). */
export const bodySleeping = wgslModule({
    name: 'body_sleeping_read',
    source: bodySleepingSource,
    requires: [R.latest, BODY_SLEEP_SPEED.module],
    structs: [BodySleepSchema],
});
