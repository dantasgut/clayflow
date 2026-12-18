import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { ComputePass, Frame } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext, type WorkPart } from '../../../scene/flows/FlowWork';
import {
    slot,
    type BodiesSlot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { Time } from '../../../scene/time/Time';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { wordBuffer } from '../../gpu/compute/schemas';
import { SpatialHashGrid } from '../../gpu/compute/SpatialHashGrid';
import { PairTree } from '../../physics/collision/PairTree';
import { lbvhResources } from '../../gpu/shaders/lbvh';
import { ConstraintColoring } from '../../physics/flows/ConstraintColoring';
import { ElectricLongRange } from './ElectricLongRange';
import { PairBody } from './PairBody';
import { PairDomain } from './PairDomain';
import { PairForceFunction } from './PairForceFunction';
import { PairInteraction } from './PairInteraction';
import { pairKey, pairStableStep, pairTable, type PairTerm } from './pairTable';
import {
    PAIR_STAT,
    PairAngleSchema,
    PairBondRangeSchema,
    PairBondSchema,
    PairExclusionSchema,
    PairParamsSchema,
    PairParticleSchema,
    PairTorsionSchema,
} from './schemas';
import {
    PAIR_COLORING,
    angleForce,
    bondForce,
    bondRigid,
    pairResources as R,
    pairStep,
    pairTreeBoxes,
    pairTreeForce,
    pairTreeMoments,
    torsionForce,
} from './shaders';
import { particleLifeSchema } from '../ParticleLife';
import { Thermostat } from './Thermostat';

/** Slots do estágio dos pares. */
export interface PairSlots extends SlotMap {
    /** As partículas dos corpos de pares (o pool inteiro: todos os corpos interagem no mesmo domínio). */
    readonly bodies: BodiesSlot;
    readonly time: SingletonSlot<false>;
    /** O domínio: a caixa, os limites, o passo e as espécies. */
    readonly domain: SingletonSlot<false>;
    /** O termostato (opcional: sem ele a energia se conserva). */
    readonly thermostat: SingletonSlot<true>;
    /** A força elétrica de longo alcance (opcional: sem ela só as interações com corte). */
    readonly longRange: SingletonSlot<true>;
    /** As interações entre espécies da cena. */
    readonly interactions: EntitiesSlot;
    /** As ligações por tipo, as exclusões e a vida das partículas (os pools existem mesmo vazios). */
    readonly bonds: PoolSlot<false>;
    readonly angles: PoolSlot<false>;
    readonly torsions: PoolSlot<false>;
    readonly exclusions: PoolSlot<false>;
    /** As faixas das ligações rígidas dos corpos. */
    readonly bondRanges: PoolSlot<false>;
    readonly life: PoolSlot<false>;
    readonly work: WorkSlot<PairWork>;
}

/** Resource de trabalho do `PairFlow`: os parâmetros, a tabela de pares, a grade de vizinhos e as posições guardadas. */
class PairWork extends FlowWork {
    static readonly schema = new StructSchema('PairWork', {});
}

type Ctx = TransitionContext<PairSlots>;

/** Quadros entre as conferências da folga da grade (a leitura das medidas do domínio). */
const PAIR_CHECK_FRAMES = 300;

/** A fração do maior corte usada de folga da grade quando o domínio não a dá. */
const DEFAULT_SKIN = 0.3;

const compute = (id: string, entry: string): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader: pairStep,
    entryPoints: [entry],
});

const BIN = compute('pair_bin', 'pair_bin_main');
const PRIME = compute('pair_prime', 'pair_prime_main');
const MOVE = compute('pair_move', 'pair_move_main');
const FORCES = compute('pair_forces', 'pair_forces_main');
const CHECK = compute('pair_check', 'pair_check_main');
/** As ligações como força (T089): um despacho por tipo, por ligação. */
const BOND: PipelineDescriptor = {
    id: 'bond_force',
    role: 'compute',
    shader: bondForce,
    entryPoints: ['bond_force_main'],
};
const ANGLE: PipelineDescriptor = {
    id: 'angle_force',
    role: 'compute',
    shader: angleForce,
    entryPoints: ['angle_force_main'],
};
/** A soma por árvore da força elétrica (T093): preparados quando a cena tem o `ElectricLongRange`. */
const TREE_BOXES: PipelineDescriptor = {
    id: 'pair_tree_boxes',
    role: 'compute',
    shader: pairTreeBoxes,
    entryPoints: ['pair_tree_boxes_main'],
};
const moments = (id: string, entry: string): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader: pairTreeMoments,
    entryPoints: [entry],
});
const MOMENTS_CLEAR = moments('pair_moments_clear', 'pair_moments_clear_main');
const MOMENTS_LEAVES = moments('pair_moments_leaves', 'pair_moments_leaves_main');
const MOMENTS_CLIMB = moments('pair_moments_climb', 'pair_moments_climb_main');
const TREE_FORCE: PipelineDescriptor = {
    id: 'pair_tree_force',
    role: 'compute',
    shader: pairTreeForce,
    entryPoints: ['pair_tree_force_main'],
};
/** As ligações rígidas (T090): um grupo de trabalho por faixa, depois das posições e depois das velocidades. */
const RIGID_THREADS = 256;
const RIGID_MARK: PipelineDescriptor = {
    id: 'bond_rigid_mark',
    role: 'compute',
    shader: bondRigid,
    entryPoints: ['bond_rigid_mark_main'],
};
const RIGID_POSITIONS: PipelineDescriptor = {
    id: 'bond_rigid_positions',
    role: 'compute',
    shader: bondRigid,
    entryPoints: ['bond_rigid_positions_main'],
};
const RIGID_VELOCITIES: PipelineDescriptor = {
    id: 'bond_rigid_velocities',
    role: 'compute',
    shader: bondRigid,
    entryPoints: ['bond_rigid_velocities_main'],
};
const TREE_PIPELINES = [TREE_BOXES, MOMENTS_CLEAR, MOMENTS_LEAVES, MOMENTS_CLIMB, TREE_FORCE];

const TORSION: PipelineDescriptor = {
    id: 'torsion_force',
    role: 'compute',
    shader: torsionForce,
    entryPoints: ['torsion_force_main'],
};

/**
 * PairFlow — o passo das partículas que interagem aos pares (spec 047, US5, T078): nos quadros em que a física avança,
 * `stepsPerFrame` passos de Verlet de velocidade do domínio (`PairDomain`), com as forças das `PairInteraction` da cena
 * (a tabela por par de espécies) e, com um `Thermostat`, o atrito e o sorteio de Langevin no meio de cada passo
 * (BAOAB). Separado dos solvers de fluido: as partículas são as dos `PairBody`, todas no mesmo domínio. A grade de
 * vizinhos é a de pontos do motor (`SpatialHashGrid`, a tabela por células), feita uma vez por quadro com células do
 * maior corte mais uma folga; o maior deslocamento de uma partícula no quadro fica nas medidas do domínio (`stats`),
 * para quem quer conferir que a folga bastou. A tabela de pares, a grade e os parâmetros só são refeitos quando o
 * domínio, as interações, o termostato ou os corpos mudam; por quadro, só os despachos. O passo estável das
 * interações (`pairStableStep`) é calculado nessas mudanças, com aviso quando o passo do domínio passa dele (T082).
 */
export class PairFlow extends Flow<PairSlots, 'running'> {
    readonly type = 'PairFlow';
    override readonly uses: readonly FrameAccess[] = [
        use.resource(PairDomain, 'stats', { access: 'write' }),
    ];
    readonly slots: PairSlots;
    override readonly pipelines: readonly PipelineDescriptor[] = [
        BIN,
        PRIME,
        MOVE,
        FORCES,
        CHECK,
        BOND,
        ANGLE,
        TORSION,
        RIGID_MARK,
        RIGID_POSITIONS,
        RIGID_VELOCITIES,
    ];
    protected readonly initialState = 'running' as const;
    protected readonly transitions: FlowTransitions<'running', Ctx>;

    private readonly work: WorkContext;
    private readonly params: PerStepUniforms;
    /** A grade de vizinhos (a de antes do domínio é uma célula só: as fontes privadas ligam desde o começo). */
    private grid: SpatialHashGrid;
    private gridKey = '';
    private gridGeneration = 0;
    /** A capacidade das posições guardadas (partículas). */
    private capacity = 64;
    private dirty = true;
    /** Tudo ligado e escrito: o passo pode ser gravado. */
    private ready = false;
    /** As partículas e os passos do quadro (decididos na sincronização). */
    private count = 0;
    private steps = 0;
    /** O lugar da região dos parâmetros (o offset dinâmico dos despachos). */
    private offset: readonly number[] = [0];
    /** O passo estável das interações da cena (`Infinity` sem interação rígida). */
    private stable = Infinity;
    private readonly warned = new WeakSet<PairDomain>();
    private readonly warnedSkin = new WeakSet<PairDomain>();
    /** A folga da grade em uso. */
    private skin = 0;
    /** A árvore das partículas (a de volumes do motor), criada quando a cena tem a força de longo alcance. */
    private tree: PairTree | undefined;
    /** A soma por árvore está ligada e os programas dela preparados. */
    private treeOn = false;
    private treePrepared = false;
    /** A coloração das ligações rígidas (a peça das restrições do motor), refeita quando as faixas ou as ligações mudam. */
    private readonly coloring: ConstraintColoring;
    private coloredBonds = -1;
    private coloredRanges = -1;
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        // As ligações e as exclusões: os pools existem mesmo sem nenhuma (os programas os ligam sempre).
        for (const schema of [
            PairBondSchema,
            PairAngleSchema,
            PairTorsionSchema,
            PairExclusionSchema,
            PairBondRangeSchema,
        ])
            ctx.resources.ensurePool(schema);
        const work = new PairWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            bodies: slot.bodies({ access: 'readWrite' }),
            time: slot.singleton(Time.schema),
            domain: slot.singleton(PairDomain.schema),
            thermostat: slot.singleton(Thermostat.schema, { optional: true }),
            longRange: slot.singleton(ElectricLongRange.schema, { optional: true }),
            interactions: slot.entities({ all: [PairInteraction] }),
            bonds: slot.pool(PairBondSchema.name),
            angles: slot.pool(PairAngleSchema.name),
            torsions: slot.pool(PairTorsionSchema.name),
            exclusions: slot.pool(PairExclusionSchema.name),
            bondRanges: slot.pool(PairBondRangeSchema.name),
            life: slot.pool(particleLifeSchema(PairParticleSchema).name),
            work: slot.work(() => work),
        };
        this.params = new PerStepUniforms(this.work, {
            id: 'pair_params',
            schema: PairParamsSchema,
        });
        this.params.reserve(1);
        const part: WorkPart = { descriptors: () => this.descriptors() };
        work.use(part);
        this.grid = this.createGrid(1, [1, 1, 1], [0, 0, 0]);
        this.coloring = new ConstraintColoring(this.work, 'PairFlow', PAIR_COLORING);
        const mark = (): void => {
            this.dirty = true;
        };
        this.offs = [
            // Só o que o passo lê: o domínio, o termostato, as interações (e a função delas) e a força de longo alcance.
            // O próprio estágio escreve os parâmetros a cada sincronização, e isso também chega como recurso pronto: sem
            // o filtro ele se marcava de novo a cada quadro.
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof PairDomain
                    || r instanceof Thermostat
                    || r instanceof PairInteraction
                    || r instanceof PairForceFunction
                    || r instanceof ElectricLongRange
                    || r instanceof PairBody
                )
                    mark();
            }),
            ctx.events.on('resourcesChanged', mark),
            ctx.events.on('resourceAllocated', mark),
        ];
        const changed = { to: 'running' as const, run: mark };
        this.transitions = {
            '*': {
                // O trabalho já está na cena: as fontes privadas ligam ao que a C2 alocou.
                slotsResolved: {
                    to: 'running',
                    run: (_e, c) => {
                        this.bindSources(c);
                        this.dirty = true;
                        c.timer(PAIR_CHECK_FRAMES);
                    },
                },
                // A folga da grade conferida de tempos em tempos (como os contadores de estouro do motor): vencida a
                // espera, a leitura das medidas do domínio; chegada, o aviso e a espera seguinte.
                timerElapsed: {
                    run: (_e, c) => {
                        c.read(c.bound.slots.domain.resource, 'stats');
                    },
                },
                readDelivered: {
                    run: (e, c) => {
                        if (e.type !== 'readDelivered' || e.descId !== 'stats') return;
                        this.reportMoved(c.bound.slots.domain.resource as PairDomain, e.record);
                        c.timer(PAIR_CHECK_FRAMES);
                    },
                },
                slotChanged: changed,
                poolReallocated: changed,
                entitiesChanged: changed,
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'running',
                    run: (_e, c) => {
                        this.sync(c);
                    },
                },
            },
        };
    }

    /** O passo estável das interações da cena, nas unidades do domínio (`Infinity` sem interação rígida). */
    get stableStep(): number {
        return this.stable;
    }

    /**
     * Os passos do quadro: a posição de cada partícula guardada e a grade feita, as forças do começo, os passos (dois
     * despachos cada) e a medida do deslocamento — tudo no passe da grade.
     */
    dispatch(frame: Frame, bound: BoundFlow<PairSlots>): void {
        const grid = this.grid;
        if (!this.ready || (bound.slots.time.resource as Time).steps === 0) return;
        // As ligações rígidas dos corpos que entraram, coloridas e ordenadas por cor (na mudança de topologia).
        this.coloring.record(frame, bound.pipelines);
        const rigid = bound.slots.bondRanges.count;
        frame.compute('PairFlow.bin', (pass) => {
            this.run(pass, bound, BIN.id);
        });
        // A árvore do longo alcance: a hierarquia refeita uma vez por quadro (nos passos, só as caixas e os momentos).
        const tree = this.treeOn && this.treeReady(bound) ? this.tree : undefined;
        if (tree !== undefined) {
            tree.restale();
            tree.clear(frame);
        }
        grid.record(frame, this.count, (pass) => {
            this.bonded(pass, bound);
            if (tree !== undefined) this.far(frame, pass, bound, tree);
            this.run(pass, bound, PRIME.id);
            for (let k = 0; k < this.steps; k++) {
                if (rigid > 0) this.run(pass, bound, RIGID_MARK.id, bound.slots.bonds.count);
                this.run(pass, bound, MOVE.id);
                if (rigid > 0)
                    this.run(pass, bound, RIGID_POSITIONS.id, rigid * RIGID_THREADS, RIGID_THREADS);
                this.bonded(pass, bound);
                if (tree !== undefined) this.far(frame, pass, bound, tree);
                this.run(pass, bound, FORCES.id);
                if (rigid > 0)
                    this.run(
                        pass,
                        bound,
                        RIGID_VELOCITIES.id,
                        rigid * RIGID_THREADS,
                        RIGID_THREADS,
                    );
            }
            this.run(pass, bound, CHECK.id);
        });
    }

    /** Os programas da soma por árvore estão prontos? */
    private treeReady(bound: BoundFlow<PairSlots>): boolean {
        const p = bound.pipelines.get(TREE_FORCE.id);
        const q = bound.pipelines.get(MOMENTS_CLIMB.id);
        const b = bound.pipelines.get(TREE_BOXES.id);
        return (
            p?.role === 'compute'
            && p.ready
            && q?.role === 'compute'
            && q.ready
            && b?.role === 'compute'
            && b.ready
        );
    }

    /**
     * A força elétrica de longo alcance nas posições do passo: as caixas das partículas e a árvore (a hierarquia, se
     * espera ser refeita; as caixas de baixo para cima), os momentos de cada nó e a descida por partícula.
     */
    private far(
        frame: Frame,
        pass: ComputePass,
        bound: BoundFlow<PairSlots>,
        tree: PairTree,
    ): void {
        const count = this.count;
        const build = (id: string, n: number): void => {
            if (n <= 0) return;
            const p = bound.compute(id);
            pass.marker(id);
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind, { draw: tree.draw });
            pass.dispatch.invocations(n, WORKGROUP_SIZE.value);
        };
        build(TREE_BOXES.id, count);
        tree.build(frame, pass, count);
        build(MOMENTS_CLEAR.id, count - 1);
        build(MOMENTS_LEAVES.id, count);
        build(MOMENTS_CLIMB.id, count);
        this.run(pass, bound, TREE_FORCE.id);
    }

    /** Um despacho do programa `id` com a região dos parâmetros: por partícula, ou por `count` registros. */
    private run(
        pass: ComputePass,
        bound: BoundFlow<PairSlots>,
        id: string,
        count: number = this.count,
        group: number = WORKGROUP_SIZE.value,
    ): void {
        const p = bound.compute(id);
        pass.marker(id);
        pass.bind.setPipeline(p.spec);
        p.bindTo(pass.bind, { draw: this.offset });
        pass.dispatch.invocations(count, group);
    }

    /** As forças das ligações nas posições do passo, somadas por partícula (os tipos que a cena tem). */
    private bonded(pass: ComputePass, bound: BoundFlow<PairSlots>): void {
        const s = bound.slots;
        if (s.bonds.count > 0) this.run(pass, bound, BOND.id, s.bonds.count);
        if (s.angles.count > 0) this.run(pass, bound, ANGLE.id, s.angles.count);
        if (s.torsions.count > 0) this.run(pass, bound, TORSION.id, s.torsions.count);
    }

    override dispose(): void {
        for (const off of this.offs) off();
        this.grid.dispose();
        this.tree?.destroy();
    }

    /**
     * Avisa (uma vez por domínio) quando uma partícula andou num quadro mais que meia folga da grade de vizinhos: os
     * pares que entraram no corte no meio do quadro podem ter ficado de fora.
     */
    private reportMoved(domain: PairDomain, record: Record<string, unknown> | undefined): void {
        const words = record?.w as ArrayLike<number> | undefined;
        if (words === undefined || this.warnedSkin.has(domain)) return;
        const moved = Math.sqrt(
            new Float32Array(Uint32Array.of(words[PAIR_STAT.moved] ?? 0).buffer)[0] ?? 0,
        );
        if (!(moved > this.skin / 2)) return;
        this.warnedSkin.add(domain);
        console.warn(
            `PairFlow: uma partícula andou ${moved.toPrecision(3)} num quadro, mais que meia folga da grade de vizinhos (${(this.skin / 2).toPrecision(3)}): diminua stepsPerFrame ou aumente skin no PairDomain.`,
        );
    }

    /** A grade de pontos do motor (a tabela por células) com células de lado `cell`; uma geração por grade. */
    private createGrid(
        cell: number,
        gridDim: readonly [number, number, number],
        origin: readonly [number, number, number],
    ): SpatialHashGrid {
        return new SpatialHashGrid(this.work, {
            // A recriada não repete as specs da anterior (a C1 devolveria os bind groups antigos).
            discriminator: `pairs:gen${this.gridGeneration++}`,
            label: 'PairFlow.grid',
            table: {
                maxParticles: this.capacity,
                particleStrideF32: PairParticleSchema.stride / 4,
                cellSize: cell,
                gridDim,
                origin,
            },
        });
    }

    /** Liga as fontes privadas dos programas ao que a C2 alocou; `false` enquanto falta alguma. */
    private bindSources(c: Ctx): boolean {
        const domain = c.bound.slots.domain.resource as PairDomain;
        const table = this.work.resources.bufferOf(this.work.work, 'pair_table');
        const origin = this.work.resources.bufferOf(this.work.work, 'pair_origin');
        const stats = this.work.resources.bufferOf(domain, 'stats');
        const bonded = this.work.resources.bufferOf(this.work.work, 'pair_bonded');
        if (
            table?.subkind !== 'storage'
            || origin?.subkind !== 'storage'
            || stats?.subkind !== 'storage'
            || bonded?.subkind !== 'storage'
        )
            return false;
        const view = this.grid.tableView;
        c.bind(
            new Map<WgslResource, BindingSource>([
                [R.table, table],
                [R.origin, origin],
                [R.stats, stats],
                [R.bonded, bonded],
                [R.cellStart, view.cellStart],
                [R.cellCount, view.cellCount],
                [R.cellItems, view.sortedParticles],
            ]),
        );
        return true;
    }

    private descriptors(): readonly GPUDescriptor[] {
        return [
            wordBuffer('pair_table', pairTable([], []).words.byteLength),
            wordBuffer('pair_origin', Math.max(1, this.capacity) * 16),
            wordBuffer('pair_bonded', Math.max(1, this.capacity) * 16),
            // Os momentos da árvore (2n − 1 nós de quatro `vec4f`), o temporário dos nós internos e os contadores.
            ...(this.treeOn
                ? [
                      wordBuffer('pair_moments', this.capacity * 2 * 64),
                      wordBuffer('pair_moment_tmp', this.capacity * 64),
                      wordBuffer('pair_moment_counters', this.capacity * 4),
                  ]
                : []),
        ];
    }

    /**
     * Por evento: a tabela de pares pelas interações da cena (com a chave de cada função do autor), a grade pelo maior
     * corte, os parâmetros e o passo estável. O que falta (um buffer que a C2 aloca depois do pedido) é conferido de
     * novo.
     */
    private sync(c: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        this.ready = false;
        const s = c.bound.slots;
        const domain = s.domain.resource as PairDomain;
        const d = domain.data;
        const count = s.bodies.count;
        if (count === 0) return;
        // As posições guardadas acompanham o pool (dobrando).
        if (count > this.capacity) {
            let n = this.capacity;
            while (n < count) n *= 2;
            this.capacity = n;
            this.work.work.refresh();
        }
        // A força de longo alcance: a árvore e os momentos existem enquanto a cena a tem.
        const far = s.longRange?.resource as ElectricLongRange | undefined;
        if ((far !== undefined) !== this.treeOn) {
            this.treeOn = far !== undefined;
            this.work.work.refresh();
        }
        // As ligações rígidas: a coloração refeita quando as ligações ou as faixas mudam.
        if (s.bonds.count !== this.coloredBonds || s.bondRanges.count !== this.coloredRanges) {
            this.coloredBonds = s.bonds.count;
            this.coloredRanges = s.bondRanges.count;
            this.coloring.prepare(
                c,
                [s.bondRanges.count === 0 ? 0 : s.bonds.count],
                count,
                s.bondRanges.count,
            );
        }
        const terms: PairTerm[] = [];
        for (const entry of s.interactions.entries) {
            const interaction = entry.get(PairInteraction);
            const i = domain.species.indexOf(interaction.a);
            const j = domain.species.indexOf(interaction.b);
            if (i < 0 || j < 0) continue;
            const key = pairKey(i, j);
            // A função do autor vale para o par dela: a chave vai no registro dos parâmetros.
            if (interaction.fn !== undefined && interaction.fn.values.pair !== key)
                interaction.fn.values.pair = key;
            terms.push(interaction.term(key));
        }
        const table = pairTable(domain.species, terms);
        this.stable = Math.min(pairStableStep(terms), domain.bondStableStep);
        if (d.timeStep > this.stable && !this.warned.has(domain)) {
            this.warned.add(domain);
            console.warn(
                `PairFlow: o passo do domínio (${d.timeStep}) passa do passo estável das interações (${this.stable.toPrecision(3)}): a energia não se conserva.`,
            );
        }
        // Sem interação, a grade ainda existe (uma célula do tamanho da caixa por eixo no pior caso).
        const cutoff = table.cutoff > 0 ? table.cutoff : Math.min(...d.size);
        const skin = d.skin > 0 ? d.skin : DEFAULT_SKIN * cutoff;
        this.skin = skin;
        const cell = cutoff + skin;
        const gridDim = d.size.map((side) => Math.max(1, Math.ceil(side / cell))) as [
            number,
            number,
            number,
        ];
        const key = `${cell}|${gridDim.join(',')}|${d.min.join(',')}|${this.capacity}`;
        if (key !== this.gridKey) {
            this.grid.dispose();
            this.grid = this.createGrid(cell, gridDim, [d.min[0]!, d.min[1]!, d.min[2]!]);
            this.gridKey = key;
        }
        const grid = this.grid;
        if (!this.bindSources(c)) {
            this.dirty = true;
            return;
        }
        if (far !== undefined) {
            this.tree ??= new PairTree(this.work, 'PairFlow');
            this.tree.prepare(count, d.stepsPerFrame + 1);
            const buffer = (id: string): BindingSource | undefined => {
                const spec = this.work.resources.bufferOf(this.work.work, id);
                return spec?.subkind === 'storage' ? spec : undefined;
            };
            const momentsBuffer = buffer('pair_moments');
            const tmp = buffer('pair_moment_tmp');
            const counters = buffer('pair_moment_counters');
            if (momentsBuffer === undefined || tmp === undefined || counters === undefined) {
                this.dirty = true;
                return;
            }
            c.bind(this.tree.sources());
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [lbvhResources.parentsRead, this.tree.parents],
                    [R.moments, momentsBuffer],
                    [R.momentsRead, momentsBuffer],
                    [R.momentTmp, tmp],
                    [R.momentCounters, counters],
                ]),
            );
            if (!this.treePrepared) {
                for (const pipeline of TREE_PIPELINES) c.prepare(pipeline);
                this.treePrepared = true;
            }
        }
        this.work.resources.writeNow(this.work.work, 'pair_table', table.words);
        grid.prepareParticles(s.bodies.buffer, s.bodies.live, 1);
        const view = grid.tableView;
        const thermostat = s.thermostat?.resource as Thermostat | undefined;
        this.params.write(0, {
            box_min: [d.min[0]!, d.min[1]!, d.min[2]!, cell],
            box_size: [d.size[0]!, d.size[1]!, d.size[2]!, d.timeStep],
            grid: [...gridDim, count],
            table: [...view.tableDim, domain.species.length],
            flags: [
                (d.periodic[0] ? 1 : 0) | (d.periodic[1] ? 2 : 0) | (d.periodic[2] ? 4 : 0),
                thermostat === undefined ? 0 : 1,
                d.rigidIterations,
                0,
            ],
            thermo: [
                thermostat === undefined ? 1 : Math.exp(-thermostat.data.friction * d.timeStep),
                thermostat?.energy ?? 0,
                skin,
                0,
            ],
            tree: [far?.data.constant ?? 0, far?.data.openingAngle ?? 0, 0, 0],
            tree_ids: [far === undefined ? 0 : 1, far?.data.budget ?? 0, 0, 0],
        });
        this.params.flush(1);
        this.offset = [this.params.offset(0)];
        this.count = count;
        this.steps = d.stepsPerFrame;
        this.ready = true;
    }
}
