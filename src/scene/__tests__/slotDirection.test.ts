import { describe, expect, it } from 'vitest';
import { slot } from '../flows/slots';
import { StructSchema } from '../descriptors/StructSchema';

const schema = new StructSchema('Alvos', {});

describe('a direção dos slots (spec 043)', () => {
    it('sem opções o slot não carrega direção; a leitura explícita, sim', () => {
        expect(slot.pool('Transform')).toEqual({
            kind: 'pool',
            poolKey: 'Transform',
            optional: false,
        });
        expect(slot.pool('Transform', { access: 'read' }).direction).toEqual({ access: 'read' });
        expect(slot.singleton(schema, { access: 'read' }).direction).toEqual({ access: 'read' });
        expect(slot.bodies().direction).toBeUndefined();
        expect(slot.target('canvas')).toEqual({ kind: 'target', color: 'canvas' });
    });

    it('guarda a escrita e a sequência entre escritores', () => {
        // Act
        const world = slot.pool('WorldTransform', { access: 'write' });
        const color = slot.texture(schema, 'color', { access: 'readWrite', after: ['forward'] });
        const bodies = slot.bodies({ access: 'readWrite' });
        const pools = slot.pools(['A', 'B'], { access: 'write' });
        const channel = slot.poolChannel('WorldTransform', { access: 'write' });

        // Assert
        expect(world.direction).toEqual({ access: 'write' });
        expect(color.direction).toEqual({ access: 'readWrite', after: ['forward'] });
        expect(bodies.direction).toEqual({ access: 'readWrite' });
        expect(pools.direction).toEqual({ access: 'write' });
        expect(channel.direction).toEqual({ access: 'write' });
    });

    it('num slot de Resource a escrita diz quais descritores', () => {
        // Act
        const gi = slot.singleton(schema, { access: 'write', descriptors: ['frameParams'] });

        // Assert
        expect(gi.direction).toEqual({ access: 'write', descriptors: ['frameParams'] });
        expect(() => slot.singleton(schema, { access: 'write' })).toThrow(/sem 'descriptors'/);
    });

    it("o alvo é sempre escrita e aceita 'after'", () => {
        // Act
        const target = slot.target({
            color: { schema, descId: 'color' },
            after: ['forward'],
        });

        // Assert
        expect(target.after).toEqual(['forward']);
    });

    it("recusa 'after' sem escrita", () => {
        expect(() => slot.pool('A', { after: ['x'] })).toThrow(/'after' sem escrita/);
    });
});
