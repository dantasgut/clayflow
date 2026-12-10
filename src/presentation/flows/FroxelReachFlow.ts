import type { AnyBufferSpec, Frame } from '../../scene/contracts/gpu';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { Flow } from '../../scene/flows/Flow';
import {
    slot,
    type ChannelSlot,
    type SingletonSlot,
    type SlotMap,
    type TextureSlot,
} from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import { FROXEL_REACH_WORDS, Froxels } from '../../elements/media/Froxels';
import { froxelReachDepth, froxelReachKernel, froxelReachSlot } from '../../elements/media/shaders';
import { FrameTargets } from '../app/FrameTargets';

/** Slots da redução do alcance. */
export interface FroxelReachSlots extends SlotMap {
    /** Os froxels da cena (o uniforme: a câmera, a névoa; a palavra do máximo). */
    readonly froxels: SingletonSlot<false>;
    /** Os alvos do quadro (as amostras da profundidade). */
    readonly targets: SingletonSlot<true>;
    /** A profundidade da cena depois de todas as superfícies. */
    readonly depth: TextureSlot<true>;
    /** O alcance: a série escrita aqui e lida pela grade do quadro seguinte (spec 037). */
    readonly froxelReach: ChannelSlot<false>;
}

type Ctx = TransitionContext<FroxelReachSlots>;

/** Ids dos pipelines (a redução e a decisão) pelas amostras da profundidade. */
const ENTRIES = [
    'froxel_reach_reduce_main',
    'froxel_reach_columns_main',
    'froxel_reach_final_main',
] as const;

const kernelIds = (multisampled: boolean): readonly [string, string, string] => [
    `froxel_reach_reduce${multisampled ? '_ms' : ''}`,
    `froxel_reach_columns${multisampled ? '_ms' : ''}`,
    `froxel_reach_final${multisampled ? '_ms' : ''}`,
];

/**
 * FroxelReachFlow — o alcance da câmera (spec 041, R21; Camada 4, rótulo de fase `post`; pela ordem do quadro, depois
 * de toda escrita na profundidade da cena, que ele lê pronta). A maior distância da câmera ativa até a profundidade da cena (o fundo: infinita) e, com ela, a
 * decisão da GPU sobre o meio contínuo nos froxels do quadro seguinte (`Froxels.reach`, série da 037): numa sala fechada
 * o ar do caminho mais longo tem profundidade ótica de 10⁻⁷ e a grade não refaz a atmosfera (grava a tabela); com o céu
 * ou uma paisagem à vista, refaz. Só com a grade em uso.
 */
export class FroxelReachFlow extends Flow<FroxelReachSlots, 'idle'> {
    readonly type = 'FroxelReachFlow';
    readonly slots: FroxelReachSlots = {
        froxels: slot.singleton(Froxels.schema),
        targets: slot.singleton(FrameTargets.schema, { optional: true }),
        depth: slot.texture(FrameTargets.schema, 'depth', { optional: true, access: 'read' }),
        ...froxelReachSlot,
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly prepared = new Set<string>();
    private current: readonly [string, string, string] | undefined;
    private boundDepth: unknown;
    /**
     * A ligação, os kernels e as invocações esperam ser refeitos: só os eventos os marcam (os slots, a tela) — e a
     * profundidade da cena trocada ou a grade posta ou tirada de uso, vistas por comparação.
     */
    private setupDirty = true;
    /** A profundidade da cena e o uso da grade da última vez. */
    private seenDepth: unknown;
    private seenLookup = false;
    /** As invocações da redução: um bloco de 4 × 4 pixels cada (`FROXEL_REACH_BLOCK`). */
    private blocks = 0;
    private clearAt = 0;
    private clearBytes = 0;
    /** As colunas da grade e as palavras da redução (as das colunas são limpas a cada quadro). */
    private columns = 0;
    private words: AnyBufferSpec | undefined;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.setupDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                poolReallocated: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: changed,
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: só com um evento, a profundidade trocada ou a grade posta ou tirada de uso.
                        const s = c.bound.slots;
                        if (
                            s.depth?.view !== this.seenDepth
                            || (s.froxels.resource as Froxels).lookup !== this.seenLookup
                        )
                            this.setupDirty = true;
                        if (this.setupDirty) this.prepare(c);
                    },
                },
            },
        };
    }

    /** A redução da profundidade e a decisão, num passe; a série gira. */
    dispatch(frame: Frame, bound: BoundFlow<FroxelReachSlots>): void {
        const depth = bound.slots.depth;
        if (this.current === undefined || depth === undefined) return;
        const reduce = bound.pipelines.get(this.current[0]);
        const columns = bound.pipelines.get(this.current[1]);
        const final = bound.pipelines.get(this.current[2]);
        const words = this.words;
        if (
            words === undefined
            || reduce?.role !== 'compute'
            || !reduce.ready
            || columns?.role !== 'compute'
            || !columns.ready
            || final?.role !== 'compute'
            || !final.ready
        )
            return;
        const blocks = this.blocks;
        const count = this.columns;
        frame.clear(words, this.clearAt, this.clearBytes);
        frame.compute('FroxelReachFlow', (pass) => {
            pass.bind.setPipeline(reduce.spec);
            reduce.bindTo(pass.bind);
            pass.dispatch.invocations(blocks, WORKGROUP_SIZE.value);
            // O alcance de cada coluna da grade, pelas palavras que a redução encheu.
            pass.bind.setPipeline(columns.spec);
            columns.bindTo(pass.bind);
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
            pass.bind.setPipeline(final.spec);
            final.bindTo(pass.bind);
            pass.dispatch.invocations(1, 1);
        });
        bound.slots.froxelReach.written();
    }

    /** Com a grade em uso e a profundidade: liga a profundidade e prepara a redução pelas amostras dela. */
    private prepare(c: Ctx): void {
        this.setupDirty = false;
        this.current = undefined;
        const froxels = c.bound.slots.froxels.resource as Froxels;
        const targets = c.bound.slots.targets?.resource as FrameTargets | undefined;
        const depth = c.bound.slots.depth;
        this.seenDepth = depth?.view;
        this.seenLookup = froxels.lookup;
        if (!froxels.lookup || targets === undefined || depth === undefined) return;
        this.blocks = Math.ceil(depth.texture.width / 4) * Math.ceil(depth.texture.height / 4);
        this.resources.ensureAllocated(froxels, 'reach');
        this.columns = froxels.grid[0] * froxels.grid[1];
        // As palavras das colunas, limpas antes da redução de cada quadro (os bytes ficam prontos aqui, no evento).
        this.clearAt = FROXEL_REACH_WORDS * Uint32Array.BYTES_PER_ELEMENT;
        this.clearBytes = this.columns * Uint32Array.BYTES_PER_ELEMENT;
        this.words = this.resources.bufferOf(froxels, 'reachMax');
        const multisampled = targets.samples > 1;
        if (depth.view !== this.boundDepth) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [
                        multisampled ? froxelReachDepth.multisampled : froxelReachDepth.single,
                        depth.view,
                    ],
                ]),
            );
            this.boundDepth = depth.view;
        }
        const ids = kernelIds(multisampled);
        ids.forEach((id, k) => {
            if (this.prepared.has(id)) return;
            this.prepared.add(id);
            c.prepare({
                id,
                role: 'compute',
                shader: froxelReachKernel(multisampled),
                entryPoints: [ENTRIES[k]!],
            });
        });
        this.current = ids;
    }
}
