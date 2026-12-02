import { describe, expect, it } from 'vitest';
import { DefaultEventBus } from '../../../../scene/events/DefaultEventBus';
import { World } from '../../../../scene/world/World';
import { RayScene } from '../../../raytrace/RayScene';
import { DirectionalLight } from '../../../scene/DirectionalLight';
import { Light } from '../../../scene/Light';
import { lightVisibilityPoint } from '../../../scene/points/lighting';
import { shadowViewsByEvent } from '../../../scene/shadowCaster';
import { RayShadow } from '../RayShadow';
import { rayShadowsByEvent } from '../rayShadowsByEvent';

function scene(views: number) {
    const events = new DefaultEventBus();
    const world = new World(events);
    const offViews = shadowViewsByEvent(world, events, () => ({ views }));
    const off = rayShadowsByEvent(world, events);
    const count = (schema: { name: string }): number => world.queryBySchemaName(schema.name).length;
    const rayShadows = (): number =>
        [...world.allRecords()].filter((r) => r.resources.some((x) => x instanceof RayShadow))
            .length;
    const lightsWritten = (fields: readonly string[]): void => {
        events.emit('poolWritten', {
            poolKey: Light.schema.name,
            schema: Light.schema,
            ranges: [],
            fields,
        });
    };
    return { events, world, off, offViews, count, rayShadows, lightsWritten };
}

describe('sombra por raio por evento (spec 042, T084)', () => {
    it('sem luz além do teto, a cena não tem o RayShadow', () => {
        const s = scene(2);
        s.world.insert(new DirectionalLight({ castShadow: true }));
        s.world.insert(new DirectionalLight({ castShadow: false }));
        expect(s.rayShadows()).toBe(0);
    });

    it('a luz com sombra pedida além do teto de vistas traz o RayShadow e a estrutura de raios; sem ela, ele sai', () => {
        // Arrange
        const s = scene(1);
        s.world.insert(new DirectionalLight({ castShadow: true }));
        expect(s.rayShadows()).toBe(0);
        // Act
        const beyond = new DirectionalLight({ castShadow: true });
        s.world.insert(beyond);
        // Assert
        expect(s.rayShadows()).toBe(1);
        expect(s.count(RayScene.schema)).toBe(1);
        // A luz que desliga a sombra deixa de esperar.
        beyond.data.castShadow = 0;
        s.lightsWritten(['castShadow']);
        expect(s.rayShadows()).toBe(0);
    });

    it('o RayShadow contribui a light_visibility', () => {
        const contribution = new RayShadow().getSceneContributions()[0]!;
        expect(contribution.point).toBe(lightVisibilityPoint);
        expect(contribution.build(() => undefined)?.name).toBe('light_ray_shadow');
    });

    it('cancelado, deixa de acompanhar a cena', () => {
        const s = scene(1);
        s.world.insert(new DirectionalLight({ castShadow: true }));
        s.off();
        s.world.insert(new DirectionalLight({ castShadow: true }));
        expect(s.rayShadows()).toBe(0);
    });
});
