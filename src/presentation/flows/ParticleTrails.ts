import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { AnyBufferSpec, Frame, StorageBufferSpec } from '../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { BindingKey, BindingSource } from '../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../scene/flows/FlowWork';
import type { EntityId } from '../../scene/world/EntityId';
import { wordBuffer } from '../../elements/gpu/compute/schemas';
import { particlePoolResource } from '../../elements/material/renderResources';
import { particleTrailUpdate, particleTrailUpdateResources } from './shaders';

/** Palavras do corpo (`pt_body`, ver `particle_trail_update.wgsl`). */
const BODY_WORDS = 8;
/** A palavra do corpo que manda a série recomeçar (`PT_RESET`), copiada no fluxo de comandos. */
const RESET_BYTE = 5 * 4;
/** Id da palavra 1 copiada para ela. */
const ONE = 'particle_trail_one';

/** O que o corpo de material de rastro passa ao histórico. */
export interface TrailBodyInput {
    readonly entity: EntityId;
    /** Partículas do corpo. */
    readonly count: number;
    /** O pool do corpo (o buffer da C2; muda quando o pool cresce). */
    readonly pool: StorageBufferSpec;
    readonly first: number;
    readonly strideVec4: number;
    readonly posOffsetVec4: number;
    /** Deslocamento do campo `block` (spec 044); `NONE` sem ele. */
    readonly blockOffsetVec4: number;
    /** O pool da vida das partículas, ou o do corpo sem ela (não lido). */
    readonly life: StorageBufferSpec;
    /** O primeiro slot do corpo no pool da vida; `NONE` sem ela. */
    readonly lifeFirst: number;
    /** Pontos do histórico por partícula. */
    readonly points: number;
    /** Tempo simulado entre dois pontos (s). */
    readonly interval: number;
}

/** O estado de um corpo: a capacidade da série, as duas fatias e o kernel de cada sentido. */
interface TrailState {
    capacity: number;
    points: number;
    serial: number;
    /** As duas fatias da série a que os kernels estão ligados (a ordem física de quando foram ligados). */
    slices: readonly [StorageBufferSpec, StorageBufferSpec] | undefined;
    /** O kernel que grava em cada fatia (lendo a outra). */
    kernels: readonly [string, string] | undefined;
    boundKey: string;
    wordsKey: string;
    /** O id da série e o buffer das palavras do corpo a que os kernels estão ligados (a gravação não monta nomes). */
    seriesId: string;
    body: AnyBufferSpec | undefined;
}

/**
 * O histórico de posições dos corpos de material de rastro (spec 047, T041) — parte do trabalho do `ParticleFlow`: por
 * corpo, uma série de duas fatias no canal temporal (`points + 1` registros por partícula: o bloco e o relógio, e os
 * pontos), em que a fatia de cada quadro sai da anterior num kernel (`particle_trail_update.wgsl`). A CPU escreve as
 * palavras do corpo quando mudam e diz, no fluxo de comandos, se a fatia anterior vale; os pontos nunca voltam a ela.
 */
export class ParticleTrails implements WorkPart {
    private readonly states = new Map<EntityId, TrailState>();
    private serial = 0;
    private oneWritten = false;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;

    constructor(private readonly ctx: WorkContext) {
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        if (this.states.size === 0) return [];
        const out: GPUDescriptor[] = [wordBuffer(ONE, 16)];
        for (const [entity, s] of this.states) {
            const p = this.prefix(entity, s);
            out.push(wordBuffer(`${p}:body`, BODY_WORDS * 4), {
                // Lido e escrito como `array<vec4f>` (16 bytes por registro).
                ...wordBuffer(`${p}:points`, s.capacity * (s.points + 1) * 16),
                history: { depth: 2 },
            });
        }
        return out;
    }

    /**
     * Os corpos com rastro (por evento): os que saíram soltam os kernels; a série é refeita quando o corpo passa da
     * capacidade ou muda o número de pontos; os kernels, quando o pool ou as fatias mudam; as palavras do corpo são
     * escritas quando mudam. Devolve se alguma coisa mudou ou ainda falta (a C2 aloca depois do pedido).
     */
    sync(bodies: readonly TrailBodyInput[]): boolean {
        const keep = new Set(bodies.map((b) => b.entity));
        let reshaped = false;
        for (const [entity, s] of this.states) {
            if (keep.has(entity)) continue;
            this.releaseKernels(s);
            this.states.delete(entity);
            reshaped = true;
        }
        for (const b of bodies) {
            let s = this.states.get(b.entity);
            if (s === undefined) {
                s = {
                    capacity: 0,
                    points: b.points,
                    serial: 0,
                    slices: undefined,
                    kernels: undefined,
                    boundKey: '',
                    wordsKey: '',
                    seriesId: '',
                    body: undefined,
                };
                this.states.set(b.entity, s);
            }
            const need = Math.max(1, b.count);
            if (need > s.capacity || b.points !== s.points) {
                let n = Math.max(64, s.capacity);
                while (n < need) n *= 2;
                this.releaseKernels(s);
                s.capacity = n;
                s.points = b.points;
                s.serial = this.serial++;
                s.boundKey = '';
                s.wordsKey = '';
                reshaped = true;
            }
        }
        if (reshaped) this.ctx.work.refresh();
        let unsettled = reshaped;
        if (bodies.length === 0) return unsettled;
        if (this.buffer(ONE) === undefined) return true;
        if (!this.oneWritten) {
            this.ctx.resources.writeNow(this.ctx.work, ONE, new Uint32Array([1, 0, 0, 0]));
            this.oneWritten = true;
        }
        const interval = new Float32Array(1);
        const bits = new Uint32Array(interval.buffer);
        for (const b of bodies) {
            const s = this.states.get(b.entity)!;
            const p = this.prefix(b.entity, s);
            const body = this.buffer(`${p}:body`);
            const channel = this.ctx.resources.channelOf(this.ctx.work, `${p}:points`);
            const a = channel?.buffer(0);
            const z = channel?.buffer(1);
            if (body === undefined || a?.subkind !== 'storage' || z?.subkind !== 'storage') {
                unsettled = true;
                continue;
            }
            interval[0] = b.interval;
            const words = [
                b.first,
                b.strideVec4,
                b.posOffsetVec4,
                b.blockOffsetVec4,
                b.lifeFirst,
                1,
                bits[0]!,
            ];
            const wordsKey = words.join(':');
            if (wordsKey !== s.wordsKey) {
                const data = new Uint32Array(BODY_WORDS);
                data.set(words);
                this.ctx.resources.writeNow(this.ctx.work, `${p}:body`, data);
                s.wordsKey = wordsKey;
            }
            const boundKey = [b.pool, b.life, body, a, z].map((o) => this.idOf(o)).join(':');
            if (boundKey === s.boundKey && s.kernels !== undefined) continue;
            this.releaseKernels(s);
            const R = particleTrailUpdateResources;
            const kernel = (
                out: StorageBufferSpec,
                previous: StorageBufferSpec,
                k: number,
            ): string =>
                this.ctx.work.pipelines.kernel({
                    discriminator: `${p}:update${k}`,
                    shader: particleTrailUpdate,
                    entryPoint: 'particle_trail_update_main',
                    constants: { TRAIL_POINTS: s.points },
                    bindings: new Map<BindingKey, BindingSource>([
                        [particlePoolResource, b.pool],
                        [R.body, body as BindingSource],
                        [R.life, b.life],
                        [R.previous, previous],
                        [R.out, out],
                    ]),
                });
            s.seriesId = `${p}:points`;
            s.body = body;
            s.slices = [a, z];
            s.kernels = [kernel(a, z, 0), kernel(z, a, 1)];
            s.boundKey = boundKey;
            unsettled = true;
        }
        return unsettled;
    }

    /** As duas fatias da série do corpo (cada pipeline do desenho lê uma), ou `undefined` antes da alocação. */
    slices(entity: EntityId): readonly [StorageBufferSpec, StorageBufferSpec] | undefined {
        return this.states.get(entity)?.slices;
    }

    /**
     * Grava a fatia deste quadro do histórico do corpo e devolve qual das duas ela é (0 ou 1, na ordem de `slices`), ou
     * `undefined` se o kernel ainda compila ou a série foi refeita (o corpo não desenha neste quadro).
     */
    record(frame: Frame, entity: EntityId, count: number): 0 | 1 | undefined {
        const s = this.states.get(entity);
        if (s?.slices === undefined || s.kernels === undefined || s.body === undefined)
            return undefined;
        const channel = this.ctx.resources.channelOf(this.ctx.work, s.seriesId);
        const body = s.body;
        const one = this.buffer(ONE);
        const current = channel?.buffer(0);
        if (channel === undefined || one === undefined) return undefined;
        const index = current === s.slices[0] ? 0 : current === s.slices[1] ? 1 : undefined;
        if (index === undefined) return undefined;
        const kernel = s.kernels[index];
        if (this.ctx.work.pipelines.compute(kernel) === undefined) return undefined;
        // A fatia anterior vale se foi gravada no quadro anterior: senão a série recomeça (a palavra do corpo vale 1,
        // copiada no fluxo de comandos).
        if (channel.age(1) === 1) frame.clear(body, RESET_BYTE, 4);
        else frame.copy(one, body, 4, 0, RESET_BYTE);
        frame.compute('ParticleTrails.update', (pass) => {
            this.ctx.work.pipelines.use(pass.bind, kernel);
            pass.dispatch.invocations(Math.min(count, s.capacity), WORKGROUP_SIZE.value);
        });
        this.ctx.resources.markWritten(this.ctx.work, s.seriesId);
        return index;
    }

    /** Solta os kernels (no descarte do Flow). */
    destroy(): void {
        for (const s of this.states.values()) this.releaseKernels(s);
        this.states.clear();
    }

    private releaseKernels(s: TrailState): void {
        for (const k of s.kernels ?? []) this.ctx.work.pipelines.release(k);
        s.kernels = undefined;
        s.slices = undefined;
    }

    private prefix(entity: EntityId, s: TrailState): string {
        return `particle_trail:${entity}:${s.serial}`;
    }

    private buffer(id: string): AnyBufferSpec | undefined {
        return this.ctx.resources.bufferOf(this.ctx.work, id);
    }

    private idOf(o: object): number {
        let id = this.ids.get(o);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(o, id);
        }
        return id;
    }
}
