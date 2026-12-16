/**
 * P9: as consultas espaciais — o raio e a esfera lançados (`RayQuery`) e o controlador de personagem
 * (`CharacterController`): os valores, a validação e os descritores.
 */
import { describe, expect, it } from 'vitest';
import { Transform } from '../../scene/Transform';
import { CharacterController } from '../queries/CharacterController';
import { RayQuery } from '../queries/RayQuery';

describe('RayQuery (P9)', () => {
    it('guarda a origem com o alcance e a direção unitária com o raio da esfera lançada', () => {
        const q = new RayQuery({ origin: [1, 2, 3], direction: [0, -4, 0] });
        expect(q.data).toEqual({
            origin: [1, 2, 3, 100],
            direction: [0, -1, 0, 0],
            mask: 0xffffffff,
        });
        const cast = new RayQuery({
            origin: [0, 0, 0],
            direction: [3, 0, 4],
            maxDistance: 20,
            radius: 0.25,
        });
        expect(cast.data.origin[3]).toBe(20);
        expect(cast.data.direction).toEqual([0.6, 0, 0.8, 0.25]);
    });

    it('a origem e a direção mudam depois de criada, sem perder o alcance nem o raio', () => {
        const q = new RayQuery({
            origin: [0, 0, 0],
            direction: [1, 0, 0],
            maxDistance: 7,
            radius: 0.1,
        });
        q.origin = [4, 5, 6];
        q.direction = [0, 0, -2];
        expect(q.data).toEqual({
            origin: [4, 5, 6, 7],
            direction: [0, 0, -1, 0.1],
            mask: 0xffffffff,
        });
        expect([q.origin, q.direction]).toEqual([
            [4, 5, 6],
            [0, 0, -1],
        ]);
    });

    it('a máscara diz as camadas dos colisores que a consulta vê (spec 046, R16)', () => {
        const q = new RayQuery({ origin: [0, 0, 0], direction: [1, 0, 0], mask: 0b101 });
        expect(q.mask).toBe(0b101);
        q.mask = 2;
        expect(q.data.mask).toBe(2);
        expect(() => new RayQuery({ origin: [0, 0, 0], direction: [1, 0, 0], mask: -1 })).toThrow(
            RangeError,
        );
        expect(() => (q.mask = 2 ** 32)).toThrow(RangeError);
        expect([...RayQuery.schema.fields.keys()]).toContain('mask');
    });

    it('valida a direção, o alcance e o raio', () => {
        expect(() => new RayQuery({ origin: [0, 0, 0], direction: [0, 0, 0] })).toThrow(RangeError);
        expect(
            () => new RayQuery({ origin: [0, 0, 0], direction: [1, 0, 0], maxDistance: 0 }),
        ).toThrow(RangeError);
        expect(() => new RayQuery({ origin: [0, 0, 0], direction: [1, 0, 0], radius: -1 })).toThrow(
            RangeError,
        );
    });

    it('a consulta é enviada pela CPU; o acerto, só a GPU escreve — no mesmo slot de dois pools', () => {
        const [query, hit] = new RayQuery({
            origin: [0, 0, 0],
            direction: [1, 0, 0],
        }).getDescriptors();
        expect(query).toMatchObject({ id: 'query', schema: RayQuery.schema, storage: 'pool' });
        expect(hit).toMatchObject({
            id: 'hit',
            schema: RayQuery.hitSchema,
            storage: 'pool',
            upload: 'never',
        });
        // O ponto, a normal, e o que acertou (C17): a entidade e o tipo da forma.
        expect([...RayQuery.hitSchema.fields.keys()]).toEqual([
            'point',
            'normal',
            'entity',
            'shape',
            '_pad0',
            '_pad1',
        ]);
    });
});

describe('CharacterController (P9)', () => {
    it('os padrões: cápsula de 0,3 por 0,6, limite de 50°, a gravidade inteira; o Transform da entidade na posição', () => {
        const c = new CharacterController({ position: [1, 2, 3] });
        expect(c.data.shape[0]).toBe(0.3);
        expect(c.data.shape[1]).toBe(0.6);
        expect(c.data.shape[2]).toBeCloseTo(Math.cos((50 * Math.PI) / 180), 12);
        expect(c.data.shape[3]).toBe(1);
        expect(c.data.pos).toEqual([1, 2, 3, 1]);
        expect(c.transform).toBeInstanceOf(Transform);
        expect(c.transform.data.position).toEqual([1, 2, 3, 1]);
        // O registro aponta o slot do Transform, que recebe a posição.
        expect(c.data.transform).toEqual({ body: c.transform, index: 0 });
    });

    it('a velocidade pedida e o pulo são o que a aplicação manda', () => {
        const c = new CharacterController({ position: [0, 0, 0] });
        c.move = [1.5, 0, -2];
        c.jump = 4;
        expect(c.data.walk).toEqual([1.5, 0, -2, 4]);
        c.jump = -1;
        expect([c.move, c.jump]).toEqual([[1.5, 0, -2], 0]);
    });

    it('valida o raio, a meia altura e o limite de inclinação', () => {
        expect(() => new CharacterController({ position: [0, 0, 0], radius: 0 })).toThrow(
            RangeError,
        );
        expect(() => new CharacterController({ position: [0, 0, 0], halfHeight: -1 })).toThrow(
            RangeError,
        );
        for (const slopeLimit of [0, 90, 120])
            expect(() => new CharacterController({ position: [0, 0, 0], slopeLimit })).toThrow(
                RangeError,
            );
    });

    it('o que a aplicação manda é enviado quando muda; o estado, só na inserção (a GPU o avança)', () => {
        const [input, state] = new CharacterController({ position: [0, 0, 0] }).getDescriptors();
        expect(input).toMatchObject({
            id: 'input',
            schema: CharacterController.inputSchema,
            storage: 'pool',
            slotRefs: { transform: 'ref:transform' },
        });
        expect(input!.upload).toBeUndefined();
        expect(state).toMatchObject({
            id: 'state',
            schema: CharacterController.stateSchema,
            storage: 'pool',
            upload: 'initial',
        });
        // `move` é palavra reservada do WGSL: o campo do registro tem outro nome.
        expect([...CharacterController.inputSchema.fields.keys()]).not.toContain('move');
    });
});
