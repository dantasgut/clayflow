import { describe, expect, it } from 'vitest';
import { hashTableSize } from '../../gpu/compute/SpatialHashGrid';
import { collisionLayout } from '../../gpu/shaders/math';
import { BoxCollider } from '../colliders/BoxCollider';
import { PlaneCollider } from '../colliders/PlaneCollider';
import { CollisionScene } from '../collision/CollisionScene';
import {
    COLLISION_DIRECT_MAX,
    COLLISION_INDEX_HEADER,
    COLLISION_MODE,
    COLLISION_SHAPE,
    COLLISION_SHAPE_WORDS,
    CollisionShapeSchema,
    collisionIndexLayout,
} from '../collision/schemas';
import { solverScene } from './helpers/solverScene';

/** O valor da constante `name` do WGSL do formato do índice. */
const constant = (name: string): number => {
    const m = new RegExp(`const ${name}: u32 = (\\d+)u;`).exec(collisionLayout.source);
    if (m === null) throw new Error(`constante ${name} ausente`);
    return Number(m[1]);
};

const labels = (passes: readonly { label: string }[]): string[] => passes.map((p) => p.label);

describe('o índice das formas da cena de colisão (spec 046, R3 e R4)', () => {
    it('o formato do WGSL é o dos esquemas: cabeçalho, palavras da forma, modos, tipos e campos', () => {
        expect(constant('COLLISION_INDEX_HEADER')).toBe(COLLISION_INDEX_HEADER);
        expect(constant('COLLISION_SHAPE_WORDS')).toBe(COLLISION_SHAPE_WORDS);
        expect(CollisionShapeSchema.stride).toBe(COLLISION_SHAPE_WORDS * 4);
        expect(constant('COLLISION_MODE_DIRECT')).toBe(COLLISION_MODE.direct);
        expect(constant('COLLISION_MODE_GRID')).toBe(COLLISION_MODE.grid);
        expect(constant('COLLISION_SHAPE_PLANE')).toBe(COLLISION_SHAPE.plane);
        expect(constant('COLLISION_SHAPE_BOX')).toBe(COLLISION_SHAPE.box);
        expect(constant('COLLISION_SHAPE_SPHERE')).toBe(COLLISION_SHAPE.sphere);
        expect(constant('COLLISION_SHAPE_SURFACE')).toBe(COLLISION_SHAPE.surface);
        const word = (field: string): number => CollisionShapeSchema.offsetOf(field) / 4;
        expect(constant('COLLISION_WORD_MIN')).toBe(word('min'));
        expect(constant('COLLISION_WORD_TYPE')).toBe(word('type'));
        expect(constant('COLLISION_WORD_MAX')).toBe(word('max'));
        expect(constant('COLLISION_WORD_SLOT')).toBe(word('slot'));
        expect(constant('COLLISION_WORD_BLOCK')).toBe(word('block'));
        expect(constant('COLLISION_WORD_OWNER')).toBe(word('owner'));
        expect(constant('COLLISION_WORD_LEVEL')).toBe(word('level'));
        expect(constant('COLLISION_WORD_LAYER')).toBe(word('layer'));
        expect(constant('COLLISION_WORD_MASK')).toBe(word('mask'));
        expect(constant('COLLISION_WORD_SURFACE')).toBe(word('surface'));
        expect(constant('COLLISION_WORD_ENTITY')).toBe(word('entity'));
        expect(constant('COLLISION_WORD_CENTER')).toBe(word('center'));
        expect(constant('COLLISION_WORD_ROTATION')).toBe(word('rotation'));
        expect(constant('COLLISION_WORD_DIMS')).toBe(word('dims'));
        expect(constant('COLLISION_WORD_EXTRA')).toBe(word('extra'));
    });

    it('poucas formas: só o cabeçalho e a tabela; muitas: a tabela de células (a da grade) e os itens', () => {
        const few = collisionIndexLayout(COLLISION_DIRECT_MAX);
        expect(few.mode).toBe(COLLISION_MODE.direct);
        expect(few.table).toBe(0);
        expect(few.words).toBe(
            COLLISION_INDEX_HEADER + COLLISION_SHAPE_WORDS * COLLISION_DIRECT_MAX,
        );
        const n = COLLISION_DIRECT_MAX + 1;
        const many = collisionIndexLayout(n);
        expect(many.mode).toBe(COLLISION_MODE.grid);
        expect(many.table).toBe(hashTableSize(n));
        expect(many.cellsBase).toBe(COLLISION_INDEX_HEADER + COLLISION_SHAPE_WORDS * n);
        expect(many.itemsBase).toBe(many.cellsBase + 2 * many.table);
        expect(many.words).toBe(many.itemsBase + n);
        // O modo fixado (diagnóstico) vale em qualquer contagem.
        expect(collisionIndexLayout(2, 'grid').mode).toBe(COLLISION_MODE.grid);
        expect(collisionIndexLayout(n, 'direct').mode).toBe(COLLISION_MODE.direct);
    });

    it('sem formas, nada é gravado; com formas paradas, o índice é gravado quando a cena muda, não a cada quadro', async () => {
        const s = await solverScene();
        expect(s.step()).toHaveLength(0);
        s.scene.world.insert(new PlaneCollider({ normal: [0, 1, 0, 0], offset: 0 }));
        s.scene.world.insert(new BoxCollider({ halfExtents: [1, 1, 1, 0] }));
        expect(labels(s.step())).toEqual(['CollisionIndexFlow.table']);
        expect(s.step()).toHaveLength(0);
        expect(s.createdWhileRecording()).toBe(0);
        // Outro collider: a cena de colisão é refeita e o índice, gravado de novo.
        s.scene.world.insert(new BoxCollider({ halfExtents: [1, 1, 1, 0], center: [4, 0, 0, 0] }));
        expect(labels(s.step())).toEqual(['CollisionIndexFlow.table']);
        expect(s.step()).toHaveLength(0);
    });

    it('com muitas formas: a tabela, a grade (contagem, soma de prefixos, espalhamento, ordem) e a passagem ao índice', async () => {
        const s = await solverScene();
        for (let i = 0; i <= COLLISION_DIRECT_MAX; i++)
            s.scene.world.insert(
                new BoxCollider({ halfExtents: [0.5, 0.5, 0.5, 0], center: [2 * i, 0, 0, 0] }),
            );
        const scene = s.scene.world
            .resourcesOf(s.scene.world.queryBySchemaName(CollisionScene.schema.name)[0]!)
            .find((r): r is CollisionScene => r instanceof CollisionScene)!;
        const passes = s.step();
        expect(scene.indexLayout.mode).toBe(COLLISION_MODE.grid);
        expect(labels(passes)).toEqual([
            'CollisionIndexFlow.table',
            'CollisionIndexFlow.grid.count',
            'CollisionIndexFlow.grid.scan.scan_local',
            'CollisionIndexFlow.grid.scan.scan_top',
            'CollisionIndexFlow.grid.scan.scan_combine',
            'CollisionIndexFlow.grid.scatter',
            // No passe do espalhamento: a ordem fixa dentro da célula e a passagem ao índice.
            'CollisionIndexFlow.grid.sort',
            'CollisionIndexFlow.pack',
        ]);
        expect(s.step()).toHaveLength(0);
        expect(s.createdWhileRecording()).toBe(0);
    });
});
