import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Entity } from '../../../scene/contracts/Entity';
import type { EventBus } from '../../../scene/events/EventBus';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { World } from '../../../scene/world/World';
import { JointConstraint, type JointConstraintValues } from '../constraints/JointConstraint';
import type { RigidBody } from './RigidBody';

/** Uma junta do conjunto: os dois elos pelo índice em `links`, e o resto como na `JointConstraint`. */
export interface ArticulatedJoint extends Omit<JointConstraintValues, 'a' | 'b'> {
    /** O índice do primeiro elo em `links`. */
    readonly a: number;
    /** O índice do segundo elo em `links`. */
    readonly b: number;
}

/** Opções de um `ArticulatedBody`: os elos e as juntas entre eles. */
export interface ArticulatedBodyOptions {
    /** Os elos (corpos rígidos), ainda fora da cena. */
    readonly links: readonly RigidBody[];
    /** As juntas entre os elos. */
    readonly joints: readonly ArticulatedJoint[];
}

/**
 * ArticulatedBody — um corpo articulado (spec 045, T062): elos rígidos e juntas declarados como um conjunto — um braço,
 * um boneco, uma corrente de elos rígidos. Cada elo é um corpo rígido com a sua entidade (o slot no pool é por
 * entidade), e cada junta precisa dos dois elos na cena antes dela: o conjunto entra na cena como um Resource, e
 * `articulatedBodiesByEvent` insere os elos e depois as juntas quando ele entra, e os tira quando ele sai.
 *
 * O conjunto é um corpo (spec 045, T095): as juntas dele são resolvidas por cores no solver dos rígidos (spec 046, a
 * coloração das juntas) e ligam os elos numa ilha — o conjunto dorme e acorda inteiro (um elo tocado acorda todos);
 * `wake()`/`sleep()` pedem para o conjunto; a energia do conjunto é a soma das séries dos elos
 * (`ArticulatedBody.energyOf`). Uma junta com `breakForce`/`breakTorque` quebra (T092) e o conjunto se separa.
 */
export class ArticulatedBody extends Entity<Record<string, never>> implements Resource {
    state: ResourceState = ResourceState.Uninitialized;
    /** Os elos, na ordem dada. */
    readonly links: readonly RigidBody[];
    /** As juntas, na ordem dada. */
    readonly joints: readonly JointConstraint[];

    constructor(options: ArticulatedBodyOptions) {
        super();
        if (options.links.length === 0)
            throw new RangeError('ArticulatedBody: o conjunto precisa de ao menos um elo.');
        if (new Set(options.links).size !== options.links.length)
            throw new RangeError('ArticulatedBody: um elo aparece duas vezes.');
        const linkOf = (i: number, which: string, k: number): RigidBody => {
            const link = options.links[i];
            if (link === undefined || !Number.isInteger(i))
                throw new RangeError(
                    `ArticulatedBody: a junta ${k} aponta o elo ${which} ${i} (há ${options.links.length}).`,
                );
            return link;
        };
        this.links = [...options.links];
        this.joints = options.joints.map((j, k) => {
            if (j.a === j.b)
                throw new RangeError(
                    `ArticulatedBody: a junta ${k} liga o elo ${j.a} a ele mesmo.`,
                );
            return new JointConstraint({ ...j, a: linkOf(j.a, 'a', k), b: linkOf(j.b, 'b', k) });
        });
        this.data = {};
    }

    /** Acorda o conjunto já (todos os elos; a ilha deles acorda junto). */
    wake(): void {
        for (const link of this.links) link.wake();
    }

    /** Adormece o conjunto já (todos os elos). */
    sleep(): void {
        for (const link of this.links) link.sleep();
    }

    /**
     * A energia do conjunto (J): a soma, campo a campo, das séries dos elos lidas (`resources.readAll(conjunto.links,
     * 'energy')`) — a cinética, a potencial, a potência e a dissipada na janela. Um elo sem leitura conta zero.
     */
    static energyOf(series: readonly (Record<string, unknown> | undefined)[]): {
        kinetic: number;
        potential: number;
        power: number;
        window: number;
    } {
        const out = { kinetic: 0, potential: 0, power: 0, window: 0 };
        for (const s of series)
            for (const key of Object.keys(out) as (keyof typeof out)[])
                out[key] += Number(s?.[key] ?? 0);
        return out;
    }

    /** Sem dado de GPU próprio: os elos e as juntas são os recursos. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}

/**
 * Os membros dos corpos articulados da cena por evento (spec 045, T062): quando um `ArticulatedBody` entra, os elos
 * entram (cada um na sua entidade) e depois as juntas; quando ele sai, saem as juntas e depois os elos. Devolve o
 * cancelamento.
 */
export function articulatedBodiesByEvent(world: World, events: EventBus): () => void {
    const insert = (body: ArticulatedBody): void => {
        for (const link of body.links)
            if (world.entityIdOfResource(link) === undefined) world.insert(link);
        for (const joint of body.joints)
            if (world.entityIdOfResource(joint) === undefined) world.insert(joint);
    };
    const remove = (body: ArticulatedBody): void => {
        for (const member of [...body.joints, ...body.links])
            if (world.entityIdOfResource(member) !== undefined) world.remove(member);
    };
    return events.on('resourcesChanged', (e) => {
        for (const r of e.added) if (r instanceof ArticulatedBody) insert(r);
        for (const r of e.removed) if (r instanceof ArticulatedBody) remove(r);
    });
}
