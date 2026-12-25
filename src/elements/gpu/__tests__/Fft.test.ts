import { describe, expect, it } from 'vitest';
import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { recordingFrame } from '../../physics/__tests__/helpers/recordingFrame';
import { Fft } from '../compute/Fft';
import { fftKernel } from '../compute/shaders';
import { workHarness } from './helpers/workHarness';

// A transformada de Fourier da GPU (spec 050, fase D): a montagem do programa e os passes. Os números, contra a
// referência em precisão dupla, no smoke `ocean` (caso `fft`).

const data: StorageBufferSpec = {
    kind: 'buffer',
    subkind: 'storage',
    discriminator: 'fields',
    byteSize: 4 * 256 * 256 * 8,
};

describe('Fft', () => {
    it('o programa compõe, com a linha na memória do grupo e as borboletas entre barreiras', () => {
        const source = composeWgsl(fftKernel).spec.source;
        expect(source).toContain('var<workgroup> fft_line: array<vec2f, SCAN_GROUP>;');
        expect(source).toContain('fn fft_rows_main(');
        expect(source).toContain('fn fft_columns_main(');
        expect(source.match(/workgroupBarrier\(\);/g)!.length).toBeGreaterThanOrEqual(2);
    });

    it('dois passes por gravação: as linhas e as colunas, um grupo por linha e por campo', () => {
        const h = workHarness();
        const fft = new Fft(h.ctx, { discriminator: 'sea', size: 256, fields: 4 });
        fft.prepare(data);
        const rec = recordingFrame();
        fft.record(rec.frame, 'OceanFlow');
        expect(rec.passes.map((p) => [p.label, p.dispatches[0]])).toEqual([
            ['OceanFlow', [256 * 4 * 256, 256]],
            ['OceanFlow', [256 * 4 * 256, 256]],
        ]);
        fft.dispose();
    });

    it('recusa lado que não é potência de 2 ou passa de 256, e gravar sem preparar', () => {
        const h = workHarness();
        expect(() => new Fft(h.ctx, { discriminator: 'a', size: 100, fields: 1 })).toThrow(
            RangeError,
        );
        expect(() => new Fft(h.ctx, { discriminator: 'b', size: 512, fields: 1 })).toThrow(
            RangeError,
        );
        expect(() => new Fft(h.ctx, { discriminator: 'c', size: 64, fields: 0 })).toThrow(
            RangeError,
        );
        const fft = new Fft(h.ctx, { discriminator: 'd', size: 64, fields: 1 });
        expect(() => fft.record(recordingFrame().frame, 'x')).toThrow(/prepare/);
    });
});
