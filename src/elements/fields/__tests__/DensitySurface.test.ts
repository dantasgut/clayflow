import { describe, expect, it } from 'vitest';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { MaterialFunction } from '../../extension/MaterialFunction';
import { DensityFieldFunction } from '../../particles/sampling/DensityFieldFunction';
import { HydrogenOrbital } from '../../particles/sampling/HydrogenOrbital';
import { densityFieldPoint } from '../../particles/shaders';
import { FluidBody } from '../../physics/bodies/FluidBody';
import { DensitySurface } from '../DensitySurface';
import { isFieldBody } from '../fieldBody';
import { fieldFunctionFill, fieldFunctionMark } from '../shaders';

// A superfície de nível de um campo de densidade no campo dos fluidos (spec 047, T104; C36).

const RING = `
fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f {
    return vec2f(exp(-abs(length(x) - data.radius)), 0.0);
}`;

const LOOK = `
fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> SurfaceParams {
    return SurfaceParams(m.albedo, 0.5, 0.0, vec3f(0.0));
}`;

describe('DensitySurface: a superfície de nível de um campo de densidade (spec 047, T104)', () => {
    it('guarda o nível, a caixa e o centro; recusa o nível e as medidas que não são positivos', () => {
        const surface = new DensitySurface({ level: 0.5, size: [1, 2, 3], center: [0, 1, 0] });
        expect(surface.level).toBe(0.5);
        expect(surface.size).toEqual([1, 2, 3]);
        expect(surface.center).toEqual([0, 1, 0]);
        expect(new DensitySurface({ level: 1, size: [1, 1, 1] }).center).toEqual([0, 0, 0]);
        expect(() => new DensitySurface({ level: 0, size: [1, 1, 1] })).toThrow(RangeError);
        expect(() => new DensitySurface({ level: Number.NaN, size: [1, 1, 1] })).toThrow(
            RangeError,
        );
        expect(() => new DensitySurface({ level: 1, size: [1, 0, 1] })).toThrow(RangeError);
        expect(
            () => new DensitySurface({ level: 1, size: [1, 1, 1], center: [0, Infinity, 0] }),
        ).toThrow(RangeError);
        expect(surface.getDescriptors()).toEqual([]);
        expect(surface.getPipelineDescriptors()).toEqual([]);
    });

    it('com a função `material`, a entidade é um corpo do campo dos fluidos, como o corpo de fluido', () => {
        const look = new MaterialFunction({ code: LOOK });
        const surface = new DensitySurface({ level: 1, size: [1, 1, 1] });
        expect(isFieldBody([surface, look])).toBe(true);
        expect(isFieldBody([surface])).toBe(false);
        expect(isFieldBody([new FluidBody({ algorithm: 'SPH', position: [0, 0, 0] }), look])).toBe(
            true,
        );
    });

    it('os dois programas avaliam a função do autor: a marcação insere os blocos, a densidade grava os voxels', () => {
        const fn = new DensityFieldFunction({
            code: RING,
            params: { radius: 'f32' },
            values: { radius: 2 },
        });
        const points = new Map([[densityFieldPoint, fn.module]]);
        const mark = composeWgsl(bindPoints(fieldFunctionMark, points)).spec.source;
        expect(mark).toContain('fn field_function_mark_main');
        expect(mark).toContain('data.radius');
        expect(mark).toContain('density_field_fn_params(field_function.dims.w)');
        expect(mark).toContain('brick_insert_once_field(b, u32(field_function.lo.w))');
        // A marcação escreve a tabela pelos atômicos: não liga o mesmo buffer também para leitura.
        expect(mark).not.toMatch(/var<storage, read> field_data\b/);
        const fill = composeWgsl(bindPoints(fieldFunctionFill, points)).spec.source;
        expect(fill).toContain('fn field_function_fill_main');
        expect(fill).toContain('data.radius');
        expect(fill).toContain('if (at.w != field_function.lo.w) { return; }');
        expect(fill).toContain('field_iso() / field_function.origin.w');
        // Sem função, a pronta (a densidade uniforme).
        expect(composeWgsl(fieldFunctionFill).spec.source).toContain('return vec2f(1.0, 0.0);');
    });

    it('as funções prontas do hidrogênio entram nos dois programas', () => {
        const orbital = new HydrogenOrbital({ n: 2, l: 1, m: 0, real: true });
        const points = new Map([[densityFieldPoint, orbital.module]]);
        for (const host of [fieldFunctionMark, fieldFunctionFill])
            expect(composeWgsl(bindPoints(host, points)).spec.source).toContain('hydrogen_psi(');
    });
});
