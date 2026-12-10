import type { Frame } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork } from '../../scene/flows/FlowWork';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TextureSlot,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { World } from '../../scene/world/World';
import { Camera } from '../../elements/scene/Camera';
import { LightViewAtlas } from '../../elements/scene/LightViewAtlas';
import { ShadowMap } from '../../elements/scene/ShadowMap';
import { liveShadowViews } from '../../elements/scene/shadowCaster';
import { FrameTargets } from '../app/FrameTargets';
import { ShadowRequestParamsSchema, shadowViewSlots } from './renderSchemas';
import { shadowRequest, shadowRequestResources } from './shaders';

/** Slots dos pedidos de páginas. */
export interface ShadowRequestSlots extends SlotMap {
    /** O atlas único da cena (spec 013): as vistas de sombra vivas. */
    readonly lightViewAtlas: SingletonSlot<false>;
    /** Pool `ShadowMatrix` (o referencial do quadro). */
    readonly matrices: PoolSlot<false>;
    /** A série dos pedidos do atlas (a fatia de agora, escrita; uma faixa por vista). */
    readonly requests: ChannelSlot<false>;
    /** A profundidade da cena deste quadro. */
    readonly sceneDepth: TextureSlot<true>;
    /** A câmera ativa (sem ela, nenhum pedido). */
    readonly camera: SingletonSlot<true>;
    /** Pool das matrizes das câmeras. */
    readonly cameras: PoolSlot<true>;
    /** Os parâmetros (spec 039). */
    readonly work: WorkSlot<ShadowRequestWork>;
}

const PARAMS = 'shadow_request_params';

/** Resource de trabalho dos pedidos: os parâmetros. */
class ShadowRequestWork extends FlowWork {
    static readonly schema = new StructSchema('ShadowRequestWork', {});
    constructor() {
        super();
        this.use({
            descriptors: () => [
                { id: PARAMS, role: 'uniform', schema: ShadowRequestParamsSchema, upload: 'never' },
            ],
        });
    }
}

type Ctx = TransitionContext<ShadowRequestSlots>;

/**
 * ShadowRequestFlow — os pedidos de páginas do mapa de sombra virtual (spec 034, T060): depois do desenho principal, a
 * profundidade da cena deste quadro marca as páginas que a imagem usa (`shadow_request.wgsl`), na fatia de agora da
 * série dos pedidos (esvaziada no começo do quadro pelo `ShadowFlow`; os acertos de raio e os meios pedem na mesma
 * fatia, spec 042 T086); o `ShadowFlow` do quadro seguinte as lê pelo atraso 1. Sem câmera ou sem profundidade, nada é
 * gravado — a série para e o estágio de sombra recorre à reserva grossa. Os pedidos de todas as vistas de
 * sombra vivas num passe só (spec 013): cada pixel pede as páginas dele em cada vista, na faixa dela.
 */
export class ShadowRequestFlow extends Flow<ShadowRequestSlots, 'idle'> {
    readonly type = 'ShadowRequestFlow';
    readonly slots: ShadowRequestSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly world: World;
    private readonly work = new ShadowRequestWork();
    /** Os pipelines preparados (pelas amostras da profundidade). */
    private mark: string | undefined;
    /** A profundidade e os parâmetros ligados (outros = religa). */
    private boundDepth: unknown;
    private active = false;
    /** Há vistas de sombra vivas (com o referencial no pool). */
    private live = false;
    /** Os grupos de 8 × 8 pixels da profundidade ligada. */
    private groups: readonly [number, number] = [0, 0];
    /**
     * As vistas vivas e os parâmetros esperam escrita: só os eventos os marcam (um mapa ou o atlas mudados, um recurso
     * que entra ou sai, um pool realocado).
     */
    private viewsDirty = true;
    /** A profundidade da cena é outra: os grupos, a ligação e os pipelines das amostras dela. */
    private depthDirty = true;
    /** Os cancelamentos das escutas dos mapas e do atlas. */
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.world = ctx.world;
        const work = this.work;
        this.slots = {
            lightViewAtlas: slot.singleton(LightViewAtlas.schema),
            matrices: slot.pool(ShadowMap.matrixSchema.name),
            requests: slot.channel(LightViewAtlas.schema, 'requests', {
                access: 'readWrite',
                after: ['ShadowFlow'],
            }),
            // A profundidade dos opacos e dos sprites, antes de o vidro ser composto por cima.
            sceneDepth: slot.texture(FrameTargets.schema, 'depth', {
                optional: true,
                access: 'read',
                after: ['ForwardFlow', 'ParticleFlow'],
            }),
            camera: slot.singleton(Camera.schema, { optional: true }),
            cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
            work: slot.work(() => work),
        };
        // As vistas vivas mudam com a cena: o pool dos mapas enviado (a faixa dada ou tirada), o atlas enviado (o tamanho
        // das faixas) e um recurso que entra ou sai (a luz retirada). Os envios são anteriores ao preparo do quadro.
        this.offs = [
            ctx.events.on('poolWritten', (e) => {
                // O pool das câmeras também: o índice da vista do quadro desta câmera.
                if (e.schema.name === ShadowMap.schema.name || e.schema.name === Camera.schema.name)
                    this.viewsDirty = true;
            }),
            ctx.events.on('resourceReady', (e) => {
                if (e.payload.resource instanceof LightViewAtlas) this.viewsDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.viewsDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.viewsDirty = true;
                this.depthDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotChanged: changed,
                poolReallocated: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: changed,
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: as vistas e os parâmetros só com um evento; a profundidade só quando é outra.
                        if (this.viewsDirty) this.syncViews(c);
                        const depth = c.bound.slots.sceneDepth;
                        if (depth?.view !== this.boundDepth) this.depthDirty = true;
                        if (this.depthDirty) this.syncDepth(c);
                        // A câmera ativa é do uniform dela (`active_camera`): o estágio só vê se há uma.
                        this.active =
                            this.live
                            && depth !== undefined
                            && this.boundDepth === depth.view
                            && c.bound.slots.camera !== undefined;
                    },
                },
            },
        };
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** Marca os pedidos da profundidade da cena (a série já foi esvaziada no começo do quadro pelo `ShadowFlow`). */
    dispatch(frame: Frame, bound: BoundFlow<ShadowRequestSlots>): void {
        if (!this.active || this.mark === undefined) return;
        const mark = bound.pipelines.get(this.mark);
        if (mark?.role !== 'compute' || !mark.ready) return;
        const depth = bound.slots.sceneDepth;
        const requests = bound.slots.requests.buffer(0);
        if (depth === undefined || requests === undefined) return;
        frame.compute('ShadowRequestFlow', (pass) => {
            pass.bind.setPipeline(mark.spec);
            mark.bindTo(pass.bind);
            pass.dispatch.workgroups(this.groups[0], this.groups[1]);
        });
        bound.slots.requests.written();
    }

    /**
     * As vistas de sombra vivas e os parâmetros, quando um evento os marca: o slot do referencial de cada vista, a
     * máscara das vivas.
     */
    private syncViews(c: Ctx): void {
        this.viewsDirty = false;
        const s = c.bound.slots;
        const atlas = s.lightViewAtlas.resource as LightViewAtlas;
        const slots = new Map<number, { slot: number; face: number }>();
        // A vista do quadro deste estágio (spec 044, US6): o índice dela, o da câmera dela.
        const scene = (s.camera?.resource as Camera | undefined)?.data.view ?? 0;
        for (const live of liveShadowViews(this.world, atlas)) {
            // A faixa da luz direcional de outra vista do quadro: os pedidos dela são os da vista dela.
            if (live.sceneView !== undefined && live.sceneView !== scene) continue;
            const matrix = s.matrices.slotOf(live.entity);
            // O referencial ainda sem slot no pool: a vista entra no quadro em que ele existir.
            if (matrix === undefined || scene >= live.map.sceneViews) this.viewsDirty = true;
            else slots.set(live.view, { slot: matrix + scene, face: live.face });
        }
        this.live = slots.size > 0;
        if (!this.live) return;
        const values = { ...shadowViewSlots(slots) };
        this.resources.writeNow(this.work, PARAMS, ShadowRequestParamsSchema.pack(values));
    }

    /** A profundidade da cena (quando é outra): os grupos do despacho, a ligação e os pipelines das amostras dela. */
    private syncDepth(c: Ctx): void {
        const sceneDepth = c.bound.slots.sceneDepth;
        const params = this.resources.bufferOf(this.work, PARAMS);
        // Sem a profundidade ou sem os parâmetros alocados: fica por fazer.
        if (sceneDepth === undefined || params === undefined) return;
        this.depthDirty = false;
        const multisampled = (sceneDepth.texture.sampleCount ?? 1) > 1;
        this.groups = [
            Math.ceil(sceneDepth.texture.width / 8),
            Math.ceil(sceneDepth.texture.height / 8),
        ];
        c.bind(
            new Map<WgslResource, BindingSource>([
                [
                    multisampled ? shadowRequestResources.depthMs : shadowRequestResources.depth,
                    sceneDepth.view,
                ],
                [shadowRequestResources.params, params as BindingSource],
            ]),
        );
        this.boundDepth = sceneDepth.view;
        const id = multisampled ? 'shadow_request:ms' : 'shadow_request:1';
        if (id === this.mark) return;
        if (this.mark !== undefined) c.release(this.mark);
        this.mark = id;
        const module = multisampled ? shadowRequest.multisampled : shadowRequest.single;
        const entry = multisampled ? 'shadow_request_ms_main' : 'shadow_request_single_main';
        c.prepare({ id, role: 'compute', shader: module, entryPoints: [entry] });
    }
}
