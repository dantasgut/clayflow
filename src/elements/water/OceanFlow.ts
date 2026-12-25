import type { Frame, StorageBufferSpec } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext, type WorkPart } from '../../scene/flows/FlowWork';
import {
    slot,
    type EntitiesSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { EventBus } from '../../scene/events/EventBus';
import { RaySceneSchema } from '../raytrace/schemas';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { EntityId } from '../../scene/world/EntityId';
import { Fft } from '../gpu/compute/Fft';
import { wordBuffer } from '../gpu/compute/schemas';
import { fftResources } from '../gpu/compute/shaders';
import { Ocean, OCEAN_MAX_CASCADES, OCEAN_SIZE } from './Ocean';
import { oceanKernel, oceanResources } from './shaders';

/** Slots do `OceanFlow`. */
export interface OceanSlots extends SlotMap {
    /** Os mares da cena (um): o estágio é o dono das ondas dele. */
    readonly oceans: EntitiesSlot;
    /** O espaço de trabalho: as amplitudes iniciais e os campos da transformada. */
    readonly work: WorkSlot<OceanWork>;
    /** A estrutura de raios da cena: sem ela a água não tem a óptica traçada (o estágio avisa). */
    readonly rays: SingletonSlot<true>;
}

/** Resource de trabalho do `OceanFlow`. */
class OceanWork extends FlowWork {
    static readonly schema = new StructSchema('OceanWork', {});
}

type Ctx = TransitionContext<OceanSlots>;

/** Campos complexos que a transformada leva ao espaço, por cascata. */
const FIELDS = 4;
const PER = OCEAN_SIZE * OCEAN_SIZE;

/** O mar de uma entidade: os buffers de trabalho, a transformada, os programas e o que falta gravar. */
interface Sea {
    readonly ocean: Ocean;
    readonly part: WorkPart;
    readonly initial: StorageBufferSpec;
    readonly fields: StorageBufferSpec;
    readonly fft: Fft;
    /** Os programas (espectro, evolução, montagem), ligados às ondas do mar; `undefined` até elas serem alocadas. */
    kernels: readonly [string, string, string, string, string] | undefined;
    /** As ondas ligadas aos programas. */
    waves: StorageBufferSpec | undefined;
    /** Os parâmetros mudaram: as amplitudes iniciais são refeitas. */
    stale: boolean;
}

/** O buffer do descritor `id` do trabalho. */
function workBuffer(work: WorkContext, id: string): StorageBufferSpec {
    const buffer = work.resources.bufferOf(work.work, id);
    if (buffer?.subkind !== 'storage') throw new Error(`OceanFlow: '${id}' não foi alocado.`);
    return buffer;
}

/** Os programas do mar estão compilados? */
function seaReady(
    work: WorkContext,
    sea: Sea,
): sea is Sea & { kernels: readonly [string, string, string, string, string] } {
    return (
        sea.kernels !== undefined
        && sea.kernels.every((k) => work.work.pipelines.compute(k) !== undefined)
        && sea.fft.ready()
    );
}

/** Grava o mar: as amplitudes iniciais (se os parâmetros mudaram), a evolução, a transformada, a montagem e a pirâmide. */
function recordSea(frame: Frame, work: WorkContext, sea: Sea): void {
    if (!seaReady(work, sea)) return;
    const count = sea.ocean.cascades * PER;
    const run = (kernel: string, invocations = count): void => {
        frame.compute('OceanFlow', (pass) => {
            work.work.pipelines.use(pass.bind, kernel);
            pass.dispatch.invocations(invocations, WORKGROUP_SIZE.value);
        });
    };
    const [spectrum, evolve, assemble, pyramid, top] = sea.kernels;
    if (sea.stale) run(spectrum);
    sea.stale = false;
    run(evolve);
    sea.fft.record(frame, 'OceanFlow');
    run(assemble);
    // A pirâmide de médias de cada cascata: (N² − 1) / 3 amostras por cascata.
    run(pyramid, (sea.ocean.cascades * (PER - 1)) / 3);
    run(top, (sea.ocean.cascades * (PER - 1)) / 3);
}

/** Grava as ondas de todos os mares prontos. */
function recordSeas(frame: Frame, work: WorkContext, seas: ReadonlyMap<EntityId, Sea>): void {
    for (const sea of seas.values()) recordSea(frame, work, sea);
}

/**
 * O estágio do mar por espectro (spec 050, US3): a cada quadro calcula as ondas de cada `Ocean` da cena — a amplitude
 * de cada onda do espectro de vento levada ao tempo do quadro pela relação de dispersão, somadas por transformada de
 * Fourier, em cascatas — e as grava no descritor `waves` do mar. As amplitudes iniciais são refeitas só quando os
 * parâmetros do mar mudam. Tudo na GPU; o estado do mar é função do tempo (nada guardado entre quadros além das
 * amplitudes iniciais, que só dependem dos parâmetros).
 */
export class OceanFlow extends Flow<OceanSlots, 'idle'> {
    readonly type = 'OceanFlow';
    readonly slots: OceanSlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    override readonly listens = [Ocean.schema];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly seas = new Map<EntityId, Sea>();
    /** Os mares ou os buffers deles mudaram: conferir de novo no preparo do quadro. */
    private dirty = true;
    private readonly events: EventBus;
    /** O aviso de mar sem estrutura de raios já foi dado. */
    private warned = false;

    constructor(ctx: FlowContext) {
        super();
        const work = new OceanWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.resources = ctx.resources;
        this.slots = {
            oceans: slot.entities({ all: [Ocean], owns: [[Ocean, 'waves']] }),
            work: slot.work(() => work),
            rays: slot.singleton(RaySceneSchema, { optional: true }),
        };
        this.events = ctx.events;
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
            },
        };
        const restale = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
                for (const sea of this.seas.values()) sea.stale = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: restale,
                slotLost: changed,
                slotChanged: restale,
                entitiesChanged: changed,
                poolReallocated: restale,
                // Os parâmetros de um mar mudaram: as amplitudes iniciais são refeitas.
                poolWritten: restale,
                resourceReady: restale,
                bindGroupReplaced: 'ignore',
                pipelinesCompiled: 'ignore',
                pipelineRejected: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (this.dirty) this.sync(c);
                        this.warn(c);
                    },
                },
            },
        };
    }

    /** Avisa, uma vez, que há mar na cena sem estrutura de raios (volta a avisar se ela sair de novo). */
    private warn(ctx: Ctx): void {
        const missing = this.seas.size > 0 && ctx.bound.slots.rays === undefined;
        if (missing && !this.warned)
            this.events.emit('waterUnavailable', {
                reason: 'rayScene',
                message:
                    'OceanFlow: há mar na cena sem estrutura de raios (RayScene): a refração, o reflexo e as cáusticas da água não são traçados.',
            });
        this.warned = missing;
    }

    /** Grava as ondas dos mares prontos. */
    dispatch(frame: Frame, _bound: BoundFlow<OceanSlots>): void {
        recordSeas(frame, this.work, this.seas);
    }

    /** Os mares da cena: cria o trabalho dos novos, liga os programas às ondas alocadas, solta os que saíram. */
    private sync(ctx: Ctx): void {
        this.dirty = false;
        const present = new Set<EntityId>();
        for (const entry of ctx.bound.slots.oceans.entries) {
            const id = entry.entityId;
            present.add(id);
            const ocean = entry.get(Ocean);
            let sea = this.seas.get(id);
            if (sea === undefined) {
                sea = this.create(id, ocean);
                this.seas.set(id, sea);
            }
            const waves = this.resources.bufferOf(ocean, 'waves');
            if (waves?.subkind !== 'storage') {
                // As ondas ainda por alocar: tenta de novo no próximo quadro.
                this.dirty = true;
                continue;
            }
            if (sea.waves === waves) continue;
            this.bind(sea, waves);
        }
        for (const [id, sea] of this.seas) {
            if (present.has(id)) continue;
            this.release(sea);
            sea.fft.dispose();
            this.work.work.drop(sea.part);
            this.seas.delete(id);
        }
    }

    private create(id: EntityId, ocean: Ocean): Sea {
        const name = (n: string): string => `ocean:${id}:${n}`;
        const descriptors: GPUDescriptor[] = [
            wordBuffer(name('initial'), OCEAN_MAX_CASCADES * PER * 16),
            wordBuffer(name('fields'), OCEAN_MAX_CASCADES * FIELDS * PER * 8),
        ];
        const part: WorkPart = { descriptors: () => descriptors };
        this.work.work.use(part);
        this.work.work.refresh();
        const fields = workBuffer(this.work, name('fields'));
        const fft = new Fft(this.work, {
            discriminator: name('waves'),
            size: OCEAN_SIZE,
            fields: FIELDS * ocean.cascades,
        });
        fft.prepare(fields);
        return {
            ocean,
            part,
            initial: workBuffer(this.work, name('initial')),
            fields,
            fft,
            kernels: undefined,
            waves: undefined,
            stale: true,
        };
    }

    /** Liga os três programas às ondas do mar. */
    private bind(sea: Sea, waves: StorageBufferSpec): void {
        this.release(sea);
        const bindings = new Map<WgslResource, BindingSource>([
            [oceanResources.initial, sea.initial],
            [fftResources.data, sea.fields],
            [oceanResources.waves, waves],
        ]);
        const kernel = (entryPoint: string): string =>
            this.work.work.pipelines.kernel({
                discriminator: `${sea.fft.size}:${entryPoint}:${String(sea.initial.discriminator)}`,
                shader: oceanKernel,
                entryPoint,
                bindings,
                preferAsync: true,
            });
        sea.kernels = [
            kernel('ocean_spectrum_main'),
            kernel('ocean_evolve_main'),
            kernel('ocean_assemble_main'),
            kernel('ocean_mip_main'),
            kernel('ocean_mip_top_main'),
        ];
        sea.waves = waves;
        sea.stale = true;
    }

    private release(sea: Sea): void {
        for (const kernel of sea.kernels ?? []) this.work.work.pipelines.release(kernel);
        sea.kernels = undefined;
        sea.waves = undefined;
    }
}
