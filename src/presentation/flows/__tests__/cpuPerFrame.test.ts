import { describe, expect, it } from 'vitest';
import { renderScene } from './helpers/renderHarness';
import { registerPresentationDefaults } from '../defaults';
import { BoxGeometry } from '../../../elements/geometry/BoxGeometry';
import { StandardMaterial } from '../../../elements/material/StandardMaterial';
import { Camera } from '../../../elements/scene/Camera';
import { DirectionalLight } from '../../../elements/scene/DirectionalLight';
import { RectLight } from '../../../elements/scene/RectLight';
import { Transform } from '../../../elements/scene/Transform';
import { Sky } from '../../../elements/scene/sky/Sky';
import { FogVolume } from '../../../elements/media/FogVolume';
import { GlobalIllumination } from '../../../elements/lighting/GlobalIllumination';
import { MaterialFunction } from '../../../elements/extension/MaterialFunction';

const GLASS = /* wgsl */ `
fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {
    return closure_add(closure_dielectric(1.5, vec3f(1.0), 0.0, 0.0, vec3f(0.0)), closure_transmission(1.5, vec3f(1.0), 0.0, 0.0, 0.0));
}`;

/**
 * O que a CPU ainda escreve na GPU A CADA QUADRO numa cena parada (a dívida conhecida, levantada em 2026-11-25 na spec
 * 042). A regra do projeto é nada na CPU por quadro: esta lista só pode encolher. Cada entrada sai quando o dado passa
 * a ser calculado na GPU ou escrito por evento; entrada nova faz o teste falhar.
 */
const KNOWN_PER_FRAME_WRITES: readonly string[] = [
    'area_shadow_params:AreaShadowParams',
    'camera_compose:CameraComposeParams',
    'forward_frame_params:ForwardFrameParams',
    'gi_screen_filter_step:GiScreenFilterStep',
    'params:Caustics',
    'params:Froxels',
    'params:GlobalIllumination',
    'params:Refraction',
    'post_present_params:TemporalResolveParams',
    'ray_build_params:RayBuildParams',
    'ray_scene_sort:radix:GpuWord',
    'ray_scene_sort:radix_scan:scan:GpuWord',
    'refraction_queue:count_to_args:GpuWord',
    'shadow_matrix_params:ShadowMatrixParams',
    'time:Time',
];

/** Os buffers escritos pela CPU em algum de `frames` quadros seguidos de uma cena parada, depois do aquecimento. */
async function writtenPerFrame(frames: number): Promise<string[]> {
    const s = await renderScene();
    registerPresentationDefaults(s.scene.flows, { world: s.scene.world, events: s.scene.events });
    const world = s.scene.world;
    world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
    const sun = new DirectionalLight({ direction: [-0.3, -0.8, -0.5, 0], castShadow: true });
    world.insert(sun);
    world.insert(new RectLight({ position: [0, 3, 0, 1], castShadow: true }));
    world.insert(new Sky({ sun }));
    world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
    world.insert(new FogVolume({ density: 0.02 }));
    world.insert(
        new BoxGeometry()
            .add(new StandardMaterial())
            .add(new Transform({ position: [2, 0, 0, 1] }))
            .add(new MaterialFunction({ code: GLASS, lobes: ['specular', 'transmission'] })),
    );
    world.insert(new GlobalIllumination());
    const settle = async (): Promise<void> => {
        s.step();
        for (let i = 0; i < 30; i++) await Promise.resolve();
    };
    for (let k = 0; k < 40; k++) await settle();
    const seen = new Set<string>();
    for (let k = 0; k < frames; k++) {
        s.resetCounts();
        await settle();
        for (const w of s.writes()) {
            const spec = w as unknown as { kind?: string; discriminator?: string };
            // O discriminador sem o número da instância (`params:Froxels#4` → `params:Froxels`).
            seen.add((spec.discriminator ?? spec.kind ?? '?').replace(/#\d+$/, ''));
        }
    }
    return [...seen].sort();
}

describe('nada na CPU por quadro (regra dura do projeto)', () => {
    it('numa cena parada, a CPU não escreve na GPU nada além da dívida conhecida — e a dívida só encolhe', async () => {
        // Arrange + Act
        const written = await writtenPerFrame(8);
        const known = new Set(KNOWN_PER_FRAME_WRITES);

        // Assert: nada novo escrito por quadro.
        expect(written.filter((w) => !known.has(w))).toEqual([]);
        // Assert: o que deixou de ser escrito sai da lista (ela não guarda entrada morta).
        expect(KNOWN_PER_FRAME_WRITES.filter((w) => !written.includes(w))).toEqual([]);
    }, 180_000);
});
