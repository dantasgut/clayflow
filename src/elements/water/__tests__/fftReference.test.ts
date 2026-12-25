import { describe, expect, it } from 'vitest';
import { inverseFft, inverseFft2, reverseBits } from '../reference/fft';

// A referência da transformada de Fourier (spec 050, fase D).

describe('a transformada inversa', () => {
    it('é a soma direta Σ X[k] e^(+2πi k n / N)', () => {
        const n = 32;
        const input = new Float64Array(2 * n);
        for (let i = 0; i < 2 * n; i++) input[i] = Math.sin(1.7 * i) + 0.3 * Math.cos(0.4 * i * i);
        const out = inverseFft(input);
        for (let m = 0; m < n; m++) {
            let [re, im] = [0, 0];
            for (let k = 0; k < n; k++) {
                const a = (2 * Math.PI * k * m) / n;
                re += input[2 * k]! * Math.cos(a) - input[2 * k + 1]! * Math.sin(a);
                im += input[2 * k]! * Math.sin(a) + input[2 * k + 1]! * Math.cos(a);
            }
            expect(out[2 * m]).toBeCloseTo(re, 10);
            expect(out[2 * m + 1]).toBeCloseTo(im, 10);
        }
    });

    it('um coeficiente só dá uma onda; em duas dimensões, uma onda plana', () => {
        const n = 16;
        const input = new Float64Array(2 * n * n);
        // O coeficiente (kx, kz) = (3, 2) com amplitude 1.
        input[2 * (2 * n + 3)] = 1;
        const out = inverseFft2(input, n);
        for (let z = 0; z < n; z++)
            for (let x = 0; x < n; x++) {
                const a = (2 * Math.PI * (3 * x + 2 * z)) / n;
                expect(out[2 * (z * n + x)]).toBeCloseTo(Math.cos(a), 12);
                expect(out[2 * (z * n + x) + 1]).toBeCloseTo(Math.sin(a), 12);
            }
    });

    it('a ordem de bits invertidos é a própria inversa', () => {
        for (let i = 0; i < 256; i++) expect(reverseBits(reverseBits(i, 8), 8)).toBe(i);
        expect(reverseBits(1, 8)).toBe(128);
    });
});
