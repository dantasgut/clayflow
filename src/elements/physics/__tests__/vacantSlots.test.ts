/**
 * Slots liberados nos solvers de partícula (spec 008, A3/R2): antes, um corpo removido deixava os slots com bytes
 * velhos ainda simulados e na busca de vizinhança (o despacho cobre `[0, count)`). Agora a faixa liberada tem o bit de
 * vivo zerado no mesmo envio e os kernels do SPH e a busca de vizinhança recebem o bitset; faixas são reaproveitadas
 * sem mover os corpos vivos.
 */
import { describe, expect, it } from 'vitest';
import { SPHFlow } from '../flows/SPHFlow';
import { FluidBody } from '../bodies/FluidBody';
import { ParticlePhysics } from '../ParticlePhysics';
import { solverScene } from './helpers/solverScene';
import type { EntityId } from '../../../scene/world/EntityId';
import { workHarness } from '../../gpu/__tests__/helpers/workHarness';
import { SoftBody } from '../bodies/SoftBody';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { BodyRecordSchema, BodySleepSchema } from '../bodies/schemas/BodyRecordSchema';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';

/** Bloco de `n` partículas em linha (x, 0, 0). */
const line = (n: number, x0 = 0): number[] =>
    Array.from({ length: n }, (_, i) => [x0 + i * 0.05, 0, 0]).flat();

async function setup() {
    const s = await solverScene();
    s.scene.flows.register((ctx) => new SPHFlow(ctx, { substeps: 1 }), {
        type: 'SPHFlow',
        phase: 'physics',
        bodyType: 'SPHSchema',
    });
    s.scene.world.insert(new ParticlePhysics({ speedOfSound: 0.1, youngModulus: 1 }));
    return s;
}

/** Bits de vivo escritos por último no bitset do pool `SPHSchema`. */
function liveSlots(s: Awaited<ReturnType<typeof setup>>): number[] {
    const spec = s.scene.resourceSystem.poolLiveBuffer('SPHSchema')!;
    const words = new Uint32Array(64);
    for (const w of s.writes) {
        if (w.spec !== spec) continue;
        words.set(
            new Uint32Array(w.bytes.buffer, w.bytes.byteOffset, w.bytes.byteLength / 4),
            w.offset / 4,
        );
    }
    const out: number[] = [];
    for (let slot = 0; slot < words.length * 32; slot++)
        if (((words[slot >>> 5]! >>> (slot & 31)) & 1) === 1) out.push(slot);
    return out;
}

describe('slots liberados nos solvers de partícula (spec 008)', () => {
    it('o corpo removido sai do bitset de vivos que o SPH e a vizinhança leem', async () => {
        const s = await setup();
        const a = new FluidBody({ algorithm: 'SPH', position: line(3) });
        const b = new FluidBody({ algorithm: 'SPH', position: line(4, 1) });
        const c = new FluidBody({ algorithm: 'SPH', position: line(2, 2) });
        for (const body of [a, b, c]) s.scene.world.insert(body);
        s.step(1 / 60);
        expect(liveSlots(s)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
        s.scene.world.remove(b);
        s.step(1 / 60);
        // O despacho ainda cobre [0, count): o bit zerado é o que tira a faixa da simulação.
        expect(s.scene.resourceSystem.poolCount('SPHSchema')).toBe(9);
        expect(liveSlots(s)).toEqual([0, 1, 2, 7, 8]);
    });

    it('inserir e remover corpos de tamanhos diferentes reaproveita faixas sem mover os vivos', async () => {
        const s = await setup();
        const keep = new FluidBody({ algorithm: 'SPH', position: line(5) });
        const keepId = s.scene.world.insert(keep);
        s.step(1 / 60);
        let peak = 0;
        for (let round = 0; round < 100; round++) {
            const n = 1 + (round % 7);
            const temp = new FluidBody({ algorithm: 'SPH', position: line(n, 3) });
            s.scene.world.insert(temp);
            peak = Math.max(peak, s.scene.resourceSystem.poolCount('SPHSchema'));
            s.scene.world.remove(temp);
        }
        expect(s.scene.resourceSystem.poolRangeOf('SPHSchema', keepId)).toEqual({
            first: 0,
            count: 5,
        });
        expect(peak).toBe(5 + 7);
    });
});

describe('remover um corpo com a cena rodando (spec 045, T050)', () => {
    it('com materiais diferentes: o registro e a faixa são liberados; os outros não mudam; o slot reaproveitado começa limpo', () => {
        const h = workHarness();
        h.world.insert(new MechanicalMaterial());
        // Sem Poisson nem escoamento: o XPBD não os lê (spec 045, T058).
        const rubber = new MechanicalMaterial({
            density: 1100,
            youngModulus: 5e6,
            restitution: 0.8,
        });
        const steel = new MechanicalMaterial({
            density: 7850,
            youngModulus: 2e11,
            restitution: 0.6,
        });
        h.world.insert(rubber);
        h.world.insert(steel);
        const soft = (n: number, x0: number, material: MechanicalMaterial): SoftBody =>
            new SoftBody({ algorithm: 'XPBD', position: line(n, x0), mass: 1, material });
        const a = soft(3, 0, rubber);
        const b = soft(4, 1, steel);
        const c = soft(2, 2, rubber);
        const ids = [a, b, c].map((body) => h.world.insert(body));
        h.frame();
        const slot = (pool: string, id: EntityId): number => h.resources.poolSlotOf(pool, id)!;
        const records = (): Uint32Array => {
            const bytes = h.bytesOf(h.resources.poolBufferSpec(BodyRecordSchema.name)!);
            return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        };
        const words = BodyRecordSchema.stride / 4;
        const recordOf = (id: EntityId): number[] => {
            const r = slot(BodyRecordSchema.name, id);
            return [...records().slice(r * words, r * words + 3)];
        };
        const before = [ids[0]!, ids[2]!].map((id) => ({
            record: slot(BodyRecordSchema.name, id),
            range: h.resources.poolRangeOf(XPBDSoftSchema.name, id),
            data: recordOf(id),
        }));
        const freed = slot(BodyRecordSchema.name, ids[1]!);
        // A GPU deixou o corpo b dormindo no canal do sono (o estado do quadro, no slot do registro).
        const sleepSpec = h.resources.poolBufferSpec(BodySleepSchema.name)!;
        // O que a GPU escreveu, direto na memória do buffer (a do ajudante): o tempo parado e `asleep = 1`.
        const state = new Uint32Array(1);
        new Float32Array(state.buffer)[0] = 0.5;
        const memory = h.bytesOf(sleepSpec);
        new DataView(memory.buffer, memory.byteOffset).setUint32(
            freed * BodySleepSchema.stride,
            state[0]!,
            true,
        );
        new DataView(memory.buffer, memory.byteOffset).setUint32(
            freed * BodySleepSchema.stride + 4,
            1,
            true,
        );

        h.world.remove(b);
        h.frame();
        // Os outros: o mesmo slot do registro, a mesma faixa de partículas e o mesmo dado (o material de cada um).
        expect(
            [ids[0]!, ids[2]!].map((id) => ({
                record: slot(BodyRecordSchema.name, id),
                range: h.resources.poolRangeOf(XPBDSoftSchema.name, id),
                data: recordOf(id),
            })),
        ).toEqual(before);
        expect(before[0]!.data[2]).toBe(
            h.resources.poolSlotOf(
                MechanicalMaterial.schema.name,
                h.world.entityIdOfResource(rubber)!,
            ),
        );

        // Um corpo novo, de outro material e outro tamanho, reaproveita o registro liberado: o dado é o dele, e o estado
        // do sono deixado pelo anterior foi zerado na inserção.
        const d = soft(2, 3, steel);
        const idD = h.world.insert(d);
        h.frame();
        expect(slot(BodyRecordSchema.name, idD)).toBe(freed);
        const [first, count, material] = recordOf(idD);
        expect(first).toBe(h.resources.poolRangeOf(XPBDSoftSchema.name, idD)!.first);
        expect(count).toBe(2);
        expect(material).toBe(
            h.resources.poolSlotOf(
                MechanicalMaterial.schema.name,
                h.world.entityIdOfResource(steel)!,
            ),
        );
        const sleep = h.bytesOf(sleepSpec);
        const sleepWords = new Uint32Array(sleep.buffer, sleep.byteOffset, sleep.byteLength / 4);
        expect([...sleepWords.slice(freed * 4, freed * 4 + 4)]).toEqual([0, 0, 0, 0]);
    });
});
