/**
 * Estágio de câmera com o deslocamento da amostra (spec 034, T025): a sequência Halton (2, 3) de 8 posições enviada por
 * quadro ao estágio (em NDC e em pixels), nenhum deslocamento sem o antisserrilhado temporal ou de acumulação, e o
 * corte (`Camera.cut()`) que vale um quadro e recomeça a sequência. As matrizes (projeção com e sem o deslocamento, a
 * anterior) são compostas na GPU — conferidas pela leitura do pool no smoke `transforms`.
 */
import { describe, expect, it, vi } from 'vitest';
import { Camera } from '../Camera';
import { Transform } from '../Transform';
import { TemporalAntialiasing, type AntialiasingMode } from '../TemporalAntialiasing';
import { CameraComposeParamsSchema } from '../flows/CameraSchemas';
import { cameraCompose } from '../flows/shaders';
import {
    discOf,
    renderScene,
    registerStages,
} from '../../../presentation/flows/__tests__/helpers/renderHarness';

/** Halton de base 2 e de base 3, índices 1 a 8 (o oráculo, independente da implementação). */
const HALTON_2 = [1 / 2, 1 / 4, 3 / 4, 1 / 8, 5 / 8, 3 / 8, 7 / 8, 1 / 16];
const HALTON_3 = [1 / 3, 2 / 3, 1 / 9, 4 / 9, 7 / 9, 2 / 9, 5 / 9, 8 / 9];
/** Canvas do harness. */
const WIDTH = 800;

/** Cena com uma câmera e o antisserrilhado no modo dado (sem ele, `undefined`). */
async function cameraScene(mode: AntialiasingMode | undefined) {
    const s = await renderScene();
    registerStages(s.scene, {});
    if (mode !== undefined) s.scene.world.insert(new TemporalAntialiasing({ mode, sequence: 8 }));
    const camera = new Camera().add(new Transform({ position: [0, 0, 5, 1] }));
    s.scene.world.insert(camera);
    return { s, camera };
}

/** As escritas dos parâmetros do estágio (descritor do trabalho, spec 039). */
function composeWrites(s: Awaited<ReturnType<typeof renderScene>>): Uint8Array[] {
    return vi
        .mocked(s.core.write)
        .mock.calls.filter(([spec]) => discOf(spec).startsWith('camera_compose:'))
        .map(([, data]) => new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}

/** O campo `name` (u32 ou f32) da última escrita dos parâmetros. */
function lastParam(
    s: Awaited<ReturnType<typeof renderScene>>,
    name: string,
    kind: 'u32' | 'f32',
): number {
    const data = composeWrites(s).at(-1)!;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const at = CameraComposeParamsSchema.offsetOf(name);
    return kind === 'u32' ? view.getUint32(at, true) : view.getFloat32(at, true);
}

/** O espelho de `sample_halton` (`sampling.wgsl`): a inversa radical de `i` na base `base`. */
function halton(i: number, base: number): number {
    let f = 1;
    let r = 0;
    let n = i;
    for (let k = 0; k < 32; k++) {
        if (n === 0) break;
        f /= base;
        r += f * (n % base);
        n = Math.floor(n / base);
    }
    return r;
}

describe('CameraFlow — deslocamento da amostra (spec 034; na GPU desde a spec 042)', () => {
    it.each(['temporal', 'accumulate'] as const)(
        '%s: a CPU passa a sequência de 8 posições e o tamanho da tela, uma vez — não um deslocamento por quadro',
        async (mode) => {
            // Arrange
            const { s } = await cameraScene(mode);

            // Act
            for (let frame = 0; frame < 10; frame++) s.step();

            // Assert
            expect(lastParam(s, 'sequence', 'u32')).toBe(8);
            expect(lastParam(s, 'canvas', 'f32')).toBe(WIDTH);
            expect(composeWrites(s).length).toBeLessThanOrEqual(2);
        },
    );

    it.each([['msaa'], ['off'], [undefined]] as const)(
        'modo %s: sequência 0, nenhum deslocamento',
        async (mode) => {
            const { s } = await cameraScene(mode);
            for (let frame = 0; frame < 3; frame++) s.step();
            expect(lastParam(s, 'sequence', 'u32')).toBe(0);
        },
    );

    it('o modo do antisserrilhado trocado em execução reescreve a sequência no quadro seguinte', async () => {
        // Arrange
        const s = await renderScene();
        registerStages(s.scene, {});
        const aa = new TemporalAntialiasing({ mode: 'temporal', sequence: 8 });
        s.scene.world.insert(aa);
        s.scene.world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        for (let frame = 0; frame < 3; frame++) s.step();
        expect(lastParam(s, 'sequence', 'u32')).toBe(8);

        // Act
        aa.mode = 'msaa';
        s.step();

        // Assert
        expect(lastParam(s, 'sequence', 'u32')).toBe(0);

        // Act
        aa.mode = 'accumulate';
        s.step();

        // Assert
        expect(lastParam(s, 'sequence', 'u32')).toBe(8);
    });

    it('o kernel tira o deslocamento de Halton (2, 3) dos quadros desde o corte, guardados nas matrizes', () => {
        // Assert: o que o kernel faz.
        expect(cameraCompose.source).toContain('let i = n % compose.sequence + 1u;');
        expect(cameraCompose.source).toContain(
            'let p = vec2f(sample_halton(i, 2u), sample_halton(i, 3u)) - 0.5;',
        );
        expect(cameraCompose.source).toContain(
            'return vec4f(2.0 * p.x / size.x, -2.0 * p.y / size.y, p.x, p.y);',
        );
        expect(cameraCompose.source).toContain(
            'let since = select(before_history.y + 1.0, 0.0, fresh);',
        );
        expect(cameraCompose.source).toContain(
            'camera_matrices[slot].history = vec4f(select(0.0, 1.0, fresh), since, f32(cut), 0.0);',
        );
        // Assert: o algoritmo da inversa radical dá a sequência de Halton.
        HALTON_2.forEach((v, k) => expect(halton(k + 1, 2)).toBeCloseTo(v, 12));
        HALTON_3.forEach((v, k) => expect(halton(k + 1, 3)).toBeCloseTo(v, 12));
    });

    it('Camera.cut() soma um à contagem de cortes; o estágio não a desfaz na CPU (o corte é visto na GPU)', async () => {
        // Arrange
        const { s, camera } = await cameraScene('temporal');
        for (let frame = 0; frame < 3; frame++) s.step();

        // Act
        camera.cut();
        s.step();
        s.step();

        // Assert
        expect(camera.data.cut).toBe(1);
        expect(cameraCompose.source).toContain('let fresh = f32(cut) != before_history.z');
        camera.cut();
        expect(camera.data.cut).toBe(2);
    });
});
