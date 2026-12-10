import { describe, expect, it } from 'vitest';
import { BLOCK_SIZE, blockOf, joinPosition, splitPosition } from '../descriptors/blockPosition';
import { FieldType } from '../descriptors/FieldType';
import { StructSchema } from '../descriptors/StructSchema';

const f32 = (x: number): number => Math.fround(x);

/** O erro de uma posição guardada em duas partes (local em f32) contra o número de 64 bits. */
function stored(x: number): number {
    const b = blockOf(x);
    return f32(x - b * BLOCK_SIZE) + b * BLOCK_SIZE;
}

describe('posição em duas partes (spec 044, R1)', () => {
    it('o bloco é o mais perto, a parte local fica em [−S/2, S/2)', () => {
        for (const x of [0, 1, 1023.999, 1024, 1025, -0.5, -1024, -1025, 9_999_999.37, -1e7]) {
            const b = blockOf(x);
            const local = x - b * BLOCK_SIZE;
            expect(Number.isInteger(b)).toBe(true);
            expect(local).toBeGreaterThanOrEqual(-BLOCK_SIZE / 2);
            expect(local).toBeLessThan(BLOCK_SIZE / 2);
        }
        expect(Object.is(blockOf(-0), 0)).toBe(true);
    });

    it('a exatidão não depende da distância à origem: até 61 µm a 10^7 m', () => {
        const step = 2 ** -14;
        for (const x of [0.123456, 1023.7, 1e6 + 0.123456, 1e7 + 0.987654, -1e7 - 0.31]) {
            expect(Math.abs(stored(x) - x)).toBeLessThanOrEqual(step / 2);
        }
        // O f32 direto a 10^7 m erra até meio metro.
        expect(Math.abs(f32(1e7 + 0.4) - (1e7 + 0.4))).toBeGreaterThan(0.3);
    });

    it('a diferença de dois pontos em duas partes é a do passo da distância entre eles', () => {
        const pairs: [number, number][] = [
            [1e7 + 0.25, 1e7 + 3.5],
            [9766 * BLOCK_SIZE - 0.75, 9766 * BLOCK_SIZE + 0.5],
            [-1e7 + 12.0625, -1e7 - 40.5],
        ];
        for (const [a, b] of pairs) {
            const ba = blockOf(a);
            const bb = blockOf(b);
            const la = f32(a - ba * BLOCK_SIZE);
            const lb = f32(b - bb * BLOCK_SIZE);
            // A conta da GPU: f32(Ba − Bb) · S + (La − Lb), cada operação arredondada a f32.
            const gpu = f32(f32(f32(ba - bb) * BLOCK_SIZE) + f32(la - lb));
            const exact = stored(a) - stored(b);
            expect(Math.abs(gpu - exact)).toBeLessThanOrEqual(Math.abs(exact) * 2 ** -24);
        }
    });

    it('split e join são inversos em 64 bits', () => {
        const local = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        splitPosition([1e7 + 0.5, -3.25, -2048.5, 1], local, block);
        expect(block).toEqual([9766, 0, -2, 0]);
        expect(joinPosition(local, block)).toEqual([1e7 + 0.5, -3.25, -2048.5, 1]);
    });

    it('o schema divide no empacotamento e soma na leitura; o bloco não aparece no dado', () => {
        const schema = new StructSchema(
            'Pose',
            { position: FieldType.vec4f, scale: FieldType.vec4f, block: FieldType.vec4i },
            { blocks: { position: 'block' } },
        );
        const bytes = schema.pack({
            position: [1e7 + 0.125, 2, -1e6 - 0.5, 1],
            scale: [1, 1, 1, 1],
        });
        const words = new Int32Array(bytes.buffer);
        const floats = new Float32Array(bytes.buffer);
        const at = schema.offsetOf('block') >>> 2;
        expect([...words.subarray(at, at + 3)]).toEqual([9766, 0, -977]);
        expect(floats[0]).toBe(f32(1e7 + 0.125 - 9766 * BLOCK_SIZE));
        const back = schema.unpack(bytes);
        expect(back.position).toEqual([1e7 + 0.125, 2, -1e6 - 0.5, 1]);
        expect('block' in back).toBe(false);
        const soa = schema.unpackRange(bytes, 1);
        expect([...(soa.position as Float64Array)]).toEqual([1e7 + 0.125, 2, -1e6 - 0.5, 1]);
    });

    it('a menos de 512 m da origem, o bloco é 0 e a parte local é a posição de antes', () => {
        const schema = new StructSchema(
            'Pose',
            { position: FieldType.vec4f, block: FieldType.vec4i },
            { blocks: { position: 'block' } },
        );
        const bytes = schema.pack({ position: [3.5, -0.25, -511.75, 1] });
        expect([...new Float32Array(bytes.buffer, 0, 4)]).toEqual([3.5, -0.25, -511.75, 1]);
        expect([...new Int32Array(bytes.buffer, 16, 4)]).toEqual([0, 0, 0, 0]);
    });

    it('os campos da posição em duas partes precisam ser vec4f e vec4i', () => {
        expect(
            () =>
                new StructSchema(
                    'Bad',
                    { position: FieldType.vec3f, block: FieldType.vec4i },
                    { blocks: { position: 'block' } },
                ),
        ).toThrow(/vec4f/);
    });
});
