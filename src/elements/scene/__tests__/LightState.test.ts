import { describe, expect, it } from 'vitest';
import {
    LightState,
    LIGHT_STATE_HEADER,
    LIGHT_STATE_SIZE,
    LIGHT_STATE_VISIBLE,
    LIGHT_STATE_WORDS,
} from '../LightState';
import { LIGHT_LIMIT } from '../lightLimit';
import { lightStateKernel, lightStateRead } from '../lightState/shaders';

describe('LightState (spec 042, R10)', () => {
    it('a série do estado das fontes é um canal temporal de duas fatias, com o tamanho do layout', () => {
        // Arrange + Act
        const state = new LightState().getDescriptors().find((d) => d.id === 'state');

        // Assert
        expect(state?.history).toEqual({ depth: 2 });
        expect(state?.count).toBe(LIGHT_STATE_SIZE);
        expect(LIGHT_STATE_SIZE).toBe(
            LIGHT_STATE_HEADER + LIGHT_STATE_VISIBLE + LIGHT_STATE_WORDS * LIGHT_LIMIT.value,
        );
    });

    it('o teto das fontes visíveis a raios só aceita inteiro até o da série', () => {
        // Arrange
        const state = new LightState();

        // Act
        state.visibleLimit = 16;

        // Assert
        expect(state.data.visible).toBe(16);
        expect(() => (state.visibleLimit = LIGHT_STATE_VISIBLE + 1)).toThrow(RangeError);
        expect(() => (state.visibleLimit = 1.5)).toThrow(RangeError);
    });

    it('cada luz guarda dois retratos (a folga fina e a larga) com o quadro da mudança na palavra 28 de cada um', () => {
        // Assert: o kernel e a leitura concordam no lugar do carimbo.
        expect(LIGHT_STATE_WORDS).toBe(64);
        expect(lightStateKernel.camera.source).toContain('const LIGHT_STATE_SNAPSHOT: u32 = 32u;');
        expect(lightStateKernel.camera.source).toContain('light_state_out[at + 28u] = stamp;');
        expect(lightStateRead.source).toContain('i * LIGHT_STATE_WORDS + 28u]');
    });

    it('o primeiro retrato não é mudança: o carimbo fica zero enquanto a série não vale', () => {
        expect(lightStateKernel.camera.source).toContain(
            'let stamp = select(frame + 1u, 0u, !valid);',
        );
        expect(lightStateKernel.camera.source).toContain(
            'if (valid && fine) { atomicStore(&light_state_fine, 1u); }',
        );
        expect(lightStateRead.source).toContain(
            'return stamp != 0u && light_state[0] + 1u - stamp < frames;',
        );
    });

    it('todo laço do kernel tem teto: a contagem até LIGHT_LIMIT, o retrato e a lista das visíveis', () => {
        // Arrange
        const loops = lightStateKernel.camera.source.match(/for \(var [^)]*\)/g) ?? [];

        // Assert
        expect(loops).toEqual([
            'for (var w = 0u; w < LIGHT_STATE_SNAPSHOT; w++)',
            'for (var i = lid; i < count; i += WORKGROUP_SIZE)',
            'for (var i = 0u; i < LIGHT_LIMIT; i++)',
        ]);
        expect(lightStateKernel.camera.source).toContain(
            'let count = min(arrayLength(&light_sources), LIGHT_LIMIT);',
        );
    });
});
