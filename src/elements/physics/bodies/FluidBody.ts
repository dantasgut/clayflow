import { type BodyMotion, motionFlags } from './PhysicsBody';
import type { MechanicalMaterial } from '../material/MechanicalMaterial';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { SPHSchema } from './schemas/SPHSchema';
import { PBFSchema } from './schemas/PBFSchema';
import { MPMFluidSchema } from './schemas/MPMFluidSchema';
import { MPM_REST_DEFORMATION } from './schemas/MPMSoftSchema';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { SOFT_ENERGY_ALGORITHM } from '../energy/schemas';
import { fluidWorkDescriptors } from './schemas/fluidWork';
import { BODY_FLAG } from './schemas/BodyRecordSchema';
import { NONE } from '../../../scene/shaders/engineConstants';
import {
    PARTICLE_LIFE_FLAG,
    fluidExitDescriptor,
    particleLifeData,
    particleLifeDescriptor,
} from '../../particles/ParticleLife';
import { PARTICLE_RING_POLICY, ParticleRingSchema } from '../../particles/EmitterSchemas';
import {
    ParticleBody,
    particleCount,
    repeated,
    requireLength,
    vec4Of,
    type ParticleBodyData,
    type ParticleBodyRawOptions,
    type ParticleFields,
    type ParticlePositions,
} from './ParticleBody';
import { checkSupport } from '../material/support';
import { type BodyFill, positionsOf } from './fill';

/** Algoritmo de fluido, em vocabulário de domínio. */
export type FluidAlgorithm = 'SPH' | 'PBF' | 'MPM';

const FLUID_SCHEMAS: Record<FluidAlgorithm, StructSchema> = {
    SPH: SPHSchema,
    PBF: PBFSchema,
    MPM: MPMFluidSchema,
};

/**
 * O campo do registro cujo `w` guarda o ancoramento da gota solta (a fronteira o grava a cada iteração) e, depois do
 * passo, o estado dela (`fluid_drop_state`: negativo na gota encostada que desliza) — o campo dos fluidos lê dali a gota
 * que passa à película (spec 034, T066d). Sem ancoramento (MPM), nenhum.
 */
export const FLUID_DROP_FIELD: ReadonlyMap<StructSchema, string> = new Map([
    [SPHSchema, 'color'],
    [PBFSchema, 'curl'],
]);

/**
 * Opções de domínio do FluidBody — o fluido inteiro: N partículas em arrays. O algoritmo seleciona o schema. `pos.w` é
 * do algoritmo (densidade no SPH, lambda no PBF) e não é massa — massa e volume vêm do `ParticlePhysics` da cena.
 */
export interface FluidBodyDomainOptions {
    /** O solver que simula o fluido (spec 045, T057): PBF (o padrão), SPH ou MPM. */
    readonly solver?: FluidAlgorithm;
    /** Sinônimo de `solver` (o nome de antes). Os dois juntos têm de ser iguais. */
    readonly algorithm?: FluidAlgorithm;
    /**
     * Posições iniciais (mundo): `x, y, z` por partícula; o tamanho define N. Ou `fill`. Sem as duas e com `capacity`, o
     * corpo nasce sem partículas (só a reserva).
     */
    readonly position?: ParticlePositions;
    /** O volume a preencher de partículas no espaçamento do domínio (spec 045, T063), no lugar de `position`. */
    readonly fill?: BodyFill;
    /** Velocidades iniciais: `x, y, z` por partícula. Default zero. */
    readonly velocity?: ArrayLike<number>;
    /**
     * Como o corpo se move (spec 045, T043): `dynamic` (padrão) ou `static` (as partículas de contorno: não se movem,
     * e o resto do fluido as sente). `kinematic` é erro: o que se move à mão dentro do fluido é outro corpo.
     */
    readonly motion?: BodyMotion;
    /**
     * O corpo pode dormir (padrão: sim; spec 045, T047, C29): parado meio segundo, o solver deixa de avançá-lo, e o
     * contato, a força e a edição o acordam. `false` o mantém sempre acordado (a trajetória que não pode depender de
     * quando ele dorme: o sono se decide por quadro).
     */
    readonly sleeps?: boolean;

    /** O material mecânico do fluido (spec 045). Sem ele, o material padrão da cena. */
    readonly material?: MechanicalMaterial;
    /**
     * As partículas que o corpo pode ter (spec 047, T027; padrão, as iniciais): os slots a mais são a reserva, que
     * começa retirada (fora da simulação e do desenho) e que uma fonte (`ParticleSource` com este corpo como alvo, a
     * torneira) faz nascer — sem sobrescrever água viva — e a película pode devolver num pingo.
     */
    readonly capacity?: number;
}

/** A altura em que a reserva do fluido fica estacionada (a mesma da retirada, `FLUID_RETIRED_Y` dos programas). */
const RESERVE_Y = -1.0e7;

/** Opções cruas do FluidBody: schema, contagem e dado por campo. */
export type FluidBodyRawOptions = ParticleBodyRawOptions;

/** União aceita pelo construtor do FluidBody: vocabulário de domínio ou struct cru. */
export type FluidBodyOptions = FluidBodyDomainOptions | FluidBodyRawOptions;

/** Dado de um `FluidBody`: as partículas por campo, a faixa e os blocos da série de energia. */
export interface FluidBodyData extends ParticleBodyData {
    /** O anel da reserva (spec 047, T027), com reserva. */
    ring?: ParticleFields;
    range?: ParticleFields;
    chunks?: ParticleFields;
    /** A vida de cada partícula (spec 047, T003; `ParticleLife`). */
    life?: ParticleFields;
}

/** O código da fonte de energia de cada esquema de fluido (`SOFT_ENERGY_ALGORITHM`; spec 045, T044). */
function energyAlgorithmOf(schema: StructSchema): number | undefined {
    if (schema === SPHSchema) return SOFT_ENERGY_ALGORITHM.SPH;
    if (schema === PBFSchema) return SOFT_ENERGY_ALGORITHM.PBF;
    if (schema === MPMFluidSchema) return SOFT_ENERGY_ALGORITHM.MPM_FLUID;
    return undefined;
}

function isRaw(o: FluidBodyOptions): o is FluidBodyRawOptions {
    return 'schema' in o;
}

/** O solver padrão do líquido (spec 045, R1; a medida da T066 o confirma ou troca). */
export const DEFAULT_FLUID_SOLVER: FluidAlgorithm = 'PBF';

/**
 * O solver do fluido (spec 045, T057): o declarado (`solver`, ou o sinônimo `algorithm`), ou `DEFAULT_FLUID_SOLVER`.
 * @throws Error se `solver` e `algorithm` vêm diferentes.
 */
function fluidSolverOf(o: FluidBodyDomainOptions): FluidAlgorithm {
    if (o.solver !== undefined && o.algorithm !== undefined && o.solver !== o.algorithm)
        throw new Error(
            `FluidBody: solver '${o.solver}' e algorithm '${o.algorithm}' diferentes — algorithm é o nome antigo de solver; use só um.`,
        );
    return o.solver ?? o.algorithm ?? DEFAULT_FLUID_SOLVER;
}

/**
 * FluidBody — um fluido (água, fumaça, gel) de N partículas num único Resource (spec 008), na faixa de N slots do pool
 * do algoritmo (`SPHSchema`, `PBFSchema`, `MPMFluidSchema`), que roteia para o `SPHFlow`, `PBFFlow` ou `MPMFlow`.
 *
 *  - **Domínio**: `new FluidBody({ position, velocity })` (PBF) ou `new FluidBody({ solver: 'SPH', position })`, com
 *    `position` = `x, y, z` por partícula.
 *  - **Cru** (avançado): `new FluidBody({ schema, count, data })`, com `data` por campo do schema.
 */
export class FluidBody extends ParticleBody<FluidBodyData> {
    /** Os slots da reserva (spec 047, T027): os que a torneira faz nascer (0 sem reserva). */
    readonly reserve: number = 0;
    constructor(input: FluidBodyOptions) {
        if (isRaw(input)) {
            super('FluidBody', input.schema, input.count, input.material);
            this.data = {
                ...this.bodyData({ ...input.data }),
                ...this.energyData(),
                life: particleLifeData(this.count),
            };
            return;
        }
        // Só a reserva (spec 050, US4): o corpo nasce sem partículas, e quem as faz nascer é outro (a água de
        // partículas acionada, `WaterCoupling`).
        const empty =
            input.position === undefined && input.fill === undefined && (input.capacity ?? 0) > 0;
        const options = {
            ...input,
            algorithm: fluidSolverOf(input),
            position: empty ? [] : positionsOf('FluidBody', input.position, input.fill),
        };
        // O material contra o solver escolhido (spec 045, T058).
        checkSupport('FluidBody', `líquido (${options.algorithm})`, options.material);
        const schema = FLUID_SCHEMAS[options.algorithm] as StructSchema | undefined;
        if (schema === undefined) {
            throw new Error(`FluidBody: algoritmo desconhecido '${options.algorithm}'`);
        }
        // O fluido é dinâmico ou estático (as partículas de contorno); o que se move à mão dentro dele é um corpo
        // cinemático de outro tipo (spec 045, T049).
        if (options.motion === 'kinematic')
            throw new Error(
                "FluidBody: o fluido não é cinemático (motion: 'dynamic' ou 'static'); mova à mão um RigidBody ou um SoftBody.",
            );
        const count = empty ? 0 : particleCount('FluidBody', options.position);
        const capacity = options.capacity ?? count;
        if (!Number.isInteger(capacity) || capacity < count)
            throw new RangeError(
                `FluidBody: capacity ${capacity} precisa ser inteira e ≥ as ${count} partículas iniciais.`,
            );
        super('FluidBody', schema, capacity, options.material);
        this.reserve = capacity - count;
        if (options.velocity !== undefined)
            requireLength('FluidBody', 'velocity', options.velocity, count, 3);
        // pos.w / vel.w são do algoritmo (densidade, pressão, lambda): zero para o solver inicializar.
        // A reserva (spec 047, T027): estacionada, parada.
        // Em 64 bits, como `vec4Of` (spec 044): o empacotamento divide a posição em bloco e parte local; em f32 antes
        // disso, a posição a 10⁶ m perdia ~6 cm (o caso `longe` do smoke `bodyTypes`).
        const pos = new Float64Array(4 * capacity);
        pos.set(vec4Of(options.position, count));
        for (let i = count; i < capacity; i++) pos[4 * i + 1] = RESERVE_Y;
        const vel = new Float64Array(4 * capacity);
        vel.set(vec4Of(options.velocity, count));
        const body: ParticleFields = { pos, vel };
        if (options.algorithm === 'MPM') {
            // Gradiente de deformação em repouso (identidade); massa e volume vêm do `ParticlePhysics`.
            for (const [field, value] of Object.entries(MPM_REST_DEFORMATION))
                body[field] = repeated(value, capacity);
        }
        const life = particleLifeData(capacity);
        (life.flags as Uint32Array).fill(PARTICLE_LIFE_FLAG.retired, count);
        this.data = {
            // O fluido dorme como os outros corpos (C29): parado, o solver não o avança; o contato e a edição o acordam.
            ...this.bodyData(
                body,
                0,
                motionFlags(options.motion) | (options.sleeps === false ? 0 : BODY_FLAG.sleeps),
            ),
            ...this.energyData(),
            life,
            ...(this.reserve === 0 ? {} : { ring: this.ringData(count) }),
        };
    }

    /** O anel da reserva (spec 047, T027): depois das partículas iniciais, sem sobrescrever água viva (`'wait'`). */
    private ringData(count: number): ParticleFields {
        return {
            first: [0],
            offset: [count],
            capacity: [this.reserve],
            policy: [PARTICLE_RING_POLICY.wait],
            head: [0],
            emitted: [0],
            replaced: [0],
            unborn: [0],
            flags: [0],
            handoff: [0],
            received: [0],
            restitution: [0],
            static_friction: [0],
            dynamic_friction: [0],
            combine: [0],
            on_hit: [0],
            events_first: [NONE.value],
            event_capacity: [0],
            event_count0: [0],
            event_count1: [0],
            event_lost: [0],
        };
    }

    /** A faixa e os blocos da série de energia do fluido (`energyRange`), pelo esquema. */
    private energyData(): Pick<FluidBodyData, 'range' | 'chunks'> {
        const algorithm = energyAlgorithmOf(this.particleSchema);
        return algorithm === undefined ? {} : this.energyRange(algorithm);
    }

    /** As partículas e o trabalho por partícula do solver no mesmo slot (spec 039: o pool do próprio corpo). */
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            this.bodyDescriptor(),
            this.recordDescriptor(),
            ...this.sleepDescriptors(),
            ...fluidWorkDescriptors(this.particleSchema, this.count),
            // A vida de cada partícula (spec 047, T003): o pool paralelo no slot das partículas.
            particleLifeDescriptor(this.particleSchema, this.count),
            // As saídas do domínio aberto (spec 047, C33): onde a gota saiu, para as fontes de saída.
            fluidExitDescriptor(this.particleSchema, this.count),
            // O anel da reserva (spec 047, T027): a torneira faz nascer nele.
            ...(this.reserve === 0
                ? []
                : [
                      {
                          id: 'ring',
                          role: 'storage-rw' as const,
                          schema: ParticleRingSchema,
                          storage: 'pool' as const,
                          upload: 'initial' as const,
                          count: 1,
                          slotRefs: { first: 'self:body' as const },
                      },
                  ]),
            // A série de energia (spec 045, T044), como a dos corpos moles.
            ...(energyAlgorithmOf(this.particleSchema) === undefined
                ? []
                : this.energyDescriptors(0)),
        ];
    }
}
