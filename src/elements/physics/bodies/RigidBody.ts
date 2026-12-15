import { KinematicControl } from './KinematicControl';
import { combineRules, type MechanicalMaterial } from '../material/MechanicalMaterial';
import { type BodyMotion, motionFlags } from './PhysicsBody';
import { BodySleepControl } from './BodySleepControl';
import type { BodyRecordData } from './ParticleBody';
import { BODY_FLAG, BodyRecordSchema, BodySleepSchema } from './schemas/BodyRecordSchema';
import { NONE } from '../../../scene/shaders/engineConstants';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Transform } from '../../scene/Transform';
import { BoxCollider } from '../colliders/BoxCollider';
import { CapsuleCollider } from '../colliders/CapsuleCollider';
import { Collider } from '../colliders/Collider';
import { CompoundCollider, type CompoundPart } from '../colliders/CompoundCollider';
import { ConeCollider } from '../colliders/ConeCollider';
import { ConvexCollider } from '../colliders/ConvexCollider';
import { CylinderCollider } from '../colliders/CylinderCollider';
import { SphereCollider } from '../colliders/SphereCollider';
import { MeshCollider } from '../colliders/MeshCollider';
import {
    partsOf,
    principalAxes,
    rotate,
    shapeMass,
    trianglesMass,
    type RigidBodyPartShape,
    type RigidBodyShape,
} from './massProperties';
import { LCPSchema } from './schemas/LCPSchema';
import { RigidReactionSchema } from './schemas/RigidReactionSchema';
import { BODY_ENERGY_HISTORY, BodyEnergySchema } from '../energy/schemas';
import { PhysicsBody } from './PhysicsBody';
import { checkSupport } from '../material/support';

/**
 * Opções de domínio do RigidBody dinâmico — vocabulário de física (massa,
 * atrito, restituição, damping, forma). O layout do struct GPU (`pos.w` =
 * inv_mass, `mat_props`, `I_inv`, `inertia_axes`, `com`) é derivado internamente.
 */
export type RigidBodyDomainOptions = RigidBodyShape & {
    /**
     * Massa em kg (> 0). 0 ⇒ corpo cinemático (inv_mass = 0). Ausente: com `material`, a densidade dele vezes o volume
     * da forma; sem material, cinemático.
     */
    readonly mass?: number;
    /**
     * Como o corpo se move (spec 045, T043): `dynamic` (padrão), `kinematic` (o movimento vem de fora) ou `static`
     * (não se move). Os dois últimos não respondem a força nem a contato (a massa vira zero).
     */
    readonly motion?: BodyMotion;

    /**
     * O material mecânico do corpo (spec 045): dá a massa (pela densidade, se `mass` não é dada), o atrito, a
     * restituição e a resistência ao rolamento. Os valores dados à mão nestas opções valem sobre os do material.
     */
    readonly material?: MechanicalMaterial;
    /** Coeficiente de atrito dinâmico (default: o do material, ou 0.5). */
    readonly friction?: number;
    /**
     * Coeficiente de atrito estático (default: o do material, ou o dinâmico): enquanto o atrito necessário cabe nele, o
     * contato prende. Não fica abaixo do dinâmico.
     */
    readonly staticFriction?: number;
    /** Restituição / "quique" (default: a do material, ou 0.2). */
    readonly restitution?: number;
    /**
     * Resistência ao rolamento em metros (default: a do material, ou 0): limita o impulso angular de contato a
     * `rollingFriction × λn`, freando esferas que rolam sobre superfícies.
     */
    readonly rollingFriction?: number;
    /** Amortecimento linear por segundo (default 0.1): a velocidade cai por e^(−k·t). */
    readonly linearDamping?: number;
    /** Amortecimento angular por segundo (default 0.1). */
    readonly angularDamping?: number;
    /** Posição inicial da origem da forma (mundo). Default [0,0,0]. */
    readonly position?: readonly [number, number, number];
    /** Orientação inicial (quaternion xyzw). Default [0,0,0,1]. */
    readonly rotation?: readonly [number, number, number, number];
    /**
     * A camada e a máscara do colisor do corpo (spec 046, R16): dois colisores colidem quando a camada de cada um cruza
     * a máscara do outro. Padrão: a camada 1 e todas na máscara.
     */
    readonly layer?: number;
    readonly mask?: number;
};

/**
 * Opções cruas (avançado) — fornece `schema` + `data` diretamente, como antes.
 * Mantida para retrocompatibilidade e tuning de baixo nível.
 */
export interface RigidBodyRawOptions {
    /** Schema do struct do corpo (layout de GPU) — define o algoritmo pelo nome do pool. */
    readonly schema: StructSchema;
    /** Dado cru do struct (campos do schema); ausentes recebem default. */
    readonly data?: Record<string, unknown>;
}

/** União pública aceita pelo construtor do RigidBody. */
export type RigidBodyOptions = RigidBodyDomainOptions | RigidBodyRawOptions;

function isRaw(options: RigidBodyOptions): options is RigidBodyRawOptions {
    return 'schema' in options;
}

// ── Helpers de setup co-localizados (puros; fonte única do layout do struct) ──
// Struct WGSL `RigidBody` gerado de `LCPSchema` (fonte única do layout).
//   pos.w     = inv_mass (0 = cinemático)
//   mat_props = (x=restitution, y=friction, z=lin_damping, w=ang_damping)
//   I_inv.xyz = diagonal do tensor de inércia inverso, nos eixos principais (`inertia_axes`)
//   com       = o centro de massa a partir da origem da forma (`pos` é a posição do centro de massa)

/** mass → inv_mass (0 para massa nula/ausente ⇒ cinemático). */
export function invMassOf(mass: number | undefined): number {
    return mass !== undefined && mass > 0 ? 1 / mass : 0;
}

/** mat_props na ordem canônica do struct WGSL. */
export function packMatProps(o: {
    restitution?: number;
    friction?: number;
    linearDamping?: number;
    angularDamping?: number;
}): [number, number, number, number] {
    return [
        o.restitution ?? 0.2,
        o.friction ?? 0.5,
        o.linearDamping ?? 0.1,
        o.angularDamping ?? 0.1,
    ];
}

/**
 * A inércia do corpo pela massa e pela forma (setup-time): a diagonal do inverso do tensor nos eixos principais, e a
 * rotação desses eixos no referencial do corpo (quatérnio xyzw). Corpo cinemático (mass ≤ 0) ⇒ diagonal nula.
 */
export function inertiaOf(
    mass: number | undefined,
    shape: RigidBodyShape,
): { inverse: [number, number, number, number]; axes: readonly [number, number, number, number] } {
    if (mass === undefined || mass <= 0) return { inverse: [0, 0, 0, 0], axes: [0, 0, 0, 1] };
    const { moments, axes } = principalAxes(shapeMass(shape).inertia);
    const inv = (i: number): number => (i > 0 ? 1 / (mass * i) : 0);
    return { inverse: [inv(moments[0]), inv(moments[1]), inv(moments[2]), 0], axes };
}

/** Diagonal do tensor de inércia inverso (setup-time), nos eixos principais da forma (`inertiaOf`). */
export function inertiaInv(
    mass: number | undefined,
    shape: RigidBodyShape,
): [number, number, number, number] {
    return inertiaOf(mass, shape).inverse;
}

function validatePart(o: RigidBodyPartShape): void {
    if (o.shape === 'sphere' && !(o.radius > 0)) {
        throw new Error('RigidBody: radius deve ser > 0');
    }
    if (o.shape === 'box' && !o.halfExtents.every((h) => h > 0)) {
        throw new Error('RigidBody: halfExtents devem ser > 0');
    }
    if (o.shape === 'box' && o.radius !== undefined && !(o.radius >= 0)) {
        throw new Error('RigidBody: radius da caixa deve ser ≥ 0');
    }
    if (o.shape === 'capsule' && !(o.radius > 0 && o.halfHeight > 0)) {
        throw new Error('RigidBody: radius e halfHeight da cápsula devem ser > 0');
    }
    if ((o.shape === 'cylinder' || o.shape === 'cone') && !(o.radius > 0 && o.halfHeight > 0)) {
        throw new Error('RigidBody: radius e halfHeight do cilindro e do cone devem ser > 0');
    }
    if (
        (o.shape === 'cylinder' || o.shape === 'cone' || o.shape === 'convex')
        && o.round !== undefined
        && !(o.round >= 0)
    ) {
        throw new Error('RigidBody: round deve ser ≥ 0');
    }
    if (o.shape === 'convex' && (o.points.length < 12 || o.points.length % 3 !== 0)) {
        throw new Error(
            'RigidBody: o casco convexo precisa de ao menos 4 pontos (x, y, z seguidos)',
        );
    }
}

function validateDomain(o: RigidBodyDomainOptions): void {
    if (o.mass !== undefined && o.mass < 0) {
        throw new Error('RigidBody: massa deve ser ≥ 0');
    }
    if (o.shape === 'mesh') {
        trianglesMass(o.triangles);
        return;
    }
    if (o.shape === 'compound' && o.parts.length === 0) {
        throw new Error('RigidBody: a composição precisa de ao menos uma forma');
    }
    for (const part of partsOf(o)) validatePart(part);
    if (o.rollingFriction !== undefined && !(o.rollingFriction >= 0)) {
        throw new Error('RigidBody: rollingFriction deve ser ≥ 0');
    }
}

/**
 * O volume da forma do corpo (m³): a soma das formas dela (a caixa e o cilindro arredondados pelas medidas de fora).
 */
export function shapeVolume(shape: RigidBodyShape): number {
    return shapeMass(shape).volume;
}

/**
 * As opções com o que vem do material (spec 045): a massa pela densidade quando não é dada, e o atrito, a restituição
 * a resistência ao rolamento e o amortecimento (por segundo) que as opções não dão.
 */
function withMaterial(o: RigidBodyDomainOptions): RigidBodyDomainOptions {
    const material = o.material;
    if (material === undefined) return o;
    const m = material.options();
    return {
        ...o,
        mass: o.mass ?? m.density * shapeVolume(o),
        friction: o.friction ?? m.dynamicFriction,
        // O estático do material só quando o dinâmico também vem dele (dado à mão, o dinâmico vale para os dois).
        ...(o.staticFriction !== undefined || o.friction === undefined
            ? { staticFriction: o.staticFriction ?? m.staticFriction }
            : {}),
        restitution: o.restitution ?? m.restitution,
        rollingFriction: o.rollingFriction ?? m.rollingResistance,
        linearDamping: o.linearDamping ?? m.linearDamping,
        angularDamping: o.angularDamping ?? m.angularDamping,
    };
}

/** Constrói o `data` do LCPSchema a partir das opções de domínio. */
function buildLcpData(o: RigidBodyDomainOptions, flags = 0): Record<string, unknown> {
    const origin = o.position ?? [0, 0, 0];
    const rot = o.rotation ?? [0, 0, 0, 1];
    // A posição do corpo é a do centro de massa: a origem da forma mais o centro de massa girado.
    const com = shapeMass(o).com;
    const lifted = rotate(rot, com);
    const [px, py, pz] = [origin[0] + lifted[0], origin[1] + lifted[1], origin[2] + lifted[2]];
    const inertia = inertiaOf(o.mass, o);
    return {
        pos: [px, py, pz, invMassOf(o.mass)],
        rot: [...rot],
        // Pose predita = pose inicial: corpos estáticos (inv_mass 0) nunca passam por rb_predict, e a tabela de formas
        // lê a pose do dono do collider em pos_pred/rot_pred.
        pos_pred: [px, py, pz, 0],
        rot_pred: [...rot],
        I_inv: inertia.inverse,
        mat_props: packMatProps(o),
        inertia_axes: [inertia.axes[0], inertia.axes[1], inertia.axes[2], 0],
        // x = temporizador de sono (runtime), y = resistência ao rolamento, z = atrito estático, w = as regras de
        // combinação do material (`combineRules`; spec 045, R4).
        _rb_pad: [
            0,
            o.rollingFriction ?? 0,
            o.staticFriction ?? o.friction ?? 0.5,
            combineRules(o.material),
        ],
        // w = as marcas de movimento (`BODY_FLAG`; spec 045, T043).
        com: [com[0], com[1], com[2], flags],
    };
}

/** O colisor de uma forma convexa, com o centro e a orientação dados no referencial do corpo. */
function partCollider(
    part: RigidBodyPartShape,
    center: readonly [number, number, number],
    rotation: readonly [number, number, number, number],
): CompoundPart {
    const at = [center[0], center[1], center[2], 1];
    switch (part.shape) {
        case 'sphere':
            return new SphereCollider({ radius: part.radius, center: at });
        case 'box': {
            const box = new BoxCollider({
                halfExtents: [...part.halfExtents, part.radius ?? 0],
                center: at,
            });
            return rotation[3] === 1 ? box : { shape: box, rotation };
        }
        case 'capsule':
            return new CapsuleCollider({
                halfHeight: part.halfHeight,
                radius: part.radius,
                center: at,
                rotation,
            });
        case 'cylinder':
            return new CylinderCollider({
                halfHeight: part.halfHeight,
                radius: part.radius,
                round: part.round ?? 0,
                center: at,
                rotation,
            });
        case 'cone':
            return new ConeCollider({
                halfHeight: part.halfHeight,
                radius: part.radius,
                round: part.round ?? 0,
                center: at,
                rotation,
            });
        case 'convex':
            return new ConvexCollider({
                points: part.points,
                round: part.round ?? 0,
                center: at,
                rotation,
            });
    }
}

/**
 * Colisor coerente com a forma do body (anexado automaticamente — FR-008): o da forma, ou a composição das formas
 * filhas, com os centros a partir do centro de massa do corpo (a origem do corpo no solver).
 */
function colliderFor(
    o: RigidBodyShape,
): Exclude<CompoundPart, { shape: unknown }> | CompoundCollider | MeshCollider {
    // A malha (spec 046, T076): o colisor de malha com o contato pelos triângulos, no referencial da forma (o da
    // entidade, cuja pose é a do corpo menos o centro de massa).
    if (o.shape === 'mesh')
        return new MeshCollider({
            triangles: o.triangles,
            contact: 'triangles',
            ...(o.resolution === undefined ? {} : { resolution: o.resolution }),
        });
    const com = shapeMass(o).com;
    const parts = partsOf(o).map((part) => {
        const center = part.center ?? [0, 0, 0];
        return partCollider(
            part,
            [center[0] - com[0], center[1] - com[1], center[2] - com[2]],
            part.orientation ?? [0, 0, 0, 1],
        );
    });
    const only = parts[0];
    if (o.shape !== 'compound' && only !== undefined && only instanceof Collider) return only;
    return new CompoundCollider(parts);
}

/**
 * RigidBody — corpo rígido 6-DOF (3 translation + 3 rotation). Data class
 * pura: armazena estado serializável governado pelo `schema`. O integrador
 * (LCPFlow) é selecionado pelo schema (pool key = `schema.name`).
 *
 * Dois modos de construção:
 *  - **Domínio** (recomendado): `new RigidBody({ shape:'sphere', radius, mass, friction, … })`.
 *    Deriva `pos.w`/`mat_props`/`I_inv`/`inertia_axes`/`com` (setup-time), anexa o colisor
 *    coerente e um `Transform` inicial. Vocabulário de física, sem layout de buffer.
 *  - **Cru** (avançado): `new RigidBody({ schema, data })` — controle total do struct.
 */
export class RigidBody extends PhysicsBody {
    private readonly schema: StructSchema;
    /** O material mecânico do corpo (spec 045), ou `undefined`. */
    readonly material: MechanicalMaterial | undefined = undefined;
    /** As opções de domínio e as marcas do movimento, para refazer o que vem do material quando ele muda (C22). */
    private readonly domain:
        | { readonly options: RigidBodyDomainOptions; readonly flags: number }
        | undefined;
    /** O alvo do corpo cinemático (spec 045, T049): o recurso à parte, da CPU, que `moveTo` muda; `undefined` nos outros. */
    readonly kinematic: KinematicControl | undefined = undefined;
    /** O centro de massa a partir da origem da forma (o `moveTo` recebe a origem, o alvo é o centro de massa). */
    private readonly centerOfMass: readonly [number, number, number] = [0, 0, 0];
    /**
     * O pedido do autor ao sono (spec 045, T047/T048): o mesmo recurso dos corpos de partículas, parte do corpo e referido
     * pelo registro dele.
     */
    readonly sleepControl = new BodySleepControl();

    constructor(options: RigidBodyOptions) {
        super();
        this.add(this.sleepControl);
        if (isRaw(options)) {
            this.schema = options.schema;
            const raw = this.schema.applyDefaults(options.data ?? {});
            // O corpo cru do solver de corpos também tem o registro (o sono pelo canal): parado se a massa é zero.
            this.data =
                this.schema === LCPSchema
                    ? {
                          ...raw,
                          sleep_control: { body: this.sleepControl, index: 0 },
                          record: this.recordData(
                              ((raw.pos as number[] | undefined)?.[3] ?? 0) === 0
                                  ? BODY_FLAG.fixed
                                  : BODY_FLAG.sleeps,
                          ),
                      }
                    : raw;
            return;
        }
        validateDomain(options);
        // O material contra o solver (spec 045, T058).
        checkSupport('RigidBody', 'rígido (LCP)', options.material);
        this.schema = LCPSchema;
        this.material = options.material;
        // O corpo cinemático ou estático (spec 045, T043): massa zero no solver, com a marca dele no registro.
        const moving = withMaterial(options);
        const flags = motionFlags(options.motion);
        this.domain = { options, flags };
        const data = buildLcpData(flags === 0 ? moving : { ...moving, mass: 0 }, flags);
        // Fonte única de transform: a mesma `position` alimenta pos e Transform.
        const [px, py, pz] = options.position ?? [0, 0, 0];
        const rot = options.rotation ?? [0, 0, 0, 1];
        const com = shapeMass(options).com;
        this.centerOfMass = [com[0], com[1], com[2]];
        if (options.motion === 'kinematic') {
            // O alvo começa na pose inicial (o centro de massa); o registro guarda o slot dele (spec 045, T049).
            this.kinematic = new KinematicControl((data.pos as number[]).slice(0, 3), rot);
            this.add(this.kinematic);
            data.control = { body: this.kinematic, index: 0 };
        }
        // O registro do corpo (spec 045, T047): as marcas do movimento — o dinâmico pode dormir — e o pedido ao sono.
        this.data = {
            ...this.schema.applyDefaults({
                ...data,
                sleep_control: { body: this.sleepControl, index: 0 },
            }),
            record: this.recordData(flags === 0 ? BODY_FLAG.sleeps : flags),
        };
        this.add(new Transform({ position: [px, py, pz, 1], rotation: [...rot] }));
        this.add(colliderFor(options).filter(options.layer ?? 1, options.mask ?? 0xffffffff));
    }

    /**
     * Move o corpo cinemático à mão (spec 045, T049): a pose da origem da forma (a mesma de `position`/`rotation` nas
     * opções) em que ele chega no fim do quadro; o solver tira dela a velocidade do passo, e o corpo empurra os outros
     * sem ser empurrado.
     * @throws Error se o corpo não é cinemático (`motion: 'kinematic'`).
     */
    moveTo(
        position: readonly [number, number, number],
        rotation: readonly [number, number, number, number] = [0, 0, 0, 1],
    ): void {
        if (this.kinematic === undefined)
            throw new Error(
                "RigidBody.moveTo: só o corpo cinemático (motion: 'kinematic') se move à mão.",
            );
        const lifted = rotate(rotation, this.centerOfMass);
        this.kinematic.set(
            [position[0] + lifted[0], position[1] + lifted[1], position[2] + lifted[2]],
            rotation,
        );
    }

    /**
     * O que o material dá ao registro do corpo, com o material como está agora (C22): o inverso da massa (`pos.w`), a
     * inércia inversa, o quique, o atrito, o amortecimento, a resistência ao rolamento, o atrito estático e as regras de
     * combinação. O `LCPFlow` regrava esses campos quando o material muda; a pose e a velocidade, que a GPU avança, não
     * são tocadas. `undefined` sem material.
     */
    materialRecord(): Record<string, unknown> | undefined {
        if (this.domain === undefined || this.material === undefined) return undefined;
        const { options, flags } = this.domain;
        const moving = withMaterial(options);
        return buildLcpData(flags === 0 ? moving : { ...moving, mass: 0 }, flags);
    }

    /** Acorda o corpo já (spec 045, T048): o estágio do sono atende no quadro seguinte. */
    wake(): void {
        this.sleepControl.request(false);
    }

    /** Adormece o corpo já (spec 045, T048): o solver deixa de avançá-lo a partir do quadro seguinte. */
    sleep(): void {
        this.sleepControl.request(true);
    }

    /** O registro do corpo (`BodyRecord`, um): a faixa é o próprio corpo; sem material por corpo nem alvo no registro. */
    private recordData(flags: number): BodyRecordData {
        return {
            first: [0],
            count: [1],
            material: [NONE.value],
            // O sono do rígido é decidido pela ilha do solver a cada passo; o estágio do sono só o copia (`rigid`).
            flags: [flags | BODY_FLAG.rigid],
            max_speed: [0],
            sleep_control: [{ body: this.sleepControl, index: 0 }],
            kinematic: [0],
            kinematic_first: [0],
        };
    }

    /**
     * O registro do corpo (spec 045, T047; um slot, com os slots resolvidos pela C2) e o sono (o canal `BodySleep`,
     * escrito pelo `BodySleepFlow` e lido pela ilha do solver).
     */
    private recordDescriptors(): GPUDescriptor[] {
        return [
            {
                id: 'record',
                role: 'storage-rw',
                schema: BodyRecordSchema,
                storage: 'pool',
                upload: 'initial',
                count: 1,
                slotRefs: { first: 'self:body', sleep_control: 'ref:request' },
            },
            {
                id: 'sleep',
                role: 'storage-rw',
                schema: BodySleepSchema,
                storage: 'pool',
                upload: 'never',
                history: { depth: 2 },
            },
        ];
    }

    /** O corpo tem registro (o do solver de corpos)? */
    private get recorded(): boolean {
        return this.schema === LCPSchema;
    }

    /**
     * Pool storage para coalescer N RigidBodies do mesmo schema em 1 buffer GPU; e a série temporal da energia do corpo
     * (spec 037: o canal `BodyEnergy`, no mesmo slot, de 8 fatias), alocada só quando um `EnergyMeter` a pede.
     */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'body',
                role: 'storage-rw',
                schema: this.schema,
                storage: 'pool',
                // A simulação é dona do estado após a inserção: a CPU envia só o spawn.
                upload: 'initial',
                ...(this.recorded
                    ? {
                          slotRefs: {
                              body_record: 'self:record',
                              sleep_control: 'ref:request',
                              ...(this.kinematic !== undefined ? { control: 'ref:target' } : {}),
                          },
                      }
                    : {}),
            },
            {
                id: 'energy',
                role: 'storage-rw',
                schema: BodyEnergySchema,
                storage: 'pool',
                upload: 'never',
                allocation: 'onDemand',
                history: { depth: BODY_ENERGY_HISTORY },
            },
            ...(this.recorded ? this.recordDescriptors() : []),
            {
                // A reação de quem toca o corpo (P7): os solvers de partículas somam, o `RigidReactionFlow` aplica.
                id: 'reaction',
                role: 'storage-rw',
                schema: RigidReactionSchema,
                storage: 'pool',
                upload: 'never',
            },
        ];
    }
}
