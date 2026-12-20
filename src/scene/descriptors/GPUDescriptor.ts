import type { HistoryShape } from './HistoryShape';
import type { SamplerShape } from './SamplerShape';
import type { Schema } from './Schema';
import type { TextureShape } from './TextureShape';

/**
 * Papel de um GPUDescriptor — controla o tipo de buffer/textura criado
 * e como ele é bound no shader.
 *   - `uniform` / `storage-rw` / `storage-ro`: buffers tipados.
 *   - `vertex` / `index` / `indirect`: buffers de geometria/indireção.
 *   - `staging`: buffer mappable para readback CPU.
 *   - `texture` / `storage-texture` / `sampler`: recursos de texturização.
 */
export type GPUDescriptorRole =
    | 'uniform'
    | 'storage-rw'
    | 'storage-ro'
    | 'vertex'
    | 'index'
    | 'indirect'
    | 'staging'
    | 'texture'
    | 'storage-texture'
    | 'sampler';

/**
 * Os descritores individuais de `descriptors` marcados como de cada vista (`scope: 'view'`, spec 044); os de pool passam
 * como estão (um pool é da cena).
 */
export function viewScoped(descriptors: readonly GPUDescriptor[]): GPUDescriptor[] {
    return descriptors.map((d) => (d.storage === 'pool' ? d : { ...d, scope: 'view' as const }));
}

/**
 * GPUDescriptor declara um binding GPU que um Resource expõe ao
 * ResourceSystem. Comparado com `ResourceSpec` (Camada 1, materializável),
 * o GPUDescriptor é declarativo: schema + role + storage strategy. O
 * ResourceSystem materializa via `core.create` no momento certo.
 *
 * Exemplo: Camera declara um GPUDescriptor `uniform` com `Camera.schema`,
 * e o ResourceSystem aloca um UniformBuffer + cria bindgroup automaticamente.
 */
export interface GPUDescriptor {
    /** Identificador local do descriptor dentro do Resource (e.g. 'view', 'mass'). */
    readonly id: string;
    /** Papel — controla tipo de buffer/textura e visibility no shader. */
    readonly role: GPUDescriptorRole;
    /**
     * Schema do field (StructSchema ou TensorSchema). Define stride,
     * alinhamento e WGSL type para gerar struct definition no shader.
     * Obrigatório para roles tipados (uniform/storage/vertex).
     */
    readonly schema?: Schema;
    /**
     * Número de elementos. Em buffer individual, o tamanho do array (e.g. `count: 1024`). Em pool, os slots
     * contíguos que o Resource ocupa (spec 008: um corpo de N partículas ocupa N slots); com `count > 1` o dado
     * `data[id]` é por campo (um array por campo do schema, ver `StructSchema.packRange`). Default: 1.
     */
    readonly count?: number;
    /**
     * Estratégia de alocação:
     *   - `individual` (default): 1 buffer por Resource.
     *   - `pool`: coalesce N members do mesmo schema em 1 buffer compartilhado
     *     (eficiente para muitos RigidBodies, partículas, etc.).
     */
    readonly storage?: 'individual' | 'pool';
    /**
     * Faixa adicional da entidade num pool (spec 049): o descritor ocupa os slots dele no pool, mas não vira o slot da
     * entidade ali (`poolSlotOf`/`poolRangeOf` seguem apontando para o do descritor principal da entidade no mesmo
     * pool, como o `world` do `Transform`). A faixa se consulta pelo Resource (`poolRangeOfResource`).
     */
    readonly secondary?: boolean;
    /** Forma da textura (dimensões, format, usage) — apenas para role 'texture'. */
    readonly textureShape?: TextureShape;
    /** Configuração do sampler — apenas para role 'sampler'. */
    readonly samplerShape?: SamplerShape;
    /** Slot do binding no bindgroup (`@binding(N)`). Default: derivado por LayoutInferencer. */
    readonly binding?: number;
    /** Slot do bindgroup (`@group(N)`). Default: 0. */
    readonly group?: number;
    /** Bitmask `GPUShaderStage.*` indicando onde o binding é visível. */
    readonly visibility?: number;
    /**
     * Quem escreve o buffer deste descritor:
     *   - `'always'` (default): a CPU envia na alocação e a cada mutação de `data`.
     *   - `'initial'`: a CPU envia só na alocação; depois a GPU é dona do dado (o recurso
     *     entra em `GpuManaged` e mutações posteriores são ignoradas com um aviso).
     *   - `'never'`: produzido só pela GPU (ex.: saída de um estágio); a CPU nunca escreve.
     */
    readonly upload?: 'always' | 'initial' | 'never';
    /**
     * Campos `u32` do schema que guardam slots de pool (spec 008): a C2 resolve o valor no empacotamento, porque o slot
     * de um Resource é alocado por ela.
     *   - `'self:<descId>'`: índice local na faixa do descritor `<descId>` deste Resource (número, ou array por campo
     *     com `count`); vira `first + índice`.
     *     Num dado por campo (`count`), a chave pode ser o componente de um campo vetorial (`'block.w'`) e o valor um
     *     número só (o mesmo índice local para todos os registros da faixa).
     *   - `'ref:<descId>'`: `{ body, index }` — índice na faixa do descritor `<descId>` do Resource `body`, que precisa
     *     estar na cena antes deste.
     */
    readonly slotRefs?: Readonly<Record<string, SlotRefTarget>>;
    /**
     * Formato dos índices de um descritor `index` (spec 008). Com conteúdo da CPU, derivado do array (`Uint32Array` →
     * `'uint32'`); obrigatório com `upload: 'never'` (índices escritos pela GPU).
     */
    readonly indexFormat?: GPUIndexFormat;
    /**
     * Quando a C2 aloca o objeto de GPU de um descritor individual (spec 008): `'eager'` (padrão) na inserção;
     * `'onDemand'` só quando um estágio o pede (`ResourceDirectory.ensureAllocated`) — dado que só alguns consumidores
     * usam (ex.: as arestas de arame de uma geometria, só com material de arame). Liberado com o Resource. Em pool
     * (spec 037; só `upload: 'never'`), o pool fica com um elemento até `ResourceDirectory.ensurePoolAllocated`.
     */
    readonly allocation?: 'eager' | 'onDemand';
    /**
     * Em pool: os slots que o Resource libera (saída da cena, troca de pool) voltam a zero na GPU (spec 031). Serve a
     * quem percorre o pool inteiro e reconhece o slot vazio pelo próprio dado (ex.: o `kind` 0 dos campos prontos),
     * sem ligar o bitset de vivos — uma ligação de storage a menos nos kernels. Padrão: o dado antigo fica no slot.
     */
    readonly clearOnRelease?: boolean;
    /**
     * Série temporal do descritor (spec 037, canal temporal): a C2 mantém `depth` fatias (texturas, ou buffers do pool
     * com `upload: 'never'`), gira o anel quando o produtor grava (`ResourceDirectory.markWritten`), carimba as fatias e
     * invalida a série na recriação, no crescimento do pool e na entrada ou saída de entidades dele. Lida por atraso
     * (`ResourceDirectory.channelOf`, `slot.channel`, provedor `{ slot, lag }`).
     */
    readonly history?: HistoryShape;
    /**
     * Uniforme por região (spec 039, FR-014): `count` regiões do schema num buffer só, cada uma começando num múltiplo do
     * `minUniformBufferOffsetAlignment` do adaptador, ligadas por offset dinâmico (a fonte sai com `dynamic`) — os
     * parâmetros por passo, por substep ou por nível de um Flow. O dado é `data[id]`: um registro por região (as
     * ausentes ficam zeradas). Só `role: 'uniform'` individual, sem `count` nem `history`; a capacidade muda por
     * redescrição. Offset da região `i`: `i × ResourceDirectory.regionStrideOf(...)`.
     */
    readonly regions?: UniformRegions;
    /**
     * `'view'` (spec 044, US6): o descritor é de cada vista do quadro — os alvos, o estado entre quadros de um estágio
     * que depende da câmera (a névoa, a refração, as sondas de tela), o uniforme da câmera ativa. A vista principal usa
     * o objeto de sempre; para cada outra vista a C2 aloca uma cópia (a série própria, o tamanho do alvo da vista onde o
     * descritor pede o do canvas, o mesmo `data` enviado) e a entrega aos estágios dessa vista pelo diretório. Só
     * descritores individuais (fora de pool).
     */
    readonly scope?: 'view';
}

/** Forma de um uniforme por região (`GPUDescriptor.regions`). */
export interface UniformRegions {
    /** Número de regiões (inteiro ≥ 1). */
    readonly count: number;
}

/** Alvo de uma referência de slot (`GPUDescriptor.slotRefs`). */
export type SlotRefTarget = `self:${string}` | `ref:${string}`;

/** Valor de um campo `'ref:<descId>'`: o Resource referido e o índice na faixa dele. */
export interface SlotRef {
    readonly body: object;
    readonly index: number;
}
