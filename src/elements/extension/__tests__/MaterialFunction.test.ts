/**
 * Spec 009 (US3): função `material` — a entidade com `MaterialFunction` desenha com a variante do pipeline do material
 * (adaptador da função) depois de compilada; antes, com o pipeline do material; sem função, nada muda.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry } from '../../geometry/BoxGeometry';
import { StandardMaterial } from '../../material/StandardMaterial';
import { Camera } from '../../scene/Camera';
import { Transform } from '../../scene/Transform';
import { MaterialFunction, straightLightExtinction } from '../MaterialFunction';
import {
    registerStages,
    renderScene,
} from '../../../presentation/flows/__tests__/helpers/renderHarness';

const CHECKER = `
fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> SurfaceParams {
    let cell = vec2i(floor(s.uv * data.cells));
    let dark = ((cell.x + cell.y) & 1) == 1;
    return SurfaceParams(vec4f(select(m.albedo.rgb, m.albedo.rgb * 0.15, dark), m.albedo.a), 0.5, 0.0, vec3f(0.0));
}`;

afterEach(() => {
    vi.restoreAllMocks();
});

describe('MaterialFunction (spec 009)', () => {
    it('desenha com a variante da função depois de compilada; o grupo separa entidades com e sem função', async () => {
        const s = await renderScene();
        registerStages(s.scene, { forward: 'canvas' });
        s.scene.world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        s.scene.world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        s.scene.world.insert(
            new BoxGeometry()
                .add(new StandardMaterial())
                .add(new Transform())
                .add(
                    new MaterialFunction({
                        code: CHECKER,
                        params: { cells: 'f32' },
                        values: { cells: 8 },
                    }),
                ),
        );
        s.step();
        for (let i = 0; i < 30; i++) await Promise.resolve();
        const passes = s.step();
        const forward = passes.find((p) => p.label === 'ForwardFlow');
        const ids = forward?.draws.map((d) => d.pipeline.discriminator) ?? [];
        expect(passes.map((p) => p.label)).toContain('ForwardFlow');
        expect(ids).toHaveLength(2);
        expect(ids.some((id) => id?.includes('|material:') === true)).toBe(true);
        expect(ids.some((id) => id?.includes('|material:') !== true)).toBe(true);
    });
});

describe('MaterialFunction: a folha que a luz atravessa em linha reta (spec 050)', () => {
    it('a extinção é −ln(cor)/profundidade mais o espalhamento, por canal', () => {
        // Arrange
        const color = [0.5, 1, 0.25] as const;
        // Act
        const plain = straightLightExtinction(color, 2);
        const scattering = straightLightExtinction(color, 2, [0.1, 0.2, 0.3]);
        const clear = straightLightExtinction(color, 0);
        // Assert
        expect(plain[0]).toBeCloseTo(Math.LN2 / 2, 12);
        expect(plain[1]).toBe(0);
        expect(plain[2]).toBeCloseTo(Math.LN2, 12);
        expect(scattering[1]).toBeCloseTo(0.2, 12);
        expect(scattering[0]).toBeCloseTo(Math.LN2 / 2 + 0.1, 12);
        expect(clear).toEqual([0, 0, 0]);
    });

    it('guarda o meio declarado; sem a opção, nenhum; índice abaixo de 1 é recusado', () => {
        // Arrange
        const options = { code: CHECKER, params: { cells: 'f32' }, values: { cells: 8 } } as const;
        // Act
        const sheet = new MaterialFunction({
            ...options,
            straightLight: { ior: 1.333, extinction: [0.6, 0.25, 0.48] },
        });
        const solid = new MaterialFunction(options);
        // Assert
        expect(sheet.straightLight).toEqual({ ior: 1.333, extinction: [0.6, 0.25, 0.48] });
        expect(solid.straightLight).toBeUndefined();
        expect(
            () =>
                new MaterialFunction({
                    ...options,
                    straightLight: { ior: 0.9, extinction: [0, 0, 0] },
                }),
        ).toThrow(RangeError);
    });
});
