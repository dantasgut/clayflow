import type { EngineCore, Frame, RenderTarget } from '../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import { FlowWork } from '../../scene/flows/FlowWork';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { RenderFlow } from '../../scene/flows/RenderFlow';
import { slot, type SlotMap, type TargetSlot, type WorkSlot } from '../../scene/flows/slots';
import { UiTree } from '../ui/UiTree';
import type { LoadedFont } from '../ui/font';
import { UiFlattener } from '../ui/flatten/UiFlattener';
import { UiTextLayout } from '../ui/flatten/UiTextLayout';
import { UiGpuPipeline } from '../ui/UiGpuPipeline';
import { ui, uiResources } from './shaders';

/** Slots da UI. */
export interface UISlots extends SlotMap {
    /** O canvas do quadro (a UI carrega o conteúdo e desenha por cima). */
    readonly target: TargetSlot;
    /** O espaço de trabalho da UI: tela, quads e sampler (spec 039). */
    readonly work: WorkSlot<UIWork>;
}

/** Resource de trabalho do `UIFlow` (spec 039). */
class UIWork extends FlowWork {
    static readonly schema = new StructSchema('UIWork', {});
}

type Ctx = TransitionContext<UISlots>;

const PIPELINE = 'ui:quads';

/**
 * UIFlow — desenha a árvore de UI (`UiTree`) por cima do canvas (carrega o conteúdo, `loadOp: 'load'`).
 *
 * Coordenação: a árvore é achatada em quads (`UiFlattener`/`UiTextLayout`) e enviada em `framePrepare`; o atlas da
 * fonte, quando muda, é religado na mesma transição. Tela, quads e sampler são do Resource de trabalho (`UIWork`,
 * spec 039) e o atlas é do `UiGpuPipeline`, ligados pelos recursos declarados (`uiResources`); o pipeline e o bind
 * group são da C2.
 */
export class UIFlow extends RenderFlow<UISlots, 'idle'> {
    readonly type = 'UIFlow';
    readonly slots: UISlots;
    /** Pipeline preparado para o formato atual do canvas (muda com a saída HDR, spec 011). */
    private pipelineId = '';
    private readonly prepared = new Set<string>();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', TransitionContext<UISlots>>;

    private readonly core: EngineCore;
    private readonly tree = new UiTree();
    private readonly flattener = new UiFlattener();
    private readonly gpu: UiGpuPipeline;

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        const work = new UIWork();
        this.slots = {
            target: slot.target({ color: 'canvas', after: ['PostFlow'] }),
            work: slot.work(() => work),
        };
        this.gpu = new UiGpuPipeline({ core: ctx.core, resources: ctx.resources, work });
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepare(c);
                    },
                },
                // O trabalho já está na cena: tela, quads, atlas e sampler (fontes privadas) ligam ao que foi alocado.
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        c.bind(this.gpu.sources());
                    },
                },
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: 'ignore',
            },
        };
    }

    /** Acesso à árvore de UI — adicione panels/labels/buttons via `ui.add(...)`. */
    get ui(): UiTree {
        return this.tree;
    }

    /**
     * Define a fonte usada pelo UI (atlas + texture). Chamado uma vez
     * após carregar a fonte via `Application.assets.loadFont(url)`.
     */
    setFont(font: LoadedFont): this {
        this.gpu.setFont(font);
        this.flattener.setTextLayout(new UiTextLayout(font));
        return this;
    }

    /** Grava os quads enviados em `framePrepare`. */
    dispatch(frame: Frame, bound: BoundFlow<UISlots>): void {
        const count = this.gpu.quadCount;
        const canvas = this.colorView(frame, bound.slots.target);
        const prepared = bound.pipelines.get(this.pipelineId);
        if (count === 0 || canvas === undefined || prepared?.role !== 'render' || !prepared.ready)
            return;
        const target: RenderTarget = {
            colorAttachments: [{ view: canvas, loadOp: 'load', storeOp: 'store' }],
        };
        frame.render(target, 'UIFlow', (pass) => {
            pass.bind.setPipeline(prepared.spec);
            prepared.bindTo(pass.bind);
            pass.draw.vertices(count * 6);
        });
    }

    /** Quads de UI desenhados por cima no canvas, no formato atual dele. */
    private descriptor(format: GPUTextureFormat): PipelineDescriptor {
        return {
            id: `${PIPELINE}:${format}`,
            role: 'render',
            shader: ui,
            entryPoints: ['vs_main', 'fs_main'],
            topology: 'triangle-list',
            colorTargets: [
                {
                    format,
                    blend: {
                        color: {
                            srcFactor: 'src-alpha',
                            dstFactor: 'one-minus-src-alpha',
                            operation: 'add',
                        },
                        alpha: {
                            srcFactor: 'one',
                            dstFactor: 'one-minus-src-alpha',
                            operation: 'add',
                        },
                    },
                },
            ],
        };
    }

    /**
     * Antes da gravação: o pipeline do formato atual do canvas (preparado uma vez por formato), atlas novo religado,
     * árvore achatada e enviada.
     */
    private prepare(ctx: Ctx): void {
        const id = `${PIPELINE}:${this.core.canvasFormat}`;
        if (id !== this.pipelineId) {
            if (!this.prepared.has(id)) {
                ctx.prepare(this.descriptor(this.core.canvasFormat));
                this.prepared.add(id);
            }
            this.pipelineId = id;
        }
        const atlas = this.gpu.takeAtlasChange();
        if (atlas !== undefined) ctx.bind(new Map([[uiResources.atlas, atlas]]));
        const quads = this.tree.root.children.length === 0 ? [] : this.flattener.flatten(this.tree);
        const size = this.core.canvasSize();
        this.gpu.upload(quads, [size?.width ?? 0, size?.height ?? 0]);
    }
}
