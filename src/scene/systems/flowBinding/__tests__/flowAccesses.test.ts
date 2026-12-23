import { describe, expect, it } from 'vitest';
import { bindingAccess, deriveFlowAccesses, type FlowAccessInput } from '../flowAccesses';
import { use, type FrameAccess } from '../../../flows/frameAccess';
import { slot, type SlotMap } from '../../../flows/slots';
import type { WgslResourceDeclaration } from '../../../shaders/WgslResource';
import { StructSchema } from '../../../descriptors/StructSchema';

const Targets = new StructSchema('Alvos', {});
const Light = new StructSchema('LuzRebatida', {});

/** Um recurso de shader com a ligação e o fornecedor dados. */
const resource = (
    binding: WgslResourceDeclaration['binding'],
    provider: WgslResourceDeclaration['provider'],
): WgslResourceDeclaration => ({ binding, frequency: 'stage', provider });

const input = (
    slots: SlotMap,
    resources: readonly WgslResourceDeclaration[],
    more: Partial<FlowAccessInput> = {},
): FlowAccessInput => ({
    type: 'estagio',
    slots,
    uses: [],
    resources,
    consumerDatum: (name) => (name.endsWith('.live') ? undefined : `desc:${name}`),
    ownedDatum: () => undefined,
    ...more,
});

/** Os acessos como `dado acesso atraso [after] alcance origem`, ordenados. */
const lines = (accesses: readonly FrameAccess[]): string[] =>
    accesses
        .map(
            (a) =>
                `${a.datum} ${a.access} ${a.lag}${a.after.length > 0 ? ` after:${a.after.join(',')}` : ''} ${a.scope} ${a.source}`,
        )
        .sort();

describe('bindingAccess (spec 043)', () => {
    it('tira o acesso da ligação do recurso', () => {
        expect(bindingAccess({ uniform: true })).toBe('read');
        expect(bindingAccess({ storage: 'read' })).toBe('read');
        expect(bindingAccess({ storage: 'read_write' })).toBe('readWrite');
        expect(bindingAccess({ texture: { sample: 'f32' } })).toBe('read');
        expect(bindingAccess({ storageTexture: { format: 'rgba16float', access: 'write' } })).toBe(
            'write',
        );
        expect(bindingAccess({ sampler: 'filtering' })).toBeUndefined();
    });
});

describe('deriveFlowAccesses (spec 043)', () => {
    it('lê pelos fornecedores `consumer` e `pool` dos shaders, sem declaração no estágio', () => {
        // Arrange: o desenho lendo a luz rebatida e um pool, como hoje, sem slot.
        const resources = [
            resource({ uniform: true }, { consumer: 'LuzRebatida.params' }),
            resource({ storage: 'read' }, { pool: 'Transform' }),
            resource({ storage: 'read' }, { consumer: 'Transform.live' }),
            resource({ sampler: 'filtering' }, { consumer: 'LuzRebatida.sampler' }),
            resource({ uniform: true }, 'private'),
            resource({ storage: 'read' }, { scene: 'material' }),
        ];

        // Act
        const accesses = deriveFlowAccesses(input({}, resources));

        // Assert: o bitset de vivos, o amostrador, o privado e o ponto de cena não são dados do quadro.
        expect(lines(accesses)).toEqual([
            'desc:LuzRebatida.params read 0 all shader',
            'desc:Transform read 0 all shader',
        ]);
    });

    it('usa o slot para o dado e o atraso do fornecedor', () => {
        // Arrange
        const slots = {
            world: slot.pool('WorldTransform'),
            history: slot.channel(Targets, 'color'),
            gi: slot.singleton(Light),
        };
        const resources = [
            resource({ storage: 'read_write' }, { slot: 'world' }),
            resource({ texture: { sample: 'f32' } }, { slot: 'history', lag: 1 }),
            resource({ uniform: true }, { slot: 'gi', descriptor: 'params' }),
            resource({ storage: 'read' }, { slot: 'world', part: 'live' }),
        ];

        // Act
        const accesses = deriveFlowAccesses(input(slots, resources));

        // Assert
        expect(lines(accesses)).toEqual([
            'desc:Alvos.color read 1 all shader',
            'desc:LuzRebatida.params read 0 all shader',
            'pool:WorldTransform readWrite 0 all shader',
        ]);
    });

    it('a direção do slot corrige o que a ligação sugere e acrescenta a sequência', () => {
        // Arrange: um `read_write` que o estágio só lê, e um alvo que ele escreve por cima do desenho.
        const slots = {
            bodies: slot.pool('Corpos', { access: 'read' }),
            color: slot.texture(Targets, 'color', { access: 'readWrite', after: ['forward'] }),
        };
        const resources = [
            resource({ storage: 'read_write' }, { slot: 'bodies' }),
            resource({ texture: { sample: 'f32' } }, { slot: 'color' }),
        ];

        // Act
        const accesses = deriveFlowAccesses(input(slots, resources));

        // Assert: nos dois vale a direção do slot (uma linha pelo shader, outra pelo slot).
        expect(lines(accesses)).toEqual([
            'desc:Alvos.color readWrite 0 after:forward all slot',
            'desc:Alvos.color readWrite 0 after:forward all slot',
            'pool:Corpos read 0 all slot',
            'pool:Corpos read 0 all slot',
        ]);
    });

    it('a direção do estágio vale onde o shader liga o dado e não cria acesso sem ele (spec 049)', () => {
        // Arrange: o estágio diz de que escritor é o estado das matrizes de mundo que ele lê.
        // (Neste arranjo de teste o dado de um pool tem o nome `desc:<pool>`.)
        const directions = [
            {
                ...use.pool('WorldTransform', { after: ['TransformFlow'] }),
                datum: 'desc:WorldTransform',
            },
        ] as FrameAccess[];
        const bound = [resource({ storage: 'read' }, { pool: 'WorldTransform' })];

        // Act
        const withShader = deriveFlowAccesses(input({}, bound, { directions }));
        const without = deriveFlowAccesses(input({}, [], { directions }));

        // Assert: com o shader, a leitura nomeia o escritor; sem ele, nenhum acesso (nenhuma dependência nova).
        expect(lines(withShader)).toEqual([
            'desc:WorldTransform read 0 after:TransformFlow all slot',
        ]);
        expect(without).toEqual([]);
    });

    it('o slot com escrita vale mesmo sem shader que ligue o dado', () => {
        // Arrange: uma cópia feita no `dispatch`, sem ligação.
        const slots = {
            gi: slot.singleton(Light, { access: 'write', descriptors: ['frameParams'] }),
        };

        // Act
        const accesses = deriveFlowAccesses(input(slots, []));

        // Assert
        expect(lines(accesses)).toEqual(['desc:LuzRebatida.frameParams write 0 all slot']);
    });

    it('o alvo é escrita, e leitura com escrita quando vem depois de outro', () => {
        // Arrange
        const first = { target: slot.target({ color: { schema: Targets, descId: 'color' } }) };
        const over = {
            target: slot.target({
                color: { schema: Targets, descId: 'color' },
                depth: { schema: Targets, descId: 'depth' },
                after: ['forward'],
            }),
        };

        // Act + Assert
        expect(lines(deriveFlowAccesses(input(first, [])))).toEqual([
            'desc:Alvos.color write 0 all slot',
        ]);
        expect(lines(deriveFlowAccesses(input(over, [])))).toEqual([
            'desc:Alvos.color readWrite 0 after:forward all slot',
            'desc:Alvos.depth readWrite 0 after:forward all slot',
        ]);
    });

    it('o pool de corpos e os dados das entidades do estágio são escritos só na parte dele', () => {
        // Arrange
        class Pose {}
        const slots = {
            bodies: slot.bodies({ access: 'readWrite' }),
            set: slot.entities({ all: [], owns: [[Pose as never, 'transform']] }),
        };
        const resources = [
            resource({ storage: 'read_write' }, { slot: 'bodies' }),
            resource({ storage: 'read_write' }, { pool: 'Transform' }),
        ];

        // Act
        const accesses = deriveFlowAccesses(
            input(slots, resources, {
                bodyType: 'LCP',
                consumerDatum: (name) => `pool:${name}`,
                ownedDatum: () => 'pool:Transform',
            }),
        );

        // Assert
        expect(lines(accesses)).toEqual([
            'pool:LCP readWrite 0 bodies slot',
            'pool:LCP readWrite 0 bodies slot',
            'pool:Transform readWrite 0 entities shader',
            'pool:Transform write 0 entities slot',
        ]);
    });

    it('junta o que o estágio declarou à mão', () => {
        // Act
        const accesses = deriveFlowAccesses(
            input({}, [], { uses: [use.pool('Vertices', { access: 'write' })] }),
        );

        // Assert
        expect(lines(accesses)).toEqual(['pool:Vertices write 0 all uses']);
    });
});
