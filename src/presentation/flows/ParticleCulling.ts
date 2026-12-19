import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type {
    AnyBufferSpec,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { BindingKey, BindingSource } from '../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../scene/flows/FlowWork';
import type { EntityId } from '../../scene/world/EntityId';
import { Compaction } from '../../elements/gpu/compute/Compaction';
import { CountToArgs } from '../../elements/gpu/compute/CountToArgs';
import { RadixSort } from '../../elements/gpu/compute/RadixSort';
import { wordBuffer } from '../../elements/gpu/compute/schemas';
import { particlePoolResource } from '../../elements/material/renderResources';
import { SET_COUNT_DRAW_OFFSET, SetCountSchema } from '../../scene/graph/SetCountSchema';
import { HZB_HEIGHT, HZB_WIDTH, hzbLevels } from '../../elements/render/cullLayout';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import {
    particleCullOf,
    particleCullResources,
    particleDepthKeys,
    particleSortResources,
} from './shaders';

/** Palavras do corpo (`pc_body`, ver `particle_cull.wgsl`). */
const BODY_WORDS = 12;
/** Bit do corpo: o descarte desligado (todas entram). */
const KEEP_ALL = 1;
/** A palavra do corpo que diz se a hierarquia vale neste quadro (`PC_HZB_VALID`), copiada no fluxo de comandos. */
const HZB_VALID_BYTE = 9 * 4;
/** Id da palavra 1 copiada para ela. */
const ONE = 'particle_cull_one';
/** Bits das chaves da ordenação de trás para a frente (`particle_depth_keys.wgsl`): seis passadas, sem cópia de volta. */
const SORT_BITS = 24;

/** O que o corpo desenhado passa ao descarte a cada quadro. */
export interface CullBodyInput {
    readonly entity: EntityId;
    /** Partículas do corpo (as `[0, count)` da faixa dele). */
    readonly count: number;
    /** O pool do corpo (o buffer da C2; muda quando o pool cresce). */
    readonly pool: StorageBufferSpec;
    readonly first: number;
    readonly strideVec4: number;
    readonly posOffsetVec4: number;
    /** Deslocamento do campo `block` (spec 044); `NONE` sem ele. */
    readonly blockOffsetVec4: number;
    readonly materialSlot: number;
    /** O pool da vida das partículas (spec 047, T012), ou o do corpo sem ela (não lido). */
    readonly life: StorageBufferSpec;
    /** O primeiro slot do corpo no pool da vida; `NONE` sem ela. */
    readonly lifeFirst: number;
    /** O descarte ligado (`FrameTargets.culling`). */
    readonly enabled: boolean;
    /** O módulo do desenho do layout dos atributos do corpo (o raio de cada partícula; spec 047, T035). */
    readonly look: WgslModule;
    /** O tamanho do material para o recorte (`ParticleDraw.bounds`: o sprite, o cartão). */
    readonly bounds: WgslModule;
    /**
     * A lista sai ordenada de trás para a frente (spec 047, T038: o material transparente): as chaves pela distância à
     * câmera e a ordenação estável (`RadixSort`) da lista já recortada.
     */
    readonly sorted: boolean;
    /**
     * Vértices (ou índices, no desenho indexado de uma malha por partícula; spec 047, T040) de uma instância: a
     * contagem dos argumentos do desenho indireto. 6 no quadrado do sprite e do cartão.
     */
    readonly perInstance: number;
}

/** O estado de um corpo: a capacidade da lista, a compactação ligada aos buffers dela e as palavras escritas. */
interface BodyState {
    capacity: number;
    serial: number;
    compaction: Compaction | undefined;
    /** Os buffers e o pool a que a compactação está ligada. */
    boundKey: string;
    wordsKey: string;
    /** O lugar da conversão da contagem em argumentos (de argumentos fixos: `CountToArgs.prepareFixed`). */
    argsPlace: number | undefined;
    /** A lista é ordenada de trás para a frente: as chaves, o kernel delas e a ordenação. */
    sorted: boolean;
    sort: RadixSort | undefined;
    keysKernel: string | undefined;
    /** O buffer das chaves a que a ordenação e o kernel estão ligados. */
    keys: StorageBufferSpec | undefined;
}

/**
 * O descarte das partículas pela GPU (spec 034, T060d) — parte do trabalho do `ParticleFlow`: por corpo, a compactação
 * estável (`Compaction`) das partículas cuja esfera toca o tronco da vista e não está escondida pela hierarquia de
 * profundidade deste quadro (a série do desenho principal), na ordem do corpo; a contagem vira os argumentos do desenho
 * indireto (`CountToArgs`: 6 vértices por instância, uma instância por partícula visível) e o sprite lê
 * `particle_list[instância]`. A lista e os argumentos nunca voltam à CPU; a CPU escreve as palavras do corpo só quando
 * mudam.
 */
export class ParticleCulling implements WorkPart {
    private readonly states = new Map<EntityId, BodyState>();
    private readonly toArgs: CountToArgs;
    private serial = 0;
    private oneWritten = false;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;

    constructor(private readonly ctx: WorkContext) {
        this.toArgs = new CountToArgs(ctx, { discriminator: 'particle_cull' });
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [wordBuffer(ONE, 16)];
        for (const [entity, s] of this.states) {
            const p = this.prefix(entity, s);
            out.push(
                wordBuffer(`${p}:body`, BODY_WORDS * 4),
                wordBuffer(`${p}:list`, s.capacity * 4),
                wordBuffer(`${p}:counter`, 16),
                wordBuffer(`${p}:args`, SetCountSchema.stride, 'indirect'),
            );
            if (s.sorted) out.push(wordBuffer(`${p}:keys`, s.capacity * 4));
        }
        return out;
    }

    /**
     * Os corpos do quadro (em `framePrepare`): os que saíram soltam a compactação; a capacidade de cada lista dobra
     * quando o corpo passa dela (a C2 realoca); a compactação é refeita quando o pool ou os buffers dela mudam; as
     * palavras do corpo são escritas quando mudam. Devolve se alguma coisa mudou ou ainda falta (uma lista que cresceu é
     * realocada pela C2 depois: quem chama sincroniza de novo no quadro seguinte).
     */
    sync(bodies: readonly CullBodyInput[]): boolean {
        const keep = new Set(bodies.map((b) => b.entity));
        let reshaped = false;
        for (const [entity, s] of this.states) {
            if (keep.has(entity)) continue;
            s.compaction?.destroy();
            this.releaseSort(s);
            this.states.delete(entity);
            reshaped = true;
        }
        for (const b of bodies) {
            let s = this.states.get(b.entity);
            const need = Math.max(1, b.count);
            if (s === undefined) {
                s = {
                    capacity: 0,
                    serial: 0,
                    compaction: undefined,
                    boundKey: '',
                    wordsKey: '',
                    argsPlace: undefined,
                    sorted: b.sorted,
                    sort: undefined,
                    keysKernel: undefined,
                    keys: undefined,
                };
                this.states.set(b.entity, s);
            }
            // A ordenação entrou ou saiu (outro material): os buffers do corpo são outros.
            const resort = s.sorted !== b.sorted;
            s.sorted = b.sorted;
            if (need > s.capacity || resort) {
                let n = Math.max(64, s.capacity);
                while (n < need) n *= 2;
                s.compaction?.destroy();
                s.compaction = undefined;
                this.releaseSort(s);
                if (s.sorted)
                    s.sort = new RadixSort(this.ctx, {
                        discriminator: `particle_cull:${b.entity}:${this.serial}:sort`,
                        capacity: n,
                        withValues: true,
                    });
                s.capacity = n;
                s.serial = this.serial++;
                s.boundKey = '';
                s.wordsKey = '';
                reshaped = true;
            }
        }
        if (reshaped) this.ctx.work.refresh();
        let unsettled = reshaped;
        const one = this.buffer(ONE);
        if (one === undefined) return true;
        if (!this.oneWritten) {
            this.ctx.resources.writeNow(this.ctx.work, ONE, new Uint32Array([1, 0, 0, 0]));
            this.oneWritten = true;
        }
        const levels = hzbLevels();
        for (const b of bodies) {
            const s = this.states.get(b.entity)!;
            const p = this.prefix(b.entity, s);
            const body = this.buffer(`${p}:body`);
            const list = this.buffer(`${p}:list`);
            const counter = this.buffer(`${p}:counter`);
            const args = this.buffer(`${p}:args`);
            const keys = s.sorted ? this.buffer(`${p}:keys`) : undefined;
            if (
                body === undefined
                || list === undefined
                || counter === undefined
                || args?.subkind !== 'indirect'
                || (s.sorted && (keys === undefined || !this.sortAllocated(s)))
            ) {
                unsettled = true;
                continue;
            }
            const words = [
                b.first,
                b.strideVec4,
                b.posOffsetVec4,
                b.materialSlot,
                b.blockOffsetVec4,
                b.enabled ? 0 : KEEP_ALL,
                HZB_WIDTH,
                HZB_HEIGHT,
                levels,
                0,
                b.lifeFirst,
            ];
            const wordsKey = words.join(':');
            if (wordsKey !== s.wordsKey) {
                const data = new Uint32Array(BODY_WORDS);
                data.set(words);
                this.ctx.resources.writeNow(this.ctx.work, `${p}:body`, data);
                s.wordsKey = wordsKey;
            }
            const boundKey = [
                b.pool,
                b.life,
                body,
                list,
                counter,
                b.look,
                b.bounds,
                ...(keys === undefined ? [] : [keys]),
            ]
                .map((o) => this.idOf(o))
                .concat(b.perInstance)
                .join(':');
            if (boundKey === s.boundKey && s.compaction !== undefined) continue;
            s.compaction?.destroy();
            const R = particleCullResources;
            s.compaction = new Compaction(this.ctx, {
                discriminator: `${p}:${this.serial++}`,
                predicate: particleCullOf(b.look, b.bounds),
                capacity: s.capacity,
                stable: true,
                inputCapacity: s.capacity,
                bindings: new Map<BindingKey, BindingSource>([
                    [particlePoolResource, b.pool],
                    [R.body, body as BindingSource],
                    [R.life, b.life],
                ]),
            });
            s.compaction.prepare(list as StorageBufferSpec, counter as StorageBufferSpec, 1);
            // Os argumentos da conversão não mudam de um quadro para o outro: a região de uniform é escrita aqui.
            s.argsPlace = this.toArgs.prepareFixed({
                counts: args,
                index: 0,
                workgroupSize: WORKGROUP_SIZE.value,
                perElement: b.perInstance,
                instanced: true,
            });
            if (s.sort !== undefined && keys !== undefined) {
                s.keys = keys as StorageBufferSpec;
                s.sort.prepare(s.keys, list as StorageBufferSpec, 1);
                if (s.keysKernel !== undefined) this.ctx.work.pipelines.release(s.keysKernel);
                const S = particleSortResources;
                s.keysKernel = this.ctx.work.pipelines.kernel({
                    discriminator: `${p}:depth_keys`,
                    shader: particleDepthKeys,
                    entryPoint: 'particle_depth_keys_main',
                    bindings: new Map<BindingKey, BindingSource>([
                        [particlePoolResource, b.pool],
                        [R.body, body as BindingSource],
                        [S.list, list as BindingSource],
                        [S.count, counter as BindingSource],
                        [S.keys, keys as BindingSource],
                    ]),
                });
            }
            s.boundKey = boundKey;
            unsettled = true;
        }
        return unsettled;
    }

    /** A lista do corpo (o `particle_list` do sprite dele), ou `undefined` antes da alocação. */
    list(entity: EntityId): StorageBufferSpec | undefined {
        const s = this.states.get(entity);
        if (s === undefined) return undefined;
        const b = this.buffer(`${this.prefix(entity, s)}:list`);
        return b?.subkind === 'storage' ? b : undefined;
    }

    /**
     * Grava a lista e os argumentos do corpo e devolve o buffer dos argumentos (o desenho em `SET_COUNT_DRAW_OFFSET`), ou
     * `undefined` se os kernels ainda compilam (o corpo não desenha neste quadro).
     */
    record(
        frame: Frame,
        entity: EntityId,
        count: number,
        hzb: boolean,
    ): IndirectBufferSpec | undefined {
        const s = this.states.get(entity);
        if (s?.compaction?.ready !== true) return undefined;
        const p = this.prefix(entity, s);
        const body = this.buffer(`${p}:body`);
        const one = this.buffer(ONE);
        const list = this.buffer(`${p}:list`);
        const counter = this.buffer(`${p}:counter`);
        const args = this.buffer(`${p}:args`);
        if (body === undefined || one === undefined || list === undefined || counter === undefined)
            return undefined;
        if (
            args?.subkind !== 'indirect'
            || s.argsPlace === undefined
            || !this.toArgs.fixedReady(s.argsPlace)
        )
            return undefined;
        // `hzb`: o desenho principal gravou a hierarquia neste quadro (a série dele) — a palavra do corpo vale 1, copiada
        // no fluxo de comandos; senão 0 (só o tronco).
        if (hzb) frame.copy(one, body, 4, 0, HZB_VALID_BYTE);
        else frame.clear(body, HZB_VALID_BYTE, 4);
        const n = Math.min(count, s.capacity);
        s.compaction!.record(frame, {
            count: n,
            out: list as StorageBufferSpec,
            counter: counter as StorageBufferSpec,
        });
        // O contador da compactação (aceitos) é a contagem do registro `SetCount`; os argumentos saem dela na GPU.
        frame.copy(counter, args, 4);
        this.toArgs.recordFixed(frame, s.argsPlace);
        if (s.sorted) {
            // De trás para a frente (spec 047, T038): as chaves de cada entrada da lista e a ordenação estável dela.
            const keys = s.keys;
            const kernel = s.keysKernel;
            if (
                keys === undefined
                || s.sort?.ready !== true
                || kernel === undefined
                || this.ctx.work.pipelines.compute(kernel) === undefined
            )
                return undefined;
            if (n === 0) return args;
            // Num passe só (as chaves e as seis passadas da ordenação): cada fronteira de passe custa, e são dezenas.
            const sort = s.sort;
            frame.compute('ParticleCulling.sort', (pass) => {
                this.ctx.work.pipelines.use(pass.bind, kernel);
                pass.dispatch.invocations(n, WORKGROUP_SIZE.value);
                sort.record(frame, {
                    keys,
                    values: list as StorageBufferSpec,
                    count: n,
                    bits: SORT_BITS,
                    pass,
                });
            });
        }
        return args;
    }

    /** O byte dos argumentos do desenho no registro. */
    static readonly drawOffset = SET_COUNT_DRAW_OFFSET;

    /** Solta as compactações e a conversão (no descarte do Flow). */
    destroy(): void {
        for (const s of this.states.values()) {
            s.compaction?.destroy();
            this.releaseSort(s);
        }
        this.states.clear();
        this.toArgs.destroy();
    }

    /** Solta a ordenação e o kernel das chaves do corpo. */
    private releaseSort(s: BodyState): void {
        s.sort?.destroy();
        s.sort = undefined;
        if (s.keysKernel !== undefined) this.ctx.work.pipelines.release(s.keysKernel);
        s.keysKernel = undefined;
        s.keys = undefined;
    }

    /** Os temporários da ordenação do corpo já foram alocados pela C2 (ela os aloca depois do pedido). */
    private sortAllocated(s: BodyState): boolean {
        return s.sort?.allocated === true;
    }

    private prefix(entity: EntityId, s: BodyState): string {
        return `particle_cull:${entity}:${s.serial}`;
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
