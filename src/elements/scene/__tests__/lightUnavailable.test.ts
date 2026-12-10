import { describe, expect, it } from 'vitest';
import { DefaultEventBus } from '../../../scene/events/DefaultEventBus';
import type { LightUnavailablePayload } from '../../../scene/events/EventMap';
import { World } from '../../../scene/world/World';
import { renderScene } from '../../../presentation/flows/__tests__/helpers/renderHarness';
import { FluidField } from '../../fields/FluidField';
import { DirectionalLight } from '../DirectionalLight';
import { LIGHT_LOCAL } from '../Light';
import { PointLight } from '../PointLight';
import { shadowViewsByEvent } from '../shadowCaster';
import { SKY_LIGHTS, Sky } from '../sky/Sky';
import { SkyFlow } from '../sky/SkyFlow';

// O aviso `lightUnavailable` (spec 042, G6; T032): a luz que fica fora do teto de um sistema de luz é anunciada, uma vez
// enquanto fica de fora — nunca um resultado diferente em silêncio.

describe('lightUnavailable (spec 042, T032)', () => {
    it('a direcional além do que o mapa da luz pelo meio atende é avisada uma vez, com o teto e o sistema', () => {
        // Arrange: a água pede as primeiras direcionais da cena; uma pontual não conta.
        const events = new DefaultEventBus();
        const world = new World(events);
        const warnings: LightUnavailablePayload[] = [];
        events.on('lightUnavailable', (e) => warnings.push(e));
        shadowViewsByEvent(world, events, () => ({ views: 4 }));
        const field = new FluidField();
        world.insert(field);
        world.insert(new PointLight());
        const wanted = Math.max(...field.shadowMediumViews().map((v) => v.directionalLights ?? 0));
        const lights: DirectionalLight[] = [];
        // Act: uma direcional a mais do que o meio atende, e depois outra luz qualquer (o conjunto é conferido de novo).
        for (let k = 0; k <= wanted; k++) {
            const light = new DirectionalLight({ castShadow: false });
            lights.push(light);
            world.insert(light);
        }
        world.insert(new PointLight());
        // Assert: só a última direcional, uma vez.
        expect(warnings).toEqual([{ light: lights[wanted], limit: wanted, system: 'medium' }]);
        // A que sai dá lugar: a avisada passa a ser atendida, e se outra ficar de fora o aviso é dela.
        world.remove(lights[0]!);
        const extra = new DirectionalLight({ castShadow: false });
        world.insert(extra);
        expect(warnings.map((w) => w.light)).toEqual([lights[wanted], extra]);
    });

    it('a direcional além do teto do céu não ilumina a atmosfera e é avisada uma vez', async () => {
        // Arrange: o sol do céu e direcionais até uma além do teto.
        const s = await renderScene();
        const warnings: LightUnavailablePayload[] = [];
        s.scene.events.on('lightUnavailable', (e) => warnings.push(e));
        const sun = new DirectionalLight({ direction: [0, -1, 0, 0], intensity: 100000 });
        s.scene.world.insert(sun);
        const sky = new Sky({ sun });
        s.scene.world.insert(sky);
        s.scene.flows.register((ctx) => new SkyFlow(ctx), {
            type: 'sky',
            phase: 'transform',
            priority: -55,
        });
        const others: DirectionalLight[] = [];
        for (let k = 0; k < SKY_LIGHTS; k++) {
            const light = new DirectionalLight({ direction: [1, -1, 0, 0], intensity: 1000 });
            others.push(light);
            s.scene.world.insert(light);
        }
        // Act
        s.step();
        s.step();
        // Assert: as do teto no céu; a última, avisada uma vez.
        expect(sky.data.lights.filter((slot) => slot !== 0xffffffff)).toHaveLength(SKY_LIGHTS);
        expect(warnings).toEqual([
            { light: others[SKY_LIGHTS - 1], limit: SKY_LIGHTS, system: 'sky' },
        ]);
    });
    it('a direcional nascida na cena (`local`: a luz de estúdio) leva a marca e não ilumina a atmosfera', async () => {
        // Arrange: o sol do céu, uma direcional de fora e uma de estúdio.
        const s = await renderScene();
        const sun = new DirectionalLight({ direction: [0, -1, 0, 0], intensity: 100000 });
        s.scene.world.insert(sun);
        const sky = new Sky({ sun });
        s.scene.world.insert(sky);
        s.scene.flows.register((ctx) => new SkyFlow(ctx), {
            type: 'sky',
            phase: 'transform',
            priority: -55,
        });
        const moon = new DirectionalLight({ direction: [1, -1, 0, 0], intensity: 1 });
        const studio = new DirectionalLight({
            direction: [1, -0.2, 0, 0],
            intensity: 4,
            local: true,
        });
        s.scene.world.insert(moon);
        s.scene.world.insert(studio);
        // Act
        s.step();
        s.step();
        // Assert: a marca no dado da luz; no céu, só o sol e a de fora.
        expect((studio.data.source[3] ?? 0) & LIGHT_LOCAL).toBe(LIGHT_LOCAL);
        expect((moon.data.source[3] ?? 0) & LIGHT_LOCAL).toBe(0);
        expect(sky.data.lights.filter((slot) => slot !== 0xffffffff)).toHaveLength(2);
    });
});
