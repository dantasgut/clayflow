import type { Resource } from '../../../scene/contracts/Resource';
import type { EventBus } from '../../../scene/events/EventBus';
import type { World } from '../../../scene/world/World';
import { ParticlePhysics } from '../ParticlePhysics';
import { MechanicalMaterial } from './MechanicalMaterial';

/**
 * O material padrão da cena por evento (spec 045, R2): o material dos corpos que não declaram um. Entra na cena na
 * montagem dela, antes de qualquer outro material — ocupa o slot 0 do pool, que é onde os programas o leem
 * (`MATERIAL_DEFAULT`). Por compatibilidade, as propriedades de material do `ParticlePhysics` da cena (densidade,
 * viscosidade, restituição, módulo de Young, Poisson) valem para ele: escritas quando um `ParticlePhysics` entra, sai ou
 * é enviado. Devolve o cancelamento (que tira o material da cena).
 */
export function defaultMaterialByEvent(world: World, events: EventBus): () => void {
    const material = new MechanicalMaterial({}, { sceneDefault: true });
    world.insert(material);
    const sync = (): void => {
        const physics = ParticlePhysics.of(world).data;
        const now = material.options();
        if (
            now.density === physics.restDensity
            && now.viscosity === physics.viscosity
            && now.restitution === physics.restitution
            && now.youngModulus === physics.youngModulus
            && now.poissonRatio === physics.poissonRatio
        )
            return;
        material.set({
            density: physics.restDensity,
            viscosity: physics.viscosity,
            restitution: physics.restitution,
            youngModulus: physics.youngModulus,
            poissonRatio: physics.poissonRatio,
        });
    };
    sync();
    const concerns = (r: Resource): boolean => r instanceof ParticlePhysics;
    const offs = [
        events.on('resourcesChanged', (e) => {
            if (e.added.some(concerns) || e.removed.some(concerns)) sync();
        }),
        events.on('resourceReady', (e) => {
            if (concerns(e.payload.resource)) sync();
        }),
    ];
    return () => {
        for (const off of offs) off();
        if (world.entityIdOfResource(material) !== undefined) world.remove(material);
    };
}
