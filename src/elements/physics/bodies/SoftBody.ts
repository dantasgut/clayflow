import { BODY_FLAG } from './schemas/BodyRecordSchema';
import { breakStrainOf, MechanicalMaterial } from '../material/MechanicalMaterial';
import { type BodyMotion, motionFlags } from './PhysicsBody';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import {
    ROD_SCRATCH_PER_SEGMENT,
    RodScratchSchema,
    RodSegmentSchema,
    rodFrames,
} from '../constraints/TorsionConstraint';
import { VolumeConstraintSchema } from '../constraints/VolumeConstraint';
import { BendingConstraintSchema, dihedralAngle } from '../constraints/BendingConstraint';
import { SurfaceGeometry } from '../../geometry/SurfaceGeometry';
import { XPBDSoftSchema } from './schemas/XPBDSoftSchema';
import { FEMSchema } from './schemas/FEMSchema';
import { FEMBodySchema, FEMElementSchema } from './schemas/FEMElementSchema';
import { FEMFaceSchema, XPBDFaceSchema } from './schemas/SoftFaceSchema';
import { MPM_REST_DEFORMATION, MPMSoftSchema } from './schemas/MPMSoftSchema';
import { particleLifeData, particleLifeDescriptor } from '../../particles/ParticleLife';
import { SOFT_ENERGY_ALGORITHM, softEnergyChunks } from '../energy/schemas';
import {
    ParticleBody,
    particleCount,
    repeated,
    requireLength,
    vec4Of,
    type ParticleBodyData,
    type ParticleBodyRawOptions,
    type ParticleFields,
    type ParticlePositions,
} from './ParticleBody';
import { checkSupport } from '../material/support';

/** Algoritmo de soft body, em vocabulário de domínio. */
export type SoftBodyAlgorithm = 'XPBD' | 'FEM' | 'MPM';

const SOFT_SCHEMAS: Record<SoftBodyAlgorithm, StructSchema> = {
    XPBD: XPBDSoftSchema,
    FEM: FEMSchema,
    MPM: MPMSoftSchema,
};

/** O algoritmo pelo schema das partículas (o corpo cru também tem série de energia se o schema é de um dos três). */
function algorithmOf(schema: StructSchema): SoftBodyAlgorithm | undefined {
    return (Object.keys(SOFT_SCHEMAS) as SoftBodyAlgorithm[]).find(
        (a) => SOFT_SCHEMAS[a] === schema,
    );
}

/** O material elástico de um corpo FEM (isotrópico): a rigidez e o quanto ele resiste a mudar de volume. */
export interface SoftBodyElastic {
    /** Módulo de Young (Pa). Default 12 500 (uma gelatina firme). */
    readonly youngModulus?: number;
    /** Coeficiente de Poisson, em (0; 0,5): perto de 0,5 o material não muda de volume. Default 0,25. */
    readonly poissonRatio?: number;
}

/** Restrições de distância internas de um corpo XPBD: pares de índices locais de partícula. */
export interface SoftBodyEdges {
    /** Primeira partícula de cada aresta (índice local, `< N`). */
    readonly a: ArrayLike<number>;
    /** Segunda partícula de cada aresta (índice local, `< N`). */
    readonly b: ArrayLike<number>;
    /** Comprimento de repouso de cada aresta (m). Default: a distância inicial entre as duas partículas. */
    readonly restLength?: ArrayLike<number>;
    /**
     * Compliance de cada aresta (m/N; 0 = rígida), ou um valor para todas. Default: com `material` no corpo, a de uma
     * barra do material (1 / (E × comprimento de repouso)); sem material, 0.
     */
    readonly compliance?: ArrayLike<number> | number;
}

/**
 * As dobradiças de flexão de um corpo XPBD (spec 045, T071): cada uma é a aresta `c`–`d` comum a dois triângulos, com as
 * asas `a` (do triângulo `a, c, d`) e `b` (do triângulo `b, d, c`); a restrição mantém o ângulo diedro entre eles.
 */
export interface SoftBodyBends {
    /** A asa do primeiro triângulo de cada dobradiça (índice local). */
    readonly a: ArrayLike<number>;
    /** A asa do segundo triângulo (índice local). */
    readonly b: ArrayLike<number>;
    /** O começo da aresta comum (índice local). */
    readonly c: ArrayLike<number>;
    /** O fim da aresta comum (índice local). */
    readonly d: ArrayLike<number>;
    /** O ângulo de repouso de cada dobradiça (rad, com sinal). Default: o das posições iniciais. */
    readonly restAngle?: ArrayLike<number>;
    /** A complacência de cada dobradiça (1 / rigidez, rad²/J; 0 = rígida), ou uma para todas. */
    readonly compliance: ArrayLike<number> | number;
}

/**
 * A haste de Cosserat de um corpo XPBD (spec 045, T072): uma cadeia de segmentos entre partículas seguidas, cada um
 * com um referencial material (a orientação), resolvida pelo solver direto. O fim de um segmento é o começo do seguinte.
 */
export interface SoftBodyRod {
    /** As partículas da cadeia, em ordem (índices locais; ao menos duas): o segmento k vai de `chain[k]` a `chain[k + 1]`. */
    readonly chain: ArrayLike<number>;
    /** O inverso da inércia de cada segmento no referencial dele: 3 por segmento (flexão, flexão, torção; 0 = fixo). */
    readonly inertia: ArrayLike<number>;
    /** As complacências do estiramento e do cisalhamento: 3 por segmento (cisalhamento, cisalhamento, estiramento; m/N). */
    readonly stretch: ArrayLike<number>;
    /**
     * As complacências da flexão e da torção de cada junta com o segmento seguinte: 3 por junta (flexão, flexão, torção;
     * 1/(N·m)). Sem elas, as juntas não resistem a dobrar nem a torcer (a corda).
     */
    readonly bend?: ArrayLike<number>;
}

/**
 * Opções de domínio do SoftBody — o corpo inteiro: N partículas em arrays e, no XPBD, as restrições de distância
 * internas. `pos.w` carrega o inverso da massa.
 */
export interface SoftBodyDomainOptions {
    /** O material mecânico do corpo (spec 045). Sem ele, o material padrão da cena. */
    readonly material?: MechanicalMaterial;
    /**
     * Como o corpo se move (spec 045, T043, T049): `dynamic` (padrão); `kinematic`, movido à mão por `moveTo` (XPBD e
     * FEM: as partículas seguem em bloco o alvo do autor, com massa infinita — empurram, não são empurradas); ou
     * `static` (não se move nem entra em fase alguma). Os dois últimos não respondem a força nem a contato.
     */
    readonly motion?: BodyMotion;
    /**
     * O corpo pode dormir (padrão: sim; spec 045, T047, C29): parado meio segundo, o solver deixa de avançá-lo, e o
     * contato, a força e a edição o acordam. `false` o mantém sempre acordado (a trajetória que não pode depender de
     * quando ele dorme: o sono se decide por quadro).
     */
    readonly sleeps?: boolean;
    /**
     * A maior velocidade de uma partícula (m/s; spec 045, T038), acima da qual o solver por posição a grampeia; as
     * grampeadas aparecem na série de energia do corpo (`clamped`). `Infinity`: sem limite. Padrão
     * `SoftBody.DEFAULT_MAX_SPEED` (30 m/s).
     */
    readonly maxSpeed?: number;
    /**
     * O solver que simula o corpo (spec 045, T057): XPBD, FEM ou MPM (sólido elástico; massa, volume e rigidez vêm do
     * `ParticlePhysics` da cena). Sem ele, o padrão do que o corpo declara: com `tetrahedra`, FEM (o volume elástico);
     * com `edges`, XPBD; só com pontos, MPM (o volume elástico pelos pontos).
     */
    readonly solver?: SoftBodyAlgorithm;
    /**
     * O teto de pedaços do corpo que pode partir (spec 045, T091; o material com `fractureStress`, no XPBD ou no FEM):
     * os registros reservados na entrada. Partido em mais, o resto fica no último pedaço, com um aviso. Padrão 8.
     */
    readonly maxPieces?: number;
    /** Sinônimo de `solver` (o nome de antes). Os dois juntos têm de ser iguais. */
    readonly algorithm?: SoftBodyAlgorithm;
    /** Posições iniciais (mundo): `x, y, z` por partícula; o tamanho define N. */
    readonly position: ParticlePositions;
    /**
     * Massa de cada partícula (kg), ou uma para todas. 0 ⇒ fixa (inv_mass = 0). Default: com `tetrahedra`, a de cada nó
     * pela densidade do material (o padrão, 1000 kg/m³, sem material; spec 045, T067); sem eles, 0. Ignorada no MPM.
     */
    readonly mass?: ArrayLike<number> | number;
    /** Restrições de distância internas (só XPBD), resolvidas na faixa do próprio corpo. */
    readonly edges?: SoftBodyEdges;
    /** As dobradiças de flexão (só XPBD; spec 045, T071): o ângulo entre triângulos vizinhos. */
    readonly bends?: SoftBodyBends;
    /** A haste de Cosserat (só XPBD; spec 045, T072): o estiramento, a flexão e a torção ao longo da cadeia. */
    readonly rod?: SoftBodyRod;
    /**
     * Os tetraedros do corpo (FEM; no XPBD, as arestas deles e um volume por tetraedro, spec 045 T073): 4 índices locais
     * de partícula por tetraedro. Com eles o corpo tem força elástica
     * (volta à forma de repouso, a das posições iniciais); sem eles, os nós só caem e colidem. Um tetraedro de volume
     * zero é erro; o de orientação invertida é reordenado.
     */
    readonly tetrahedra?: ArrayLike<number>;
    /** O material elástico dos tetraedros (só FEM). O que não for dado vem do `material` do corpo, se houver. */
    readonly elastic?: SoftBodyElastic;
    /**
     * Superfície desenhada como malha (spec 008): triângulos sobre as partículas (índices locais) e uvs opcionais. Cria
     * uma `SurfaceGeometry` como parte do corpo, cujos vértices um estágio recalcula na GPU a cada quadro; com um
     * material de superfície e um `Transform` na entidade, o corpo é desenhado (e projeta sombra) como malha.
     */
    readonly surface?: SoftBodySurface;
}

/** Superfície de um corpo mole: triângulos sobre as partículas. */
export interface SoftBodySurface {
    /** Triângulos: 3 índices locais de partícula por triângulo (anti-horário visto de fora). */
    readonly triangles: ArrayLike<number>;
    /** Coordenadas de textura: `u, v` por partícula. Default zero. */
    readonly uvs?: ArrayLike<number>;
}

/** Opções cruas do SoftBody: schema, contagem e dado por campo. */
export type SoftBodyRawOptions = ParticleBodyRawOptions;

/** União aceita pelo construtor do SoftBody: vocabulário de domínio ou struct cru. */
export type SoftBodyOptions = SoftBodyDomainOptions | SoftBodyRawOptions;

/** Dado de um `SoftBody`: as partículas e as arestas por campo. */
export interface SoftBodyData extends ParticleBodyData {
    /** A vida de cada partícula no MPM (spec 047, T004; `ParticleLife`). */
    life?: ParticleFields;
    /** Arestas no layout de `DistanceConstraint` (`i`/`j` locais, resolvidos pela C2 na faixa do corpo). */
    edges?: ParticleFields;
    /** As dobradiças de flexão no layout de `BendingConstraint` (partículas locais, resolvidas pela C2). */
    bends?: ParticleFields;
    /** Os segmentos da haste no layout de `RodSegment` (partículas locais, resolvidas pela C2). */
    segments?: ParticleFields;
    /** Os volumes dos tetraedros no XPBD no layout de `VolumeConstraint` (partículas locais, resolvidas pela C2). */
    volumes?: ParticleFields;
    /** Os tetraedros no layout de `FEMElement` (nós locais, resolvidos pela C2 na faixa do corpo). */
    elements?: ParticleFields;
    /** Os triângulos do autocontato no layout de `XPBDFace`/`FEMFace` (partículas locais, resolvidas pela C2). */
    faces?: ParticleFields;
    /** A faixa dos tetraedros (`FEMBody`; o início local, resolvido pela C2). */
    femBody?: ParticleFields;
    /** A faixa do corpo para a série de energia (`SoftBodyRange`; inícios locais, resolvidos pela C2). */
    range?: ParticleFields;
    /** Os blocos da energia (`SoftBodyChunk`: a faixa, resolvida pela C2, e o índice de cada um). */
    chunks?: ParticleFields;
}

function isRaw(o: SoftBodyOptions): o is SoftBodyRawOptions {
    return 'schema' in o;
}

/**
 * O solver do corpo (spec 045, T057): o declarado (`solver`, ou o sinônimo `algorithm`), ou o padrão do que o corpo
 * declara — tetraedros, FEM; arestas, XPBD; só pontos, MPM.
 * @throws Error se `solver` e `algorithm` vêm diferentes.
 */
function softSolverOf(o: SoftBodyDomainOptions): SoftBodyAlgorithm {
    if (o.solver !== undefined && o.algorithm !== undefined && o.solver !== o.algorithm)
        throw new Error(
            `SoftBody: solver '${o.solver}' e algorithm '${o.algorithm}' diferentes — algorithm é o nome antigo de solver; use só um.`,
        );
    const chosen = o.solver ?? o.algorithm;
    if (chosen !== undefined) return chosen;
    if (o.tetrahedra !== undefined) return 'FEM';
    if (o.edges !== undefined || o.bends !== undefined || o.rod !== undefined) return 'XPBD';
    return 'MPM';
}

/**
 * SoftBody — um corpo deformável (tecido, gelatina, malha FEM) de N partículas num único Resource (spec 008), na faixa
 * de N slots do pool do algoritmo (`XPBDSoftSchema`, `FEMSchema`, `MPMSoftSchema`), que roteia para o `XPBDFlow`,
 * `FEMFlow` ou `MPMFlow`. No XPBD, `edges` são restrições de distância do próprio corpo, numa faixa do pool
 * `DistanceConstraint` (índices locais; a C2 soma o início da faixa das partículas).
 *
 *  - **Domínio**: `new SoftBody({ position, mass, edges })` — o solver pelo que o corpo declara, ou `solver: 'XPBD'`.
 *  - **Cru** (avançado): `new SoftBody({ schema, count, data })`.
 */
export class SoftBody extends ParticleBody<SoftBodyData> {
    /**
     * O raio de contato das partículas e dos nós de um corpo mole (m), contra os colliders; contra as partículas de
     * outros solvers, o do corpo só de arestas (uma corda, um pano sem triângulos). O corpo com triângulos (a superfície
     * dada, ou a casca dos tetraedros) fecha a superfície por eles, e os nós dele têm só a película (`SURFACE_SKIN`).
     */
    static readonly CONTACT_RADIUS = 0.05;

    /**
     * A película dos triângulos de um corpo mole contra as partículas de outros solvers (m; C11): a partícula sai do
     * triângulo a esta distância mais o raio dela, e o nó do corpo com triângulos tem este raio. Com as esferas dos nós
     * fechando o volume (meia aresta), o fluido ficava até 5 cm afastado do corpo.
     */
    static readonly SURFACE_SKIN = 0.005;

    /**
     * A maior velocidade padrão de uma partícula de corpo mole (m/s; spec 045, T038): acima dela o solver por posição a
     * grampeia — a colisão funda que a lançaria. Declarável por corpo (`maxSpeed`).
     */
    static readonly DEFAULT_MAX_SPEED = 30;
    /** O teto de pedaços padrão do corpo que pode partir (spec 045, T091). */
    static readonly DEFAULT_MAX_PIECES = 8;

    /**
     * O pedaço de cada partícula de um corpo que partiu (spec 045, T091), do dado lido (`resources.read(corpo)`): o
     * registro de cada partícula menos o da primeira (o pedaço 0 é o dela; vão de 0 ao teto menos 1). Os pedaços
     * colidem entre si e dormem cada um por si; a série de energia é a do corpo inteiro (todos os pedaços).
     */
    static piecesOf(data: Record<string, unknown> | undefined): number[] {
        const record = data?.record as ArrayLike<number> | undefined;
        if (record === undefined || record.length === 0) return [];
        const base = record[0]!;
        return Array.from(record, (r) => r - base);
    }
    /** Número de arestas (restrições de distância internas). */
    readonly edgeCount: number;
    /** Superfície desenhada como malha, se declarada (parte do corpo). */
    readonly surface: SurfaceGeometry | undefined = undefined;
    /** Algoritmo do corpo (pelo schema das partículas), ou `undefined` num corpo cru de outro schema. */
    readonly algorithm: SoftBodyAlgorithm | undefined;
    /** Número de dobradiças de flexão (spec 045, T071; 0 sem flexão). */
    readonly bendCount: number = 0;
    /** Segmentos da haste de Cosserat (spec 045, T072; 0 sem haste). */
    readonly segmentCount: number = 0;
    /**
     * A casca rígida (C26): o corpo do XPBD cujas dobradiças são mais rígidas que a inércia dos nós num subpasso de
     * referência (`SHELL_REFERENCE_DT`: α/dt² abaixo de Σ w |∇θ|² em alguma dobradiça), com até `SHELL_MAX_PARTICLES`
     * partículas e sem haste. As arestas e as dobradiças dele são resolvidas juntas pelo gradiente conjugado — no
     * Gauss-Seidel por cor a correção atravessa a malha rígida devagar.
     */
    readonly shell: boolean = false;
    /** Volumes dos tetraedros no XPBD (spec 045, T073; 0 sem eles). */
    readonly volumeCount: number = 0;
    /** Número de tetraedros (só FEM; 0 sem força elástica). */
    readonly elementCount: number = 0;
    /**
     * O passo estável do solve elástico dos tetraedros (C28; s): 0,25 h / √((λ+2μ)/ρ), com h a menor aresta de um
     * tetraedro e ρ a densidade do corpo (a massa pelo volume): a onda elástica mais rápida atravessa no máximo um
     * quarto de elemento a cada passada do solve. `Infinity` sem tetraedros ou sem massa. Vai no registro `FEMBody`
     * (`stable_dt`): o solve faz, em cada subpasso, as passadas que ele pede, com os multiplicadores acumulados.
     */
    readonly elasticStableDt: number = Infinity;
    /**
     * Os triângulos da superfície no autocontato (spec 046, T075): os da `surface` dada, ou a casca dos tetraedros; 0
     * sem nenhum (o corpo de arestas sem superfície não tem autocontato).
     */
    readonly faceCount: number = 0;
    /** A menor e a maior aresta de repouso dos triângulos (m): a espessura e a célula do autocontato. */
    readonly faceEdges: readonly [number, number] = [0, 0];

    constructor(input: SoftBodyOptions) {
        if (isRaw(input)) {
            super('SoftBody', input.schema, input.count, input.material);
            this.edgeCount = 0;
            this.algorithm = algorithmOf(input.schema);
            this.data = {
                ...this.bodyData({ ...input.data }, SoftBody.DEFAULT_MAX_SPEED, BODY_FLAG.sleeps),
                ...this.rangeData(),
                ...this.lifeData(),
            };
            return;
        }
        const options = { ...input, algorithm: softSolverOf(input) };
        // O material contra o solver escolhido (spec 045, T058).
        checkSupport('SoftBody', `corpo mole (${options.algorithm})`, options.material);
        const schema = SOFT_SCHEMAS[options.algorithm] as StructSchema | undefined;
        if (schema === undefined) {
            throw new Error(`SoftBody: algoritmo desconhecido '${options.algorithm}'`);
        }
        const count = particleCount('SoftBody', options.position);
        super('SoftBody', schema, count, options.material);
        this.algorithm = options.algorithm;
        // O corpo que pode partir (spec 045, T091): os registros dos pedaços reservados na entrada.
        if (options.algorithm !== 'MPM' && breakStrainOf(options.material) > 0) {
            const pieces = options.maxPieces ?? SoftBody.DEFAULT_MAX_PIECES;
            if (!Number.isInteger(pieces) || pieces < 1)
                throw new RangeError(`SoftBody: maxPieces ${pieces} deve ser inteiro ≥ 1.`);
            this.pieceSlots = pieces;
        }
        // Sem massa dada, num corpo de tetraedros (spec 045): a de cada nó pela densidade do material (o padrão sem ele) —
        // um quarto da massa de cada tetraedro em volta dele.
        // O corpo cinemático ou estático (spec 045, T043) não responde: as partículas ficam fixas no solver.
        const flags = motionFlags(options.motion);
        const mass =
            flags !== 0
                ? 0
                : (options.mass
                  ?? (options.tetrahedra !== undefined
                      ? lumpedMass(
                            options.position,
                            count,
                            options.tetrahedra,
                            (options.material ?? MechanicalMaterial.defaults).density,
                        )
                      : 0));
        if (typeof mass !== 'number') requireLength('SoftBody', 'mass', mass, count, 1);
        const massOf = (i: number): number => (typeof mass === 'number' ? mass : (mass[i] ?? 0));
        // O raio de contato de cada partícula contra as de outros solvers (P7): só os corpos por posição o guardam.
        // Com triângulos (os dados, ou a casca dos tetraedros), a superfície é deles e o nó tem a película (C11).
        const faced =
            (options.algorithm === 'XPBD' || options.algorithm === 'FEM')
            && (options.surface?.triangles !== undefined || options.tetrahedra !== undefined);
        const contactRadius = faced ? SoftBody.SURFACE_SKIN : SoftBody.CONTACT_RADIUS;
        for (let i = 0; i < count; i++) {
            if (massOf(i) < 0)
                throw new RangeError(
                    `SoftBody: massa deve ser ≥ 0 (partícula ${i}: ${massOf(i)}).`,
                );
        }
        const body: ParticleFields =
            options.algorithm === 'MPM'
                ? {
                      pos: vec4Of(options.position, count),
                      ...Object.fromEntries(
                          Object.entries(MPM_REST_DEFORMATION).map(([f, v]) => [
                              f,
                              repeated(v, count),
                          ]),
                      ),
                  }
                : // Predição inicial = posição: partículas fixas não passam pela predição e as restrições leem `pred`.
                  {
                      pos: vec4Of(options.position, count, (i) => {
                          const m = massOf(i);
                          return m > 0 ? 1 / m : 0;
                      }),
                      pred: vec4Of(options.position, count, () => 0),
                      // O raio de contato de cada partícula contra as de outros solvers (P7).
                      radius: new Float32Array(count).fill(contactRadius),
                  };
        if (
            options.tetrahedra !== undefined
            && options.algorithm !== 'FEM'
            && options.algorithm !== 'XPBD'
        ) {
            throw new Error(
                `SoftBody: tetrahedra são do FEM e do XPBD; o algoritmo '${options.algorithm}' não os resolve.`,
            );
        }
        // O volume no XPBD (spec 045, T073): as arestas dos tetraedros (sem as dadas) e um volume por tetraedro.
        const xpbdVolume = options.tetrahedra !== undefined && options.algorithm === 'XPBD';
        const edges =
            options.edges ?? (xpbdVolume ? tetraEdgeList(options.tetrahedra!, count) : undefined);
        if (options.edges !== undefined && options.algorithm !== 'XPBD') {
            throw new Error(
                `SoftBody: edges (restrições de distância) são do XPBD; o algoritmo '${options.algorithm}' não as resolve.`,
            );
        }
        this.edgeCount = edges === undefined ? 0 : edges.a.length;
        if (options.surface !== undefined) {
            this.surface = new SurfaceGeometry(
                options.position,
                options.surface.triangles,
                options.surface.uvs,
            );
            this.add(this.surface);
        }
        const fields =
            edges === undefined
                ? undefined
                : edgeFields(edges, options.position, count, options.material);
        if (options.bends !== undefined && options.algorithm !== 'XPBD')
            throw new Error(
                `SoftBody: bends (flexão entre triângulos) são do XPBD; o algoritmo '${options.algorithm}' não as resolve.`,
            );
        const bendData =
            options.bends === undefined
                ? undefined
                : bendFields(options.bends, options.position, count, options.material);
        if (bendData !== undefined) {
            this.bendCount = (bendData.a as Uint32Array).length;
            this.shell =
                options.rod === undefined
                && count <= SHELL_MAX_PARTICLES
                && stiffHinges(bendData, options.position, massOf);
        }
        if (options.rod !== undefined && options.algorithm !== 'XPBD')
            throw new Error(
                `SoftBody: rod (haste de Cosserat) é do XPBD; o algoritmo '${options.algorithm}' não a resolve.`,
            );
        const segments =
            options.rod === undefined
                ? undefined
                : rodFields(options.rod, options.position, count, options.material);
        if (segments !== undefined) this.segmentCount = (segments.i as Uint32Array).length;
        const volumes = xpbdVolume
            ? volumeFields(options.tetrahedra!, options.position, count, options.material)
            : undefined;
        if (volumes !== undefined) {
            this.volumeCount = (volumes.a as Uint32Array).length;
        }
        const elements =
            options.tetrahedra === undefined || options.algorithm !== 'FEM'
                ? undefined
                : elementFields(
                      options.tetrahedra,
                      options.position,
                      count,
                      elasticOf(options.elastic, options.material),
                      options.material,
                  );
        if (elements !== undefined) {
            this.elementCount = (elements.i0 as Uint32Array).length;
            this.elasticStableDt = elasticStableDt(
                options.tetrahedra!,
                options.position,
                count,
                massOf,
                elasticOf(options.elastic, options.material),
            );
        }
        // Os triângulos do autocontato: os da superfície dada, ou a casca dos tetraedros.
        const triangles =
            options.surface?.triangles
            ?? (options.tetrahedra === undefined
                ? undefined
                : tetraShell(options.tetrahedra, options.position));
        const faces =
            triangles === undefined || (options.algorithm !== 'XPBD' && options.algorithm !== 'FEM')
                ? undefined
                : faceFields(triangles, count);
        if (faces !== undefined && triangles !== undefined) {
            this.faceCount = (faces.a as Uint32Array).length;
            this.faceEdges = edgeRange(triangles, options.position);
        }
        // O cinemático (spec 045, T049): as partículas seguem o alvo do autor (`moveTo`) pela predição comum do XPBD e
        // do FEM.
        let locals: Float32Array | undefined;
        if (options.motion === 'kinematic') {
            if (options.algorithm === 'MPM')
                throw new Error(
                    "SoftBody: o corpo cinemático é do XPBD e do FEM (motion: 'kinematic' no MPM não se move pela grade).",
                );
            locals = this.makeKinematic(options.position);
        }
        this.data = {
            ...this.bodyData(
                body,
                softMaxSpeed(options.maxSpeed),
                flags | (options.sleeps === false ? 0 : BODY_FLAG.sleeps),
            ),
            ...this.lifeData(),
            ...(locals === undefined ? {} : { locals: { local: locals } }),
            ...(fields === undefined ? {} : { edges: fields }),
            ...(bendData === undefined ? {} : { bends: bendData }),
            ...(segments === undefined ? {} : { segments }),
            ...(volumes === undefined ? {} : { volumes }),
            ...(faces === undefined ? {} : { faces }),
            ...(elements === undefined
                ? {}
                : {
                      elements,
                      femBody: {
                          first_element: [0],
                          element_count: [this.elementCount],
                          // As cores vêm da GPU, na entrada do corpo (spec 045, T074).
                          colors: [0],
                          stable_dt: [
                              Number.isFinite(this.elasticStableDt) ? this.elasticStableDt : 0,
                          ],
                      },
                  }),
            ...this.rangeData(),
        };
    }

    /** O maior trecho de restrições do corpo (os blocos da energia o cobrem). */
    private get constraintCount(): number {
        return Math.max(
            this.edgeCount,
            this.elementCount,
            this.bendCount,
            this.volumeCount,
            this.segmentCount,
        );
    }

    /** Blocos da energia do corpo (um grupo da GPU por bloco). */
    get energyChunks(): number {
        return softEnergyChunks(this.count, this.constraintCount);
    }

    /** A faixa e os blocos da série de energia (`energyRange`), num corpo de um dos três algoritmos. */
    private rangeData(): Pick<SoftBodyData, 'range' | 'chunks'> {
        if (this.algorithm === undefined) return {};
        // As arestas do XPBD ou, no FEM, os tetraedros (a energia elástica soma uns ou outros, pelo algoritmo).
        const data = this.energyRange(
            SOFT_ENERGY_ALGORITHM[this.algorithm],
            Math.max(this.edgeCount, this.elementCount),
            0,
            this.bendCount,
            0,
            this.segmentCount,
            this.volumeCount,
            0,
        );
        // Os registros dos pedaços (T091).
        return data.range === undefined
            ? data
            : {
                  ...data,
                  range: { ...data.range, pieces: [this.pieceSlots], shell: [this.shell ? 1 : 0] },
              };
    }

    /** O dado da vida das partículas no MPM (todas vivas; spec 047, T004); vazio nos outros algoritmos. */
    private lifeData(): Pick<SoftBodyData, 'life'> {
        return this.particleSchema === MPMSoftSchema ? { life: particleLifeData(this.count) } : {};
    }

    /**
     * Partículas e, com arestas, a faixa de restrições de distância (enviadas só na inserção); num corpo de um dos três
     * algoritmos, a faixa do corpo (`SoftBodyRange`) e os blocos da energia (`SoftBodyChunk`), enviados na inserção, a
     * soma de cada bloco (`SoftBodyPartial`) e a série temporal da energia (spec 037: o canal `SoftBodyEnergy`, de 8
     * fatias, no mesmo slot da faixa) — as duas últimas alocadas só quando um `EnergyMeter` as pede.
     */
    override getDescriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [
            this.bodyDescriptor(),
            this.recordDescriptor(),
            ...this.sleepDescriptors(),
            ...this.kinematicDescriptors(),
            // A vida de cada partícula do MPM (spec 047, T004): o programa do MPM é o mesmo do fluido, que a tem.
            ...(this.particleSchema === MPMSoftSchema
                ? [particleLifeDescriptor(MPMSoftSchema, this.count)]
                : []),
        ];
        if (this.edgeCount > 0)
            out.push({
                id: 'edges',
                role: 'storage-ro',
                schema: DistanceConstraint.schema,
                storage: 'pool',
                upload: 'initial',
                count: this.edgeCount,
                slotRefs: { i: 'self:body', j: 'self:body' },
            });
        if (this.bendCount > 0)
            out.push({
                id: 'bends',
                role: 'storage-ro',
                schema: BendingConstraintSchema,
                storage: 'pool',
                upload: 'initial',
                count: this.bendCount,
                slotRefs: { a: 'self:body', b: 'self:body', c: 'self:body', d: 'self:body' },
            });
        if (this.volumeCount > 0)
            out.push({
                id: 'volumes',
                role: 'storage-ro',
                schema: VolumeConstraintSchema,
                storage: 'pool',
                upload: 'initial',
                count: this.volumeCount,
                slotRefs: { a: 'self:body', b: 'self:body', c: 'self:body', d: 'self:body' },
            });
        if (this.segmentCount > 0)
            out.push(
                {
                    id: 'segments',
                    role: 'storage-rw',
                    schema: RodSegmentSchema,
                    storage: 'pool',
                    upload: 'initial',
                    count: this.segmentCount,
                    slotRefs: { i: 'self:body', j: 'self:body' },
                },
                {
                    id: 'scratch',
                    role: 'storage-rw',
                    schema: RodScratchSchema,
                    storage: 'pool',
                    upload: 'never',
                    count: this.segmentCount * ROD_SCRATCH_PER_SEGMENT,
                },
            );
        // O rascunho do gradiente conjugado da casca (C26): cinco vetores por restrição (as arestas e as dobradiças; o
        // `SHELL_STRIDE` de `shell_solve.wgsl`).
        else if (this.shell)
            out.push({
                id: 'scratch',
                role: 'storage-rw',
                schema: RodScratchSchema,
                storage: 'pool',
                upload: 'never',
                count: 5 * (this.edgeCount + this.bendCount),
            });
        if (this.faceCount > 0)
            out.push({
                id: 'faces',
                role: 'storage-ro',
                schema: this.algorithm === 'FEM' ? FEMFaceSchema : XPBDFaceSchema,
                storage: 'pool',
                upload: 'initial',
                count: this.faceCount,
                slotRefs: { a: 'self:body', b: 'self:body', c: 'self:body' },
            });
        if (this.elementCount > 0)
            out.push(
                {
                    id: 'elements',
                    role: 'storage-ro',
                    schema: FEMElementSchema,
                    storage: 'pool',
                    upload: 'initial',
                    count: this.elementCount,
                    slotRefs: {
                        i0: 'self:body',
                        i1: 'self:body',
                        i2: 'self:body',
                        i3: 'self:body',
                    },
                },
                {
                    id: 'femBody',
                    role: 'storage-ro',
                    schema: FEMBodySchema,
                    storage: 'pool',
                    upload: 'initial',
                    count: 1,
                    slotRefs: { first_element: 'self:elements' },
                },
            );
        if (this.algorithm === undefined) return out;
        out.push(
            ...this.energyDescriptors(this.constraintCount, {
                ...(this.edgeCount > 0
                    ? { first_edge: 'self:edges' as const }
                    : this.elementCount > 0
                      ? { first_edge: 'self:elements' as const }
                      : {}),
                ...(this.bendCount > 0 ? { first_bend: 'self:bends' as const } : {}),
                ...(this.segmentCount > 0
                    ? {
                          first_segment: 'self:segments' as const,
                          first_scratch: 'self:scratch' as const,
                      }
                    : this.shell
                      ? { first_scratch: 'self:scratch' as const }
                      : {}),
                ...(this.volumeCount > 0 ? { first_volume: 'self:volumes' as const } : {}),
            }),
        );
        return out;
    }
}

/**
 * Tetraedros por campo no layout de `FEMElement`, validados contra as `count` partículas: as linhas da inversa da
 * matriz de repouso, o volume, os parâmetros de Lamé do material e a cor (os da mesma cor não compartilham nó), em
 * ordem de cor.
 */
/**
 * O material elástico dos tetraedros: o que as opções dão; o que falta, do material mecânico do corpo (spec 045); sem
 * ele, os padrões de `elementFields`.
 */
function elasticOf(
    elastic: SoftBodyElastic | undefined,
    material: MechanicalMaterial | undefined,
): SoftBodyElastic {
    if (material === undefined) return elastic ?? {};
    const m = material.options();
    return {
        youngModulus: elastic?.youngModulus ?? m.youngModulus,
        poissonRatio: elastic?.poissonRatio ?? m.poissonRatio,
    };
}

/**
 * O passo estável do solve elástico de um corpo de tetraedros (C28): 0,25 h / √((λ+2μ)/ρ) no menor elemento, com ρ a
 * massa do corpo pelo volume dele. `Infinity` sem massa.
 */
function elasticStableDt(
    tetrahedra: ArrayLike<number>,
    position: ParticlePositions,
    count: number,
    massOf: (i: number) => number,
    elastic: SoftBodyElastic,
): number {
    const young = elastic.youngModulus ?? 12_500;
    const poisson = elastic.poissonRatio ?? 0.25;
    const mu = young / (2 * (1 + poisson));
    const lambda = (young * poisson) / ((1 + poisson) * (1 - 2 * poisson));
    let mass = 0;
    for (let i = 0; i < count; i++) mass += massOf(i);
    let volume = 0;
    let shortest = Infinity;
    const at = (i: number, a: number): number => position[i * 3 + a]!;
    for (let k = 0; k + 3 < tetrahedra.length; k += 4) {
        const ids = [0, 1, 2, 3].map((c) => tetrahedra[k + c]!);
        const d = [1, 2, 3].map((c) => [0, 1, 2].map((a) => at(ids[c]!, a) - at(ids[0]!, a)));
        volume +=
            Math.abs(
                d[0]![0]! * (d[1]![1]! * d[2]![2]! - d[1]![2]! * d[2]![1]!)
                    - d[0]![1]! * (d[1]![0]! * d[2]![2]! - d[1]![2]! * d[2]![0]!)
                    + d[0]![2]! * (d[1]![0]! * d[2]![1]! - d[1]![1]! * d[2]![0]!),
            ) / 6;
        for (let a = 0; a < 4; a++)
            for (let b = a + 1; b < 4; b++)
                shortest = Math.min(
                    shortest,
                    Math.hypot(
                        at(ids[a]!, 0) - at(ids[b]!, 0),
                        at(ids[a]!, 1) - at(ids[b]!, 1),
                        at(ids[a]!, 2) - at(ids[b]!, 2),
                    ),
                );
    }
    if (!(mass > 0) || !(volume > 0) || !(shortest > 0)) return Infinity;
    return (0.25 * shortest) / Math.sqrt((lambda + 2 * mu) / (mass / volume));
}

/** O subpasso de referência da casca rígida (C26; s): o do XPBD no passo de 60 Hz com os 8 subpassos dele. */
const SHELL_REFERENCE_DT = 1 / 480;
/** O teto das partículas de uma casca (`SHELL_MAX_PARTICLES` de `shell_solve.wgsl`: a soma na memória do grupo). */
const SHELL_MAX_PARTICLES = 1024;

/**
 * Alguma dobradiça mais rígida que a inércia dos nós dela no subpasso de referência (C26): a complacência dividida por
 * dt² abaixo da massa generalizada Σ w |∇θ|² (o gradiente do ângulo na forma de repouso).
 */
function stiffHinges(
    bends: ParticleFields,
    position: ParticlePositions,
    massOf: (i: number) => number,
): boolean {
    const ids = ['a', 'b', 'c', 'd'].map((k) => bends[k] as Uint32Array);
    const compliance = bends['compliance'] as Float32Array;
    const at = (i: number): [number, number, number] => [
        position[3 * i]!,
        position[3 * i + 1]!,
        position[3 * i + 2]!,
    ];
    const sub = (u: number[], v: number[]): number[] => [
        u[0]! - v[0]!,
        u[1]! - v[1]!,
        u[2]! - v[2]!,
    ];
    const cross = (u: number[], v: number[]): number[] => [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
    ];
    const dot = (u: number[], v: number[]): number => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
    const inverse = (i: number): number => {
        const m = massOf(i);
        return m > 0 ? 1 / m : 0;
    };
    for (let k = 0; k < compliance.length; k++) {
        const [a, b, c, d] = ids.map((v) => v[k]!) as [number, number, number, number];
        const [xa, xb, xc, xd] = [a, b, c, d].map(at);
        const e = sub(xd!, xc!);
        const el = Math.sqrt(dot(e, e));
        const n1 = cross(sub(xc!, xa!), sub(xd!, xa!));
        const n2 = cross(sub(xd!, xb!), sub(xc!, xb!));
        const q1 = dot(n1, n1);
        const q2 = dot(n2, n2);
        if (el < 1e-8 || q1 < 1e-20 || q2 < 1e-20) continue;
        const m1 = n1.map((v) => v / q1);
        const m2 = n2.map((v) => v / q2);
        const ga = m1.map((v) => -el * v);
        const gb = m2.map((v) => -el * v);
        const gc = m1.map(
            (v, j) => -(dot(sub(xa!, xd!), e) / el) * v - (dot(sub(xb!, xd!), e) / el) * m2[j]!,
        );
        const gd = [0, 1, 2].map((j) => -(ga[j]! + gb[j]! + gc[j]!));
        const w =
            inverse(a) * dot(ga, ga)
            + inverse(b) * dot(gb, gb)
            + inverse(c) * dot(gc, gc)
            + inverse(d) * dot(gd, gd);
        if (compliance[k]! / SHELL_REFERENCE_DT ** 2 < w) return true;
    }
    return false;
}

/** A massa de cada nó de um corpo de tetraedros de densidade `density`: um quarto da massa de cada tetraedro dele. */
function lumpedMass(
    position: ParticlePositions,
    count: number,
    tetrahedra: ArrayLike<number>,
    density: number,
): Float64Array {
    const mass = new Float64Array(count);
    for (let k = 0; k + 3 < tetrahedra.length; k += 4) {
        const ids = [0, 1, 2, 3].map((c) => tetrahedra[k + c]!);
        if (ids.some((v) => !Number.isInteger(v) || v < 0 || v >= count)) continue;
        const d = [1, 2, 3].map((c) =>
            [0, 1, 2].map((a) => position[ids[c]! * 3 + a]! - position[ids[0]! * 3 + a]!),
        );
        const volume =
            Math.abs(
                d[0]![0]! * (d[1]![1]! * d[2]![2]! - d[1]![2]! * d[2]![1]!)
                    - d[0]![1]! * (d[1]![0]! * d[2]![2]! - d[1]![2]! * d[2]![0]!)
                    + d[0]![2]! * (d[1]![0]! * d[2]![1]! - d[1]![1]! * d[2]![0]!),
            ) / 6;
        for (const v of ids) mass[v]! += (density * volume) / 4;
    }
    return mass;
}

function elementFields(
    tetrahedra: ArrayLike<number>,
    position: ParticlePositions,
    count: number,
    elastic: SoftBodyElastic = {},
    material?: MechanicalMaterial,
): ParticleFields {
    if (tetrahedra.length < 4 || tetrahedra.length % 4 !== 0) {
        throw new RangeError(
            `SoftBody: tetrahedra tem ${tetrahedra.length} índices (4 por tetraedro, ao menos um).`,
        );
    }
    const young = elastic.youngModulus ?? 12_500;
    const poisson = elastic.poissonRatio ?? 0.25;
    if (!(young > 0)) throw new RangeError(`SoftBody: youngModulus ${young} deve ser > 0.`);
    if (!(poisson > 0 && poisson < 0.5))
        throw new RangeError(`SoftBody: poissonRatio ${poisson} fora de (0; 0,5).`);
    const mu = young / (2 * (1 + poisson));
    const lambda = (young * poisson) / ((1 + poisson) * (1 - 2 * poisson));
    const n = tetrahedra.length / 4;
    const nodes = [0, 1, 2, 3].map(() => new Uint32Array(n));
    const q = [0, 1, 2].map(() => new Float32Array(n * 4));
    const at = (i: number): [number, number, number] => [
        position[i * 3]!,
        position[i * 3 + 1]!,
        position[i * 3 + 2]!,
    ];
    const minus = (a: readonly number[], b: readonly number[]): [number, number, number] => [
        a[0]! - b[0]!,
        a[1]! - b[1]!,
        a[2]! - b[2]!,
    ];
    const cross = (a: readonly number[], b: readonly number[]): [number, number, number] => [
        a[1]! * b[2]! - a[2]! * b[1]!,
        a[2]! * b[0]! - a[0]! * b[2]!,
        a[0]! * b[1]! - a[1]! * b[0]!,
    ];
    for (let k = 0; k < n; k++) {
        const ids = [0, 1, 2, 3].map((c) => tetrahedra[k * 4 + c]!);
        ids.forEach((v, c) => {
            if (!Number.isInteger(v) || v < 0 || v >= count) {
                throw new RangeError(
                    `SoftBody: tetrahedra[${k * 4 + c}] = ${v} fora das ${count} partículas do corpo.`,
                );
            }
        });
        const volumeOf = (i: readonly number[]): number => {
            const [d1, d2, d3] = [1, 2, 3].map((c) => minus(at(i[c]!), at(i[0]!)));
            const c23 = cross(d2!, d3!);
            return d1![0] * c23[0] + d1![1] * c23[1] + d1![2] * c23[2];
        };
        // Orientação invertida: troca dois nós (o volume com sinal passa a positivo).
        if (volumeOf(ids) < 0) [ids[1], ids[2]] = [ids[2]!, ids[1]!];
        const det = volumeOf(ids);
        if (!(det > 1e-18)) {
            throw new RangeError(`SoftBody: o tetraedro ${k} tem volume zero (nós coplanares).`);
        }
        const [d1, d2, d3] = [1, 2, 3].map((c) => minus(at(ids[c]!), at(ids[0]!)));
        // As linhas da inversa de [d1 d2 d3]: (d2 × d3, d3 × d1, d1 × d2) / det.
        const rows = [cross(d2!, d3!), cross(d3!, d1!), cross(d1!, d2!)];
        for (let c = 0; c < 4; c++) nodes[c]![k] = ids[c]!;
        for (let r = 0; r < 3; r++)
            q[r]!.set([rows[r]![0] / det, rows[r]![1] / det, rows[r]![2] / det, 0], k * 4);
        q[0]![k * 4 + 3] = det / 6;
        q[1]![k * 4 + 3] = mu;
        q[2]![k * 4 + 3] = lambda;
    }
    // Sem cor: a coloração e a ordem por cor são da GPU, na entrada do corpo (spec 045, T074). O escoamento e o
    // endurecimento do material (spec 045, T082); o estado plástico parte de zero.
    return {
        i0: nodes[0]!,
        i1: nodes[1]!,
        i2: nodes[2]!,
        i3: nodes[3]!,
        q0: q[0]!,
        q1: q[1]!,
        q2: q[2]!,
        color: new Uint32Array(n),
        yield_stress: new Float32Array(n).fill(material?.data.yield_stress ?? 0),
        hardening: new Float32Array(n).fill(material?.data.hardening ?? 0),
        break_strain: new Float32Array(n).fill(breakStrainOf(material)),
    };
}

/** Arestas por campo no layout de `DistanceConstraint`, validadas contra as `count` partículas. */
/** Os triângulos do autocontato no layout das faces (`a`, `b`, `c` locais; a C2 os resolve na faixa do corpo). */
function faceFields(triangles: ArrayLike<number>, count: number): ParticleFields {
    if (triangles.length % 3 !== 0)
        throw new RangeError(
            `SoftBody: os triângulos têm ${triangles.length} índices (3 por triângulo).`,
        );
    const n = triangles.length / 3;
    const a = new Uint32Array(n);
    const b = new Uint32Array(n);
    const c = new Uint32Array(n);
    for (let t = 0; t < n; t++) {
        const [i, j, k] = [triangles[3 * t]!, triangles[3 * t + 1]!, triangles[3 * t + 2]!];
        for (const v of [i, j, k])
            if (!Number.isInteger(v) || v < 0 || v >= count)
                throw new RangeError(
                    `SoftBody: triângulo ${t} com a partícula ${v} fora de [0, ${count}).`,
                );
        a[t] = i;
        b[t] = j;
        c[t] = k;
    }
    return { a, b, c, _pad0: new Uint32Array(n) };
}

/**
 * A casca de uma malha de tetraedros: as faces que só um tetraedro tem, viradas para fora (o quarto nó dele atrás da
 * face). Na criação do corpo, sobre os índices e as posições dados pelo autor (como as arestas e as cores).
 */
function tetraShell(tetrahedra: ArrayLike<number>, position: ArrayLike<number>): number[] {
    const faces = new Map<string, { tri: [number, number, number]; out: number; count: number }>();
    for (let t = 0; t + 3 < tetrahedra.length; t += 4) {
        const v = [tetrahedra[t]!, tetrahedra[t + 1]!, tetrahedra[t + 2]!, tetrahedra[t + 3]!];
        // As quatro faces, cada uma com o nó que fica fora dela.
        for (const [i, j, k, o] of [
            [0, 1, 2, 3],
            [0, 1, 3, 2],
            [0, 2, 3, 1],
            [1, 2, 3, 0],
        ] as const) {
            const tri: [number, number, number] = [v[i]!, v[j]!, v[k]!];
            const key = [...tri].sort((x, y) => x - y).join(',');
            const seen = faces.get(key);
            if (seen === undefined) faces.set(key, { tri, out: v[o]!, count: 1 });
            else seen.count++;
        }
    }
    const p = (i: number): [number, number, number] => [
        position[3 * i]!,
        position[3 * i + 1]!,
        position[3 * i + 2]!,
    ];
    const out: number[] = [];
    for (const { tri, out: back, count } of faces.values()) {
        if (count !== 1) continue;
        const [a, b, c] = [p(tri[0]), p(tri[1]), p(tri[2])];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const n = [
            u[1]! * w[2]! - u[2]! * w[1]!,
            u[2]! * w[0]! - u[0]! * w[2]!,
            u[0]! * w[1]! - u[1]! * w[0]!,
        ];
        const d = p(back);
        // O nó de dentro do tetraedro fica atrás da face: senão, a face vira.
        const behind = n[0]! * (d[0] - a[0]) + n[1]! * (d[1] - a[1]) + n[2]! * (d[2] - a[2]) < 0;
        out.push(...(behind ? tri : [tri[0], tri[2], tri[1]]));
    }
    return out;
}

/** A menor e a maior aresta de repouso dos triângulos. */
function edgeRange(triangles: ArrayLike<number>, position: ArrayLike<number>): [number, number] {
    let lo = Infinity;
    let hi = 0;
    const p = (i: number): [number, number, number] => [
        position[3 * i]!,
        position[3 * i + 1]!,
        position[3 * i + 2]!,
    ];
    for (let t = 0; t + 2 < triangles.length; t += 3) {
        const v = [p(triangles[t]!), p(triangles[t + 1]!), p(triangles[t + 2]!)];
        for (let k = 0; k < 3; k++) {
            const [x, y] = [v[k]!, v[(k + 1) % 3]!];
            const len = Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
            lo = Math.min(lo, len);
            hi = Math.max(hi, len);
        }
    }
    return [Number.isFinite(lo) ? lo : 0, hi];
}

function edgeFields(
    edges: SoftBodyEdges,
    position: ParticlePositions,
    count: number,
    material?: MechanicalMaterial,
): ParticleFields {
    const e = edges.a.length;
    if (e < 1) throw new RangeError('SoftBody: edges sem arestas (a vazio).');
    requireLength('SoftBody', 'edges.b', edges.b, e, 1);
    if (edges.restLength !== undefined)
        requireLength('SoftBody', 'edges.restLength', edges.restLength, e, 1);
    const compliance = edges.compliance ?? 0;
    if (typeof compliance !== 'number')
        requireLength('SoftBody', 'edges.compliance', compliance, e, 1);
    const i = new Uint32Array(e);
    const j = new Uint32Array(e);
    const rest = new Float32Array(e);
    const comp = new Float32Array(e);
    for (let k = 0; k < e; k++) {
        const a = edges.a[k]!;
        const b = edges.b[k]!;
        for (const [name, v] of [
            ['a', a],
            ['b', b],
        ] as const) {
            if (!Number.isInteger(v) || v < 0 || v >= count) {
                throw new RangeError(
                    `SoftBody: edges.${name}[${k}] = ${v} fora das ${count} partículas do corpo.`,
                );
            }
        }
        i[k] = a;
        j[k] = b;
        rest[k] =
            edges.restLength?.[k]
            ?? Math.hypot(
                position[b * 3]! - position[a * 3]!,
                position[b * 3 + 1]! - position[a * 3 + 1]!,
                position[b * 3 + 2]! - position[a * 3 + 2]!,
            );
        // Sem compliance dada, com material (spec 045): a de uma barra do material com o comprimento de repouso da
        // aresta e seção de um espaçamento ao quadrado — α = L / (E A) = 1 / (E L).
        comp[k] =
            edges.compliance === undefined && material !== undefined && rest[k]! > 0
                ? 1 / (material.options().youngModulus * rest[k]!)
                : typeof compliance === 'number'
                  ? compliance
                  : compliance[k]!;
    }
    // Sem cor: a coloração e a ordem por cor são da GPU, na entrada do corpo (spec 045, T074). A deformação de ruptura
    // do material (T089).
    return {
        i,
        j,
        rest_length: rest,
        compliance: comp,
        color: new Uint32Array(e),
        break_strain: new Float32Array(e).fill(breakStrainOf(material)),
    };
}

/**
 * As dobradiças por campo no layout de `BendingConstraint` (spec 045, T071), validadas contra as `count` partículas: o
 * ângulo de repouso (o das posições, se não dado), a complacência e a cor (gulosa: as da mesma cor não compartilham
 * partícula; até `XPBD_BEND_COLORS`), em ordem de cor.
 */
function bendFields(
    bends: SoftBodyBends,
    position: ParticlePositions,
    count: number,
    material?: MechanicalMaterial,
): ParticleFields {
    const n = bends.a.length;
    if (n < 1) throw new RangeError('SoftBody: bends sem dobradiças (a vazio).');
    for (const name of ['b', 'c', 'd'] as const)
        requireLength('SoftBody', `bends.${name}`, bends[name], n, 1);
    if (bends.restAngle !== undefined)
        requireLength('SoftBody', 'bends.restAngle', bends.restAngle, n, 1);
    if (typeof bends.compliance !== 'number')
        requireLength('SoftBody', 'bends.compliance', bends.compliance, n, 1);
    const at = (i: number): [number, number, number] => [
        position[3 * i]!,
        position[3 * i + 1]!,
        position[3 * i + 2]!,
    ];
    const ids = {
        a: new Uint32Array(n),
        b: new Uint32Array(n),
        c: new Uint32Array(n),
        d: new Uint32Array(n),
    };
    const rest = new Float32Array(n);
    const comp = new Float32Array(n);
    const color = new Uint32Array(n);
    // Os comprimentos de repouso dos pares da dobradiça (a ruptura, T089).
    const pairs = {
        cd: ['c', 'd'],
        ac: ['a', 'c'],
        ad: ['a', 'd'],
        bc: ['b', 'c'],
        bd: ['b', 'd'],
    } as const;
    const restPairs = Object.fromEntries(
        Object.keys(pairs).map((k) => [`rest_${k}`, new Float32Array(n)]),
    ) as Record<string, Float32Array>;
    for (let k = 0; k < n; k++) {
        for (const name of ['a', 'b', 'c', 'd'] as const) {
            const v = bends[name][k]!;
            if (!Number.isInteger(v) || v < 0 || v >= count)
                throw new RangeError(
                    `SoftBody: bends.${name}[${k}] = ${v} fora das ${count} partículas do corpo.`,
                );
            ids[name][k] = v;
        }
        const four = [ids.a[k]!, ids.b[k]!, ids.c[k]!, ids.d[k]!];
        if (new Set(four).size !== 4)
            throw new RangeError(
                `SoftBody: a dobradiça ${k} repete partícula (${four.join(', ')}).`,
            );
        rest[k] =
            bends.restAngle?.[k]
            ?? dihedralAngle(at(four[0]!), at(four[1]!), at(four[2]!), at(four[3]!));
        const c = typeof bends.compliance === 'number' ? bends.compliance : bends.compliance[k]!;
        if (!(c >= 0))
            throw new RangeError(`SoftBody: bends.compliance[${k}] = ${c} deve ser ≥ 0.`);
        comp[k] = c;
        for (const [key, [p, q]] of Object.entries(pairs)) {
            const u = at(ids[p][k]!);
            const v = at(ids[q][k]!);
            restPairs[`rest_${key}`]![k] = Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
        }
    }
    // Sem cor: a coloração e a ordem por cor são da GPU, na entrada do corpo (spec 045, T074).
    return {
        a: ids.a,
        b: ids.b,
        c: ids.c,
        d: ids.d,
        rest_angle: rest,
        compliance: comp,
        color,
        break_strain: new Float32Array(n).fill(breakStrainOf(material)),
        ...restPairs,
    };
}

/**
 * Os segmentos da haste por campo no layout de `RodSegment` (spec 045, T072), validados contra as `count` partículas:
 * os referenciais iniciais pelo transporte paralelo ao longo da cadeia (sem torção) e o vetor de Darboux de repouso de
 * cada junta (o da forma inicial).
 */
function rodFields(
    rod: SoftBodyRod,
    position: ParticlePositions,
    count: number,
    material?: MechanicalMaterial,
): ParticleFields {
    const chain = Array.from(rod.chain);
    const n = chain.length - 1;
    if (n < 1) throw new RangeError('SoftBody: rod.chain precisa de ao menos duas partículas.');
    for (const [k, v] of chain.entries())
        if (!Number.isInteger(v) || v < 0 || v >= count)
            throw new RangeError(
                `SoftBody: rod.chain[${k}] = ${v} fora das ${count} partículas do corpo.`,
            );
    requireLength('SoftBody', 'rod.inertia', rod.inertia, n, 3);
    requireLength('SoftBody', 'rod.stretch', rod.stretch, n, 3);
    if (rod.bend !== undefined) requireLength('SoftBody', 'rod.bend', rod.bend, n - 1, 3);
    const points = chain.flatMap((i) => [
        position[3 * i]!,
        position[3 * i + 1]!,
        position[3 * i + 2]!,
    ]);
    const length = (k: number): number =>
        Math.hypot(
            points[3 * k + 3]! - points[3 * k]!,
            points[3 * k + 4]! - points[3 * k + 1]!,
            points[3 * k + 5]! - points[3 * k + 2]!,
        );
    for (let k = 0; k < n; k++)
        if (!(length(k) > 0))
            throw new RangeError(`SoftBody: o segmento ${k} da haste tem comprimento zero.`);
    const { frames, darboux } = rodFrames(points);
    const vec4 = (f: (k: number) => readonly number[]): Float32Array => {
        const out = new Float32Array(4 * n);
        for (let k = 0; k < n; k++) out.set(f(k), 4 * k);
        return out;
    };
    const triple = (src: ArrayLike<number>, k: number): number[] => [
        src[3 * k]!,
        src[3 * k + 1]!,
        src[3 * k + 2]!,
        0,
    ];
    const frame = vec4((k) => frames[k]!);
    return {
        q: frame,
        pred: frame.slice(),
        omega: new Float32Array(4 * n),
        inertia: vec4((k) => triple(rod.inertia, k)),
        rest: vec4((k) => darboux[k] ?? [0, 0, 0, 1]),
        stretch: vec4((k) => triple(rod.stretch, k)),
        bend: vec4((k) =>
            rod.bend === undefined || k === n - 1 ? [0, 0, 0, 0] : triple(rod.bend, k),
        ),
        lambda_s: new Float32Array(4 * n),
        lambda_b: new Float32Array(4 * n),
        i: Uint32Array.from({ length: n }, (_, k) => chain[k]!),
        j: Uint32Array.from({ length: n }, (_, k) => chain[k + 1]!),
        has_next: Uint32Array.from({ length: n }, (_, k) =>
            rod.bend !== undefined && k < n - 1 ? 1 : 0,
        ),
        rest_length: Float32Array.from({ length: n }, (_, k) => length(k)),
        break_strain: new Float32Array(n).fill(breakStrainOf(material)),
    };
}

/** As arestas dos tetraedros, sem repetir (o XPBD de volume: a forma pelas distâncias, o volume pelos tetraedros). */
function tetraEdgeList(tetrahedra: ArrayLike<number>, count: number): SoftBodyEdges {
    const seen = new Set<number>();
    const a: number[] = [];
    const b: number[] = [];
    for (let k = 0; k + 3 < tetrahedra.length; k += 4)
        for (let i = 0; i < 4; i++)
            for (let j = i + 1; j < 4; j++) {
                const p = Math.min(tetrahedra[k + i]!, tetrahedra[k + j]!);
                const q = Math.max(tetrahedra[k + i]!, tetrahedra[k + j]!);
                if (seen.has(p * count + q)) continue;
                seen.add(p * count + q);
                a.push(p);
                b.push(q);
            }
    return { a, b };
}

/** Os seis pares de nós de um tetraedro (`VolumeConstraint.rest_*`), pelos cantos a, b, c, d. */
const VOLUME_PAIRS = [
    ['rest_ab', 0, 1],
    ['rest_ac', 0, 2],
    ['rest_ad', 0, 3],
    ['rest_bc', 1, 2],
    ['rest_bd', 1, 3],
    ['rest_cd', 2, 3],
] as const;

/**
 * Os volumes dos tetraedros no layout de `VolumeConstraint` (spec 045, T073), validados contra as `count` partículas:
 * o volume de repouso com sinal, a complacência da compressão do material V₀/K (K = E / 3(1 − 2ν); 0 se
 * incompressível) e a cor (a dos tetraedros do FEM), em ordem de cor.
 */
function volumeFields(
    tetrahedra: ArrayLike<number>,
    position: ParticlePositions,
    count: number,
    material: MechanicalMaterial | undefined,
): ParticleFields {
    if (tetrahedra.length < 4 || tetrahedra.length % 4 !== 0)
        throw new RangeError(
            `SoftBody: tetrahedra tem ${tetrahedra.length} índices (4 por tetraedro, ao menos um).`,
        );
    const n = tetrahedra.length / 4;
    const m = (material ?? MechanicalMaterial.defaults).options();
    const bulk = m.poissonRatio >= 0.5 ? Infinity : m.youngModulus / (3 * (1 - 2 * m.poissonRatio));
    const nodes = [0, 1, 2, 3].map(() => new Uint32Array(n));
    const rest = new Float32Array(n);
    const comp = new Float32Array(n);
    const restPairs = Object.fromEntries(
        VOLUME_PAIRS.map(([key]) => [key, new Float32Array(n)]),
    ) as Record<string, Float32Array>;
    const at = (i: number): [number, number, number] => [
        position[3 * i]!,
        position[3 * i + 1]!,
        position[3 * i + 2]!,
    ];
    for (let k = 0; k < n; k++) {
        for (let c = 0; c < 4; c++) {
            const v = tetrahedra[4 * k + c]!;
            if (!Number.isInteger(v) || v < 0 || v >= count)
                throw new RangeError(
                    `SoftBody: tetrahedra[${4 * k + c}] = ${v} fora das ${count} partículas do corpo.`,
                );
            nodes[c]![k] = v;
        }
        const [a, b, c, d] = [0, 1, 2, 3].map((q) => at(nodes[q]![k]!));
        const ab = [b![0] - a![0], b![1] - a![1], b![2] - a![2]] as const;
        const ac = [c![0] - a![0], c![1] - a![1], c![2] - a![2]] as const;
        const ad = [d![0] - a![0], d![1] - a![1], d![2] - a![2]] as const;
        const volume =
            (ab[0] * (ac[1] * ad[2] - ac[2] * ad[1])
                + ab[1] * (ac[2] * ad[0] - ac[0] * ad[2])
                + ab[2] * (ac[0] * ad[1] - ac[1] * ad[0]))
            / 6;
        if (volume === 0) throw new RangeError(`SoftBody: o tetraedro ${k} tem volume zero.`);
        rest[k] = volume;
        // Os comprimentos de repouso dos seis pares (a ruptura, T089).
        const corners = [a!, b!, c!, d!];
        for (const [key, p, q] of VOLUME_PAIRS)
            restPairs[key]![k] = Math.hypot(
                corners[p]![0] - corners[q]![0],
                corners[p]![1] - corners[q]![1],
                corners[p]![2] - corners[q]![2],
            );
        comp[k] = Number.isFinite(bulk) ? Math.abs(volume) / bulk : 0;
    }
    // Sem cor: a coloração e a ordem por cor são da GPU, na entrada do corpo (spec 045, T074).
    return {
        a: nodes[0]!,
        b: nodes[1]!,
        c: nodes[2]!,
        d: nodes[3]!,
        rest_volume: rest,
        compliance: comp,
        color: new Uint32Array(n),
        break_strain: new Float32Array(n).fill(breakStrainOf(material)),
        ...restPairs,
    };
}

/** A maior velocidade declarada no registro (0: sem limite). */
function softMaxSpeed(maxSpeed: number | undefined): number {
    const v = maxSpeed ?? SoftBody.DEFAULT_MAX_SPEED;
    if (!(v > 0)) throw new RangeError(`SoftBody: maxSpeed ${v} ≤ 0.`);
    return Number.isFinite(v) ? v : 0;
}
