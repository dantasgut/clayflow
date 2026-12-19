import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { StructSchema } from '../../scene/descriptors/StructSchema';
import {
    ParticleBody,
    type ParticleBodyData,
    type ParticleFields,
} from '../physics/bodies/ParticleBody';
import type { MechanicalMaterial } from '../physics/material/MechanicalMaterial';
import { combineRules } from '../physics/material/MechanicalMaterial';
import { NONE } from '../../scene/shaders/engineConstants';
import {
    EffectParticleSchema,
    PARTICLE_HIT,
    ParticleEventSchema,
    ParticleStickSchema,
    PARTICLE_RING_FLAG,
    PARTICLE_RING_POLICY,
    ParticleRingSchema,
} from './EmitterSchemas';
import { particleLifeDescriptor } from './ParticleLife';
import {
    particleAttributes,
    type ParticleAttributeLayout,
    type ParticleAttributesDeclaration,
} from './ParticleAttributes';

/** A restituição das partículas sem material (a de antes do material por sistema). */
const DEFAULT_RESTITUTION = 0.3;

/** O que o anel cheio faz (spec 047, R2): substitui a mais velha, ou a nova não nasce. Os dois contam. */
export type ParticleRingPolicy = keyof typeof PARTICLE_RING_POLICY;

/** Opções de um `ParticleSystem`. */
export interface ParticleSystemOptions {
    /** As partículas que o sistema guarda (a faixa dele no pool). */
    readonly capacity: number;
    /** O anel cheio: `'oldest'` substitui a mais velha (padrão), `'wait'` não faz nascer. */
    readonly whenFull?: ParticleRingPolicy;
    /** As partículas colidem com os colliders da cena (padrão `true`). */
    readonly collision?: boolean;
    /**
     * Os atributos do autor por partícula (spec 047, T018): nomes prontos (`color`, `size`, `rotation`, `temperature`,
     * `charge`, `species`) ou nome → tipo. Lidos e escritos pela função `particle_update` e pelo desenho; a cor é a que a
     * fonte dá, a carga é a que os campos de força recebem.
     */
    readonly attributes?: ParticleAttributesDeclaration;
    /**
     * A região do sistema (spec 047, T021), em metros no mundo: a partícula que sai dela morre — ou passa ao sistema
     * `onExit` (o mesmo layout de atributos: eles vão junto), com a vida que lhe restava, pela política do anel dele.
     */
    readonly region?: ParticleRegion;
    /**
     * O material das partículas no contato com os colliders (spec 047, T028): a restituição, o atrito e as regras de
     * combinação com o material do corpo do sólido. Sem ele, a restituição 0,3 e sem atrito.
     */
    readonly material?: MechanicalMaterial;
    /** O que a partícula faz ao tocar um collider: quicar (padrão), morrer ou grudar (e seguir o corpo do sólido). */
    readonly onHit?: ParticleHit;
    /**
     * Os eventos de colisão (spec 047, T025): cada contato vira um pedido (onde tocou e a velocidade depois), que as
     * fontes com `EventEmitterShape` consomem no passo seguinte. `capacity`: os pedidos de um passo; os que passam dela
     * são contados (`event_lost` do anel).
     */
    readonly events?: { readonly capacity: number };
    /**
     * A amostragem de um campo de densidade (spec 047, T102): com uma `DensityFieldFunction` na entidade do sistema
     * (um `HydrogenOrbital`, por exemplo), as partículas vivas andam como caminhantes de Metropolis e se distribuem
     * como a densidade |ψ|² do campo.
     */
    readonly sample?: ParticleSampling;
}

/** A amostragem de um campo de densidade pelas partículas de um sistema. */
export interface ParticleSampling {
    /** O meio lado do cubo em que cada salto do caminhante é sorteado (m): da ordem do tamanho dos detalhes do campo. */
    readonly stepSize: number;
    /** Os saltos de cada partícula por passo da física (de 1 a 64). Padrão `DEFAULT_WALK_STEPS`. */
    readonly steps?: number;
    /** O centro do campo, no mundo. Padrão: a origem. */
    readonly center?: readonly [number, number, number];
    /** A cor da partícula pela fase do campo onde ela está. Padrão `true`. */
    readonly phaseColor?: boolean;
}

/** Os saltos do caminhante por passo da física por padrão (a medida da T107, `baseline.md`). */
export const DEFAULT_WALK_STEPS = 1;

/** O que a partícula faz ao tocar um collider. */
export type ParticleHit = keyof typeof PARTICLE_HIT;

/** A região de um sistema de partículas: a caixa no mundo e o sistema que recebe quem sai. */
export interface ParticleRegion {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
    readonly onExit?: ParticleSystem;
}

/** Dado de um `ParticleSystem`: as partículas (zeradas: o sistema nasce vazio) e o anel. */
export interface ParticleSystemData extends ParticleBodyData {
    ring: ParticleFields;
}

/**
 * Um sistema de partículas de efeito (spec 047, T005): partículas sem interação entre si — nascem pelas fontes
 * (`ParticleSource`), envelhecem, sentem a gravidade e os campos, colidem e morrem, inteiras na GPU (o `EmitterFlow`).
 * É um corpo de partículas em pool como os fluidos: reserva a faixa de `capacity` slots no pool das partículas de efeito
 * (`EffectParticle`), com a vida no pool paralelo (`ParticleLife`) e o anel (`ParticleRing`) no registro do sistema; o
 * registro vai em `block.w` de cada partícula. Desenho: o material de pontos na mesma entidade (`PointSpriteMaterial`),
 * como os fluidos — a partícula morta não é desenhada.
 *
 * O anel cheio nunca sobrescreve em silêncio: `'oldest'` substitui a mais velha e conta (`replaced`), `'wait'` não faz
 * nascer e conta (`unborn`); leia com `resources.read(sistema, 'ring')`.
 */
export class ParticleSystem extends ParticleBody<ParticleSystemData> {
    readonly policy: ParticleRingPolicy;
    readonly collision: boolean;
    /** O layout dos atributos do autor (sem atributos: o layout vazio, sem pool). */
    readonly attributes: ParticleAttributeLayout;
    /** A região do sistema, ou `undefined` (sem região). */
    readonly region: ParticleRegion | undefined;
    /** O que a partícula faz ao tocar um collider. */
    readonly onHit: ParticleHit;
    /** Os pedidos de evento de um passo (0: sem eventos). */
    readonly eventCapacity: number;
    /** A amostragem de um campo de densidade (os valores conferidos), ou `undefined`. */
    readonly sample: Required<ParticleSampling> | undefined;

    /**
     * `schema`: o esquema das partículas (o pool); padrão, as partículas de efeito. Um estágio com dinâmica própria usa o
     * dele (as secundárias dos fluidos: `DiffuseParticle`).
     */
    constructor(options: ParticleSystemOptions, schema: StructSchema = EffectParticleSchema) {
        super('ParticleSystem', schema, options.capacity, options.material);
        const onHit = options.onHit ?? 'bounce';
        if (!(onHit in PARTICLE_HIT))
            throw new RangeError(`ParticleSystem: onHit '${onHit}' desconhecido.`);
        this.onHit = onHit;
        const events = options.events?.capacity ?? 0;
        if (!Number.isInteger(events) || events < 0)
            throw new RangeError(`ParticleSystem: events.capacity ${events} inválido.`);
        this.eventCapacity = events;
        const policy = options.whenFull ?? 'oldest';
        if (!(policy in PARTICLE_RING_POLICY))
            throw new RangeError(`ParticleSystem: whenFull '${policy}' desconhecido.`);
        this.policy = policy;
        this.collision = options.collision ?? true;
        this.attributes = particleAttributes(options.attributes);
        const region = options.region;
        if (region !== undefined) {
            if (![0, 1, 2].every((k) => region.max[k]! > region.min[k]!))
                throw new RangeError('ParticleSystem: a região precisa de max > min em cada eixo.');
            if (region.onExit !== undefined && region.onExit.attributes !== this.attributes)
                throw new RangeError(
                    'ParticleSystem: o sistema que recebe quem sai da região precisa do mesmo layout de atributos.',
                );
        }
        this.region = region;
        const sample = options.sample;
        if (sample === undefined) this.sample = undefined;
        else {
            const steps = sample.steps ?? DEFAULT_WALK_STEPS;
            if (!(Number.isFinite(sample.stepSize) && sample.stepSize > 0))
                throw new RangeError(
                    `ParticleSystem: sample.stepSize ${sample.stepSize} deve ser > 0.`,
                );
            if (!Number.isInteger(steps) || steps < 1 || steps > 64)
                throw new RangeError(`ParticleSystem: sample.steps ${steps} em [1, 64].`);
            this.sample = {
                stepSize: sample.stepSize,
                steps,
                center: sample.center ?? [0, 0, 0],
                phaseColor: sample.phaseColor ?? true,
            };
        }
        const { body } = this.bodyData({});
        const m = this.material?.data;
        this.data = {
            body,
            ring: {
                first: [0],
                offset: [0],
                capacity: [this.count],
                policy: [PARTICLE_RING_POLICY[policy]],
                head: [0],
                emitted: [0],
                replaced: [0],
                unborn: [0],
                flags: [
                    (this.collision ? PARTICLE_RING_FLAG.collides : 0)
                        | (this.eventCapacity > 0 ? PARTICLE_RING_FLAG.events : 0),
                ],
                handoff: [0],
                received: [0],
                restitution: [m === undefined ? DEFAULT_RESTITUTION : m.restitution],
                static_friction: [m?.static_friction ?? 0],
                dynamic_friction: [m?.dynamic_friction ?? 0],
                combine: [combineRules(this.material)],
                on_hit: [PARTICLE_HIT[this.onHit]],
                events_first: [this.eventCapacity > 0 ? 0 : NONE.value],
                event_capacity: [this.eventCapacity],
                event_count0: [0],
                event_count1: [0],
                event_lost: [0],
            },
        };
    }

    /** A cor que a fonte deu a cada partícula de efeito, no registro dela. */
    override get colorField(): string | undefined {
        return this.particleSchema === EffectParticleSchema ? 'color' : undefined;
    }

    /**
     * As partículas (zeradas; `block.w` aponta o anel), a vida (zerada: todas mortas) e o anel, no mesmo slot dos três
     * pools.
     */
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            this.particleSchema.fields.has('block')
                ? { ...this.bodyDescriptor(), slotRefs: { 'block.w': 'self:ring' } }
                : this.bodyDescriptor(),
            particleLifeDescriptor(this.particleSchema, this.count, 'never'),
            // Os atributos do autor (spec 047, T018): começam zerados; a fonte os escreve no nascimento.
            ...(this.attributes.schema === undefined
                ? []
                : [
                      {
                          id: 'attributes',
                          role: 'storage-rw' as const,
                          schema: this.attributes.schema,
                          storage: 'pool' as const,
                          upload: 'never' as const,
                          count: this.count,
                      },
                  ]),
            // Os eventos de colisão (spec 047, T025): as duas metades, a do passo par e a do ímpar.
            ...(this.eventCapacity === 0
                ? []
                : [
                      {
                          id: 'events',
                          role: 'storage-rw' as const,
                          schema: ParticleEventSchema,
                          storage: 'pool' as const,
                          upload: 'never' as const,
                          count: 2 * this.eventCapacity,
                      },
                  ]),
            // O grude (spec 047, T029): o corpo e a posição no referencial dele, de quem se prendeu.
            ...(this.onHit !== 'stick'
                ? []
                : [
                      {
                          id: 'stick',
                          role: 'storage-rw' as const,
                          schema: ParticleStickSchema,
                          storage: 'pool' as const,
                          upload: 'never' as const,
                          count: this.count,
                      },
                  ]),
            {
                id: 'ring',
                role: 'storage-rw',
                schema: ParticleRingSchema,
                storage: 'pool',
                upload: 'initial',
                count: 1,
                slotRefs: {
                    first: 'self:body',
                    ...(this.eventCapacity === 0 ? {} : { events_first: 'self:events' }),
                },
            },
        ];
    }
}
