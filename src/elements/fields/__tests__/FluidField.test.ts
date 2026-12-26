import { describe, expect, it, vi } from 'vitest';
import { FluidBody } from '../../physics/bodies/FluidBody';
import { PointSpriteMaterial } from '../../material/PointSpriteMaterial';
import { ParticlePhysics } from '../../physics/ParticlePhysics';
import { Camera } from '../../scene/Camera';
import { Transform } from '../../scene/Transform';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { FieldBath } from '../FieldBath';
import {
    registerStages,
    renderScene,
    waterMaterial,
} from '../../../presentation/flows/__tests__/helpers/renderHarness';
import {
    rayVolumeSurfacePoint,
    rayVolumeBoundsPoint,
    rayVolumeHitPoint,
    rayVolumeBeginPoint,
    rayVolumeLightPoint,
    rayVolumeScatterPoint,
    rayVolumeOccupiedPoint,
    rayVolumeTransmittancePoint,
} from '../../raytrace/points';
import {
    FIELD_HEADER_WORDS,
    FluidField,
    fieldAtlasOffset,
    fieldDataLayout,
    fieldFilmOffset,
} from '../FluidField';
import {
    sceneWetnessMovingPoint,
    sceneWetnessPoint,
    sceneWetnessSlopePoint,
} from '../../scene/points/media';
import { lightTransmissionPoint } from '../../scene/points/lighting';
import {
    FIELD_BRICK,
    FIELD_BRICK_APRON_VOXELS,
    FIELD_FILM_SLICE_WORDS,
    FIELD_MAX_BODIES,
    FIELD_MEDIUM_WORDS,
} from '../schemas';
import { FIELD } from '../reference/field';
import { fieldSort } from '../shaders';

// Campo dos fluidos (spec 033, T042): o recurso (descritores, capacidades que crescem, o buffer único das consultas) e
// a contribuição aos raios (só com fluido), e o estágio criando o campo para os corpos de fluido com a aparência pelo
// grafo sem mudança de autoria — blocos de 8³ voxels de ½ espaçamento, construído a cada quadro, nada lido de volta.

const line = (n: number, s = 0.05): number[] =>
    Array.from({ length: n }, (_, i) => [i * s, 0.3, 0]).flat();

describe('FluidField (spec 033, R11)', () => {
    it('descritores: parâmetros, o buffer das consultas pela capacidade e a contagem SetCount', () => {
        const field = new FluidField();
        const [params, data, counts] = field.getDescriptors();
        expect(params).toMatchObject({ id: 'params', role: 'uniform' });
        const layout = fieldDataLayout(field.capacity);
        expect(layout.table).toBe(FIELD_HEADER_WORDS);
        expect(layout.bricks).toBe(
            FIELD_HEADER_WORDS + 2 * field.capacity.table + field.capacity.table / 4,
        );
        expect(layout.end).toBe(layout.bricks + 4 * field.capacity.bricks);
        expect(data).toMatchObject({
            id: 'data',
            role: 'storage-rw',
            upload: 'never',
            // Depois dos blocos, a película de água nos sólidos (spec 034): 7 palavras por célula (a chave, a água
            // livre, a normal, a marca de submersa, a água absorvida, a superfície e a pendente); depois, o meio de cada corpo
            // (spec 039); no fim, o atlas dos voxels (T060f): 64 páginas de 12³ palavras, uma série por páginas.
            count:
                layout.end
                + FIELD_FILM_SLICE_WORDS
                + FIELD_MAX_BODIES * FIELD_MEDIUM_WORDS
                + 64 * 12 ** 3,
            history: {
                depth: 1,
                pages: { record: 12 ** 3 * 4, offset: fieldAtlasOffset(field.capacity) * 4 },
            },
        });
        expect(fieldAtlasOffset(field.capacity)).toBe(
            layout.end + FIELD_FILM_SLICE_WORDS + FIELD_MAX_BODIES * FIELD_MEDIUM_WORDS,
        );
        expect(fieldFilmOffset(field.capacity)).toBe(layout.end);
        expect(counts).toMatchObject({
            id: 'counts',
            role: 'indirect',
            schema: SetCountSchema,
            count: 1,
        });
        // O estado entre quadros nos canais temporais (T060f; constituição VII): o nível e o volume, e a película.
        const descriptors = field.getDescriptors();
        expect(descriptors.find((d) => d.id === 'state')).toMatchObject({
            role: 'storage-rw',
            count: 4,
            history: { depth: 2 },
        });
        expect(descriptors.find((d) => d.id === 'film')).toMatchObject({
            role: 'storage-rw',
            count: FIELD_FILM_SLICE_WORDS,
            history: { depth: 2 },
        });
        // Blocos de 8³ voxels, voxel de ½ espaçamento (os voxels com 2 de borda de cada lado: 12³).
        expect(FIELD_BRICK).toBe(8);
        expect(FIELD.voxel).toBe(0.5);
        expect(FIELD_BRICK_APRON_VOXELS).toBe(12 ** 3);
    });

    it('cópia ordenada: as posições além das vivas da grade viram mortas (a grade deixa as mortas de fora)', () => {
        const source = composeWgsl(fieldSort).spec.source;
        expect(source).toContain(
            'let live = cell_start[grid.table_mask] + cell_count[grid.table_mask];',
        );
        expect(source).toContain('field_sorted[t] = vec4f(0.0, 0.0, 0.0, -1.0);');
    });

    it('reserve: a tabela cresce em potências de dois, os blocos com folga de até 1/8, e o buffer acompanha', () => {
        const field = new FluidField();
        expect(field.reserve({ bricks: 10, table: 40 })).toBe(false);
        expect(field.reserve({ bricks: 100, table: 400 })).toBe(true);
        // 100 blocos: o passo é 1/8 de 64 — 104, não 128.
        expect(field.capacity).toEqual({ bricks: 104, table: 512 });
        const data = field.getDescriptors()[1]!;
        expect(data.count).toBe(
            fieldDataLayout({ bricks: 104, table: 512 }).end
                + FIELD_FILM_SLICE_WORDS
                + FIELD_MAX_BODIES * FIELD_MEDIUM_WORDS
                // O atlas acompanha: 104 páginas de 12³ no fim do buffer.
                + 104 * 12 ** 3,
        );
        expect(field.reserve({ bricks: 104, table: 512 })).toBe(false);
        // A água de partículas de uma cena grande (37 150 blocos pedidos): 40 960, não 65 536.
        expect(field.reserve({ bricks: 37150, table: 148600 })).toBe(true);
        expect(field.capacity).toEqual({ bricks: 40960, table: 262144 });
    });

    it('contribuição aos raios, à película e à luz só com fluido: ray_volume_hit, ray_volume_surface, ray_volume_transmittance, scene_wetness, scene_wetness_slope, scene_wetness_moving, ray_volume_bounds, ray_volume_occupied, light_transmission, ray_volume_light, ray_volume_begin e ray_volume_scatter', () => {
        const field = new FluidField();
        const contributions = field.getSceneContributions();
        expect(contributions.map((c) => c.point)).toEqual([
            rayVolumeHitPoint,
            rayVolumeSurfacePoint,
            rayVolumeTransmittancePoint,
            sceneWetnessPoint,
            sceneWetnessSlopePoint,
            sceneWetnessMovingPoint,
            rayVolumeBoundsPoint,
            rayVolumeOccupiedPoint,
            lightTransmissionPoint,
            rayVolumeLightPoint,
            rayVolumeBeginPoint,
            rayVolumeScatterPoint,
        ]);
        // O que o corpo da água espalha num ponto (spec 042, T090): o meio do corpo, só dentro da água.
        field.setVolume(true);
        const scatter = composeWgsl(contributions[11]!.build(() => undefined)!).spec.source;
        expect(scatter).toContain('fn ray_volume_scatter(p_frame: vec3f) -> RayVolumeScatter');
        expect(scatter).toContain('field_medium(field_body_at(p))');
        field.setVolume(false);
        // A mesma ordem nos três: o `source` do acerto é a posição do contribuinte no ponto.
        expect(new Set(contributions.map((c) => c.order)).size).toBe(1);
        const slotOf = (): undefined => undefined;
        expect(contributions.map((c) => c.build(slotOf))).toEqual(
            contributions.map(() => undefined),
        );
        field.setVolume(true);
        const modules = contributions.map((c) => c.build(slotOf)!);
        expect(modules.every((m) => m !== undefined)).toBe(true);
        const hit = composeWgsl(modules[0]!).spec.source;
        expect(hit).toContain(
            'fn ray_volume_hit(origin_frame: vec3f, dir: vec3f, t_max: f32, side: i32) -> RayVolumeHit',
        );
        expect(hit).toContain('field_march(');
        // O material: o índice da função `material` do corpo e o slot dos parâmetros.
        const graph = composeWgsl(modules[1]!).spec.source;
        expect(graph).toContain('fn ray_volume_surface(hit: RayVolumeHit) -> RayVolumeSurface');
        // O fechamento do corpo, avaliado uma vez por quadro na onda dos acertos (spec 039): o meio da absorção.
        expect(graph).toContain('RayVolumeSurface(body.x, body.y, field_medium(hit.material))');
        expect(graph).not.toContain('field_materials');
        // Sem avaliar a função: quem traça grava a referência na onda dos acertos e o kernel da classe a avalia (spec 039).
        expect(graph).not.toContain('ray_hit_material(');
        const transmittance = composeWgsl(modules[2]!).spec.source;
        expect(transmittance).toContain(
            'fn ray_volume_transmittance(origin_frame: vec3f, dir: vec3f, t_max: f32, time: f32) -> vec3f',
        );
        expect(transmittance).toContain(
            'closure_extinction(ray_volume_surface_closure(at, field_surface(at), time))',
        );
        expect(transmittance).not.toContain('field_materials');
        // Cada símbolo uma vez.
        expect(transmittance.match(/fn field_surface\(/g)).toHaveLength(1);
        // A água nos sólidos: a película livre e a saturação dos poros no ponto da superfície (spec 034).
        const wetness = composeWgsl(modules[3]!).spec.source;
        expect(wetness).toContain('fn scene_wetness(p: vec3f, n: vec3f, footprint: f32) -> vec2f');
        expect(wetness).toContain('return field_film_at(p + field_frame_offset(), n, footprint);');
        // A inclinação da película, que a refração lê no sólido (T066d).
        const slope = composeWgsl(modules[4]!).spec.source;
        expect(slope).toContain(
            'fn scene_wetness_slope(p: vec3f, n: vec3f, footprint: f32) -> vec4f',
        );
        expect(slope).toContain('return field_film_slope(p + field_frame_offset(), n, footprint);');
        // A água correndo no ponto (o filete), que a refração não guarda entre quadros (T066d).
        const moving = composeWgsl(modules[5]!).spec.source;
        expect(moving).toContain(
            'fn scene_wetness_moving(p: vec3f, n: vec3f, footprint: f32) -> bool',
        );
        expect(moving).toContain(
            'return field_film_moving(p + field_frame_offset(), n, footprint);',
        );
        // A caixa do campo, alvo dos fótons das cáusticas (spec 034, T067c).
        expect(composeWgsl(modules[6]!).spec.source).toContain('let b = field_box();');
        // Os raios que passam por algum bloco do campo (a emissão dos fótons só onde há água), sem amostrar φ.
        const occupied = composeWgsl(modules[7]!).spec.source;
        expect(occupied).toContain(
            'fn ray_volume_occupied(origin_frame: vec3f, dir: vec3f, t_max: f32) -> bool',
        );
        expect(occupied).toContain('if (brick_find_field(b) != NONE) { return true; }');
        // A luz das fontes que atravessa a água em linha reta (as cáusticas a corrigem): Fresnel exato na primeira
        // superfície e Beer–Lambert pelos trechos, numa marcha só (sem o acerto e a transmitância marchando o mesmo trecho).
        const light = composeWgsl(modules[8]!).spec.source;
        expect(light).toContain('fn light_transmission(light: u32, p: vec3f) -> vec3f');
        expect(light).toContain(
            'transmittance *= 1.0 - bsdf_f_dielectric(abs(dot(dir, at.normal)), select(ior, 1.0 / ior, start_inside));',
        );
        expect(light).toContain(
            'transmittance *= exp(-closure_extinction(c) * max(exit.t - enter, 0.0));',
        );
        expect(light).not.toContain('ray_volume_hit(');
        expect(light).not.toContain('ray_volume_transmittance(');
        field.setVolume(false);
        expect(contributions.map((c) => c.build(slotOf))).toEqual(
            contributions.map(() => undefined),
        );
    });
});

describe('FluidFieldFlow (spec 033, R11)', () => {
    async function scene() {
        const s = await renderScene();
        registerStages(s.scene, { forward: 'scene', particles: true, water: true });
        s.scene.world.insert(new Camera().add(new Transform()));
        s.scene.world.insert(new ParticlePhysics({ particleSpacing: 0.05 }));
        return s;
    }

    const fieldOf = (s: Awaited<ReturnType<typeof scene>>): FluidField =>
        s.scene.world.findResource(FluidField.schema, FluidField)!;

    it('sem corpo de fluido com a aparência pelo grafo: nada construído, sem contribuição aos raios', async () => {
        const s = await scene();
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: line(20) }).add(new PointSpriteMaterial()),
        );
        s.step();
        s.step();
        expect(s.computes().filter((c) => c.startsWith('FluidFieldFlow'))).toEqual([]);
        expect(fieldOf(s).data.volume).toBe(0);
    });

    it('com o material da água: o campo a cada quadro (junção, grade, núcleos, marcação, densidade, distância, borda), sem leitura de volta', async () => {
        const s = await scene();
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: line(300) }).add(waterMaterial()),
        );
        s.step();
        for (let frame = 0; frame < 2; frame++) {
            s.step();
            const computes = s.computes();
            const order = [
                'FluidFieldFlow.gather',
                'FluidFieldFlow.grid.count',
                'FluidFieldFlow.kernels',
                'FluidFieldFlow.mark',
                'FluidFieldFlow.density',
                'FluidFieldFlow.smooth',
                'FluidFieldFlow.init',
                'FluidFieldFlow.redistance',
                'FluidFieldFlow.apron',
            ];
            expect(order.every((c) => computes.includes(c))).toBe(true);
            expect(order.map((c) => computes.indexOf(c))).toEqual(
                [...order.map((c) => computes.indexOf(c))].sort((a, b) => a - b),
            );
        }
        const field = fieldOf(s);
        expect(field.data.volume).toBe(1);
        // A capacidade de blocos acompanha as partículas (8 por bloco no mínimo de 64).
        expect(field.capacity.bricks).toBeGreaterThanOrEqual(64);
        expect(s.core.readback).not.toHaveBeenCalled();
    });

    it('com a região de partículas (a água de fora no campo): a reserva do corpo não conta nos blocos, e a capacidade segue a contagem lida de volta', async () => {
        const s = await scene();
        // A reserva da região: 4000 partículas (500 blocos pela conta das partículas vivas).
        const body = new FluidBody({ algorithm: 'SPH', position: line(4000) }).add(waterMaterial());
        s.scene.world.insert(body);
        s.scene.world.insert(
            new FieldBath({
                body,
                level: wgslModule({
                    name: 'probe_bath_level',
                    source: 'fn field_bath_level(xz: vec2f) -> vec2f { return vec2f(0.0); }',
                }),
                margin: 0.1,
                radius: 0.2,
                depth: 0.1,
            }),
        );
        // A contagem dos blocos que a GPU devolve (o primeiro u32 do registro `SetCount`).
        const counted = new Uint32Array(SetCountSchema.stride / 4);
        vi.mocked(s.core.readback).mockImplementation(() =>
            Promise.resolve(counted.slice().buffer),
        );
        const settle = async (): Promise<void> => {
            for (let k = 0; k < 4; k++) {
                s.step();
                await new Promise((r) => setTimeout(r, 0));
            }
        };
        await settle();
        const field = fieldOf(s);
        // Os blocos da caixa da água de fora (0,2 m de bloco: 5 × 5 de lado, 4 camadas) e o mínimo, não os 500 da
        // reserva; a contagem é pedida de volta.
        const start = field.capacity.bricks;
        expect(start).toBeGreaterThanOrEqual(164);
        expect(start).toBeLessThan(500);
        expect(s.core.readback).toHaveBeenCalled();
        // A contagem dentro da folga: a capacidade fica.
        counted[0] = Math.floor(start / 1.25) - 1;
        await settle();
        expect(field.capacity.bricks).toBe(start);
        // A contagem passa da folga: a capacidade vai a uma vez e meia a contagem (com o passo de 1/8).
        counted[0] = 2000;
        await settle();
        expect(field.capacity.bricks).toBeGreaterThanOrEqual(3000);
        expect(field.capacity.bricks).toBeLessThanOrEqual(3000 * 1.125);
        // Uma contagem menor depois não encolhe.
        counted[0] = 10;
        await settle();
        expect(field.capacity.bricks).toBeGreaterThanOrEqual(3000);
    });

    it('o corpo sai: o campo para e a contribuição aos raios desliga', async () => {
        const s = await scene();
        const body = new FluidBody({ algorithm: 'SPH', position: line(50) }).add(waterMaterial());
        s.scene.world.insert(body);
        s.step();
        s.step();
        expect(fieldOf(s).data.volume).toBe(1);
        s.scene.world.remove(body);
        s.step();
        s.step();
        expect(s.computes().filter((c) => c.startsWith('FluidFieldFlow'))).toEqual([]);
        expect(fieldOf(s).data.volume).toBe(0);
    });
});
