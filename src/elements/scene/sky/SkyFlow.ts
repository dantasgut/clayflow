import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { Frame, TextureViewSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type SingletonSlot,
    type SlotMap,
} from '../../../scene/flows/slots';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { World } from '../../../scene/world/World';
import { Light } from '../Light';
import { Sky, SKY_MULTISCATTER_SIZE, SKY_TRANSMITTANCE_SIZE, SKY_VIEW_SIZE } from './Sky';
import {
    skyMultiscatterKernel,
    skyOutputs,
    skySunTrackSlots,
    skyTransmittanceKernel,
    skyViewKernel,
} from './shaders';

/** Slots do estágio do céu. */
export interface SkySlots extends SlotMap {
    /** O céu da cena. */
    readonly sky: SingletonSlot<false>;
    /** A direção do sol de cada quadro, série temporal (spec 037): escrita com a vista do céu. */
    readonly skySunTrack: ChannelSlot<false>;
}

const slots: SkySlots = {
    sky: slot.singleton(Sky.schema),
    ...skySunTrackSlots,
};

type Ctx = TransitionContext<SkySlots>;

const TRANSMITTANCE: PipelineDescriptor = {
    id: 'sky_transmittance',
    role: 'compute',
    shader: skyTransmittanceKernel,
    entryPoints: ['sky_transmittance_main'],
};
const MULTISCATTER: PipelineDescriptor = {
    id: 'sky_multiscatter',
    role: 'compute',
    shader: skyMultiscatterKernel,
    entryPoints: ['sky_multiscatter_main'],
};
const VIEW: PipelineDescriptor = {
    id: 'sky_view',
    role: 'compute',
    shader: skyViewKernel,
    entryPoints: ['sky_view_main'],
};

/** As invocações de cada kernel (um texel por invocação) e o rótulo do passe. */
const RUNS = {
    transmittance: {
        descriptor: TRANSMITTANCE,
        label: 'SkyFlow.sky_transmittance',
        count: SKY_TRANSMITTANCE_SIZE[0] * SKY_TRANSMITTANCE_SIZE[1],
    },
    multiscatter: {
        descriptor: MULTISCATTER,
        label: 'SkyFlow.sky_multiscatter',
        count: SKY_MULTISCATTER_SIZE[0] * SKY_MULTISCATTER_SIZE[1],
    },
    view: {
        descriptor: VIEW,
        label: 'SkyFlow.sky_view',
        count: SKY_VIEW_SIZE[0] * SKY_VIEW_SIZE[1],
    },
} as const;

/** Campos da atmosfera que, mudando, regeneram as tabelas de transmitância e de múltiplo espalhamento. */
const ATMOSPHERE_FIELDS = ['rayleigh', 'mie', 'ozone', 'radii', 'ground', 'haze'] as const;

/**
 * Estágio do céu físico (spec 033, R4): quando as luzes ou o céu são enviados, copia do sol (`DirectionalLight` do
 * `Sky`) a direção (para ele), a iluminância e o slot no pool `Light` para os parâmetros do céu; regenera a transmitância e o múltiplo espalhamento
 * quando a atmosfera muda (e na primeira vez) e a vista do céu a cada quadro (o sol se move sem recompilar nada); com a
 * vista, a direção do sol na série `Sky.sunTrack` (spec 041, a máscara reativa do disco). Fase `transform`, depois da
 * câmera, antes da iluminação global e do desenho. A perspectiva aérea da câmera é do `SkyAerialFlow` (fase `shadow`,
 * depois da sombra das nuvens que ela lê).
 */
export class SkyFlow extends Flow<SkySlots, 'idle'> {
    readonly type = 'SkyFlow';
    readonly slots = slots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly world: World;
    /** Texturas ligadas às saídas (outras = religa e regenera). */
    private bound: readonly (TextureViewSpec | undefined)[] = [];
    /** Chave da atmosfera das tabelas geradas. */
    private atmosphere = '';
    /** Regenerar as tabelas da atmosfera neste quadro. */
    private tables = false;
    private ready = false;
    /** As saídas esperam ligação: o céu alocado ou enviado, os slots mudados. */
    private outputsDirty = true;
    /** O sol espera cópia: o pool das luzes enviado ou realocado, o céu enviado, um recurso que entra ou sai. */
    private sunDirty = true;
    /** A atmosfera espera conferência: o céu enviado. */
    private atmosphereDirty = true;
    /** Os cancelamentos das escutas do céu e das luzes. */
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.world = ctx.world;
        // Os envios (antes do preparo do quadro): o céu alocado ou mudado e as luzes mudadas.
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                if (!(e.payload.resource instanceof Sky)) return;
                this.outputsDirty = true;
                this.sunDirty = true;
                this.atmosphereDirty = true;
            }),
            ctx.events.on('poolWritten', (e) => {
                if (e.schema.name === Light.schema.name) this.sunDirty = true;
            }),
            ctx.events.on('poolReallocated', () => {
                this.sunDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.sunDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.outputsDirty = true;
                this.sunDirty = true;
                this.atmosphereDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: cada parte só quando um evento a marcou.
                        if (this.outputsDirty) this.bindOutputs(c);
                        if (this.sunDirty) this.syncSun(c);
                        if (this.atmosphereDirty) this.checkAtmosphere(c);
                    },
                },
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: changed,
            },
        };
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** Grava as tabelas da atmosfera (quando mudou) e a vista do céu. */
    dispatch(frame: Frame, bound: BoundFlow<SkySlots>): void {
        if (!this.ready) return;
        if (this.tables) {
            if (
                !this.run(frame, bound, RUNS.transmittance)
                || !this.run(frame, bound, RUNS.multiscatter)
            )
                return;
            this.tables = false;
        }
        // A vista do céu grava também a direção do sol do quadro: a série gira.
        if (this.run(frame, bound, RUNS.view)) bound.slots.skySunTrack.written();
    }

    /** Grava o passe de um kernel (quando o pipeline está pronto). */
    private run(
        frame: Frame,
        bound: BoundFlow<SkySlots>,
        kernel: (typeof RUNS)[keyof typeof RUNS],
    ): boolean {
        const p = bound.pipelines.get(kernel.descriptor.id);
        if (p?.role !== 'compute' || !p.ready) return false;
        frame.compute(kernel.label, (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(kernel.count, WORKGROUP_SIZE.value);
        });
        return true;
    }

    /** Liga as saídas às texturas do céu (quando são outras; as tabelas da atmosfera são regeneradas). */
    private bindOutputs(c: Ctx): void {
        const sky = c.bound.slots.sky.resource as Sky;
        this.resources.ensureAllocated(sky, 'sunTrack');
        const views = (['transmittance', 'multiscatter', 'view'] as const).map((id) =>
            c.bound.slots.sky.textureViewOf(id),
        );
        // Ainda sem as texturas: fica por fazer.
        if (views.some((v) => v === undefined)) return;
        this.outputsDirty = false;
        if (views.some((v, k) => v !== this.bound[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [skyOutputs.transmittance, views[0]!],
                    [skyOutputs.multiscatter, views[1]!],
                    [skyOutputs.view, views[2]!],
                ]),
            );
            // Preparados depois da primeira ligação (as saídas são privadas e só existem com o céu).
            if (this.bound.length === 0)
                for (const d of [TRANSMITTANCE, MULTISCATTER, VIEW]) c.prepare(d);
            this.bound = views;
            this.atmosphere = '';
            this.atmosphereDirty = true;
        }
        this.ready = true;
    }

    /** A atmosfera é outra (o céu foi enviado)? As tabelas de transmitância e de múltiplo espalhamento são regeneradas. */
    private checkAtmosphere(c: Ctx): void {
        this.atmosphereDirty = false;
        const raw = (c.bound.slots.sky.resource as Sky).data;
        const key = JSON.stringify(ATMOSPHERE_FIELDS.map((f) => raw[f]));
        if (key === this.atmosphere) return;
        this.atmosphere = key;
        this.tables = true;
    }

    /**
     * Direção para o sol, iluminância (cor × lux) e slot da luz, copiados para os parâmetros do céu quando as luzes ou
     * o céu foram enviados — e escritos só se mudaram.
     */
    private syncSun(ctx: Ctx): void {
        this.sunDirty = false;
        const sky = ctx.bound.slots.sky.resource as Sky;
        const light = sky.sun.data;
        const d = light.direction;
        const len = Math.hypot(d[0] ?? 0, d[1] ?? 0, d[2] ?? 0) || 1;
        const direction = [-(d[0] ?? 0) / len, -(d[1] ?? -1) / len, -(d[2] ?? 0) / len, 0];
        const c = light.color;
        const raw = sky.data;
        const illuminance = [
            (c[0] ?? 1) * light.intensity,
            (c[1] ?? 1) * light.intensity,
            (c[2] ?? 1) * light.intensity,
            raw.sunIlluminance[3] ?? 0,
        ];
        const id = this.world.entityIdOfResource(sky.sun);
        const slotOf =
            id === undefined ? undefined : this.resources.poolSlotOf(Light.schema.name, id);
        const sunSlot = slotOf ?? NONE.value;
        const same = (a: readonly number[], b: readonly number[]): boolean =>
            a.every((v, k) => v === b[k]);
        if (!same(direction, raw.sunDirection)) sky.data.sunDirection = direction;
        if (!same(illuminance, raw.sunIlluminance)) sky.data.sunIlluminance = illuminance;
        if (sunSlot !== raw.sunSlot) sky.data.sunSlot = sunSlot;
    }
}
