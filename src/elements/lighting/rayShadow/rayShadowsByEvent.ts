import type { Resource } from '../../../scene/contracts/Resource';
import type { EventBus } from '../../../scene/events/EventBus';
import { NONE } from '../../../scene/shaders/engineConstants';
import type { World } from '../../../scene/world/World';
import { RayScene } from '../../raytrace/RayScene';
import { Light } from '../../scene/Light';
import { ShadowMap } from '../../scene/ShadowMap';
import { RayShadow } from './RayShadow';

/**
 * A sombra por raio no desenho por evento (spec 042, T084): enquanto alguma luz com `castShadow` está sem a sombra do
 * método dela — a direcional, a pontual e a de foco sem vista no atlas das vistas da luz (acima do teto, ou sem mapa),
 * a de área sem canal do filtro —, a cena tem um `RayShadow` (e a estrutura de raios, se não há); sem nenhuma, ele sai.
 * Registrar depois de quem dá as vistas e os canais (`shadowViewsByEvent`, `areaShadowsByEvent`): no mesmo evento, vê o
 * que eles já decidiram. Reavalia quando recursos entram ou saem e quando o pool das luzes ou o dos mapas é enviado.
 * Devolve o cancelamento.
 */
export function rayShadowsByEvent(world: World, events: EventBus): () => void {
    let shadow: RayShadow | undefined;
    for (const record of world.allRecords())
        for (const r of record.resources) if (r instanceof RayShadow) shadow = r;
    /** A luz pede sombra e não tem a do método dela? */
    const waiting = (light: Light, resources: readonly Resource[]): boolean => {
        if (light.data.castShadow !== 1) return false;
        // A de área: o canal + 1 do filtro fica do bit 8 para cima das marcas de `source`.
        if (light.data.kind === 3) return Math.floor((light.data.source[3] ?? 0) / 256) === 0;
        const map = resources.find((r): r is ShadowMap => r instanceof ShadowMap);
        return (map?.data.view ?? NONE.value) === NONE.value;
    };
    let settling = false;
    const settle = (): void => {
        if (settling) return;
        settling = true;
        let any = false;
        for (const id of world.queryBySchemaName(Light.schema.name)) {
            const resources = world.resourcesOf(id);
            const light = resources.find((r): r is Light => r instanceof Light);
            if (light !== undefined && waiting(light, resources)) {
                any = true;
                break;
            }
        }
        if (!any) {
            if (shadow !== undefined && world.entityIdOfResource(shadow) !== undefined)
                world.remove(shadow);
            shadow = undefined;
        } else if (shadow === undefined) {
            if (world.queryBySchemaName(RayScene.schema.name).length === 0)
                world.insert(new RayScene());
            shadow = new RayShadow();
            world.insert(shadow);
        }
        settling = false;
    };
    settle();
    const offs = [
        events.on('resourcesChanged', (e) => {
            const concerns = (r: Resource): boolean => r instanceof Light || r instanceof ShadowMap;
            if (e.added.some(concerns) || e.removed.some(concerns)) settle();
        }),
        events.on('poolWritten', (e) => {
            if (e.schema.name === ShadowMap.schema.name) settle();
            else if (e.schema.name === Light.schema.name) {
                const fields = e.fields;
                if (
                    fields === undefined
                    || fields.includes('castShadow')
                    || fields.includes('source')
                    || fields.includes('kind')
                )
                    settle();
            }
        }),
        // A luz que acabou de ficar além de um teto.
        events.on('shadowUnavailable', settle),
    ];
    return () => {
        for (const off of offs) off();
    };
}
