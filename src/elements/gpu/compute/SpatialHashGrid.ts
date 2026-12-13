import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { BoundPool } from '../../../scene/flows/slots';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type {
    ComputePass,
    Frame,
    StorageBufferSpec,
    UniformBufferSpec,
} from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import { NsSimParamsSchema } from '../schemas';
import {
    gridGather,
    gridNeighbors,
    neighborResources as N,
    tableGridKernels,
} from '../shaders/neighborSearch';
import { PrefixSum } from './PrefixSum';
import type { FlowEvent } from '../../../scene/flows/FlowTransitions';
import type { TransitionContext } from '../../../scene/flows/FlowBinding';
import { GridOverflowSchema, HashGridParamsSchema, hashTableSize, wordBuffer } from './schemas';

export { hashTableSize };
import { type gridKernels, hashGridKernels, hashGridResources as G } from './shaders';

/**
 * A função da célula por tabela periódica num domínio (spec 034), no lugar do espalhamento: os itens são os registros
 * de um pool de partículas. A grade cobre o domínio inteiro, mas a tabela das células (as contagens, a soma de
 * prefixos, a ordenação — o custo por reconstrução) tem até `GRID_TABLE_AXIS` células por eixo e se repete nele.
 */
export interface GridTable {
    /** Células por eixo da grade do domínio. */
    readonly gridDim: readonly [number, number, number];
    /** Lado de uma célula. */
    readonly cellSize: number;
    /** Origem (canto −X−Y−Z) da grade. */
    readonly origin: readonly [number, number, number];
    /** `f32` por registro do pool (a posição nos três primeiros). */
    readonly particleStrideF32: number;
    /** Partículas que a grade comporta (alocação fixa). */
    readonly maxParticles: number;
}

/** A etapa da lista de vizinhos (só na grade por tabela): quem está a menos de uma célula de cada partícula. */
export interface GridNeighbors {
    /** Vizinhos guardados por partícula (os demais são cortados), até `GRID_MAX_NEIGHBORS`. */
    readonly max: number;
    /**
     * A busca roda e grava na ordem por célula (`neighborOrder`): a lista e a contagem pelo posto `t` da partícula
     * `neighborOrder[t] − 1`, e quem as lê roda na mesma ordem — threads vizinhos tratam partículas vizinhas e leem os
     * mesmos vizinhos (o cache da GPU os reaproveita). Padrão: pelo índice da partícula.
     */
    readonly byRank?: boolean;
}

/** Opções de `SpatialHashGrid`. */
export interface SpatialHashGridOptions {
    /** Prefixo único dos recursos da instância. */
    readonly discriminator: string;
    /** Prefixo dos rótulos dos passes (perfil por passo). Padrão `'SpatialHashGrid'`. */
    readonly label?: string;
    /** A função da célula por tabela periódica (itens = partículas de um pool). Sem ela, o espalhamento. */
    readonly table?: GridTable;
    /** Ordena por índice os itens de cada célula: quem percorre as células numa ordem fixa tem resultado determinístico. */
    readonly sort?: boolean;
    /** A lista de vizinhos (requer `table`; liga a ordenação). */
    readonly neighbors?: GridNeighbors;
    /**
     * Outra função da célula para o espalhamento (os programas de `gridKernels` com o módulo dela). Sem ela, itens
     * `array<vec4f>` pelo centro.
     */
    readonly cells?: GridCells;
}

/**
 * A função da célula de um espalhamento que não é o dos centros `vec4f` (`gridKernels(variante, módulo)`). `items` é o
 * recurso privado em que ela lê os itens (o `prepare` liga a ele o buffer dos itens); sem ele, o módulo os lê de um
 * recurso com fornecedor (um slot do estágio) e o buffer passado ao `prepare` só diz quando refazer os programas.
 */
export interface GridCells {
    readonly kernels: ReturnType<typeof gridKernels>;
    readonly items?: WgslResource;
}

/**
 * Quadros entre as leituras do contador de estouro da grade (spec 046, R15): o aviso é diagnóstico, e a leitura de volta
 * custa uma cópia pequena por espera.
 */
export const GRID_OVERFLOW_CHECK_FRAMES = 300;

/** Teto de vizinhos por partícula (tamanho da região de cada partícula na lista de vizinhos). */
export const GRID_MAX_NEIGHBORS = 128;

/** Os itens por célula que a ordenação cobre (`GRID_SORT_MAX` em `grid_sort.wgsl`). */
export const GRID_SORT_MAX = 1024;

/** Os candidatos que cada partícula examina na busca de vizinhos (`GRID_NEIGHBOR_CANDIDATES` em `grid_neighbors.wgsl`). */
export const GRID_NEIGHBOR_CANDIDATES = 4096;

/**
 * Células por eixo da tabela periódica (spec 034): até 80 — 512 mil células, a grade do domínio padrão de 4 m com o
 * núcleo de 5 cm. Domínio maior (a água que transborda no chão inteiro da cena) não pesa mais: as partículas distantes
 * que caem na mesma célula da tabela saem pela distância na busca (medida de 2026-11-13: o domínio de 12 × 3,5 × 12 m em
 * grade densa custava +4,2 ms na física do tanque, a soma de prefixos de 0,48 a 3,0 ms).
 */
export const GRID_TABLE_AXIS = 80;

/**
 * Partículas da lista de vizinhos de um pool pequeno (SPH, PBF): a lista (128 por partícula, 4 bytes cada) fica em
 * 64 MiB — metade do limite padrão do WebGPU por ligação de storage (128 MiB), em qualquer plataforma. Um pool maior
 * dobra a capacidade até caber, no máximo o que uma ligação de storage do adaptador comporta
 * (`SpatialHashGrid.neighborCapacityFor`).
 */
export const NEIGHBOR_SEARCH_BASE_PARTICLES = 131072;

/** A grade por tabela vista por quem consulta um ponto qualquer (`ns_table_cell`). */
export interface GridTableView {
    readonly cellStart: StorageBufferSpec;
    readonly cellCount: StorageBufferSpec;
    /** Os índices das partículas agrupados por célula (em ordem de índice dentro da célula, com `sort`). */
    readonly sortedParticles: StorageBufferSpec;
    readonly origin: readonly [number, number, number];
    readonly gridDim: readonly [number, number, number];
    readonly tableDim: readonly [number, number, number];
    readonly cellSize: number;
}

/**
 * Grade de pontos em GPU — a única do motor (spec 046, R5). Cada item vai para a célula do seu centro: a construção
 * conta os itens por célula, soma os prefixos (`PrefixSum`) e espalha os índices. Quem consulta lê
 * `cellStart[c]`/`cellCount[c]`/`cellItems`.
 *
 * A função da célula é uma de duas:
 * - **espalhamento** (o padrão; spec 007, R9): sem volume fixo. Itens `array<vec4f>` (centro em `xyz`; `w < 0` = fora
 *   da grade); células distintas podem cair no mesmo balde, e quem consulta aceita um item só se a célula do centro
 *   dele é a consultada (`sh_cell`/`sh_hash`, módulo `spatialHash`).
 * - **tabela periódica** (`table`; spec 034): os itens são as partículas de um pool, num domínio; a coordenada da grade
 *   cai na célula da tabela pelo resto (`ns_table_cell`).
 *
 * Etapas opcionais: `sort` ordena por índice os itens de cada célula (o espalhamento atômico varia a ordem entre
 * execuções); `neighbors` (só com a tabela) grava a lista de vizinhos de cada partícula, com as posições e a ordem
 * por célula.
 *
 * Duas fases (spec 006): `prepare`/`prepareParticles` (fora da gravação, numa transição do Flow) dimensiona buffers e
 * kernels; `record` só grava. Os buffers e os parâmetros são descritores do Resource de trabalho (spec 039).
 */
export class SpatialHashGrid implements WorkPart {
    /**
     * As partículas da lista de vizinhos para `count` partículas do pool: `NEIGHBOR_SEARCH_BASE_PARTICLES`, dobrando
     * até caber, no máximo o que a lista (`maxNeighbors` × 4 bytes por partícula) ocupa numa ligação de storage do
     * adaptador (`limit`, o `maxStorageBufferBindingSize`; ausente, o mínimo do WebGPU).
     * @throws RangeError acima do teto do adaptador, nomeando o estágio, a contagem, o teto e, com `pool`, a entidade
     * do corpo que passou dele.
     */
    static neighborCapacityFor(
        stage: string,
        count: number,
        maxNeighbors: number,
        limit: number | undefined,
        pool?: BoundPool,
    ): number {
        const ceiling = Math.floor((limit ?? 134_217_728) / (maxNeighbors * 4));
        if (count > ceiling) {
            const entity = pool?.entityAt(ceiling);
            throw new RangeError(
                `${stage}: o pool${pool === undefined ? '' : ` '${pool.poolKey}'`} chegou a ${count} partículas`
                    + `${entity === undefined ? '' : ` (corpo da entidade ${entity})`}; `
                    + `o teto da busca de vizinhança neste adaptador é ${ceiling}.`,
            );
        }
        let capacity = Math.min(NEIGHBOR_SEARCH_BASE_PARTICLES, ceiling);
        while (capacity < count) capacity = Math.min(capacity * 2, ceiling);
        return capacity;
    }

    private readonly disc: string;
    /** O id do contador de estouro (`GridOverflow`). */
    private readonly overflowId: string;
    /** A mensagem de gravação sem preparo (montada uma vez). */
    private readonly notPrepared: string;
    /** Os rótulos dos passes e das etapas (montados uma vez). */
    private readonly names: Readonly<
        Record<'count' | 'scan' | 'scatter' | 'sort' | 'gather' | 'neighbors', string>
    >;
    private readonly scan: PrefixSum;
    private readonly fixed: GridTable | undefined;
    /** As células por eixo da tabela periódica (a grade do domínio dobrada em `GRID_TABLE_AXIS`). */
    private readonly tableDim: readonly [number, number, number];
    private readonly sorted: boolean;
    private readonly neighbors: GridNeighbors | undefined;
    private readonly cells: GridCells | undefined;
    /** Itens do espalhamento, ou o pool de partículas da tabela. */
    private items: StorageBufferSpec | null = null;
    private live: StorageBufferSpec | null = null;
    /** Células (ou baldes) da tabela; 0 antes do primeiro `prepare` do espalhamento. */
    private table = 0;
    /** Bytes da tabela (contagens, inícios, cursores). */
    private tableBytes = 0;
    private capacity = 0;
    private kernels: {
        readonly count: string;
        readonly scatter: string;
        readonly sort: string | null;
        readonly gather: string | null;
        readonly neighbors: string | null;
        /** Os buffers que a gravação toca, guardados na preparação (nada é procurado por quadro). */
        readonly counts: StorageBufferSpec;
        readonly starts: StorageBufferSpec;
        readonly cursors: StorageBufferSpec;
        readonly neighborCount: StorageBufferSpec | null;
        readonly neighborOrder: StorageBufferSpec | null;
    } | null = null;
    private count = 0;
    /** Contagem escrita nos parâmetros da tabela (−1 = ainda não escrita). */
    private uploadedCount = -1;
    /** A contagem mudou desde a última escrita dos parâmetros da tabela. */
    private countDirty = false;
    /** Bytes das listas por partícula para a contagem escrita. */
    private countBytes = 0;

    constructor(
        private readonly ctx: WorkContext,
        options: SpatialHashGridOptions,
    ) {
        this.disc = options.discriminator;
        this.overflowId = `${this.disc}:overflow`;
        this.notPrepared = `SpatialHashGrid(${this.disc}): prepareParticles(partículas) antes de gravar.`;
        const label = options.label ?? 'SpatialHashGrid';
        this.names = {
            count: `${label}.count`,
            scan: `${label}.scan`,
            scatter: `${label}.scatter`,
            sort: `${label}.sort`,
            gather: `${label}.gather`,
            neighbors: `${label}.neighbors`,
        };
        this.fixed = options.table;
        this.neighbors = options.neighbors;
        this.cells = options.cells;
        this.sorted = options.sort === true || options.neighbors !== undefined;
        if (this.neighbors !== undefined) {
            if (this.fixed === undefined)
                throw new Error(
                    `SpatialHashGrid(${this.disc}): a lista de vizinhos requer a grade por tabela (table).`,
                );
            if (!(this.neighbors.max >= 1 && this.neighbors.max <= GRID_MAX_NEIGHBORS))
                throw new RangeError(
                    `SpatialHashGrid(${this.disc}): neighbors.max deve estar em [1, ${GRID_MAX_NEIGHBORS}] (recebeu ${this.neighbors.max})`,
                );
        }
        this.tableDim = (this.fixed?.gridDim ?? [0, 0, 0]).map((n) =>
            Math.min(n, GRID_TABLE_AXIS),
        ) as [number, number, number];
        if (this.fixed !== undefined) {
            // A célula extra depois da tabela: as partículas fora do domínio.
            this.table = this.tableDim[0] * this.tableDim[1] * this.tableDim[2] + 1;
            this.tableBytes = this.table * 4;
            this.capacity = this.fixed.maxParticles;
        }
        this.scan = new PrefixSum(ctx, {
            discriminator: `${this.disc}:scan`,
            capacity: this.fixed !== undefined ? this.table : 1 << 24,
            ...(options.label !== undefined ? { label: `${options.label}.scan` } : {}),
        });
        ctx.work.use(this);
    }

    /**
     * Parâmetros (sempre) e, com a tabela dimensionada (a periódica desde a construção; o espalhamento depois do
     * primeiro `prepare`), contagens, inícios e cursores das células e os itens; com a lista de vizinhos, as posições
     * na ordem por célula, a lista, as contagens e a ordem.
     */
    descriptors(): readonly GPUDescriptor[] {
        const params: GPUDescriptor =
            this.fixed !== undefined
                ? {
                      id: `${this.disc}:params`,
                      role: 'uniform',
                      schema: NsSimParamsSchema,
                      upload: 'never',
                  }
                : { id: `${this.disc}:params`, role: 'uniform', schema: HashGridParamsSchema };
        if (this.table === 0) return [params];
        const out = [
            params,
            wordBuffer(`${this.disc}:counts`, this.table * 4),
            wordBuffer(`${this.disc}:starts`, this.table * 4),
            wordBuffer(`${this.disc}:cursors`, this.table * 4),
            wordBuffer(`${this.disc}:items`, this.capacity * 4),
        ];
        if (this.sorted)
            out.push({
                id: this.overflowId,
                role: 'storage-rw',
                schema: GridOverflowSchema,
                upload: 'never',
            });
        if (this.neighbors !== undefined) {
            const perParticle = this.capacity * 4;
            out.push(
                wordBuffer(`${this.disc}:sorted_pos`, this.capacity * 16),
                wordBuffer(`${this.disc}:nlist`, perParticle * this.neighbors.max),
                wordBuffer(`${this.disc}:ncount`, perParticle),
                wordBuffer(`${this.disc}:order`, perParticle),
            );
        }
        return out;
    }

    /**
     * A leitura do contador de estouro pela tabela de transições do estágio dono (spec 046, R15), como os outros
     * contadores do motor: o estágio começa a espera quando os slots resolvem (`watchOverflow`); vencida a espera, pede
     * a leitura (`readOverflow`); chegada, entrega aqui (`overflowDelivered`), que avisa (uma vez) e pede a espera
     * seguinte. Só a grade ordenada tem contador.
     */
    watchOverflow(c: Pick<TransitionContext, 'timer'>): void {
        if (this.sorted) c.timer(GRID_OVERFLOW_CHECK_FRAMES);
    }

    /**
     * Pede a leitura do contador de estouro (vencida a espera; ver `watchOverflow`); sem a grade dimensionada, a espera
     * seguinte.
     */
    readOverflow(c: Pick<TransitionContext, 'read' | 'timer'>): void {
        if (!this.sorted) return;
        if (this.table > 0) c.read(this.ctx.work, this.overflowId);
        else c.timer(GRID_OVERFLOW_CHECK_FRAMES);
    }

    /**
     * A leitura que chegou é a do contador desta grade? Então avisa (uma vez, se passou de um teto), pede a espera
     * seguinte e devolve `true`.
     */
    overflowDelivered(e: FlowEvent, c: Pick<TransitionContext, 'timer'>): boolean {
        if (e.type !== 'readDelivered' || e.descId !== this.overflowId) return false;
        if (e.record !== undefined) this.reportOverflow(e.record);
        c.timer(GRID_OVERFLOW_CHECK_FRAMES);
        return true;
    }

    private overflowWarned = false;

    /** Avisa (uma vez) quando a ordenação ou a busca de vizinhos passou do teto (`GridOverflow`). */
    reportOverflow(record: Record<string, unknown>): void {
        const peak = Number(record.sort_peak ?? 0);
        const cut = Number(record.neighbor_cut ?? 0);
        if ((peak === 0 && cut === 0) || this.overflowWarned) return;
        this.overflowWarned = true;
        const parts: string[] = [];
        if (peak > 0)
            parts.push(
                `uma célula com ${peak} itens passou do teto da ordenação (${GRID_SORT_MAX}; o resto fica na ordem de chegada)`,
            );
        if (cut > 0)
            parts.push(
                `a busca de vizinhos parou no teto de ${GRID_NEIGHBOR_CANDIDATES} candidatos (o fluido muito comprimido fica com os primeiros)`,
            );
        console.warn(`[SpatialHashGrid ${this.disc}] ${parts.join('; ')}.`);
    }

    /** Parâmetros da grade (uniform `HashGridParams`, ou `NsSimParams` na tabela), para quem consulta. */
    get params(): UniformBufferSpec {
        return this.buffer('params') as UniformBufferSpec;
    }

    /** Início de cada célula em `cellItems` (soma de prefixos exclusiva). */
    get cellStart(): StorageBufferSpec {
        return this.storage('starts');
    }

    /** Itens de cada célula. */
    get cellCount(): StorageBufferSpec {
        return this.storage('counts');
    }

    /** Índices dos itens, agrupados por célula. */
    get cellItems(): StorageBufferSpec {
        return this.storage('items');
    }

    /** Partículas que a grade por tabela comporta (o passo da lista de vizinhos intercalada). */
    get particleCapacity(): number {
        return this.capacity;
    }

    /**
     * Lista de vizinhos intercalada: o vizinho `n` da partícula `p` em `neighborList[n * particleCapacity + p]`
     * (leituras e escritas contíguas entre partículas vizinhas), até `neighborCount[p]`.
     */
    get neighborList(): StorageBufferSpec {
        return this.storage('nlist');
    }

    /** `neighborCount[p]`: vizinhos encontrados para a partícula `p` (≤ `neighbors.max`). */
    get neighborCount(): StorageBufferSpec {
        return this.storage('ncount');
    }

    /** A ordem por célula: no posto `t`, a partícula + 1 (0: posto vazio). */
    get neighborOrder(): StorageBufferSpec {
        return this.storage('order');
    }

    /**
     * A grade por tabela da última reconstrução, para achar a célula de um ponto qualquer (`ns_table_cell`; spec 010,
     * partículas secundárias).
     * @throws Error na grade por espalhamento.
     */
    get tableView(): GridTableView {
        if (this.fixed === undefined)
            throw new Error(`SpatialHashGrid(${this.disc}): tableView só na grade por tabela.`);
        return {
            cellStart: this.cellStart,
            cellCount: this.cellCount,
            sortedParticles: this.cellItems,
            origin: this.fixed.origin,
            gridDim: this.fixed.gridDim,
            tableDim: this.tableDim,
            cellSize: this.fixed.cellSize,
        };
    }

    /**
     * Espalhamento: prepara a grade para `count` itens de `items` com células de lado `cellSize`, gravada até
     * `recordsPerFrame` vezes por quadro: recria buffers e kernels quando os itens ou a capacidade mudam e escreve os
     * parâmetros. Devolve `true` se algum buffer exposto foi recriado (quem consulta religa). Chamado fora da gravação.
     * Com `blocked` (spec 044), cada item são dois `vec4f` (a parte local com o raio e o bloco) e `cellSize` é potência
     * de dois até o lado do bloco.
     */
    prepare(
        items: StorageBufferSpec,
        count: number,
        cellSize: number,
        recordsPerFrame = 1,
        blocked = false,
    ): boolean {
        if (this.fixed !== undefined)
            throw new Error(
                `SpatialHashGrid(${this.disc}): grade por tabela — use prepareParticles.`,
            );
        const table = hashTableSize(count);
        const capacity = Math.max(64, count);
        let changed = false;
        if (this.table === 0 || table !== this.table || capacity > this.capacity) {
            this.table = table;
            this.tableBytes = table * 4;
            this.capacity = Math.max(capacity, this.capacity);
            this.ctx.work.refresh();
            changed = true;
        }
        this.scan.prepare(this.cellStart, recordsPerFrame);
        if (changed || items !== this.items) {
            this.items = items;
            this.releaseKernels();
            const cells: [WgslResource, BindingSource][] = [[G.grid, this.params]];
            if (this.cells === undefined) cells.push([G.items, items]);
            else if (this.cells.items !== undefined) cells.push([this.cells.items, items]);
            this.kernels = this.makeKernels(this.cells?.kernels ?? hashGridKernels, cells);
        }
        this.count = count;
        // Enviado pela C2 no próximo envio dos sujos (antes da gravação do quadro).
        this.ctx.work.data[`${this.disc}:params`] = [
            { count, table_mask: table - 1, cell_size: cellSize, blocked: blocked ? 1 : 0 },
        ];
        return changed;
    }

    /**
     * Tabela periódica: prepara a grade para o pool de partículas `particles` (com o bitset de vivos `live`) e até
     * `recordsPerFrame` reconstruções por quadro. Idempotente; fora da gravação (numa transição do Flow — ex.: o pool
     * de partículas cresceu ou o número de passos do quadro mudou).
     */
    prepareParticles(
        particles: StorageBufferSpec,
        live: StorageBufferSpec,
        recordsPerFrame = 1,
    ): void {
        if (this.fixed === undefined)
            throw new Error(`SpatialHashGrid(${this.disc}): grade por espalhamento — use prepare.`);
        this.scan.prepare(this.cellStart, recordsPerFrame);
        if (this.items !== particles || this.live !== live) {
            this.releaseKernels();
            this.items = particles;
            this.live = live;
        }
        if (this.kernels !== null) return;
        const cells: [WgslResource, BindingSource][] = [
            [N.params, this.params],
            [N.particles, particles],
            [N.live, live],
        ];
        this.kernels = this.makeKernels(tableGridKernels, cells);
    }

    /**
     * Grava a construção da grade: zera as contagens, conta, soma os prefixos, copia os cursores e espalha; depois, as
     * etapas opcionais (a ordenação por célula; as posições, a ordem e a lista de vizinhos). São três passes de
     * computação (as cópias e zeragens ficam entre eles): cada passe aberto custa mais que um despacho de dezenas de
     * milhares de itens, e dentro de um passe cada despacho já vê o que o anterior escreveu. `then` grava, no mesmo
     * passe da última etapa, os despachos do consumidor que leem a grade.
     *
     * Na tabela periódica, `particleCount` são as partículas do pool preparado; no espalhamento vale a contagem do
     * `prepare`. Contagem 0 não grava nada.
     * @throws Error na tabela periódica sem `prepareParticles`.
     */
    record(frame: Frame, particleCount?: number, then?: (pass: ComputePass) => void): void {
        const count = this.fixed !== undefined ? (particleCount ?? 0) : this.count;
        if (count === 0) return;
        const kernels = this.kernels;
        if (kernels === null) {
            if (this.fixed === undefined) return;
            throw new Error(this.notPrepared);
        }
        if (this.fixed !== undefined) this.syncTableParams(count);
        const counts = kernels.counts;
        const starts = kernels.starts;
        const names = this.names;
        // Zeradas no fluxo de comandos: cada reconstrução do quadro começa de contagens nulas.
        frame.clear(counts, 0, this.tableBytes);
        if (kernels.neighborCount !== null && kernels.neighborOrder !== null) {
            frame.clear(kernels.neighborCount, 0, this.countBytes);
            frame.clear(kernels.neighborOrder, 0, this.countBytes);
        }
        frame.compute(names.count, (pass) => {
            this.run(pass, kernels.count, count, names.count);
        });
        // A soma no lugar dentro de um passe: os inícios recebem as contagens e são somados ali.
        frame.copy(counts, starts, this.tableBytes);
        frame.compute(names.scan, (pass) => {
            this.scan.record(frame, { src: starts, dst: starts, count: this.table, pass });
        });
        // Os cursores recebem os inícios: o espalhamento aloca com `atomicAdd` dentro da faixa de cada célula.
        frame.copy(starts, kernels.cursors, this.tableBytes);
        frame.compute(names.scatter, (pass) => {
            this.run(pass, kernels.scatter, count, names.scatter);
            // Ordem fixa dentro de cada célula: quem percorre as células numa ordem fixa sai determinístico.
            if (kernels.sort !== null) this.run(pass, kernels.sort, this.table, names.sort);
            if (kernels.gather !== null) this.run(pass, kernels.gather, count, names.gather);
            if (kernels.neighbors !== null)
                this.run(pass, kernels.neighbors, count, names.neighbors);
            then?.(pass);
        });
    }

    private run(pass: ComputePass, kernel: string, invocations: number, name: string): void {
        pass.marker(name);
        this.ctx.work.pipelines.use(pass.bind, kernel);
        pass.dispatch.invocations(invocations, WORKGROUP_SIZE.value);
    }

    /**
     * Libera os kernels e solta a tabela e os itens do espalhamento (a C2 libera os buffers); o próximo `prepare` os
     * declara de novo. A parte continua no trabalho.
     */
    destroy(): void {
        this.releaseKernels();
        this.scan.destroy();
        this.items = null;
        this.live = null;
        this.uploadedCount = -1;
        if (this.fixed === undefined) {
            this.table = 0;
            this.capacity = 0;
        }
        this.ctx.work.refresh();
    }

    /** Libera os kernels e tira a grade do trabalho (a C2 libera os buffers): a instância não serve mais. */
    dispose(): void {
        this.releaseKernels();
        this.scan.destroy();
        this.ctx.work.drop(this.scan);
        this.ctx.work.drop(this);
        this.items = null;
        this.live = null;
        this.uploadedCount = -1;
    }

    /** Os kernels da construção e das etapas opcionais; `cells` são as fontes do módulo de células. */
    private makeKernels(
        modules: {
            readonly count: WgslModule;
            readonly scatter: WgslModule;
            readonly sort: WgslModule;
        },
        cells: readonly [WgslResource, BindingSource][],
    ): NonNullable<SpatialHashGrid['kernels']> {
        const kernel = (
            name: string,
            shader: WgslModule,
            entryPoint: string,
            bindings: readonly [WgslResource, BindingSource][],
        ): string =>
            this.ctx.work.pipelines.kernel({
                discriminator: `${this.disc}:${name}`,
                shader,
                entryPoint,
                bindings: new Map<WgslResource, BindingSource>([...cells, ...bindings]),
            });
        const items = this.cellItems;
        const count = kernel('count', modules.count, 'grid_count_main', [
            [G.counts, this.cellCount],
        ]);
        const scatter = kernel('scatter', modules.scatter, 'grid_scatter_main', [
            [G.cursors, this.storage('cursors')],
            [G.cellItems, items],
        ]);
        const sort = this.sorted
            ? kernel('sort', modules.sort, 'grid_sort_main', [
                  [G.starts, this.cellStart],
                  [G.countsRead, this.cellCount],
                  [G.cellItems, items],
                  [G.overflow, this.storage('overflow')],
              ])
            : null;
        const bound = {
            counts: this.cellCount,
            starts: this.cellStart,
            cursors: this.storage('cursors'),
        };
        if (this.neighbors === undefined)
            return {
                count,
                scatter,
                sort,
                gather: null,
                neighbors: null,
                ...bound,
                neighborCount: null,
                neighborOrder: null,
            };
        const positions = this.storage('sorted_pos');
        const gather = kernel('gather', gridGather, 'grid_gather_main', [
            [N.cellStart, this.cellStart],
            [N.cellCountRead, this.cellCount],
            [N.sortedParticlesRead, items],
            [N.sortedPositions, positions],
            [N.order, this.neighborOrder],
        ]);
        const neighbors = kernel('neighbors', gridNeighbors, 'grid_neighbors_main', [
            [N.cellStart, this.cellStart],
            [N.cellCountRead, this.cellCount],
            [N.sortedParticlesRead, items],
            [N.sortedPositionsRead, positions],
            [N.neighborList, this.neighborList],
            [N.neighborCount, this.neighborCount],
            [N.orderRead, this.neighborOrder],
            [N.overflow, this.storage('overflow')],
        ]);
        return {
            count,
            scatter,
            sort,
            gather,
            neighbors,
            ...bound,
            neighborCount: this.neighborCount,
            neighborOrder: this.neighborOrder,
        };
    }

    /**
     * Os parâmetros da tabela, escritos quando a contagem muda. São os mesmos em todas as reconstruções do quadro,
     * então uma escrita (que entra na fila antes do quadro) vale para todas.
     */
    private syncTableParams(particleCount: number): void {
        this.countDirty = this.uploadedCount !== particleCount;
        if (this.countDirty) this.writeTableParams(particleCount);
    }

    private writeTableParams(particleCount: number): void {
        const t = this.fixed;
        if (t === undefined) return;
        this.uploadedCount = particleCount;
        this.countBytes = particleCount * 4;
        this.ctx.resources.writeNow(
            this.ctx.work,
            `${this.disc}:params`,
            NsSimParamsSchema.pack({
                origin: t.origin,
                cell_size: t.cellSize,
                grid_x: this.tableDim[0],
                grid_y: this.tableDim[1],
                grid_z: this.tableDim[2],
                domain_x: t.gridDim[0],
                domain_y: t.gridDim[1],
                domain_z: t.gridDim[2],
                _pad0: 0,
                cell_count: this.table,
                particle_count: particleCount,
                particle_stride: t.particleStrideF32,
                max_neighbors: this.neighbors?.max ?? 0,
                list_stride: this.capacity,
                by_rank: this.neighbors?.byRank === true ? 1 : 0,
            }),
        );
    }

    private buffer(name: string): StorageBufferSpec | UniformBufferSpec {
        const buffer = this.ctx.resources.bufferOf(this.ctx.work, `${this.disc}:${name}`);
        if (buffer === undefined)
            throw new Error(`SpatialHashGrid(${this.disc}): prepare() antes do uso.`);
        return buffer as StorageBufferSpec | UniformBufferSpec;
    }

    private storage(name: string): StorageBufferSpec {
        if (this.table === 0)
            throw new Error(`SpatialHashGrid(${this.disc}): prepare() antes do uso.`);
        return this.buffer(name) as StorageBufferSpec;
    }

    private releaseKernels(): void {
        if (this.kernels === null) return;
        const k = this.kernels;
        for (const id of [k.count, k.scatter, k.sort, k.gather, k.neighbors])
            if (id !== null) this.ctx.work.pipelines.release(id);
        this.kernels = null;
    }
}
