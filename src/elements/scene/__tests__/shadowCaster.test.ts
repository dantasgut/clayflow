import { describe, expect, it } from 'vitest';
import { DefaultEventBus } from '../../../scene/events/DefaultEventBus';
import type { ShadowUnavailablePayload } from '../../../scene/events/EventMap';
import { NONE } from '../../../scene/shaders/engineConstants';
import { World } from '../../../scene/world/World';
import { FluidField } from '../../fields/FluidField';
import { DirectionalLight } from '../DirectionalLight';
import { Light } from '../Light';
import { PointLight } from '../PointLight';
import { SpotLight } from '../SpotLight';
import { lightVisibilityPoint } from '../points/lighting';
import { LightViewAtlas } from '../LightViewAtlas';
import { liveShadowViews, shadowViewsByEvent } from '../shadowCaster';
import { Camera } from '../Camera';
import { OffscreenRenderTarget } from '../RenderTarget';
import { View, viewIndicesByEvent } from '../View';

/** Uma cena com as vistas de sombra por evento, o teto `views` e os avisos recebidos. */
function scene(views: number) {
    const events = new DefaultEventBus();
    const world = new World(events);
    const unavailable: ShadowUnavailablePayload[] = [];
    events.on('shadowUnavailable', (e) => unavailable.push(e));
    const off = shadowViewsByEvent(world, events, () => ({ views }));
    const atlas = (): LightViewAtlas | undefined => {
        const id = world.queryBySchemaName(LightViewAtlas.schema.name)[0];
        return id === undefined
            ? undefined
            : world.resourcesOf(id).find((r): r is LightViewAtlas => r instanceof LightViewAtlas);
    };
    const add = (castShadow = true): DirectionalLight => {
        const light = new DirectionalLight({ castShadow });
        world.insert(light);
        return light;
    };
    /** O envio do pool das luzes (o que a C2 anuncia quando uma luz muda). */
    const lightsWritten = (fields?: readonly string[]): void => {
        events.emit('poolWritten', {
            poolKey: Light.schema.name,
            schema: Light.schema,
            ranges: [],
            ...(fields === undefined ? {} : { fields }),
        });
    };
    const viewOf = (light: DirectionalLight): number => light.shadowMap!.data.view;
    /** A luz compõe a contribuição de sombra? */
    const shadowed = (light: DirectionalLight): boolean =>
        light
            .getSceneContributions()
            .find((c) => c.point === lightVisibilityPoint)
            ?.build(() => 0) !== undefined;
    return { world, events, unavailable, atlas, add, lightsWritten, viewOf, shadowed, off };
}

describe('vistas de sombra por evento (spec 013, R8)', () => {
    it('acima do teto: shadowUnavailable com a luz e o motivo; ela fica sem vista e sem contribuição de sombra', () => {
        // Arrange
        const s = scene(2);
        // Act
        const [a, b, c] = [s.add(), s.add(), s.add()];
        // Assert: as duas primeiras, na ordem de entrada, têm sombra; a terceira é avisada.
        expect([a, b, c].map(s.viewOf)).toEqual([0, 1, NONE.value]);
        expect(s.unavailable).toEqual([{ light: c, reason: 'limit' }]);
        expect([a, b, c].map(s.shadowed)).toEqual([true, true, false]);
        expect(liveShadowViews(s.world, s.atlas()!).map((v) => v.map)).toEqual([
            a.shadowMap,
            b.shadowMap,
        ]);
    });

    it('o aviso sai uma vez enquanto a luz espera, e a faixa que outra libera é dela, na ordem de entrada', () => {
        const s = scene(2);
        const [a, b, c, d] = [s.add(), s.add(), s.add(), s.add()];
        expect(s.unavailable.map((e) => e.light)).toEqual([c, d]);
        // Outra mudança das luzes não repete o aviso.
        s.lightsWritten();
        expect(s.unavailable).toHaveLength(2);
        // A primeira sai: a terceira (a que esperava há mais tempo) fica com a faixa dela; a quarta segue esperando.
        s.world.remove(a);
        expect([b, c, d].map(s.viewOf)).toEqual([1, 0, NONE.value]);
        expect(s.shadowed(c)).toBe(true);
        expect(s.unavailable).toHaveLength(2);
        // A terceira volta a ficar sem sombra depois (uma luz anterior a ela volta a projetar): novo aviso.
        b.data.castShadow = 0;
        s.lightsWritten(['castShadow']);
        expect([b, c, d].map(s.viewOf)).toEqual([NONE.value, 0, 1]);
        b.data.castShadow = 1;
        s.lightsWritten(['castShadow']);
        expect([b, c, d].map(s.viewOf)).toEqual([1, 0, NONE.value]);
        expect(s.unavailable.map((e) => e.light)).toEqual([c, d, d]);
    });

    it('a luz que desliga castShadow em execução libera a faixa; ligar de novo a devolve, sem mexer nas outras', () => {
        const s = scene(4);
        const [a, b] = [s.add(), s.add()];
        const generation = s.atlas()!.generationOf(1);
        a.data.castShadow = 0;
        // Outro campo das luzes mudado não reavalia as vistas.
        s.lightsWritten(['direction']);
        expect(s.viewOf(a)).toBe(0);
        s.lightsWritten(['castShadow']);
        expect([a, b].map(s.viewOf)).toEqual([NONE.value, 1]);
        expect(s.shadowed(a)).toBe(false);
        expect(s.atlas()!.data.live).toBe(1);
        a.data.castShadow = 1;
        s.lightsWritten(['castShadow']);
        expect([a, b].map(s.viewOf)).toEqual([0, 1]);
        // A faixa da outra luz não mudou de geração (o cache dela segue).
        expect(s.atlas()!.generationOf(1)).toBe(generation);
        expect(s.unavailable).toEqual([]);
    });

    it('a luz criada sem sombra não tem mapa nem vista; sem nenhuma luz que projete, o atlas sai da cena', () => {
        const s = scene(4);
        const plain = s.add(false);
        expect(plain.shadowMap).toBeUndefined();
        expect(s.atlas()).toBeUndefined();
        const a = s.add();
        expect(s.atlas()).toBeDefined();
        a.data.castShadow = 0;
        s.lightsWritten(['castShadow']);
        expect(s.atlas()).toBeUndefined();
        a.data.castShadow = 1;
        s.lightsWritten(['castShadow']);
        expect(s.viewOf(a)).toBe(0);
        s.world.remove(a);
        expect(s.atlas()).toBeUndefined();
    });

    it('o teto que baixa (a troca de perfil) tira as vistas além dele, com o aviso; o que sobe as devolve', () => {
        // Arrange
        const s = scene(4);
        const lights = [s.add(), s.add(), s.add()];
        expect(s.unavailable).toEqual([]);
        // Act: o teto de vistas cai para 1.
        s.atlas()!.limit({ views: 1, atlasPagesMax: 16 });
        // Assert: só a primeira luz segue com sombra; as outras duas são avisadas.
        expect(lights.map(s.viewOf)).toEqual([0, NONE.value, NONE.value]);
        expect(s.unavailable).toEqual([
            { light: lights[1], reason: 'limit' },
            { light: lights[2], reason: 'limit' },
        ]);
        expect(s.atlas()!.data).toMatchObject({ views: 1, live: 1 });
        // O teto sobe: as três voltam, na ordem de entrada.
        s.atlas()!.limit({ views: 4, atlasPagesMax: 48 });
        expect(lights.map(s.viewOf)).toEqual([0, 1, 2]);
        expect(s.unavailable).toHaveLength(2);
    });

    it('a luz de foco conta uma vista e a pontual seis, na mesma conta do teto e com o mesmo aviso (spec 013, T030)', () => {
        // Arrange: o teto de oito vistas.
        const s = scene(8);
        const insert = <T extends SpotLight | PointLight>(light: T): T => {
            s.world.insert(light);
            return light;
        };
        // Act: uma de foco, uma pontual, e mais uma pontual (que não cabe: sobraria uma vista).
        const spot = insert(new SpotLight({ castShadow: true }));
        const point = insert(new PointLight({ castShadow: true }));
        const second = insert(new PointLight({ castShadow: true }));
        const after = insert(new SpotLight({ castShadow: true }));
        // Assert: as vistas de cada mapa, as faixas seguidas da pontual e as faces delas.
        expect(spot.shadowMap!.views).toHaveLength(1);
        expect(point.shadowMap!.views).toHaveLength(6);
        expect(spot.shadowMap!.views[0]).toEqual({ projection: 'perspective' });
        expect([spot, point].map((l) => l.shadowMap!.data.view)).toEqual([0, 1]);
        const live = liveShadowViews(s.world, s.atlas()!);
        expect(live.map((v) => [v.view, v.face])).toEqual([
            [0, 0],
            [1, 0],
            [2, 1],
            [3, 2],
            [4, 3],
            [5, 4],
            [6, 5],
        ]);
        // A segunda pontual não cabe e é avisada; a de foco que entrou depois dela também espera (a ordem de entrada).
        expect(second.shadowMap!.data.view).toBe(NONE.value);
        expect(after.shadowMap!.data.view).toBe(NONE.value);
        expect(s.unavailable).toEqual([
            { light: second, reason: 'limit' },
            { light: after, reason: 'limit' },
        ]);
        // A primeira pontual sai: a segunda fica com as seis faixas e a de foco com a última.
        s.world.remove(point);
        expect(second.shadowMap!.data.view).toBe(1);
        expect(after.shadowMap!.data.view).toBe(7);
        // A luz local sem sombra não tem mapa.
        expect(new SpotLight().shadowMap).toBeUndefined();
        expect(new PointLight().shadowMap).toBeUndefined();
    });

    it('a vista de meio recebe as luzes direcionais da cena na ordem de entrada, até o que declara, com ou sem sombra (spec 042)', () => {
        // Arrange
        const s = scene(4);
        const first = s.add(false);
        s.world.insert(new PointLight());
        const field = new FluidField();
        // Act
        s.world.insert(field);
        // Assert
        const atlas = s.atlas()!;
        expect(atlas.mediumLights(field)).toEqual([first]);
        const revision = atlas.mediumRevision;
        const second = s.add();
        const third = s.add();
        expect(atlas.mediumLights(field)).toEqual([first, second]);
        expect(atlas.mediumRevision).toBeGreaterThan(revision);
        s.world.remove(first);
        expect(atlas.mediumLights(field)).toEqual([second, third]);
        // A luz que deixa de ser direcional sai das luzes da vista quando o pool é enviado.
        second.data.kind = 1;
        s.lightsWritten(['kind']);
        expect(atlas.mediumLights(field)).toEqual([third]);
    });

    it('cancelado, deixa de acompanhar a cena', () => {
        const s = scene(1);
        s.add();
        s.off();
        const late = s.add();
        expect(s.viewOf(late)).toBe(NONE.value);
        expect(s.unavailable).toEqual([]);
    });

    it('com vistas do quadro (spec 044, US6): cada mapa tem um referencial por vista; o da direcional, uma faixa por vista; a câmera de cada vista leva o índice dela', () => {
        const s = scene(16);
        const offIndices = viewIndicesByEvent(s.world, s.events);
        const sun = s.add();
        const lamp = new PointLight({ castShadow: true });
        s.world.insert(lamp);
        expect(sun.shadowMap!.sceneViews).toBe(1);
        expect(
            liveShadowViews(s.world, s.atlas()!).map((v) => [v.view, v.face, v.sceneView]),
        ).toEqual([[0, 0, 0], ...[0, 1, 2, 3, 4, 5].map((f) => [1 + f, f, undefined])]);
        // A segunda vista entra: a C2 anuncia `viewAdded`.
        const camera = new Camera();
        const target = new OffscreenRenderTarget({ width: 64, height: 32 });
        const view = new View({ name: 'second', camera, target });
        s.world.insert(camera);
        s.world.insert(target);
        s.world.insert(view);
        s.events.emit('viewAdded', { view: 'second' });
        expect(camera.data.view).toBe(1);
        expect(sun.shadowMap!.sceneViews).toBe(2);
        expect(lamp.shadowMap!.sceneViews).toBe(2);
        // A direcional: duas faixas (uma por vista); a pontual: as seis de sempre.
        expect(sun.shadowMap!.views.length).toBe(2);
        expect(lamp.shadowMap!.views.length).toBe(6);
        expect(sun.shadowMap!.getDescriptors().find((d) => d.id === 'matrix')!.count).toBe(2);
        const live = liveShadowViews(s.world, s.atlas()!);
        expect(live.length).toBe(8);
        expect(
            live.filter((v) => v.map === sun.shadowMap).map((v) => [v.face, v.sceneView]),
        ).toEqual([
            [0, 0],
            [0, 1],
        ]);
        expect(live.filter((v) => v.map === lamp.shadowMap).map((v) => v.sceneView)).toEqual(
            new Array(6).fill(undefined),
        );
        // A vista sai: um referencial por mapa, a câmera volta ao índice 0.
        s.world.remove(view);
        s.events.emit('viewRemoved', { view: 'second' });
        expect(camera.data.view).toBe(0);
        expect(sun.shadowMap!.sceneViews).toBe(1);
        expect(
            sun.shadowMap!.getDescriptors().find((d) => d.id === 'matrix')!.count,
        ).toBeUndefined();
        expect(liveShadowViews(s.world, s.atlas()!).length).toBe(7);
        offIndices();
    });
});
