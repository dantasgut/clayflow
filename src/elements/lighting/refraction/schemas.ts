import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema, fieldArray, fieldStruct } from '../../../scene/descriptors/StructSchema';
import { REFRACTION_MAX_MEDIA } from './Refraction';

/**
 * Um meio da pilha de um caminho (spec 034, R1): a instância, a prioridade com a anisotropia do espalhamento (T067e; em
 * meia precisão, `pack2x16float`), o índice por canal e, por canal, a absorção com o espalhamento (meia precisão) — 32
 * bytes em escalares: as pilhas vão em cada vaga do traçado, lidas e gravadas em cada rodada, e copiadas a cada entrada
 * e saída de meio (com 48 bytes o traçado da água saía NaN no M4). O WGSL os lê por `refraction_medium_priority`,
 * `refraction_medium_ior`, `refraction_medium_sigma`, `refraction_medium_scatter` e `refraction_medium_anisotropy`.
 */
export const RefractionMediumSchema = new StructSchema('RefractionMedium', {
    instance: FieldType.u32,
    priority: FieldType.u32,
    ior_r: FieldType.f32,
    ior_g: FieldType.f32,
    ior_b: FieldType.f32,
    media_r: FieldType.u32,
    media_g: FieldType.u32,
    media_b: FieldType.u32,
});

/**
 * Pilha de meios de um caminho: em ordem de entrada, até `REFRACTION_MAX_MEDIA`; `overflow` 1 quando um meio além do
 * teto não coube. Guardada no estado de cada caminho entre as rodadas da onda (spec 039).
 */
export const RefractionStackSchema = new StructSchema('RefractionStack', {
    media: fieldArray(fieldStruct(RefractionMediumSchema), REFRACTION_MAX_MEDIA.value),
    count: FieldType.u32,
    overflow: FieldType.u32,
});

/**
 * O estado de uma vaga da refração com trabalho fixo por pixel (spec 039 refeita, D1): o pixel (`NONE` vaga vazia), se
 * segue viva, o canal (−1 os três), o lado quanto aos volumes, o raio seguinte, as interfaces, o peso desde a câmera, o
 * estado do sorteio, as marcas e as interfaces que o canal aberto da dispersão ainda repete do trecho já percorrido
 * pelo verde (`replay`); a luz somada, a energia truncada, a parte em movimento, o fim e o albedo
 * nele; o acerto traçado na rodada (e a dielétrica coincidente); o ângulo do pixel e a distância percorrida desde a
 * câmera; e a pilha de meios. A dispersão adiada fica à parte, na `RefractionSplitSchema` da mesma vaga: a vaga é lida
 * e gravada inteira em cada rodada, e a dispersão só conta enquanto adiada.
 */
/**
 * O registro de um bloco 2×2 da meia resolução (spec 039 refeita): o resultado do representante traçado no quadro — a
 * radiância e a energia truncada, o fim (o guia), o albedo e a marca de movimento — e (o quadro, o pixel em 16 + 16
 * bits, a distância e as marcas do pedido nele), a fração da luz com ruído (a dos caminhos que passaram por um
 * sorteio), a largura do cone do pixel no fim e a mudança do que o bloco mostra desde os últimos traçados em volta (1
 * mudou: o gradiente temporal da reconstrução), lidos pela reconstrução.
 */
export const RefractionBlockSchema = new StructSchema('RefractionBlock', {
    radiance: FieldType.vec4f,
    end: FieldType.vec4f,
    albedo: FieldType.vec4f,
    tag: FieldType.vec4u,
    noise: FieldType.f32,
    width: FieldType.f32,
    change: FieldType.f32,
});

/**
 * O registro de um bloco 2 × 2 na óptica da água ampla de orçamento fixo (spec 050; `refraction_sheet.wgsl`), entre as
 * passadas dela: o pixel representante (`NONE`: bloco sem folha), as marcas e o estado do sorteio; o acerto do raio
 * da câmera na folha; a luz já somada (a espuma, o brilho das fontes); o fim e o albedo do acerto; o raio
 * refletido e o refratado (origem, direção, peso, comprimento até o acerto e o registro do objeto atingido); o ângulo
 * sólido do lobo refletido; o ângulo do pixel; e o meio debaixo da folha — a extinção por metro, a luz das fontes que
 * ele espalha para o raio refratado sem fundo e a taxa com que ela se junta ao longo do raio.
 */
export const RefractionSheetSchema = new StructSchema('RefractionSheet', {
    pixel: FieldType.u32,
    flags: FieldType.u32,
    state: FieldType.u32,
    hit_instance: FieldType.u32,
    hit_position: FieldType.vec3f,
    hit_t: FieldType.f32,
    hit_normal: FieldType.vec3f,
    hit_face: FieldType.f32,
    radiance: FieldType.vec3f,
    hit_renderable: FieldType.u32,
    end: FieldType.vec4f,
    albedo: FieldType.vec3f,
    spread: FieldType.f32,
    reflect_origin: FieldType.vec3f,
    reflect_t: FieldType.f32,
    reflect_dir: FieldType.vec3f,
    lobe: FieldType.f32,
    reflect_weight: FieldType.vec3f,
    reflect_record: FieldType.u32,
    transmit_origin: FieldType.vec3f,
    transmit_t: FieldType.f32,
    transmit_dir: FieldType.vec3f,
    transmit_record: FieldType.u32,
    transmit_weight: FieldType.vec3f,
    scatter: FieldType.vec3f,
    rate: FieldType.vec3f,
    extinction: FieldType.vec3f,
    /** A luz das fontes que a névoa espalha para o trecho refletido, já com o peso do lobo. */
    fog: FieldType.vec3f,
});

export const RefractionChainSchema = new StructSchema('RefractionChainState', {
    pixel: FieldType.u32,
    alive: FieldType.u32,
    channel: FieldType.i32,
    side: FieldType.i32,
    origin: FieldType.vec3f,
    interfaces: FieldType.u32,
    dir: FieldType.vec3f,
    state: FieldType.u32,
    weight: FieldType.vec3f,
    flags: FieldType.u32,
    radiance: FieldType.vec3f,
    replay: FieldType.u32,
    truncated: FieldType.vec3f,
    hit_instance: FieldType.u32,
    moving: FieldType.vec3f,
    hit_t: FieldType.f32,
    end: FieldType.vec4f,
    albedo: FieldType.vec3f,
    hit_face: FieldType.f32,
    hit_position: FieldType.vec3f,
    hit_renderable: FieldType.u32,
    hit_normal: FieldType.vec3f,
    hit_primitive: FieldType.u32,
    other_instance: FieldType.u32,
    other_face: FieldType.f32,
    spread: FieldType.f32,
    travelled: FieldType.f32,
    stack: fieldStruct(RefractionStackSchema),
    /**
     * O ângulo sólido (sr) do lobo do nó de onde este trecho saiu (spec 042, R5): 0 na câmera, na interface lisa e na
     * transmissão; o do lobo refletido de uma interface áspera. A fonte que o trecho atinge entra com o peso do ramo.
     */
    lobe: FieldType.f32,
    /**
     * A luz do ponto opaco em que o caminho terminou, com o peso (spec 042, T048; com a marca `REFRACTION_CHAIN_OPAQUE`):
     * a parte que o registro dos fins recalcula com as luzes mudando.
     */
    opaque: FieldType.vec3f,
    /**
     * O vértice de religação da vaga (spec 042, T048; como o do ReSTIR PT): o nó de interface com luz direta de maior
     * peso no trecho dela — o ponto, a normal geométrica (oct), a rugosidade, o ângulo sólido do lobo e os índices dos
     * dois lados, o peso desde a câmera, a normal de sombreamento (oct), a luz que ele deu no traçado (com o peso) e a
     * direção de quem vê (oct). Peso 0: nenhum. O ramo filho começa sem; o fechamento o leva ao registro do pixel.
     */
    lit_p: FieldType.vec3f,
    lit_nf: FieldType.u32,
    lit_shape: FieldType.vec4f,
    lit_weight: FieldType.vec3f,
    lit_ns: FieldType.u32,
    lit_light: FieldType.vec3f,
    lit_v: FieldType.u32,
});

/**
 * A dispersão adiada de uma vaga (spec 039 refeita), ao lado do estado dela (`RefractionChainSchema`, o mesmo índice),
 * válida com a marca `REFRACTION_CHAIN_SPLIT`: o ponto e o lado da interface em que ela começou, as direções do vermelho
 * e do azul e o peso dos canais ali; o ângulo entre os canais agora e o afastamento acumulado deles; as interfaces
 * resolvidas desde ela (`steps`: as que o vermelho e o azul repetem ao abrir); a pilha de meios ali, de onde os canais
 * recomeçam.
 */
export const RefractionSplitSchema = new StructSchema('RefractionSplit', {
    origin: FieldType.vec3f,
    side: FieldType.i32,
    red: FieldType.vec3f,
    angle: FieldType.f32,
    blue: FieldType.vec3f,
    offset: FieldType.f32,
    weight: FieldType.vec3f,
    steps: FieldType.u32,
    stack: fieldStruct(RefractionStackSchema),
});

/** Leituras guardadas na janela das medidas do traçado (a maior delas dimensiona). */
export const REFRACTION_MEASURE_WINDOW = 30;
/** Palavras da série das medidas: o cabeçalho (4) e as duas janelas (a fila e as rodadas). */
export const REFRACTION_MEASURE_WORDS = 4 + 2 * REFRACTION_MEASURE_WINDOW;

/**
 * Os parâmetros das medidas do traçado (`refraction_measure.wgsl`), escritos por evento: os blocos 2 × 2 da tela
 * (`sizes.x`) e as rodadas (o teto da cena, as dadas no quadro, 0, e se a fatia anterior da série vale).
 */
export const RefractionMeasureParamsSchema = new StructSchema(
    'RefractionMeasureParams',
    { sizes: FieldType.vec4u, rounds: FieldType.vec4u },
    { addressSpace: 'uniform' },
);

/**
 * As medidas lidas de volta pela CPU: a maior contagem da fila e a maior das rodadas com caminho vivo na janela (o
 * `NONE` do motor: vivo depois da última rodada dada), com os blocos da tela e o teto de rodadas para que foram medidas
 * (a CPU descarta as de outros).
 */
export const RefractionDecisionSchema = new StructSchema('RefractionDecision', {
    queue: FieldType.u32,
    rounds: FieldType.u32,
    blocks: FieldType.u32,
    full: FieldType.u32,
    /** Os representantes de folha de água ampla do quadro (fora da fila: a óptica de orçamento fixo, spec 050). */
    sheets: FieldType.u32,
});
