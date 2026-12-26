import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

// Layouts da estrutura de raios da cena (spec 033, R1). Dois pools da C2 de palavras `vec4u` (a `RayScene` ocupa uma
// faixa de cada, com a capacidade como contagem; os pools crescem por realocação e os estágios que os leem são
// religados pela C2): a geometria (vértices, triângulos, esferas) e a hierarquia (nós, hierarquias de baixo,
// instâncias). Dois buffers só — a consulta cabe no limite de buffers de storage por estágio (10 no Metal) com folga para
// quem a usa. Floats guardados pelos bits (`bitcast`): nenhum padrão de bits passa por memória `f32`.
//
// Palavras por elemento (as constantes `RAY_*_WORDS` do WGSL):
//   - vértice (2): posição (w = u), normal (w = v), em espaço de objeto;
//   - triângulo (1): os três vértices (índices relativos ao início da faixa de vértices), w livre;
//   - esfera (2): centro e raio, em mundo; e a radiância que ela emite (spec 047: as partículas que emitem luz);
//   - nó (2): caixa mínima com o filho esquerdo em `w`, caixa máxima com o direito (índices locais à hierarquia; na
//     folha, o esquerdo tem o bit `RAY_LEAF` com a posição da folha e o direito a primeira primitiva);
//   - hierarquia de baixo (2): (início dos nós, início das primitivas, primitivas, tipo `RAY_KIND_*`) e (início dos
//     vértices, volume, primitivas por folha, 0);
//   - instância (12): mundo → objeto (4), objeto → mundo (4), (hierarquia, registro `Renderable`, tipo, material: bit 31
//     = `StandardMaterial`, bit 27 = o material pode emitir, bit 25 = a luz das fontes atravessa a folha em linha reta,
//     bits baixos = índice da função `material` + 1), o material — (albedo, rugosidade) e (metalicidade, slot da função,
//     1 se a instância se moveu, 0) — e o meio da folha que a luz atravessa em linha reta (a extinção por metro, o
//     índice de refração; 0 nas outras). As instâncias cujo material pode emitir vêm primeiro
//     (`emitterCount` delas): quem sorteia pontos nas superfícies emissoras percorre só essas.

/** Pool da geometria da estrutura (vértices, triângulos, esferas), em palavras `vec4u`. */
export const RayGeometrySchema = new StructSchema('RayGeometry', { word: FieldType.vec4u });

/** Pool da hierarquia da estrutura (nós, hierarquias de baixo, instâncias), em palavras `vec4u`. */
export const RayBvhSchema = new StructSchema('RayBvh', { word: FieldType.vec4u });

/** Palavras por elemento (as mesmas do WGSL). */
export const RAY_WORDS = Object.freeze({
    vertex: 2,
    triangle: 1,
    sphere: 2,
    node: 2,
    blas: 2,
    instance: 12,
});

/**
 * A estrutura de raios da cena (uniform): a palavra em que começa cada região da `RayScene` nos dois pools
 * (vértices, triângulos e esferas na geometria; nós, hierarquias e instâncias na hierarquia), o número de instâncias, a
 * raiz da hierarquia de cima (nó local à região de nós) e quantas das primeiras instâncias têm material que pode emitir
 * (spec 042, R9). Atualizada pelo estágio que constrói a estrutura.
 */
export const RaySceneSchema = new StructSchema(
    'RayScene',
    {
        vertexFirst: FieldType.u32,
        triangleFirst: FieldType.u32,
        sphereFirst: FieldType.u32,
        nodeFirst: FieldType.u32,
        blasFirst: FieldType.u32,
        instanceFirst: FieldType.u32,
        instanceCount: FieldType.u32,
        tlasRoot: FieldType.u32,
        emitterCount: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * Parâmetros de um passo da construção (uniform, uma região por hierarquia no quadro): onde começam as faixas da
 * `RayScene` nos pools (`*First`, absolutos) e onde começa a hierarquia dentro delas (`*Base`, relativos), mais a origem
 * das primitivas (geometria ou corpo de partículas).
 */
export const RayBuildParamsSchema = new StructSchema(
    'RayBuildParams',
    {
        /** Primitivas da hierarquia (capacidade). */
        count: FieldType.u32,
        /** Registro de construção da hierarquia (caixa do conjunto). */
        slot: FieldType.u32,
        /** Início da faixa de nós no pool. */
        nodeFirst: FieldType.u32,
        /** Início da hierarquia na faixa de nós. */
        nodeBase: FieldType.u32,
        /** Início da faixa de primitivas no pool (triângulos, esferas ou instâncias). */
        primFirst: FieldType.u32,
        /** Início das primitivas da hierarquia na faixa. */
        primBase: FieldType.u32,
        /** Início da faixa de vértices no pool. */
        vertexFirst: FieldType.u32,
        /** Início dos vértices da hierarquia na faixa. */
        vertexBase: FieldType.u32,
        /** Vértices da geometria de origem. */
        vertexCount: FieldType.u32,
        /** Partículas: início da faixa do corpo no pool, registro em `vec4` e deslocamento de `pos`. */
        first: FieldType.u32,
        strideVec4: FieldType.u32,
        posOffsetVec4: FieldType.u32,
        /** Raio das esferas (partículas). */
        radius: FieldType.f32,
        /** Tipo das primitivas (`RAY_KIND_*`). */
        kind: FieldType.u32,
        /** Bits descartados do código de Morton (a hierarquia de cima ordena chaves menores). */
        keyShift: FieldType.u32,
        /** Folhas da hierarquia (primitivas / primitivas por folha). */
        leaves: FieldType.u32,
        /** Primitivas consecutivas por folha (triângulos; 1 nas esferas e instâncias). */
        leafSize: FieldType.u32,
        /** Partículas: deslocamento do campo `block` (spec 044); `NONE` sem ele. */
        blockOffsetVec4: FieldType.u32,
        /** Partículas: deslocamento da cor no registro (`NONE` sem ela). */
        colorOffsetVec4: FieldType.u32,
        /** Partículas: a âncora do domínio (spec 044); as esferas ficam locais a ela. */
        anchor: FieldType.vec4i,
        /**
         * Partículas que emitem luz (spec 047, T070): a intensidade (x; 0 = não emitem) e de onde vem a cor (y: 0 a cor
         * da partícula, 1 o corpo negro à temperatura dela); e a cor do material, que multiplica a da partícula.
         */
        emission: FieldType.vec4f,
        tint: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);

/** Caixa de uma primitiva no temporário da construção: mínimo e máximo. */
export const RayAabbSchema = new StructSchema('RayAabb', {
    lo: FieldType.vec4f,
    hi: FieldType.vec4f,
});

/** Registro de origem de uma instância, escrito pela CPU quando o conjunto muda: hierarquia, slots, tipo e material. */
export const RayInstanceSourceSchema = new StructSchema('RayInstanceSource', {
    /** (hierarquia, registro `Renderable`, slot da matriz de mundo, tipo `RAY_KIND_*`). */
    ids: FieldType.vec4u,
    /** (material: bit 31 = `StandardMaterial`, bits baixos = índice da função `material` + 1; 0, 0, 0). */
    material: FieldType.vec4u,
    /**
     * A âncora das esferas de um corpo de partículas (spec 044): as posições delas são locais ao bloco dela, e a instância
     * chega ao referencial do quadro pela diferença exata. 0 nas outras instâncias.
     */
    anchor: FieldType.vec4i,
    /**
     * O meio da folha que a luz das fontes atravessa em linha reta (`MaterialFunction.straightLight`): a extinção por
     * metro (rgb) e o índice de refração. 0 nas outras instâncias.
     */
    through: FieldType.vec4f,
});
