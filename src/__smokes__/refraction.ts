// Spec 034 — Smoke da refração (US1; SC-001, SC-002; T039). Nasce vermelho: a refração traçada é das T040–T047.
//
// Cada cena é montada igual no motor e no traçador de caminhos da CPU (`reference/pathTracer`, com dielétricos e pilha
// de meios próprios — a referência independente, rodada em workers). Um cômodo fechado de paredes emissoras (albedo 0:
// nenhuma luz rebatida, nenhum céu, nenhum ambiente — o hemisfério padrão desligado) com o chão e a parede do fundo em
// xadrez emissor; o que se vê pelo vidro é só geometria, Fresnel e absorção. A imagem do motor é a média de 256 quadros
// do alvo HDR no modo `accumulate` (as 256 posições da amostra dentro do pixel: a mesma integral do pixel da
// referência, de 256 amostras). Medida por região: o objeto visto no centro do pixel na referência, só os pixels a 2 px
// de qualquer outro, e em quatro quadrantes do retângulo da região — o erro relativo por canal da média.
//   - sphere: esfera de vidro IOR 1,5 sobre o xadrez fino (US1-1) — ≤ 3 %.
//   - immersed: esfera de vidro (prioridade 1) meio mergulhada num tanque d'água (US1-2): ar → água → vidro → água → ar;
//     a borda da água dentro do vidro não é interface — ≤ 3 %.
//   - rough: bloco de vidro de rugosidade 0,3 (US1-3) — ≤ 5 %.
//   - prism: prisma de base quadrada, IOR 1,7 e Abbe 20 (US1-4): cada canal no próprio caminho — ≤ 3 % por canal.
//   - underwater: a câmera dentro d'água olhando a superfície por baixo, além e aquém do ângulo crítico (US1-5) — ≤ 3 %.
//   - pane: vidro fino (um plano, espessura zero) girado 30° (US1-7): o que se vê vem do raio — ≤ 3 %.
//   - lit: parede do fundo difusa em xadrez, iluminada por uma luz pontual, vista pela esfera (a luz direta recalculada
//     no acerto) — ≤ 3 %.
//   - lens: esfera de vidro como lupa de 4× sobre o xadrez de 2 cm (US1-1): ≤ 3 % e nenhum degrau de pixel na borda do
//     xadrez vista pela lente (por linha e por coluna, a posição subpixel de cada cruzamento da borda contra a de uma
//     referência de 1024 amostras: nenhum deslocado ≥ 1 px; controles da medida: a referência em blocos de 4 px tem
//     degraus, outra referência de 1024 amostras independentes não tem — com 256, o ruído dela desloca 1 cruzamento em
//     3401); a fração da energia contada como absorvida no limite de interfaces ≤ 1 % (o alfa da radiância traçada; com o
//     lobo menor das interfaces lisas cortado além da vaga do pixel — variante A, escolhida pelo usuário por recomendação do agente, 2026-10-29).
//   - cost: a cena `lens` a 1280 × 720 no modo temporal (o traçado de todo pixel do vidro, o filtro do sinal traçado e
//     a marca de movimento): o tempo de parede de um quadro (blocos de 40 quadros seguidos com a fila da GPU esvaziada no fim; a
//     mediana de três blocos) com a refração ligada menos a desligada, em cada perfil do renderizador — registrado (spec
//     039: o limite de 3 ms foi substituído pela medida por perfil, decisão do usuário 2026-10-31; o filtro e a marca são da
//     refração, não do antisserrilhado — escolha do agente, 2026-10-24). Não os carimbos por passe: no M4 os passes se sobrepõem
//     e o intervalo de um conta o fim do outro.
//   - glint: a cena `dispersed` com o teto 10× mais claro (o céu de dia contra o chão visto pela água) — ≤ 3 %; e os
//     vagalumes do sinal traçado na esfera (T065i): sem o antisserrilhado (a amostra no centro do pixel, a única
//     aleatoriedade é a do caminho), as amostras acima de 4× a média do pixel ≤ 0,05 % das amostras.
//   - fieldImmersed / fieldUnder (T065e): a água das partículas pelo traçado — uma lâmina de partículas paradas (um
//     `FluidBody` com o material pelo grafo; a superfície é a do campo dos fluidos) que entra nas paredes, a esfera de
//     vidro meio mergulhada nela vista de cima, e submersa vista de dentro da água (a pilha inicial da câmera); contra
//     o próprio motor com a água de malha no nível médio que os raios veem (o caminho conferido contra a referência nas
//     outras cenas; a referência da CPU não tem a superfície do campo) — ≤ 3 % na região da esfera (a água ainda não
//     pede refração por si: a da câmera é a T065f).
//   - fieldStones (spec 050): pedras pequenas dentro da água de partículas, sob o sol com sombra e as cáusticas — 25
//     cubos de 5 cm (menores que o espaçamento dos fótons) e uma laje do mesmo cinza com o topo à mesma altura: o topo
//     dos cubos a ≤ 3 % do da laje, nenhum pixel sem valor ou de luz negativa, e os cubos como cópias de uma peça de um
//     Grafo de Geometria iguais aos de uma entidade por cubo (≤ 3 % por ladrilho).
//   - gi: a cena `sphere` sem a iluminação global, com ela desligada e com ela ligada: as médias por região iguais a
//     ≤ 0,5 % (SC-002; albedo 0, nenhuma luz indireta a descontar) (US1-6).
//   - water-fresnel (SC-017, ≤ 2 p.p.): a água lisa num cômodo todo emissor de radiância 1 sobre o chão preto — cada
//     pixel da superfície vale o Fresnel exato no ângulo de visão; por faixa de 5°, de 0° a 85°, em duas câmeras.
//   - water-absorption (SC-017, ≤ 3 %): o xadrez visto por 1 m da água colorida dos smokes, contra a referência.
//   - water-highlight (SC-017): o sol de disco real refletido na água lisa — o pico > 1 no HDR e a energia do reflexo a
//     ≤ 10 % de R(45°) E.
//   - water-deep (T067e): a água pura funda (50 m, Pope e Fry, Smith e Baker; o espalhamento pelo nó
//     `closure.mediumScatter`) sob o sol a pino, fundo preto: a luz que o meio espalha para a câmera (a imagem com o
//     espalhamento menos a sem ele) contra a referência f64 (`reference/mediumScatter`: a forma fechada do espalhamento
//     simples com a refração exata) — ≤ 3 % por canal.
//   - source-seen, source-through-glass (spec 042, SC-001): um painel de luz sobre um chão difuso com um anteparo; a
//     luz e a penumbra no chão vistas direto e num espelho (`source-seen`: o painel também aparece no espelho) e
//     através de uma placa de vidro (`source-through-glass`), contra a referência com a fonte amostrada pela área — ≤ 3 %.
//   - shadow-everywhere (spec 042, T082): a sombra do anteparo no chão para a direcional, a pontual e a de foco (a de
//     área é a dos dois casos acima), vista direto e num espelho (`shadow-<tipo>-mirror`) e através de uma placa de vidro
//     (`shadow-<tipo>-glass`), contra a referência — ≤ 3 % por região e por quadrante.
//   - disc-light, sphere-light (spec 042, T026): as cenas da fonte vista com um disco e com uma esfera no lugar do
//     painel (`<forma>-light-mirror`, `<forma>-light-glass`): a luz e a sombra da forma no desenho, num espelho (com a
//     fonte vista nele) e através do vidro, contra a referência — ≤ 3 %.
//   - rough-source (spec 042, R5): o painel de luz refletido por um bloco de vidro de rugosidade 0,3 — a luz dele na
//     interface áspera pela amostragem da fonte e pelo ramo refletido, com os pesos que somam 1 — ≤ 5 %.
//   - gems-still, gems-turning (spec 042, T039; SC-002): três gemas lapidadas sob três luzes pequenas e fortes e um
//     painel, no modo temporal, com a câmera parada. `gems-still`: tudo parado, a fração dos pixels das gemas que muda
//     mais de 2 % entre quadros seguidos depois de a imagem assentar (< 0,1 % na média dos pares de quadros e < 0,2 %
//     no pior par). `gems-turning`: as luzes pequenas
//     girando devagar, a fração dos pixels das gemas que treme — a mudança de um quadro para o outro que não segue a do
//     quadro anterior (a segunda diferença acima de 2 %): o movimento liso das faíscas não conta, o ponto que acende e
//     apaga conta.
//   - lights-turning-glass (spec 042, T048): o chão com o anteparo visto de cima através da placa de vidro, sob uma luz
//     pontual com sombra que gira 1° por quadro por baixo da placa — o que se vê pelo vidro são fins opacos iluminados
//     pela luz que anda; em quatro quadros, contra a cena parada no mesmo ponto, no modo temporal e com MSAA: por
//     região e por quadrante, ≤ 3 % na média dos quatro quadros e ≤ 4 % no pior quadro isolado.
//   - lights-turning (spec 042, T045; SC-003): as gemas com as luzes pequenas girando 0,5° por quadro — em quatro
//     quadros, a imagem apresentada contra a da cena parada no mesmo ângulo, assentada: por gema e por quadrante, ≤ 3 %
//     na média dos quatro quadros e ≤ 4 % no pior quadro isolado.
// Em todas: nenhum quadro com o passe de cópia da tela (`sceneCopy`): 0 leituras dela pelos transmissivos (SC-001).
// Diagnóstico: `--query dump=1` grava a referência, o motor e a diferença de cada cena (`zz-refraction-*.png`).
// Para rodar: `npm run smoke -- refraction [--query case=sphere]`. Resultado: `REFRACTION SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    AreaLight,
    BoxGeometry,
    MeshGeometry,
    Camera,
    createScene,
    DirectionalLight,
    GlobalIllumination,
    PlaneGeometry,
    PointLight,
    RayScene,
    RectLight,
    SpotLight,
    FluidBody,
    GraphGeometry,
    GraphInstances,
    InstanceRange,
    instanceOnPoints,
    instancesOutput,
    meshToPoints,
    NodeGraph,
    ParticlePhysics,
    SetGraph,
    SphereGeometry,
    StandardMaterial,
    Transform,
    type GpuFrameTimedPayload,
    nodes,
    type GraphNode,
    type MaterialFunction,
    type StagingBufferSpec,
    type AntialiasingMode,
    type RenderProfile,
} from 'clayflow/web';
import type {
    PtCamera,
    PtDielectric,
    PtImage,
    PtObject,
    PtScene,
} from '../elements/lighting/reference/pathTracer';
import { readHdrTexture } from './support/imageMeasures';
import { disposeApp, materialApp, materialGraph, renderIntegral } from './support/materialScenes';
import { waterLook } from './support/waterScene';
import {
    deepWaterSingleScatter,
    type DeepWater,
} from '../elements/lighting/reference/mediumScatter';
import { renderPathTracedParallel } from './support/pathTraceParallel';
import { writeFixture } from './support/fixtures';
import { luminanceLinear } from './support/images';
import { queryVolumeHits } from './support/volumeQuery';

function log(msg: string): void {
    console.log(`[refraction] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

type Vec3 = readonly [number, number, number];

const W = 320;
const H = 240;
/** Quadros do motor e amostras por pixel da referência. */
const SAMPLES = 256;
const pct = (v: number): string => `${(v * 100).toFixed(2)} %`;

// ── Cenas ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Xadrez pela posição no mundo nos eixos dados (0 = x, 1 = y, 2 = z). */
interface Checker {
    readonly size: number;
    readonly axes: readonly [number, number];
    readonly emission?: readonly [Vec3, Vec3];
    readonly albedo?: readonly [Vec3, Vec3];
}

/** Forma de um sólido: caixa (girada em y), esfera ou plano fino (centro, largura × altura, girado em y). */
type Shape =
    | { readonly kind: 'box'; readonly min: Vec3; readonly max: Vec3; readonly yaw?: number }
    | { readonly kind: 'sphere'; readonly center: Vec3; readonly radius: number }
    | {
          readonly kind: 'pane';
          readonly center: Vec3;
          readonly width: number;
          readonly height: number;
          readonly yaw: number;
      };

/** Sólido da cena: vidro (dielétrico), emissor ou difuso; com xadrez opcional. */
interface Solid {
    readonly id: number;
    readonly shape: Shape;
    readonly glass?: PtDielectric;
    /** Espelho perfeito desta cor (um condutor liso). */
    readonly mirror?: Vec3;
    readonly emission?: Vec3;
    readonly albedo?: Vec3;
    readonly checker?: Checker;
    /**
     * No motor, um corpo de fluido com estas partículas (o material do sólido pelo grafo; a superfície é a do campo dos
     * fluidos) no lugar da caixa, que é a da referência; o espaçamento delas.
     */
    readonly particles?: { readonly positions: readonly number[]; readonly spacing: number };
    /**
     * Uma das caixas iguais de uma grade (`RefractionScene.copies`): com `instanced` na cena, todas entram como cópias
     * de uma peça só (as instâncias de um Grafo de Geometria, spec 049), no lugar de uma entidade por caixa.
     */
    readonly copy?: boolean;
}

interface RefractionScene {
    readonly name: string;
    readonly solids: readonly Solid[];
    readonly camera: { readonly position: Vec3; readonly target: Vec3; readonly fovY: number };
    /** Luzes pontuais (posição, candela). */
    readonly points?: readonly {
        readonly position: Vec3;
        readonly intensity: number;
        /** O raio da fonte (m): a penumbra da sombra. A fonte com raio fica não visível a raios nestas cenas. */
        readonly radius?: number;
    }[];
    /** Luzes direcionais (direção de propagação, lux). */
    readonly suns?: readonly {
        readonly direction: Vec3;
        readonly illuminance: number;
        /** O raio angular do disco (rad): a penumbra do sol; a fonte não aparece aos raios (como a pontual com raio). */
        readonly angularRadius?: number;
    }[];
    /** Luzes de foco (candela no eixo; os cones em radianos). */
    readonly spots?: readonly {
        readonly position: Vec3;
        readonly direction: Vec3;
        readonly intensity: number;
        readonly innerCone: number;
        readonly outerCone: number;
        readonly radius?: number;
    }[];
    /** As luzes pontuais, direcionais e de foco projetam sombra (padrão: não). */
    readonly shadows?: boolean;
    /**
     * Sem as cáusticas do renderizador: a referência só tem a luz direta, e uma fonte que ilumina uma superfície lisa (a
     * esfera, que emite também para a placa de vidro acima dela) manda luz ao chão por reflexo, que o motor calcula.
     */
    readonly directOnly?: boolean;
    /**
     * Luzes de área, com sombra: o centro, para onde emitem, o eixo da largura, a luminância e a forma — o retângulo de
     * `size` (padrão) ou, com `round`, o disco ou a esfera de raio `radius`.
     */
    readonly areas?: readonly {
        readonly center: Vec3;
        readonly direction: Vec3;
        readonly right: Vec3;
        readonly size: readonly [number, number];
        readonly luminance: number;
        readonly round?: { readonly shape: 'disc' | 'sphere'; readonly radius: number };
        /** Aparece aos raios que a atingem (padrão `true`). */
        readonly visible?: boolean;
    }[];
    /** Limite do erro por região (padrão 3 %). */
    readonly limit?: number;
    /** As regiões comparadas (padrão: todas). */
    readonly compare?: readonly number[];
    /** Quadros de duração 0 (a física parada: as partículas da água não se movem). */
    readonly still?: boolean;
    /**
     * A grade das caixas iguais marcadas com `copy` (o lado em caixas, a largura e o centro da grade) e, com
     * `instanced`, elas como cópias de uma peça só.
     */
    readonly copies?: { readonly side: number; readonly span: number; readonly center: Vec3 };
    readonly instanced?: boolean;
    /** Fótons das cáusticas por quadro (padrão: o do renderizador). */
    readonly photons?: number;
}

/**
 * Cômodo de 4 × 3 × 4 m de paredes emissoras (albedo 0); chão em xadrez emissor de lado `floorCell`; o teto com a
 * emissão `ceiling`.
 */
function room(floorCell = 0.1, back: 'emissive' | 'diffuse' = 'emissive', ceiling = 0.6): Solid[] {
    const t = 0.1;
    return [
        {
            id: 1,
            shape: { kind: 'box', min: [-2 - t, -t, -2 - t], max: [2 + t, 0, 2 + t] },
            checker: {
                size: floorCell,
                axes: [0, 2],
                emission: [
                    [0.9, 0.9, 0.9],
                    [0.05, 0.05, 0.05],
                ],
            },
        },
        {
            id: 2,
            shape: { kind: 'box', min: [-2 - t, 3, -2 - t], max: [2 + t, 3 + t, 2 + t] },
            emission: [ceiling, ceiling, ceiling],
        },
        {
            id: 3,
            shape: { kind: 'box', min: [-2 - t, 0, -2 - t], max: [2 + t, 3, -2] },
            checker:
                back === 'emissive'
                    ? {
                          size: 0.2,
                          axes: [0, 1],
                          emission: [
                              [0.8, 0.5, 0.3],
                              [0.1, 0.05, 0.02],
                          ],
                      }
                    : {
                          size: 0.2,
                          axes: [0, 1],
                          albedo: [
                              [0.8, 0.8, 0.8],
                              [0.1, 0.1, 0.1],
                          ],
                      },
        },
        {
            id: 4,
            shape: { kind: 'box', min: [-2 - t, 0, 2], max: [2 + t, 3, 2 + t] },
            emission: [0.2, 0.3, 0.5],
        },
        {
            id: 5,
            shape: { kind: 'box', min: [-2 - t, 0, -2 - t], max: [-2, 3, 2 + t] },
            emission: [0.5, 0.2, 0.2],
        },
        {
            id: 6,
            shape: { kind: 'box', min: [2, 0, -2 - t], max: [2 + t, 3, 2 + t] },
            emission: [0.2, 0.5, 0.25],
        },
    ];
}

/** Lupa de 4×: esfera de raio R, foco efetivo nR/(2(n − 1)) = 1,5R; o xadrez a 0,75 do foco do centro (m = 4). */
const LENS_R = 0.3;
const LENS_CENTER_Y = 0.75 * 1.5 * LENS_R;

const SCENES: readonly RefractionScene[] = [
    {
        name: 'sphere',
        solids: [
            ...room(0.1),
            {
                id: 10,
                shape: { kind: 'sphere', center: [0, 0.55, 0], radius: 0.4 },
                glass: { ior: 1.5 },
            },
        ],
        camera: { position: [0, 1.6, 1.6], target: [0, 0.4, 0], fovY: 0.7 },
    },
    {
        name: 'immersed',
        solids: [
            ...room(0.1),
            {
                id: 20,
                // O fundo do tanque um pouco dentro do chão: o chão (opaco) é atingido dentro d'água, sem lâmina de ar.
                shape: { kind: 'box', min: [-1, -0.01, -0.8], max: [1, 0.5, 0.8] },
                glass: { ior: 1.33, color: [0.6, 0.85, 0.9], depth: 2 },
            },
            {
                id: 10,
                shape: { kind: 'sphere', center: [0, 0.5, 0], radius: 0.35 },
                glass: { ior: 1.5, priority: 1 },
            },
        ],
        camera: { position: [0, 1.4, 1.7], target: [0, 0.35, 0], fovY: 0.75 },
        // Variante A (2026-10-29, escolhida pelo usuário por recomendação do agente): nas interfaces lisas o motor segue o lobo maior sem sorteio e o menor numa vaga
        // do pixel; além dela o lobo menor é cortado — a esfera de vidro na água perde reflexões internas (medido 5,9 %).
        limit: 0.07,
    },
    {
        name: 'rough',
        solids: [
            ...room(0.1),
            {
                id: 10,
                shape: { kind: 'box', min: [-0.5, 0.3, -0.15], max: [0.5, 0.9, 0.15] },
                glass: { ior: 1.5, roughness: 0.3 },
            },
        ],
        camera: { position: [0, 0.9, 1.8], target: [0, 0.55, 0], fovY: 0.7 },
        limit: 0.05,
    },
    {
        name: 'prism',
        solids: [
            ...room(0.1),
            {
                id: 10,
                shape: {
                    kind: 'box',
                    min: [-0.25, 0.1, -0.25],
                    max: [0.25, 1.0, 0.25],
                    yaw: Math.PI / 4,
                },
                glass: { ior: 1.7, abbe: 20 },
            },
        ],
        camera: { position: [0, 0.8, 1.6], target: [0, 0.55, -0.5], fovY: 0.7 },
    },
    {
        name: 'underwater',
        solids: [
            ...room(0.1),
            {
                id: 20,
                // A água entra nas paredes e no chão: dentro dela só há opacos e a superfície de cima.
                shape: { kind: 'box', min: [-2.05, -0.01, -2.05], max: [2.05, 1.2, 2.05] },
                glass: { ior: 1.33 },
            },
        ],
        camera: { position: [0, 0.6, 1.2], target: [0, 1.5, -1], fovY: 1.0 },
    },
    {
        name: 'pane',
        solids: [
            ...room(0.1),
            {
                id: 10,
                shape: {
                    kind: 'pane',
                    center: [0, 0.9, 0],
                    width: 1.2,
                    height: 0.9,
                    yaw: Math.PI / 6,
                },
                glass: { ior: 1.5 },
            },
        ],
        camera: { position: [0.3, 1.0, 1.8], target: [0, 0.8, -0.5], fovY: 0.7 },
    },
    {
        name: 'lit',
        solids: [
            ...room(0.1, 'diffuse'),
            {
                id: 10,
                shape: { kind: 'sphere', center: [0, 1, 0], radius: 0.35 },
                glass: { ior: 1.5 },
            },
        ],
        camera: { position: [0, 1, 2], target: [0, 1, -1], fovY: 0.7 },
        // Entre a esfera e a parede do fundo: a esfera não faz sombra no que se vê por ela.
        points: [{ position: [1.8, 1, -0.5], intensity: 4 }],
    },
];

/** O chão difuso, o anteparo que faz a penumbra e o painel de luz das cenas da fonte vista (spec 042, SC-001). */
const SOURCE_STAGE = {
    solids: [
        {
            id: 1,
            shape: { kind: 'box', min: [-2, -0.1, -2], max: [2, 0, 2] },
            albedo: [0.8, 0.8, 0.8],
        },
        {
            id: 4,
            shape: { kind: 'box', min: [0.25, 0, -0.5], max: [0.55, 0.4, 0.1] },
            albedo: [0.5, 0.5, 0.5],
        },
    ],
    areas: [
        {
            center: [0, 1.2, 0],
            direction: [0, -1, 0],
            right: [1, 0, 0],
            size: [0.8, 0.5],
            luminance: 6,
        },
    ],
} as const satisfies Pick<RefractionScene, 'solids' | 'areas'>;

/** O chão sob o painel visto direto e num espelho de pé ao fundo, em que o painel também aparece. */
const SOURCE_SEEN: RefractionScene = {
    name: 'source-seen',
    solids: [
        ...SOURCE_STAGE.solids,
        {
            id: 3,
            shape: { kind: 'box', min: [-2, 0, -1.3], max: [2, 2.5, -1.2] },
            mirror: [1, 1, 1],
        },
        // A parede atrás da câmera (fora da vista direta): no espelho, o raio que vê o painel acerta essa parede atrás
        // dele — a fonte na frente de um objeto, não só contra o vazio.
        {
            id: 5,
            shape: { kind: 'box', min: [-2, 0, 2], max: [2, 2.5, 2.1] },
            albedo: [0.5, 0.5, 0.5],
        },
    ],
    areas: SOURCE_STAGE.areas,
    // O painel fica acima do campo de visão: só o espelho o mostra.
    camera: { position: [-0.3, 0.8, 1.6], target: [0, 0.1, -2], fovY: 0.7 },
};

/**
 * O mesmo chão visto de cima através de uma placa de vidro deitada (a metade direita da imagem, com a sombra do
 * anteparo; a esquerda direto). O painel fica abaixo da placa: o vidro não está entre ele e nada que se veja — a
 * referência trata o vidro como opaco para a luz direta (a sombra de vidro sem cáusticas), e o reflexo na face de cima
 * da placa só vê o escuro.
 */
const SOURCE_THROUGH_GLASS: RefractionScene = {
    name: 'source-through-glass',
    solids: [
        ...SOURCE_STAGE.solids,
        {
            id: 10,
            shape: { kind: 'box', min: [0, 1.0, -0.8], max: [1.4, 1.04, 1.2] },
            glass: { ior: 1.5 },
        },
    ],
    areas: [{ ...SOURCE_STAGE.areas[0], center: [0, 0.9, 0] }],
    camera: { position: [0, 1.9, 1.5], target: [0, 0, 0.1], fovY: 0.7 },
};

/**
 * As cenas da sombra em todo lugar (spec 042, T082): o palco das cenas da fonte vista com a luz `light` no lugar do
 * painel, com sombra — vista direto e num espelho (`mirror`) e de cima através da placa de vidro (`glass`). As luzes
 * ficam abaixo da placa ou entram de lado: o vidro não fica entre a luz e nada que se veja.
 */
function shadowScenes(
    kind: string,
    light: Pick<RefractionScene, 'points' | 'suns' | 'spots'>,
): RefractionScene[] {
    return [
        {
            name: `shadow-${kind}-mirror`,
            solids: SOURCE_SEEN.solids,
            camera: SOURCE_SEEN.camera,
            shadows: true,
            ...light,
        },
        {
            name: `shadow-${kind}-glass`,
            solids: SOURCE_THROUGH_GLASS.solids,
            camera: SOURCE_THROUGH_GLASS.camera,
            shadows: true,
            ...light,
        },
    ];
}

/**
 * As cenas da forma da fonte (spec 042, T026): as da fonte vista com um disco ou uma esfera de 30 cm de raio no lugar do
 * painel. A esfera emite para todo lado: fica abaixo da placa de vidro, como o painel.
 */
function shapeScenes(shape: 'disc' | 'sphere'): RefractionScene[] {
    const round = { shape, radius: 0.3 };
    // A esfera emite para todo lado e fica à vista direta da câmera, que a referência mostra e o desenho não (ele não
    // desenha fontes a quem as olha direto): não visível a raios aqui — a fonte vista é a dos casos do painel e do disco.
    const visible = shape !== 'sphere';
    return [
        {
            ...SOURCE_SEEN,
            name: `${shape}-light-mirror`,
            // A esfera: 4 % — a face de pé do anteparo que a corta pelo horizonte recebe 3 % da luz do chão; nela os 16
            // pontos da integral ficam 2,4 % abaixo e a sombra sorteada soma 1 % (0,0005 de luminância ao todo).
            ...(shape === 'sphere' ? { limit: 0.04 } : {}),
            areas: [{ ...SOURCE_STAGE.areas[0], round, visible }],
        },
        {
            ...SOURCE_THROUGH_GLASS,
            name: `${shape}-light-glass`,
            directOnly: shape === 'sphere',
            areas: [
                {
                    ...SOURCE_STAGE.areas[0],
                    center: [0, shape === 'sphere' ? 0.65 : 0.9, 0],
                    round,
                    visible,
                },
            ],
        },
    ];
}

/**
 * O painel refletido por um bloco de vidro áspero (spec 042, R5: a regra da luz direta num nó): no topo do bloco, a luz
 * do painel chega pela amostragem da fonte na interface e pelo ramo refletido que o atinge, com os pesos que somam 1.
 * Sem as cáusticas: a luz do painel que atravessa o bloco até o chão não está na referência de luz direta.
 */
const ROUGH_SOURCE: RefractionScene = {
    name: 'rough-source',
    solids: [
        ...SOURCE_STAGE.solids,
        // O pedestal preto sob o bloco: o que se vê através do vidro é escuro (a referência deixa na sombra do vidro o
        // chão sob ele, que o motor ilumina através da face).
        {
            id: 6,
            shape: { kind: 'box', min: [-1.0, 0, 0.2], max: [0.0, 0.1, 1.1] },
            albedo: [0, 0, 0],
        },
        {
            id: 10,
            // 1 cm acima do pedestal: faces coincidentes seriam resolvidas de um jeito por cada lado da comparação.
            shape: { kind: 'box', min: [-0.9, 0.11, 0.3], max: [-0.1, 0.36, 1.0] },
            glass: { ior: 1.5, roughness: 0.3 },
        },
    ],
    areas: SOURCE_STAGE.areas,
    camera: { position: [-0.4, 0.9, 2.0], target: [-0.45, 0.15, 0.6], fovY: 0.7 },
    directOnly: true,
    limit: 0.05,
    // O bloco de vidro, o anteparo e o pedestal. O chão fica de fora: um trecho dele está na sombra só do vidro, que a
    // referência trata como opaco para a luz direta.
    compare: [10, 4, 6],
};

const SHAPE_LIGHTS: readonly RefractionScene[] = [
    ...shapeScenes('disc'),
    ...shapeScenes('sphere'),
    ROUGH_SOURCE,
];

/**
 * A penumbra das fontes locais com raio (spec 042, T030): as cenas da sombra com a pontual e a de foco de 8 cm de raio —
 * no desenho a penumbra sai das páginas (o filtro pelo tamanho da fonte), no espelho e pelo vidro dos raios a pontos da
 * esfera. `case=penumbra-lights` roda as quatro.
 */
const PENUMBRA_LIGHTS: readonly RefractionScene[] = [
    ...shadowScenes('point-radius', {
        // Fora do plano da face da frente do anteparo (z = 0,1): ali a luz pelo centro dá zero e a pela esfera não.
        points: [{ position: [-0.2, 0.9, 0.35], intensity: 1, radius: 0.08 }],
    }),
    // O disco da direcional (T082): 0,05 rad — a penumbra do sol no desenho pelas páginas, no espelho e pelo vidro
    // pelos raios a direções do cone do disco.
    ...shadowScenes('directional-radius', {
        suns: [{ direction: [1, -0.5, 0.2], illuminance: 1.2, angularRadius: 0.05 }],
    }),
    ...shadowScenes('spot-radius', {
        spots: [
            {
                position: [-0.3, 0.9, 0.2],
                direction: [0.45, -0.85, -0.25],
                intensity: 1.5,
                innerCone: 0.7,
                outerCone: 1.0,
                radius: 0.08,
            },
        ],
    }),
];

const SHADOW_EVERYWHERE: readonly RefractionScene[] = [
    ...shadowScenes('directional', { suns: [{ direction: [1, -0.5, 0.2], illuminance: 1.2 }] }),
    ...shadowScenes('point', { points: [{ position: [-0.2, 0.9, 0.1], intensity: 1 }] }),
    ...shadowScenes('spot', {
        spots: [
            {
                position: [-0.3, 0.9, 0.2],
                direction: [0.45, -0.85, -0.25],
                intensity: 1.5,
                innerCone: 0.7,
                outerCone: 1.0,
            },
        ],
    }),
];

const LENS: RefractionScene = {
    name: 'lens',
    solids: [
        ...room(0.02),
        {
            id: 10,
            shape: { kind: 'sphere', center: [0, LENS_CENTER_Y, 0], radius: LENS_R },
            glass: { ior: 1.5 },
        },
    ],
    camera: { position: [0, 1.5, 0.3], target: [0, LENS_CENTER_Y, 0], fovY: 0.5 },
};

/**
 * T065a: placa de vidro com relevo (a normal do material pelo nó `closure.normal`) sobre o xadrez — o relevo entorta as
 * casas vistas por ela. A média por região quase não vê o relevo (ele só redistribui a luz dentro da placa); a medida
 * dele é a dos degraus da borda, como na lente.
 */
const RELIEF_GLASS: PtDielectric = {
    ior: 1.5,
    bump: { kind: 'sines', amplitude: 0.01, wavenumber: (2 * Math.PI) / 0.2 },
};
const RELIEF: RefractionScene = {
    name: 'relief',
    solids: [
        ...room(0.1),
        {
            id: 10,
            shape: { kind: 'box', min: [-0.6, 0.2, -0.4], max: [0.6, 0.35, 0.4] },
            glass: RELIEF_GLASS,
        },
    ],
    camera: { position: [0, 1.3, 1.2], target: [0, 0.25, 0], fovY: 0.7 },
};

/**
 * T065b: tanque de água (IOR 1,33) com as ondulações do nó `surface.ripple` (paradas, `speed` 0: o motor acumula
 * quadros e a referência é um instante) sobre o xadrez; as paredes do tanque ficam lisas (o peso das ondulações é 0 nas
 * faces de lado).
 */
const RIPPLE_WATER: PtDielectric = {
    ior: 1.33,
    bump: { kind: 'ripple', strength: 0.3, size: 0.15, speed: 0, time: 0, up: [0, 1, 0] },
};
const RIPPLE: RefractionScene = {
    name: 'ripple',
    solids: [
        ...room(0.1),
        {
            id: 20,
            shape: { kind: 'box', min: [-0.8, -0.01, -0.6], max: [0.8, 0.3, 0.6] },
            glass: RIPPLE_WATER,
        },
    ],
    camera: { position: [0, 1.3, 1.2], target: [0, 0.2, 0], fovY: 0.7 },
};

/**
 * T065g: a esfera de vidro sem dispersão (prioridade 1) meio dentro da água com a dispersão dela (Abbe 55,7) — a
 * primeira interface dispersiva do caminho é a segunda ou a terceira, não a primeira. O ruído do sinal traçado (variância
 * entre quadros sobre o quadrado da média, na região da esfera) contra o da mesma cena com a água sem dispersão:
 * ≤ 2× (antes da T065g, 16×; 1,25× até a cena sem dispersão deixar de sortear o lobo nas interfaces lisas, 2026-10-29).
 */
const DISPERSED_WATER: PtDielectric = { ior: 1.33, abbe: 55.7 };
const DISPERSED: RefractionScene = {
    name: 'dispersed',
    solids: [
        ...room(0.1),
        {
            id: 20,
            shape: { kind: 'box', min: [-1, -0.01, -0.8], max: [1, 0.5, 0.8] },
            glass: DISPERSED_WATER,
        },
        {
            id: 10,
            shape: { kind: 'sphere', center: [0, 0.5, 0], radius: 0.35 },
            glass: { ior: 1.5, priority: 1 },
        },
    ],
    // Câmera baixa, como no vídeo `ondulacao`: pela metade de cima da esfera o raio sai para o ar e só a terceira
    // interface (a superfície da água atrás) é dispersiva; pela de baixo, a segunda (a saída do vidro na água).
    camera: { position: [0, 0.8, 1.7], target: [0, 0.5, 0], fovY: 0.75 },
    // Variante A (2026-10-29, escolhida pelo usuário por recomendação do agente): o lobo menor das interfaces lisas além da vaga do pixel é cortado (os caminhos sem
    // dispersão — a esfera de vidro — perdem reflexões internas; medido 8,3 % aqui, 5,4 % na `glint`, que herda o limite).
    limit: 0.1,
};

/**
 * T065i: a cena `dispersed` com o teto 10× mais claro — o céu de dia contra o chão visto pela água, como no vídeo
 * `ondulacao`. Da terceira interface em diante o caminho escolhe um lobo pela roleta de Fresnel; o raro (a reflexão de
 * 2–4 % na água vista de cima) leva o peso 1/F e vê o teto: o vagalume.
 */
const GLINT: RefractionScene = {
    ...DISPERSED,
    name: 'glint',
    solids: [...room(0.1, 'emissive', 6), ...DISPERSED.solids.filter((x) => x.id >= 10)],
};

/**
 * T065e: lâmina de água de partículas paradas na rede cúbica do espaçamento `spacing` (sem perturbação: a superfície do
 * campo sai plana — medido, 1e-7 m —, a mesma geometria da água de malha com que o motor a compara) de `lo` a `hi` (os
 * cantos das células), do vidro `glass`. O topo da caixa é provisório: a comparação usa o nível medido no motor
 * (`meshWater`).
 */
function fieldWater(id: number, glass: PtDielectric, lo: Vec3, hi: Vec3, spacing: number): Solid {
    const n = [0, 1, 2].map((k) => Math.round((hi[k]! - lo[k]!) / spacing));
    const positions: number[] = [];
    for (let z = 0; z < n[2]!; z++)
        for (let y = 0; y < n[1]!; y++)
            for (let x = 0; x < n[0]!; x++)
                positions.push(
                    lo[0] + (x + 0.5) * spacing,
                    lo[1] + (y + 0.5) * spacing,
                    lo[2] + (z + 0.5) * spacing,
                );
    return {
        id,
        shape: { kind: 'box', min: lo, max: hi },
        glass,
        particles: { positions, spacing },
    };
}

/** A água das cenas do campo: a mesma do `immersed`, de partículas de 5 cm até o nível de ~0,43 m. */
const FIELD_GLASS: PtDielectric = { ior: 1.33, color: [0.6, 0.85, 0.9], depth: 2 };
const FIELD_SPACING = 0.05;
// 84 × 9 × 84 = 63 504 partículas (o teto da vizinhança do SPH é 65 536): a água entra 10 cm nas paredes (a partir de
// x, z = ±2) e no chão (a camada de baixo em y = 0) — nas duas, nenhuma interface água–ar encostada numa parede (na
// referência, a face da caixa coincidente com a parede refletia o raio de volta).
const FIELD_WATER = fieldWater(
    20,
    FIELD_GLASS,
    [-2.1, -0.025, -2.1],
    [2.1, 0.425, 2.1],
    FIELD_SPACING,
);

const FIELD_SCENES: readonly RefractionScene[] = [
    {
        name: 'fieldImmersed',
        solids: [
            ...room(0.1),
            FIELD_WATER,
            {
                id: 10,
                shape: { kind: 'sphere', center: [0, 0.5, 0], radius: 0.35 },
                glass: { ior: 1.5, priority: 1 },
            },
        ],
        camera: { position: [0, 1.4, 1.7], target: [0, 0.35, 0], fovY: 0.75 },
        compare: [10],
        still: true,
    },
    {
        name: 'fieldUnder',
        solids: [
            ...room(0.1),
            FIELD_WATER,
            {
                id: 10,
                shape: { kind: 'sphere', center: [0, 0.2, -0.4], radius: 0.16 },
                glass: { ior: 1.5, priority: 1 },
            },
        ],
        camera: { position: [0, 0.22, 1.0], target: [0, 0.2, -0.4], fovY: 0.9 },
        compare: [10],
        still: true,
    },
];

/**
 * Pedras copiadas dentro da água de partículas (spec 050): 25 cubos de 5 cm numa grade de 5 × 5 e uma laje de 50 cm, do
 * mesmo cinza difuso e com o topo à mesma altura, no fundo da lâmina de água do campo, sob um sol quase a pino; os
 * fótons das cáusticas a 6,6 cm uns dos outros (4096 sobre a água de 4,2 m): cada cubo recebe um fóton, quando recebe —
 * os vizinhos dele na grade pousam em outra pedra ou no chão. `fieldStones` desenha a cena com uma entidade por cubo e
 * de novo com os cubos como cópias de uma peça só de um Grafo de Geometria (`instanceOnPoints` + `instancesOutput`).
 */
const STONE_GRID = { side: 5, span: 0.8, center: [-0.45, 0.2, 0] as Vec3 };
const STONE_HALF = 0.025;
const STONE_SLAB = { center: [0.55, 0.2, 0] as Vec3, half: 0.25 };
const STONE_ALBEDO: Vec3 = [0.6, 0.6, 0.6];
const stoneCenter = (k: number): Vec3 => {
    const at = (i: number): number =>
        -STONE_GRID.span / 2 + (STONE_GRID.span * i) / (STONE_GRID.side - 1);
    return [
        STONE_GRID.center[0] + at(k % STONE_GRID.side),
        STONE_GRID.center[1],
        STONE_GRID.center[2] + at(Math.floor(k / STONE_GRID.side)),
    ];
};
const FIELD_STONES: RefractionScene = {
    name: 'fieldStones',
    solids: [
        // O cômodo sem o teto: o sol entra por cima.
        ...room(0.1).filter((x) => x.id !== 2),
        FIELD_WATER,
        ...Array.from({ length: STONE_GRID.side ** 2 }, (_, k): Solid => {
            const [x, y, z] = stoneCenter(k);
            return {
                id: 30 + k,
                shape: {
                    kind: 'box',
                    min: [x - STONE_HALF, y - STONE_HALF, z - STONE_HALF],
                    max: [x + STONE_HALF, y + STONE_HALF, z + STONE_HALF],
                },
                albedo: STONE_ALBEDO,
                copy: true,
            };
        }),
        {
            id: 29,
            shape: {
                kind: 'box',
                min: [
                    STONE_SLAB.center[0] - STONE_SLAB.half,
                    STONE_SLAB.center[1] - STONE_HALF,
                    STONE_SLAB.center[2] - STONE_SLAB.half,
                ],
                max: [
                    STONE_SLAB.center[0] + STONE_SLAB.half,
                    STONE_SLAB.center[1] + STONE_HALF,
                    STONE_SLAB.center[2] + STONE_SLAB.half,
                ],
            },
            albedo: STONE_ALBEDO,
        },
    ],
    camera: { position: [0, 1.9, 1.3], target: [0, 0.2, 0], fovY: 0.75 },
    // O sol com sombra, inclinado para a câmera: as faces dos cubos viradas para ela ficam sem a luz dele (a sombra
    // da parede do fundo não chega às pedras).
    suns: [{ direction: [0.1, -1, 0.35], illuminance: 30 }],
    shadows: true,
    still: true,
    copies: STONE_GRID,
    photons: 4096,
};

// ── O motor ──────────────────────────────────────────────────────────────────────────────────────────────────────

const AXES = ['x', 'y', 'z'] as const;

/** Quatérnio (x, y, z, w) de `angle` em torno de `axis`. */
const quatAxis = (axis: Vec3, angle: number): [number, number, number, number] => {
    const s = Math.sin(angle / 2);
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};
const quatMul = (a: readonly number[], b: readonly number[]): [number, number, number, number] => [
    a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
    a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
    a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
    a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];

/** Constante escalar e de cor como nós. */
const scalarNode = (value: number) => nodes.math.value.with({ value });
const colorNode = (value: Vec3) => nodes.math.value3.with({ value: [...value] });

/**
 * A função `material` do sólido montada pelo grafo de nós (o caminho de autoria do desenvolvedor): o mesmo material da
 * referência — o vidro por `bsdf.dielectric` + `bsdf.transmission`, com a prioridade do meio e a parede fina pelos nós
 * de fechamento; o opaco por `bsdf.diffuse` e `bsdf.emission`, o xadrez pela posição de mundo.
 */
function materialOf(s: Solid): MaterialFunction {
    const g = s.glass;
    if (g !== undefined) {
        const roughness = g.roughness ?? 0;
        const graph: Record<string, GraphNode> = {
            reflect: nodes.bsdf.dielectric.with({
                ior: g.ior,
                tint: [1, 1, 1],
                roughness,
                anisotropy: 0,
                tangent: [0, 0, 0],
            }),
            transmit: nodes.bsdf.transmission.with({
                ior: g.ior,
                color: [...(g.color ?? [1, 1, 1])],
                depth: g.depth ?? 0,
                abbe: g.abbe ?? 0,
                roughness,
            }),
            glass: nodes.closure.add,
        };
        const links: [string, string][] = [
            ['reflect.value', 'glass.a'],
            ['transmit.value', 'glass.b'],
        ];
        let out = 'glass.value';
        if (g.bump?.kind === 'sines') {
            // O relevo (T065a): h = A · sen(k·x) · sen(k·z); a normal de sombreamento n − (∇h − (∇h·n) n), normalizada,
            // pelo nó `closure.normal` — a mesma conta de `bumpNormal` da referência.
            const k = g.bump.wavenumber;
            Object.assign(graph, {
                s: nodes.input.surfaceSample(),
                xyz: nodes.math.split3,
                k: scalarNode(k),
                ak: scalarNode(g.bump.amplitude * k),
                zero: scalarNode(0),
                kx: nodes.math.mul,
                kz: nodes.math.mul,
                sx: nodes.math.sin,
                cx: nodes.math.cos,
                sz: nodes.math.sin,
                cz: nodes.math.cos,
                cxsz: nodes.math.mul,
                sxcz: nodes.math.mul,
                gx: nodes.math.mul,
                gz: nodes.math.mul,
                grad: nodes.math.combine3,
                gn: nodes.math.dot,
                along: nodes.math.scale3,
                tangent: nodes.math.sub3,
                bent: nodes.math.sub3,
                shading: nodes.math.normalize,
                bump: nodes.closure.normal,
            });
            links.push(
                ['s.world_position', 'xyz.v'],
                ['xyz.x', 'kx.a'],
                ['k.value', 'kx.b'],
                ['xyz.z', 'kz.a'],
                ['k.value', 'kz.b'],
                ['kx.value', 'sx.x'],
                ['kx.value', 'cx.x'],
                ['kz.value', 'sz.x'],
                ['kz.value', 'cz.x'],
                ['cx.value', 'cxsz.a'],
                ['sz.value', 'cxsz.b'],
                ['sx.value', 'sxcz.a'],
                ['cz.value', 'sxcz.b'],
                ['cxsz.value', 'gx.a'],
                ['ak.value', 'gx.b'],
                ['sxcz.value', 'gz.a'],
                ['ak.value', 'gz.b'],
                ['gx.value', 'grad.x'],
                ['zero.value', 'grad.y'],
                ['gz.value', 'grad.z'],
                ['grad.value', 'gn.a'],
                ['s.normal', 'gn.b'],
                ['s.normal', 'along.v'],
                ['gn.value', 'along.s'],
                ['grad.value', 'tangent.a'],
                ['along.value', 'tangent.b'],
                ['s.normal', 'bent.a'],
                ['tangent.value', 'bent.b'],
                ['bent.value', 'shading.v'],
                [out, 'bump.c'],
                ['shading.value', 'bump.normal'],
            );
            out = 'bump.value';
        }
        if (g.bump?.kind === 'ripple') {
            // As ondulações (T065b): o nó `surface.ripple` na posição, na normal e no tempo da amostra, até
            // `closure.normal`.
            const r = g.bump;
            Object.assign(graph, {
                s: nodes.input.surfaceSample(),
                ripple: nodes.surface.ripple.with({
                    strength: r.strength,
                    size: r.size,
                    speed: r.speed,
                    up: [...r.up],
                }),
                bump: nodes.closure.normal,
            });
            links.push(
                ['s.world_position', 'ripple.position'],
                ['s.normal', 'ripple.normal'],
                ['s.time', 'ripple.time'],
                [out, 'bump.c'],
                ['ripple.value', 'bump.normal'],
            );
            out = 'bump.value';
        }
        if (g.priority !== undefined) {
            graph.priority = nodes.closure.mediumPriority.with({ priority: g.priority });
            links.push([out, 'priority.c']);
            out = 'priority.value';
        }
        // O plano de vidro é placa de espessura zero, como o quadrilátero da referência.
        if (s.shape.kind === 'pane') {
            graph.thin = nodes.closure.thinWalled;
            links.push([out, 'thin.c']);
            out = 'thin.value';
        }
        return materialGraph(graph, links, out);
    }
    if (s.mirror !== undefined)
        return materialGraph(
            { metal: nodes.bsdf.conductor.with({ color: [...s.mirror], roughness: 0 }) },
            [],
            'metal.value',
        );
    const graph: Record<string, GraphNode> = {
        diffuse: nodes.bsdf.diffuse.with({ color: [...(s.albedo ?? [0, 0, 0])], roughness: 0 }),
    };
    const links: [string, string][] = [];
    const c = s.checker;
    if (c !== undefined) {
        // A casa: floor(a / tamanho) + floor(b / tamanho); ímpar com 2 · fract(casa / 2) = 1.
        const [a, b] = c.axes;
        Object.assign(graph, {
            p: nodes.input.worldPosition(),
            axes: nodes.math.split3,
            size: scalarNode(c.size),
            da: nodes.math.div,
            db: nodes.math.div,
            fa: nodes.math.floor,
            fb: nodes.math.floor,
            cell: nodes.math.add,
            half: scalarNode(0.5),
            two: scalarNode(2),
            halfCell: nodes.math.mul,
            parity: nodes.math.fract,
            odd: nodes.math.mul,
        });
        links.push(
            ['p.world_position', 'axes.v'],
            [`axes.${AXES[a]}`, 'da.a'],
            ['size.value', 'da.b'],
            [`axes.${AXES[b]}`, 'db.a'],
            ['size.value', 'db.b'],
            ['da.value', 'fa.x'],
            ['db.value', 'fb.x'],
            ['fa.value', 'cell.a'],
            ['fb.value', 'cell.b'],
            ['cell.value', 'halfCell.a'],
            ['half.value', 'halfCell.b'],
            ['halfCell.value', 'parity.x'],
            ['parity.value', 'odd.a'],
            ['two.value', 'odd.b'],
        );
        const pick = (name: string, pair: readonly [Vec3, Vec3], into: string): void => {
            graph[`${name}Even`] = colorNode(pair[0]);
            graph[`${name}Odd`] = colorNode(pair[1]);
            graph[name] = nodes.condition.select3;
            links.push(
                [`${name}Even.value`, `${name}.if_false`],
                [`${name}Odd.value`, `${name}.if_true`],
                ['odd.value', `${name}.condition`],
                [`${name}.value`, into],
            );
        };
        if (c.albedo !== undefined) pick('albedo', c.albedo, 'diffuse.color');
        if (c.emission !== undefined) pick('emission', c.emission, 'emit.color');
    }
    if (s.emission !== undefined || c?.emission !== undefined) {
        graph.emit = nodes.bsdf.emission.with({
            color: [...(s.emission ?? [0, 0, 0])],
            luminance: 1,
        });
        graph.surface = nodes.closure.add;
        links.push(['diffuse.value', 'surface.a'], ['emit.value', 'surface.b']);
        return materialGraph(graph, links, 'surface.value');
    }
    return materialGraph(graph, links, 'diffuse.value');
}

/** Monta a cena no motor; devolve a câmera. */
function buildEngine(app: Application, scene: RefractionScene, aspect = W / H): Camera {
    for (const s of scene.solids) {
        if (s.particles !== undefined) {
            app.world.insert(new ParticlePhysics({ particleSpacing: s.particles.spacing }));
            app.world.insert(
                new FluidBody({ algorithm: 'SPH', position: [...s.particles.positions] }).add(
                    materialOf(s),
                ),
            );
            continue;
        }
        if (s.copy === true && scene.instanced === true) continue;
        const sh = s.shape;
        let entity;
        if (sh.kind === 'box') {
            const size = [0, 1, 2].map((k) => sh.max[k]! - sh.min[k]!);
            const center = [0, 1, 2].map((k) => (sh.max[k]! + sh.min[k]!) / 2);
            entity = new BoxGeometry({ size }).add(
                new Transform({
                    position: [...center, 1],
                    rotation: quatAxis([0, 1, 0], sh.yaw ?? 0),
                }),
            );
        } else if (sh.kind === 'sphere') {
            entity = new SphereGeometry({
                radius: sh.radius,
                latSegments: 128,
                lonSegments: 256,
            }).add(new Transform({ position: [...sh.center, 1] }));
        } else {
            // O plano em XZ (normal +y) de pé (normal +z) e girado em y.
            const rotation = quatMul(quatAxis([0, 1, 0], sh.yaw), quatAxis([1, 0, 0], Math.PI / 2));
            entity = new PlaneGeometry({ size: [sh.width, sh.height] }).add(
                new Transform({ position: [...sh.center, 1], rotation }),
            );
        }
        app.world.insert(
            entity
                .add(new StandardMaterial({ albedo: [1, 1, 1, 1], roughness: 1 }))
                .add(materialOf(s)),
        );
    }
    const mould = scene.solids.find((x) => x.copy === true);
    if (scene.instanced === true && scene.copies !== undefined && mould?.shape.kind === 'box') {
        // As caixas como cópias de uma peça: os pontos da grade (os vértices dela) no dono do grafo, à altura do centro.
        const { side, span, center } = scene.copies;
        const owner = new Transform({ position: [...center, 1] });
        const piece = new InstanceRange({ capacity: side * side, owner });
        app.world.insert(
            new SetGraph({
                graph: new NodeGraph({
                    nodes: {
                        g: nodes.set.grid.with({ resolution: [side, side], size: [span, span] }),
                        pts: meshToPoints('vertices'),
                        rocks: instanceOnPoints(),
                        out: instancesOutput(1),
                    },
                    links: [
                        ['g.mesh', 'pts.mesh'],
                        ['pts.points', 'rocks.points'],
                        ['rocks.instances', 'out.instances'],
                    ],
                }),
            })
                .add(new GraphGeometry({ vertexCapacity: 1, indexCapacity: 3 }))
                .add(new GraphInstances([piece]))
                .add(owner),
        );
        const sh = mould.shape;
        app.world.insert(
            new BoxGeometry({ size: [0, 1, 2].map((k) => sh.max[k]! - sh.min[k]!) })
                .add(new StandardMaterial({ albedo: [1, 1, 1, 1], roughness: 1 }))
                .add(materialOf(mould))
                .add(new Transform())
                .add(piece),
        );
    }
    // O espelho pede a estrutura de raios para o reflexo traçado; ela só entra sozinha com a luz rebatida, um
    // transmissivo ou uma luz de área com sombra.
    if (scene.solids.some((x) => x.mirror !== undefined) && (scene.areas ?? []).length === 0)
        app.world.insert(new RayScene());
    if (scene.directOnly === true) app.defaults.renderer.caustics.enabled = false;
    if (scene.photons !== undefined) app.defaults.renderer.caustics.photons = scene.photons;
    const castShadow = scene.shadows === true;
    for (const p of scene.points ?? [])
        app.world.insert(
            new PointLight({
                position: [...p.position, 1],
                intensity: p.intensity,
                range: 0,
                castShadow,
                ...(p.radius !== undefined ? { radius: p.radius, visible: false } : {}),
            }),
        );
    for (const sun of scene.suns ?? [])
        app.world.insert(
            new DirectionalLight({
                direction: [...sun.direction, 0],
                intensity: sun.illuminance,
                castShadow,
                ...(sun.angularRadius !== undefined
                    ? { angularRadius: sun.angularRadius, visible: false }
                    : {}),
            }),
        );
    for (const spot of scene.spots ?? [])
        app.world.insert(
            new SpotLight({
                position: [...spot.position, 1],
                direction: [...spot.direction, 0],
                intensity: spot.intensity,
                range: 0,
                innerCone: spot.innerCone,
                outerCone: spot.outerCone,
                castShadow,
                ...(spot.radius !== undefined ? { radius: spot.radius, visible: false } : {}),
            }),
        );
    for (const a of scene.areas ?? [])
        app.world.insert(
            a.round === undefined
                ? new RectLight({
                      position: [...a.center, 1],
                      direction: [...a.direction, 0],
                      right: [...a.right],
                      size: [...a.size],
                      intensity: a.luminance,
                      castShadow: true,
                      visible: a.visible !== false,
                  })
                : new AreaLight({
                      shape: a.round.shape,
                      radius: a.round.radius,
                      position: [...a.center, 1],
                      direction: [...a.direction, 0],
                      intensity: a.luminance,
                      castShadow: true,
                      visible: a.visible !== false,
                  }),
        );
    const c = scene.camera;
    const camera = new Camera({
        fov: c.fovY,
        aspect,
        aspectMode: 'fixed',
        near: 0.02,
        far: 30,
    }).add(
        new Transform({
            position: [...c.position, 1],
            rotation: Transform.lookRotation(c.position, c.target),
        }),
    );
    app.world.insert(camera);
    return camera;
}

/**
 * Imagem do motor: a média do alvo HDR em `SAMPLES` quadros, os quadros que gravaram a cópia da tela e, por pixel, a
 * média do que o traçado da refração escreveu — a luminância traçada (transmitida mais refletida) e a energia contada
 * como absorvida no limite de interfaces (o alfa de `Refraction.radiance`, T044); vazias sem os alvos da refração.
 */
interface EngineImage {
    readonly rgb: Float32Array;
    readonly sceneCopyFrames: number;
    readonly traced: Float32Array;
    readonly truncated: Float32Array;
    /**
     * Por pixel, a variância do sinal traçado (`radiance`, uma amostra por quadro, antes do filtro) entre os quadros,
     * somada nos três canais, e o quadrado da média dele, somado nos canais (o ruído relativo de uma região é a razão
     * das médias dos dois).
     */
    readonly tracedVariance: Float32Array;
    readonly tracedMean2: Float32Array;
    /** A luminância do sinal traçado de cada quadro nos pixels `watch` (quadro a quadro, `watch.length` por quadro). */
    readonly watched: Float32Array;
    /** O quadro da refração (`Refraction.frame`) de cada quadro do acúmulo: a vez do bloco 2×2 da meia resolução. */
    readonly refractionFrames: Uint32Array;
    readonly app: Application;
    close(): void;
}

/**
 * Desenha a cena no motor (`gi`: sem a iluminação global, com ela desligada ou ligada; `aa`: o antisserrilhado, o
 * acúmulo por padrão; `watch`: os pixels de que guardar o sinal traçado de cada quadro) e devolve a média.
 */
async function renderEngine(
    scene: RefractionScene,
    gi: 'absent' | 'off' | 'on' = 'absent',
    aa: AntialiasingMode = 'accumulate',
    watch: readonly number[] = [],
): Promise<EngineImage> {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        antialias: aa,
        profiling: 'passes',
    });
    app.events.on('engineError', (e) =>
        engineErrors.push(`${scene.name}: ${e.stage}: ${e.message}`),
    );
    app.events.on('extensionRejected', (e) =>
        engineErrors.push(`${scene.name}: extensionRejected ${e.point}:${e.line}: ${e.message}`),
    );
    app.defaults.renderer.antialiasing.data.sequence = SAMPLES;
    app.defaults.ambient.data.intensity = 0;
    const camera = buildEngine(app, scene);
    const ready = { revision: -1, at: 0 };
    if (gi !== 'absent') {
        app.events.on('globalIlluminationReady', (e) => {
            ready.revision = e.revision;
            ready.at = performance.now();
        });
        app.world.insert(
            new GlobalIllumination({
                quality: 'high',
                bounces: 3,
                probeSpacing: 0.3,
                cascades: 1,
                center: [0, 1.5, 0],
                enabled: gi === 'on',
            }),
        );
    }
    await app.whenReady({ timeoutMs: 60_000 });
    if (gi === 'on') {
        const limit = performance.now() + 120_000;
        while (ready.revision < 0 || performance.now() - ready.at < 1000) {
            if (performance.now() > limit)
                throw new Error('a iluminação global não ficou pronta em 120 s');
            app.step(1 / 60);
            await new Promise((r) => setTimeout(r, 50));
        }
    }
    if (scene.photons !== undefined) {
        // As cáusticas entram quando os kernels delas ficam prontos (o passe aparece nos tempos do quadro); depois,
        // os quadros em que a média móvel do hash assenta.
        const photons = { traced: false };
        const seen = app.events.on('gpuFrameTimed', (e: GpuFrameTimedPayload) => {
            if (Object.keys(e.passesMs).some((k) => k.includes('CausticsFlow')))
                photons.traced = true;
        });
        const limit = performance.now() + 120_000;
        while (!photons.traced) {
            if (performance.now() > limit)
                throw new Error('as cáusticas não ficaram prontas em 120 s');
            app.step(0);
            await new Promise((r) => setTimeout(r, 50));
        }
        seen();
        for (let k = 0; k < 60; k++) app.step(0);
    }
    let sceneCopyFrames = 0;
    const off = app.events.on('gpuFrameTimed', (e: GpuFrameTimedPayload) => {
        if (Object.keys(e.passesMs).some((k) => k.includes('sceneCopy'))) sceneCopyFrames++;
    });
    // A acumulação recomeça no corte: os SAMPLES quadros seguintes são as posições da amostra 1 a SAMPLES.
    camera.cut();
    const texture = app.resources.textureOf(app.defaults.targets, 'color');
    if (texture === undefined) throw new Error('alvo HDR não alocado');
    const rgb = new Float32Array(W * H * 3);
    const traced = new Float32Array(W * H);
    const truncated = new Float32Array(W * H);
    const sum = new Float64Array(W * H * 3);
    const sq = new Float64Array(W * H * 3);
    const watched = new Float32Array(SAMPLES * watch.length);
    const refractionFrames = new Uint32Array(SAMPLES);
    const lum = (d: Float32Array, i: number): number =>
        luminanceLinear(d.subarray(i * 4, i * 4 + 3));
    for (let f = 0; f < SAMPLES; f++) {
        app.step(scene.still === true ? 0 : 1 / 60);
        const img = await readHdrTexture(app, texture);
        for (let i = 0; i < W * H; i++)
            for (let k = 0; k < 3; k++) rgb[i * 3 + k]! += img.data[i * 4 + k]! / SAMPLES;
        const refraction = app.defaults.renderer.refractionResource;
        // O quadro da vez do representante: os quadros desde o último corte da câmera (o corte foi logo antes do laço; o
        // motor os conta na GPU, em `CameraMatrices.history.y`).
        refractionFrames[f] = f;
        const radiance = app.resources.textureOf(refraction, 'radiance');
        if (radiance === undefined) continue;
        const t = (await readHdrTexture(app, radiance)).data;
        for (let i = 0; i < W * H; i++) {
            traced[i]! += lum(t, i) / SAMPLES;
            truncated[i]! += t[i * 4 + 3]! / SAMPLES;
            for (let k = 0; k < 3; k++) {
                const v = t[i * 4 + k]!;
                sum[i * 3 + k]! += v;
                sq[i * 3 + k]! += v * v;
            }
        }
        watch.forEach((i, j) => (watched[f * watch.length + j] = lum(t, i)));
    }
    const tracedVariance = new Float32Array(W * H);
    const tracedMean2 = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++)
        for (let k = 0; k < 3; k++) {
            const m = sum[i * 3 + k]! / SAMPLES;
            tracedMean2[i]! += m * m;
            tracedVariance[i]! += Math.max(0, sq[i * 3 + k]! / SAMPLES - m * m);
        }
    // Os tempos chegam alguns quadros depois.
    await new Promise((r) => setTimeout(r, 300));
    off();
    return {
        rgb,
        sceneCopyFrames,
        traced,
        truncated,
        tracedVariance,
        tracedMean2,
        watched,
        refractionFrames,
        app,
        close() {
            app.dispose();
            canvas.remove();
        },
    };
}

// ── A referência ─────────────────────────────────────────────────────────────────────────────────────────────────

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

/** A mesma cena no traçador da CPU. */
function referenceScene(scene: RefractionScene): { scene: PtScene; camera: PtCamera } {
    const objects: PtObject[] = scene.solids.map((s) => {
        const sh = s.shape;
        let shape: PtObject['shape'];
        if (sh.kind === 'box')
            shape = { kind: 'box', min: sh.min, max: sh.max, rotationY: sh.yaw ?? 0 };
        else if (sh.kind === 'sphere')
            shape = { kind: 'sphere', center: sh.center, radius: sh.radius };
        else {
            // O plano de pé, girado `yaw` em y: x local → (cos, 0, −sen).
            const u: Vec3 = [sh.width * Math.cos(sh.yaw), 0, -sh.width * Math.sin(sh.yaw)];
            const v: Vec3 = [0, sh.height, 0];
            shape = {
                kind: 'quad',
                corner: sub3(sub3(sh.center, scale3(u, 0.5)), scale3(v, 0.5)),
                u,
                v,
            };
        }
        return {
            id: s.id,
            shape,
            material: {
                albedo: s.albedo ?? [0, 0, 0],
                ...(s.emission !== undefined ? { emission: s.emission } : {}),
                ...(s.glass !== undefined ? { dielectric: s.glass } : {}),
                ...(s.mirror !== undefined ? { mirror: s.mirror } : {}),
                ...(s.checker !== undefined ? { checker: s.checker } : {}),
            },
        };
    });
    return {
        scene: {
            objects,
            lights: [
                ...(scene.points ?? []).map((p) => ({
                    kind: 'point' as const,
                    position: p.position,
                    intensity: [p.intensity, p.intensity, p.intensity] as Vec3,
                    ...(p.radius !== undefined ? { radius: p.radius } : {}),
                })),
                ...(scene.suns ?? []).map((sun) => ({
                    kind: 'directional' as const,
                    direction: sun.direction,
                    illuminance: [sun.illuminance, sun.illuminance, sun.illuminance] as Vec3,
                    ...(sun.angularRadius !== undefined
                        ? { angularRadius: sun.angularRadius }
                        : {}),
                })),
                ...(scene.spots ?? []).map((spot) => ({
                    kind: 'spot' as const,
                    position: spot.position,
                    direction: spot.direction,
                    intensity: [spot.intensity, spot.intensity, spot.intensity] as Vec3,
                    innerCone: spot.innerCone,
                    outerCone: spot.outerCone,
                    ...(spot.radius !== undefined ? { radius: spot.radius } : {}),
                })),
                ...(scene.areas ?? []).map((a) => ({
                    kind: 'area' as const,
                    source: {
                        shape: a.round?.shape ?? ('rect' as const),
                        center: a.center,
                        normal: a.direction,
                        axis: a.right,
                        a: a.round?.radius ?? a.size[0] / 2,
                        b: a.round === undefined ? a.size[1] / 2 : 0,
                    },
                    radiance: [a.luminance, a.luminance, a.luminance] as Vec3,
                    visible: a.visible !== false,
                })),
            ],
        },
        camera: {
            position: scene.camera.position,
            target: scene.camera.target,
            fovY: scene.camera.fovY,
        },
    };
}

/** A referência de `SAMPLES` amostras por pixel (`firstSample`: outra sequência, independente). */
async function renderReference(
    scene: RefractionScene,
    firstSample = 0,
    samples = SAMPLES,
): Promise<PtImage> {
    const { scene: pt, camera } = referenceScene(scene);
    return renderPathTracedParallel(pt, camera, {
        width: W,
        height: H,
        samples,
        bounces: 0,
        // A luz direta vista pelos espelhos, sem a luz rebatida entre as superfícies difusas (o motor aqui não a tem).
        mirrors: 4,
        firstSample,
    });
}

// ── Medidas ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Pixels de cada região (id visto no centro na referência) a ≥ 2 px de qualquer outro id. */
function interiorRegions(ids: Int32Array): Map<number, number[]> {
    const out = new Map<number, number[]>();
    for (let y = 2; y < H - 2; y++)
        for (let x = 2; x < W - 2; x++) {
            const id = ids[y * W + x]!;
            if (id < 0) continue;
            let inside = true;
            for (let dy = -2; dy <= 2 && inside; dy++)
                for (let dx = -2; dx <= 2; dx++)
                    if (ids[(y + dy) * W + x + dx] !== id) {
                        inside = false;
                        break;
                    }
            if (!inside) continue;
            let list = out.get(id);
            if (list === undefined) out.set(id, (list = []));
            list.push(y * W + x);
        }
    return out;
}

const meanOf = (rgb: Float32Array, pixels: readonly number[]): Vec3 => {
    const s = [0, 0, 0];
    for (const p of pixels) for (let k = 0; k < 3; k++) s[k]! += rgb[p * 3 + k]!;
    return [s[0]! / pixels.length, s[1]! / pixels.length, s[2]! / pixels.length];
};

/** Erro relativo por canal (o piso: 5 % da luminância, para canais quase pretos). */
function relError(a: Vec3, ref: Vec3): number {
    const lum = luminanceLinear(ref);
    let worst = 0;
    for (let k = 0; k < 3; k++)
        worst = Math.max(worst, Math.abs(a[k]! - ref[k]!) / Math.max(ref[k]!, 0.05 * lum, 1e-6));
    return worst;
}

/** Os quatro quadrantes do retângulo de uma região (os que têm ≥ 50 pixels). */
function quadrants(pixels: readonly number[]): number[][] {
    const xs = pixels.map((p) => p % W);
    const ys = pixels.map((p) => Math.floor(p / W));
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const q: number[][] = [[], [], [], []];
    pixels.forEach((p, i) => q[(xs[i]! < cx ? 0 : 1) + (ys[i]! < cy ? 0 : 2)]!.push(p));
    return q.filter((list) => list.length >= 50);
}

/** O pior erro das regiões e dos quadrantes de `img` contra `ref` (as regiões com ≥ 100 pixels). */
function regionErrors(
    img: Float32Array,
    ref: Float32Array,
    regions: Map<number, number[]>,
): { worst: number; where: string; lines: string[] } {
    let worst = 0;
    let where = '';
    const lines: string[] = [];
    for (const [id, pixels] of regions) {
        if (pixels.length < 100) continue;
        const parts = [pixels, ...quadrants(pixels)];
        const errs = parts.map((p) => relError(meanOf(img, p), meanOf(ref, p)));
        const e = Math.max(...errs);
        lines.push(
            `região ${id} (${pixels.length} px): ${pct(errs[0]!)}; quadrantes até ${pct(e)}; luminância média ${luminanceLinear(meanOf(img, pixels)).toFixed(4)} (referência ${luminanceLinear(meanOf(ref, pixels)).toFixed(4)})`,
        );
        if (e > worst) {
            worst = e;
            where = `região ${id}`;
        }
    }
    return { worst, where, lines };
}

/** Luminância de uma linha (`transpose`: de uma coluna) da imagem. */
function lineOf(rgb: Float32Array, v: number, transpose: boolean): Float32Array {
    const n = transpose ? H : W;
    const out = new Float32Array(n);
    for (let u = 0; u < n; u++) {
        const i = (transpose ? u * W + v : v * W + u) * 3;
        out[u] = luminanceLinear(rgb.subarray(i, i + 3));
    }
    return out;
}

/**
 * Degraus da borda vista pela lente contra a referência. Na referência, por linha e por coluna, as bordas nítidas que
 * atravessam a linha: onde a luminância cruza o meio entre o claro e o escuro a 3 px de cada lado (dentro da região;
 * contraste ≥ 4×, diferença ≥ 0,3, o salto entre os dois pixels ≥ 25 % dela e os vizinhos do salto a ≥ 25 % dela do
 * meio, cada um do seu lado — a borda de um pixel, não a rampa), e só as resolvidas (nenhum outro cruzamento
 * desse meio a < 6 px: junto da beirada da lente o xadrez comprimido tem casas de 2–4 px). Na imagem medida, onde a
 * mesma linha cruza o mesmo nível mais perto (até 3 px; sem cruzamento, conta como degrau). Degrau: a borda deslocada
 * ≥ 1 px de onde a referência a põe. Devolve os degraus, as bordas medidas e o percentil 99 do deslocamento.
 */
function edgeSteps(
    rgb: Float32Array,
    ref: Float32Array,
    pixels: readonly number[],
): { steps: number; crossings: number; p99: number } {
    const inside = new Uint8Array(W * H);
    for (const p of pixels) inside[p] = 1;
    const offsets: number[] = [];
    let steps = 0;
    /** Cruzamentos do nível `mid` na linha `l` entre `a` e `b` (posição subpixel). */
    const crossingsOf = (l: Float32Array, mid: number, a: number, b: number): number[] => {
        const out: number[] = [];
        for (let u = Math.max(0, a); u < Math.min(l.length - 1, b); u++) {
            const p = l[u]! - mid;
            const q = l[u + 1]! - mid;
            if (p !== q && (p === 0 || Math.sign(p) !== Math.sign(q))) out.push(u + p / (p - q));
        }
        return out;
    };
    for (const transpose of [false, true]) {
        const [nu, nv] = transpose ? [H, W] : [W, H];
        const ok = (u: number, v: number): boolean =>
            (transpose ? inside[u * W + v] : inside[v * W + u]) === 1;
        for (let v = 0; v < nv; v++) {
            const r = lineOf(ref, v, transpose);
            const m = lineOf(rgb, v, transpose);
            for (let u = 3; u < nu - 4; u++) {
                if (!ok(u - 3, v) || !ok(u + 4, v)) continue;
                const lo = Math.min(r[u - 3]!, r[u + 4]!);
                const hi = Math.max(r[u - 3]!, r[u + 4]!);
                if (hi < 4 * lo || hi - lo < 0.3) continue;
                const mid = 0.5 * (lo + hi);
                const a = r[u]! - mid;
                const b = r[u + 1]! - mid;
                if (a === 0 || Math.sign(a) === Math.sign(b) || Math.abs(b - a) < 0.25 * (hi - lo))
                    continue;
                // Só a borda de um pixel: os vizinhos do salto a ≥ 25 % do contraste do meio, cada um do seu lado. Na
                // borda em rampa ou com patamar no meio (o relevo dobra a casa do xadrez em degraus de meio contraste), um
                // desvio de poucos % num pixel do patamar move o cruzamento de 1 a 2 px: a referência de 64 amostras (as
                // que cada pixel do motor recebe na meia resolução, 256 quadros ÷ 4) já dava 1 degrau assim (T075).
                const before = (r[u - 1]! - mid) * Math.sign(a);
                const after = (r[u + 2]! - mid) * Math.sign(b);
                if (before < 0.25 * (hi - lo) || after < 0.25 * (hi - lo)) continue;
                const x = u + a / (a - b);
                if (
                    crossingsOf(r, mid, u - 6, u + 7).some(
                        (y) => Math.abs(y - x) > 1e-6 && Math.abs(y - x) < 6,
                    )
                )
                    continue;
                const near = crossingsOf(m, mid, u - 4, u + 5);
                const d = Math.min(3, ...near.map((y) => Math.abs(y - x)));
                if (d >= 1) steps++;
                offsets.push(d);
            }
        }
    }
    offsets.sort((p, q) => p - q);
    const p99 = offsets.length === 0 ? 0 : offsets[Math.floor(0.99 * (offsets.length - 1))]!;
    return { steps, crossings: offsets.length, p99 };
}

/**
 * Diagnóstico (`?dump=1`): a referência, o motor e a diferença × 4 lado a lado, com mapeamento x/(1 + x) e gama 2,2
 * (fixture `zz-refraction-<cena>.png`, fora do commit).
 */
async function dump(name: string, ref: Float32Array, img: Float32Array): Promise<void> {
    if (new URLSearchParams(location.search).get('dump') !== '1') return;
    const data = new ImageData(W * 3, H);
    const tone = (v: number): number =>
        Math.round(255 * Math.pow(Math.max(0, v) / (1 + Math.max(0, v)), 1 / 2.2));
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 3;
            for (let k = 0; k < 3; k++) {
                data.data[(y * W * 3 + x) * 4 + k] = tone(ref[i + k]!);
                data.data[(y * W * 3 + W + x) * 4 + k] = tone(img[i + k]!);
                data.data[(y * W * 3 + 2 * W + x) * 4 + k] = tone(
                    4 * Math.abs(img[i + k]! - ref[i + k]!),
                );
            }
            for (let c = 0; c < 3; c++) data.data[(y * W * 3 + c * W + x) * 4 + 3] = 255;
        }
    const c = new OffscreenCanvas(W * 3, H);
    c.getContext('2d')!.putImageData(data, 0, 0);
    await writeFixture(
        `zz-refraction-${name}.png`,
        new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()),
    );
}

// ── Casos ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Compara uma cena; devolve as regiões e a imagem do motor (para quem mede mais). */
/** Lê de volta `bytes` bytes de um buffer, ou de uma textura (linhas de `rowBytes`), num buffer de leitura. */
async function readBack(
    app: Application,
    source:
        | { readonly kind: 'buffer'; readonly spec: unknown; readonly bytes: number }
        | {
              readonly kind: 'texture';
              readonly spec: { readonly width: number; readonly height: number };
              readonly rowBytes: number;
          },
): Promise<{ data: ArrayBuffer; bytesPerRow: number }> {
    const bytesPerRow =
        source.kind === 'texture' ? Math.ceil(source.rowBytes / 256) * 256 : source.bytes;
    const rows = source.kind === 'texture' ? source.spec.height : 1;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `refraction_readback_${source.kind}_${bytesPerRow}x${rows}`,
        byteSize: bytesPerRow * rows,
    });
    app.core.record('refraction-readback', (frame) => {
        if (source.kind === 'buffer')
            frame.copy(source.spec as Parameters<typeof frame.copy>[0], staging, source.bytes);
        else
            frame.copyTextureToBuffer(
                source.spec as Parameters<typeof frame.copyTextureToBuffer>[0],
                staging,
                { bytesPerRow, rowsPerImage: rows },
                [source.spec.width, rows],
            );
    });
    app.core.submit();
    const data = await app.core.readback(staging);
    app.core.destroy(staging);
    return { data, bytesPerRow };
}

/**
 * O pedido da refração do último quadro (T041): cada pixel do interior de uma região da referência (a ≥ 2 px de outra)
 * tem pedido se e só se a primeira superfície no centro dele é um dielétrico; a contagem da fila, lida da GPU, é a dos
 * blocos 2×2 com pedido (a meia resolução da spec 039: um representante por bloco).
 */
async function checkRequest(
    scene: RefractionScene,
    engine: EngineImage,
    regions: Map<number, number[]>,
): Promise<void> {
    const refraction = engine.app.defaults.renderer.refractionResource;
    const request = engine.app.resources.textureOf(refraction, 'request');
    const count = engine.app.resources.bufferOf(refraction, 'queueCount');
    if (request === undefined || count === undefined) {
        check(false, `${scene.name}: pedido da refração não alocado`);
        return;
    }
    const { data, bytesPerRow } = await readBack(engine.app, {
        kind: 'texture',
        spec: request,
        rowBytes: request.width * 16,
    });
    // Quatro palavras por pixel (rgba32uint): a distância, as marcas e, nos pedidos de reflexo dos opacos lisos (marca
    // 4, spec 011 T114), a direção e a normal. `marked`: os pedidos dos transmissivos; `requested`: todos (a fila).
    const words = new Uint32Array(data);
    const marked = new Uint8Array(W * H);
    const requested = new Uint8Array(W * H);
    let total = 0;
    let mirrors = 0;
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const marks = words[(y * bytesPerRow) / 4 + x * 4 + 1]!;
            const v = marks & 1;
            const reflect = (marks & 4) !== 0 ? 1 : 0;
            requested[y * W + x] = v;
            marked[y * W + x] = v & (1 - reflect);
            total += v & (1 - reflect);
            mirrors += v & reflect;
        }
    const queued = new Uint32Array(
        (await readBack(engine.app, { kind: 'buffer', spec: count, bytes: 4 })).data,
    )[0]!;
    // A refração traça em meia resolução (spec 039): um representante por bloco 2×2 com pedido entra na fila.
    let blocks = 0;
    for (let y = 0; y < H; y += 2)
        for (let x = 0; x < W; x += 2)
            if (
                requested[y * W + x] === 1
                || (x + 1 < W && requested[y * W + x + 1] === 1)
                || (y + 1 < H && requested[(y + 1) * W + x] === 1)
                || (x + 1 < W && y + 1 < H && requested[(y + 1) * W + x + 1] === 1)
            )
                blocks++;
    const glass = new Set(scene.solids.filter((o) => o.glass !== undefined).map((o) => o.id));
    let wrong = 0;
    let interior = 0;
    for (const [id, pixels] of regions)
        for (const i of pixels) {
            interior++;
            if ((marked[i] === 1) !== glass.has(id)) wrong++;
        }
    // A luz que chega (`FrameTargets.light`, T065h): no pixel com pedido a cor é a do traçado, não a do opaco de trás —
    // a luz guardada dele não pode reiluminar o histórico da resolução temporal (a aresta de trás vista em linha reta
    // virava uma linha de pontos escuros sob o vidro). A composição escreve "sem luz medida" (zero, como o fundo).
    const light = engine.app.resources.textureOf(engine.app.defaults.targets, 'light');
    let lit = 0;
    if (light !== undefined) {
        const read = await readBack(engine.app, {
            kind: 'texture',
            spec: light,
            rowBytes: light.width * 8,
        });
        const halves = new Uint16Array(read.data);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                if (marked[y * W + x] !== 1) continue;
                // `rgba16float` (spec 041, T074): 4 meias por pixel; a luz guardada são as duas primeiras.
                const k = (y * read.bytesPerRow) / 2 + x * 4;
                // Meia precisão: zero (com ou sem sinal) só com expoente e mantissa nulos.
                if ((halves[k]! & 0x7fff) !== 0 || (halves[k + 1]! & 0x7fff) !== 0) lit++;
            }
    }
    log(
        `${scene.name}: pedido em ${total} pixels e ${mirrors} de reflexo de opaco liso (${blocks} blocos 2×2), fila ${queued}; interior das regiões ${interior} px, ${wrong} discordam da referência; ${lit} pixels com pedido guardam a luz de trás`,
    );
    check(light !== undefined, `${scene.name}: alvo da luz que chega não alocado`);
    check(lit === 0, `${scene.name}: ${lit} pixels com pedido guardam a luz do opaco de trás`);
    check(
        queued === blocks,
        `${scene.name}: fila com ${queued} pixels, ${blocks} blocos 2×2 com pedido`,
    );
    check(
        wrong === 0 && interior > 0,
        `${scene.name}: ${wrong} pixels do interior com o pedido diferente da referência`,
    );
}

/**
 * T065e: a mesma cena com a água de malha — a caixa no nível médio da superfície da água de partículas que os raios do
 * motor veem (raios verticais pelo ponto `ray_volume_hit` em oito pontos a 0,6–1 m do centro; a esfera é malha, não
 * entra na consulta). A água de malha é o caminho do traçado já conferido contra a referência nas outras cenas; a
 * diferença entre as duas imagens do motor mede o que é novo — o acerto do volume, o meio dele pelo grafo na pilha e a
 * câmera dentro dele —, sem a referência da CPU, que não tem a mesma superfície (o campo dos fluidos, com o relevo da
 * escala das partículas).
 */
async function meshWater(app: Application, scene: RefractionScene): Promise<RefractionScene> {
    const top = 1.5;
    const points: readonly [number, number][] = [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
        [0.6, 0],
        [-0.6, 0],
        [0, 0.6],
        [0, -0.6],
    ];
    const hits = await queryVolumeHits(
        app,
        points.map(([x, z]) => ({ o: [x, top, z] as Vec3, d: [0, -1, 0] as Vec3 })),
    );
    const levels = points.map((_, i) => (hits[i * 8 + 1]! > 0.5 ? top - hits[i * 8]! : NaN));
    if (levels.some((l) => !Number.isFinite(l)))
        throw new Error(
            `${scene.name}: a consulta não achou a superfície da água (${levels.join(', ')})`,
        );
    const level = levels.reduce((a, b) => a + b, 0) / levels.length;
    const spread = Math.max(...levels) - Math.min(...levels);
    log(
        `${scene.name}: nível da água de partículas ${level.toFixed(4)} m (variação ${(spread * 1000).toFixed(2)} mm em 8 pontos); a água de malha nele`,
    );
    return {
        ...scene,
        solids: scene.solids.map((x) => {
            if (x.particles === undefined || x.shape.kind !== 'box') return x;
            const shape = { ...x.shape, max: [x.shape.max[0], level, x.shape.max[2]] as Vec3 };
            return { id: x.id, shape, ...(x.glass !== undefined ? { glass: x.glass } : {}) };
        }),
    };
}

async function compareScene(
    input: RefractionScene,
): Promise<{ ref: PtImage; regions: Map<number, number[]>; engine: EngineImage }> {
    // Com a água de partículas, o alvo é o motor com a água de malha no nível que ele vê (T065e); a referência da CPU
    // só dá o objeto visto por pixel (as regiões).
    const field = input.solids.some((x) => x.particles !== undefined);
    const engine = await renderEngine(input);
    let scene = input;
    let ref: PtImage;
    let target: Float32Array;
    if (field) {
        scene = await meshWater(engine.app, input);
        ref = await renderReference(scene, 0, 1);
        const mesh = await renderEngine(scene);
        target = mesh.rgb;
        mesh.close();
    } else {
        ref = await renderReference(scene);
        target = ref.rgb;
    }
    const compare = scene.compare;
    const regions = new Map(
        [...interiorRegions(ref.ids)].filter(
            ([id]) => compare === undefined || compare.includes(id),
        ),
    );
    await checkRequest(scene, engine, regions);
    const limit = scene.limit ?? 0.03;
    const { worst, where, lines } = regionErrors(engine.rgb, target, regions);
    await dump(scene.name, target, engine.rgb);
    for (const l of lines) log(`  ${scene.name}: ${l}`);
    log(
        `${scene.name}: pior erro por região ${pct(worst)} (${where}; limite ${pct(limit)}); quadros com a cópia da tela ${engine.sceneCopyFrames}`,
    );
    check(
        worst <= limit,
        `${scene.name}: erro por região ${pct(worst)} em ${where} > ${pct(limit)}`,
    );
    check(
        engine.sceneCopyFrames === 0,
        `${scene.name}: ${engine.sceneCopyFrames} quadros com o passe de cópia da tela`,
    );
    return { ref, regions, engine };
}

/**
 * `fieldStones`: as pedras pequenas dentro da água de partículas. (1) O topo dos cubos, menores que o espaçamento dos
 * fótons, recebe a mesma luz que o topo da laje ao lado (a água é plana: a luz que a atravessa é uniforme) — a média
 * dos topos dos cubos a ≤ 3 % da do topo da laje; sem a pegada do fóton sozinho na superfície (`caustics_alone`) os
 * cubos liam a retirada da luz em linha reta com um quarto da reposição. (2) Nenhum pixel sem valor, na imagem e no
 * sinal traçado (a soma da direta com as cáusticas tem o piso em zero: `ray_direct_with_caustics`). (3) Os cubos como
 * cópias de uma peça contra uma entidade por cubo: por ladrilho de 40 px, ≤ 3 %.
 */
async function caseFieldStones(): Promise<void> {
    const engine = await renderEngine(FIELD_STONES);
    const level = (await meshWater(engine.app, FIELD_STONES)).solids.find((x) => x.id === 20)!
        .shape as { max: Vec3 };
    // O que cada pixel vê no topo das pedras: o raio da câmera até a água plana, refratado, até a altura dos topos.
    const top = STONE_GRID.center[1] + STONE_HALF;
    const eye = FIELD_STONES.camera.position;
    const small: number[] = [];
    const slab: number[] = [];
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const d = cameraRay(FIELD_STONES, x, y);
            if (d[1] >= 0) continue;
            const t = (level.max[1] - eye[1]) / d[1];
            // A refração na água plana (normal +y): a parte horizontal encolhe pelo índice.
            const h: Vec3 = [d[0] / 1.33, 0, d[2] / 1.33];
            const down = -Math.sqrt(1 - h[0] * h[0] - h[2] * h[2]);
            const u = (top - level.max[1]) / down;
            const [px, pz] = [eye[0] + d[0] * t + h[0] * u, eye[2] + d[2] * t + h[2] * u];
            const inside = (c: Vec3, half: number): boolean =>
                Math.abs(px - c[0]) < 0.5 * half && Math.abs(pz - c[2]) < 0.5 * half;
            if (inside(STONE_SLAB.center, STONE_SLAB.half)) slab.push(y * W + x);
            for (let k = 0; k < STONE_GRID.side ** 2; k++)
                if (inside(stoneCenter(k), STONE_HALF)) small.push(y * W + x);
        }
    const copies = await renderEngine({ ...FIELD_STONES, instanced: true });
    await dump('fieldStones', engine.rgb, copies.rgb);
    for (const [name, image] of [
        ['uma entidade por cubo', engine],
        ['cópias', copies],
    ] as const) {
        const [a, b] = [meanOf(image.rgb, small), meanOf(image.rgb, slab)].map(luminanceLinear);
        const ratio = a! / b!;
        let broken = 0;
        let negative = 0;
        for (let i = 0; i < W * H; i++) {
            const rgb = [0, 1, 2].map((k) => image.rgb[i * 3 + k]!);
            if (!Number.isFinite(image.traced[i]!) || !rgb.every(Number.isFinite)) broken++;
            else if (image.traced[i]! < 0 || rgb.some((v) => v < 0)) negative++;
        }
        log(
            `fieldStones, ${name}: o topo dos cubos ${a!.toFixed(4)} (${small.length} px) e o da laje ${b!.toFixed(4)} (${slab.length} px), razão ${ratio.toFixed(3)} (limite 0,97 a 1,03); ${broken} pixels sem valor e ${negative} negativos`,
        );
        check(negative === 0, `fieldStones, ${name}: ${negative} pixels de luz negativa`);
        check(
            small.length >= 100 && slab.length >= 400,
            `fieldStones: ${small.length} pixels dos cubos e ${slab.length} da laje (poucos para a medida)`,
        );
        check(
            Math.abs(ratio - 1) <= 0.03,
            `fieldStones, ${name}: o topo dos cubos a ${pct(Math.abs(ratio - 1))} do da laje > 3,00 %`,
        );
        check(broken === 0, `fieldStones, ${name}: ${broken} pixels sem valor`);
    }
    // A tela em ladrilhos de 40 px (as pedras estão atrás da água: a referência não dá a região delas).
    const tiles = new Map<number, number[]>();
    for (let i = 0; i < W * H; i++) {
        const tile = Math.floor((i % W) / 40) + 8 * Math.floor(Math.floor(i / W) / 40);
        let list = tiles.get(tile);
        if (list === undefined) tiles.set(tile, (list = []));
        list.push(i);
    }
    const { worst, where } = regionErrors(copies.rgb, engine.rgb, tiles);
    log(
        `fieldStones: os cubos como cópias contra uma entidade por cubo — pior erro por ladrilho ${pct(worst)} (${where}; limite 3,00 %)`,
    );
    check(
        worst <= 0.03,
        `fieldStones: os cubos copiados diferem das entidades em ${pct(worst)} (${where}) > 3,00 %`,
    );
    copies.close();
    engine.close();
}

/**
 * Amostras das referências da medida dos degraus: a posição de cada cruzamento da borda é medida contra a referência, e o
 * controle (outra referência, de amostras independentes) tem de dar 0 degraus — com 256 amostras o ruído da própria
 * referência desloca 1 cruzamento em 3401 além de 1 px; com 1024 o desvio padrão cai à metade.
 */
const STEP_SAMPLES = 1024;

async function caseLens(): Promise<void> {
    const { regions, engine } = await compareScene(LENS);
    try {
        const lens = regions.get(10) ?? [];
        const ref = await renderReference(LENS, 0, STEP_SAMPLES);
        // Controle da medida: a referência em blocos de 4 px (a imagem ampliada 4× sem filtro) tem degraus.
        const blocky = new Float32Array(ref.rgb.length);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const sy = Math.min(H - 1, 4 * Math.floor(y / 4) + 2);
                const sx = Math.min(W - 1, 4 * Math.floor(x / 4) + 2);
                blocky.set(
                    ref.rgb.subarray((sy * W + sx) * 3, (sy * W + sx) * 3 + 3),
                    (y * W + x) * 3,
                );
            }
        const b = edgeSteps(blocky, ref.rgb, lens);
        // E não acusa o ruído: outra referência, de amostras independentes, não tem degrau.
        const other = edgeSteps(
            (await renderReference(LENS, STEP_SAMPLES, STEP_SAMPLES)).rgb,
            ref.rgb,
            lens,
        );
        log(
            `lens: controle — outra referência (amostras independentes): ${other.steps} degraus em ${other.crossings} cruzamentos (p99 ${other.p99.toFixed(3)} px)`,
        );
        check(
            other.steps === 0,
            `lens: a medida dos degraus acusa o ruído da referência (${other.steps} de ${other.crossings})`,
        );
        log(
            `lens: controle — a referência em blocos de 4 px: ${b.steps} degraus em ${b.crossings} cruzamentos (p99 ${b.p99.toFixed(3)} px)`,
        );
        check(
            b.steps > b.crossings / 10,
            `lens: a medida dos degraus não acusa a imagem em blocos (${b.steps} de ${b.crossings})`,
        );
        const e = edgeSteps(engine.rgb, ref.rgb, lens);
        log(
            `lens: degraus da borda do xadrez vista pela lente — ${e.steps} em ${e.crossings} cruzamentos (p99 ${e.p99.toFixed(3)} px)`,
        );
        check(
            e.crossings > 200 && e.steps === 0,
            `lens: ${e.steps} degraus de pixel na borda vista pela lente (de ${e.crossings} cruzamentos)`,
        );
        // A energia contada como absorvida no limite de interfaces (o alfa da radiância traçada, T044), sobre toda a que
        // o traçado achou nos pixels da lente.
        let cut = 0;
        let total = 0;
        for (const i of lens) {
            cut += engine.truncated[i]!;
            total += engine.traced[i]! + engine.truncated[i]!;
        }
        if (total <= 0)
            check(false, 'lens: o traçado da refração não escreveu nos pixels da lente');
        else {
            const truncatedEnergy = cut / total;
            log(`lens: energia no limite de interfaces ${pct(truncatedEnergy)}`);
            // Variante A (2026-10-29, escolhida pelo usuário por recomendação do agente): conta também o lobo menor das interfaces lisas cortado além da vaga do
            // pixel (medido 0,72 %); antes, só a energia no teto de interfaces (0,00 %).
            check(
                truncatedEnergy <= 0.01,
                `lens: energia no limite de interfaces ${pct(truncatedEnergy)} > 1 %`,
            );
        }
    } finally {
        engine.close();
    }
}

/**
 * Tempo de um quadro na cena da lente a 1280 × 720 com a refração `on`: blocos de 40 quadros seguidos, sem esperar entre
 * eles, e uma leitura no fim (a fila da GPU termina) — o tempo de parede dividido pelos quadros, a mediana de três blocos. Os
 * carimbos de tempo por passe não servem aqui: no M4 os passes se sobrepõem e o intervalo de um conta o fim do outro.
 */
async function lensFrameMs(on: boolean, profile: RenderProfile): Promise<number> {
    const [width, height] = [1280, 720];
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        antialias: 'temporal',
    });
    app.events.on('engineError', (e) => engineErrors.push(`cost: ${e.stage}: ${e.message}`));
    app.defaults.ambient.data.intensity = 0;
    app.defaults.renderer.profile = profile;
    app.defaults.renderer.lightPaths.refraction = on;
    buildEngine(app, LENS, width / height);
    await app.whenReady({ timeoutMs: 60_000 });
    const color = app.resources.textureOf(app.defaults.targets, 'color');
    if (color === undefined) throw new Error('alvo HDR não alocado');
    // A fila da GPU termina: uma leitura do alvo de cor.
    const drain = async (): Promise<void> => {
        await readHdrTexture(app, color);
    };
    for (let i = 0; i < 30; i++) app.step(1 / 60);
    await drain();
    const blocks: number[] = [];
    for (let b = 0; b < 3; b++) {
        const t0 = performance.now();
        for (let i = 0; i < 40; i++) app.step(1 / 60);
        await drain();
        blocks.push((performance.now() - t0) / 40);
    }
    app.dispose();
    canvas.remove();
    blocks.sort((a, b) => a - b);
    return blocks[1]!;
}

// ── As gemas (spec 042, T039) ────────────────────────────────────────────────────────────────────────────────────

/**
 * Uma gema lapidada simples de raio `r` na cintura, de faces planas (cada triângulo com os seus vértices): a mesa
 * octogonal, as 16 facetas da coroa e as 8 do pavilhão, que fecham na culaça.
 */
function gemGeometry(r: number): MeshGeometry {
    const N = 8;
    const ring = (radius: number, y: number, phase: number): Vec3[] =>
        Array.from({ length: N }, (_, k) => {
            const a = ((k + phase) * 2 * Math.PI) / N;
            return [radius * Math.cos(a), y, radius * Math.sin(a)] as Vec3;
        });
    const table = ring(0.55 * r, 0.3 * r, 0);
    const girdle = ring(r, 0, 0.5);
    const top: Vec3 = [0, 0.3 * r, 0];
    const culet: Vec3 = [0, -0.86 * r, 0];
    const inside: Vec3 = [0, -0.2 * r, 0];
    const positions: number[] = [];
    const indices: number[] = [];
    // O triângulo no sentido anti-horário visto de fora (a normal para longe do interior da pedra).
    const face = (a: Vec3, b: Vec3, c: Vec3): void => {
        const u = sub3(b, a);
        const v = sub3(c, a);
        const n: Vec3 = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        const out = sub3(a, inside);
        const outward = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] > 0;
        const base = positions.length / 3;
        positions.push(...a, ...(outward ? b : c), ...(outward ? c : b));
        indices.push(base, base + 1, base + 2);
    };
    for (let k = 0; k < N; k++) {
        const k1 = (k + 1) % N;
        face(top, table[k]!, table[k1]!);
        face(table[k]!, girdle[k]!, table[k1]!);
        face(table[k1]!, girdle[k]!, girdle[k1]!);
        face(girdle[k]!, culet, girdle[k1]!);
    }
    return new MeshGeometry({ positions, indices });
}

const GEMS_W = 640;
const GEMS_H = 360;
/** As luzes pequenas das gemas: esferas de 3 cm a 1 m de altura, num círculo de 0,9 m em volta das pedras. */
const GEMS_SPARKS = 3;
/** Quadros até a imagem assentar e quadros seguidos medidos. */
const GEMS_SETTLE = 240;
const GEMS_FRAMES = 12;

/**
 * A cena das gemas no modo temporal: três pedras (diamante; a do meio com dispersão) num chão difuso, sob um painel e
 * três luzes pequenas e fortes com sombra. `turn(angle)` põe as luzes pequenas no ângulo dado do círculo delas.
 */
async function gemsStage(name: string): Promise<{
    app: Application;
    canvas: HTMLCanvasElement;
    turn: (angle: number) => void;
}> {
    const canvas = document.createElement('canvas');
    canvas.width = GEMS_W;
    canvas.height = GEMS_H;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        antialias: 'temporal',
    });
    app.events.on('engineError', (e) => engineErrors.push(`${name}: ${e.stage}: ${e.message}`));
    app.defaults.ambient.data.intensity = 0;
    buildEngine(
        app,
        {
            name,
            solids: [
                {
                    id: 1,
                    shape: { kind: 'box', min: [-3, -0.1, -3], max: [3, 0, 3] },
                    albedo: [0.4, 0.4, 0.4],
                },
            ],
            areas: [
                {
                    center: [0, 1.6, 0.4],
                    direction: [0, -1, 0],
                    right: [1, 0, 0],
                    size: [1.0, 0.6],
                    luminance: 3,
                },
            ],
            camera: { position: [0, 0.75, 1.5], target: [0, 0.12, 0], fovY: 0.6 },
        },
        GEMS_W / GEMS_H,
    );
    const stones: readonly { x: number; glass: PtDielectric; yaw: number }[] = [
        { x: -0.42, glass: { ior: 2.42 }, yaw: 0.2 },
        { x: 0, glass: { ior: 2.42, abbe: 55 }, yaw: 0.7 },
        { x: 0.42, glass: { ior: 1.77 }, yaw: 1.3 },
    ];
    for (const stone of stones)
        app.world.insert(
            gemGeometry(0.16)
                .add(
                    new Transform({
                        position: [stone.x, 0.14, 0, 1],
                        // A mesa inclinada para a câmera.
                        rotation: quatMul(quatAxis([1, 0, 0], 0.5), quatAxis([0, 1, 0], stone.yaw)),
                    }),
                )
                .add(new StandardMaterial({ albedo: [1, 1, 1, 1], roughness: 1 }))
                .add(
                    materialOf({
                        id: 10,
                        shape: { kind: 'sphere', center: [0, 0, 0], radius: 1 },
                        glass: stone.glass,
                    }),
                ),
        );
    const sparks = Array.from(
        { length: GEMS_SPARKS },
        () =>
            new AreaLight({
                shape: 'sphere',
                radius: 0.03,
                intensity: 2500,
                castShadow: true,
            }),
    );
    const turn = (angle: number): void => {
        sparks.forEach((light, k) => {
            const a = angle + (k * 2 * Math.PI) / GEMS_SPARKS;
            light.data.position = [0.9 * Math.cos(a), 1.0, 0.9 * Math.sin(a), 1];
        });
    };
    turn(0.4);
    for (const light of sparks) app.world.insert(light);
    await app.whenReady({ timeoutMs: 120_000 });
    return { app, canvas, turn };
}

/** Os pixels das gemas: os que têm pedido de transmissivo no alvo do pedido da refração. */
async function gemPixels(app: Application): Promise<number[]> {
    const request = app.resources.textureOf(app.defaults.renderer.refractionResource, 'request');
    if (request === undefined) throw new Error('pedido da refração não alocado');
    const { data, bytesPerRow } = await readBack(app, {
        kind: 'texture',
        spec: request,
        rowBytes: request.width * 16,
    });
    const words = new Uint32Array(data);
    const pixels: number[] = [];
    for (let y = 0; y < GEMS_H; y++)
        for (let x = 0; x < GEMS_W; x++) {
            const marks = words[(y * bytesPerRow) / 4 + x * 4 + 1]!;
            if ((marks & 1) !== 0 && (marks & 4) === 0) pixels.push(y * GEMS_W + x);
        }
    return pixels;
}

/**
 * As gemas com a câmera parada (spec 042, T039). Parado (`turning` falso): a fração dos pixels das gemas que muda mais de
 * 2 % entre quadros seguidos, depois de a imagem assentar — SC-002: < 0,1 %. Com as luzes pequenas girando 0,5° por
 * quadro: a fração dos que tremem (a segunda diferença no tempo acima de 2 %). A medida é na imagem apresentada (8
 * bits); 2 % conta sobre o maior dos valores comparados, com piso de meia escala (a oscilação de um nível do
 * pontilhado não conta).
 */
async function caseGems(turning: boolean): Promise<void> {
    const name = turning ? 'gems-turning' : 'gems-still';
    const { app, canvas, turn } = await gemsStage(name);
    const ctx = new OffscreenCanvas(GEMS_W, GEMS_H).getContext('2d', { willReadFrequently: true })!;
    let angle = 0.4;
    const frame = (): Uint8ClampedArray => {
        if (turning) {
            angle += (0.5 * Math.PI) / 180;
            turn(angle);
        }
        app.step(1 / 60);
        // Logo depois do quadro: o canvas só guarda a imagem até ela ser apresentada.
        ctx.drawImage(canvas, 0, 0);
        return ctx.getImageData(0, 0, GEMS_W, GEMS_H).data;
    };
    for (let i = 0; i < GEMS_SETTLE; i++) {
        if (turning) {
            angle += (0.5 * Math.PI) / 180;
            turn(angle);
        }
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    const pixels = await gemPixels(app);
    const frames: Uint8ClampedArray[] = [];
    for (let i = 0; i < GEMS_FRAMES; i++) frames.push(frame());
    app.dispose();
    canvas.remove();
    // A mudança de um pixel entre `a` e `b` (e, girando, o desvio de `b` da reta de `a` a `c`) passa de 2 %?
    const moved = (
        a: Uint8ClampedArray,
        b: Uint8ClampedArray,
        c: Uint8ClampedArray | undefined,
        px: number,
    ): boolean => {
        for (let k = 0; k < 3; k++) {
            const i = px * 4 + k;
            const delta = c === undefined ? b[i]! - a[i]! : b[i]! - 0.5 * (a[i]! + c[i]!);
            const scale = Math.max(a[i]!, b[i]!, c?.[i] ?? 0, 128);
            if (Math.abs(delta) > 0.02 * scale) return true;
        }
        return false;
    };
    let worst = 0;
    let sum = 0;
    let pairs = 0;
    for (let f = turning ? 1 : 0; f + 1 < frames.length; f++) {
        let count = 0;
        for (const px of pixels)
            if (
                moved(
                    turning ? frames[f - 1]! : frames[f]!,
                    turning ? frames[f]! : frames[f + 1]!,
                    turning ? frames[f + 1] : undefined,
                    px,
                )
            )
                count++;
        const fraction = count / Math.max(pixels.length, 1);
        worst = Math.max(worst, fraction);
        sum += fraction;
        pairs++;
    }
    const mean = sum / Math.max(pairs, 1);
    log(
        `${name}: ${pixels.length} pixels das gemas em ${GEMS_W} × ${GEMS_H}; ${turning ? 'tremem (segunda diferença > 2 %)' : 'mudam mais de 2 % entre quadros seguidos'}: média ${pct(mean)}, pior ${pct(worst)} (${pairs} comparações)`,
    );
    check(pixels.length > 2000, `${name}: só ${pixels.length} pixels das gemas`);
    // A média dos pares de quadros no limite da SC-002 e um teto para o pior par: o maior de 11 pares fica em 0,15 % com
    // os programas já compilados e em 0,05 % na primeira rodada depois de trocar um shader (a ordem em que eles ficam
    // prontos muda os primeiros quadros), no mesmo código — 33 contra 11 dos ~21 800 pixels (medido em 2026-12-19, quatro
    // rodadas de cada); a média, 0,07 e 0,03 %.
    if (!turning) {
        check(
            mean < 0.001,
            `${name}: ${pct(mean)} dos pixels das gemas mudam entre quadros seguidos, na média dos pares (< 0,1 %)`,
        );
        check(
            worst < 0.002,
            `${name}: ${pct(worst)} dos pixels das gemas mudam entre dois quadros seguidos (< 0,2 %)`,
        );
    }
}

/** A imagem apresentada logo depois de um quadro (o canvas só a guarda até ela ser apresentada), em 8 bits. */
function presented(
    app: Application,
    canvas: HTMLCanvasElement,
    ctx: OffscreenCanvasRenderingContext2D,
): Uint8ClampedArray {
    app.step(0);
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, GEMS_W, GEMS_H).data;
}

/** As regiões das gemas: cada pedra (pelo terço da tela) e os quatro quadrantes dela. */
function gemRegions(pixels: readonly number[]): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (let stone = 0; stone < 3; stone++) {
        const own = pixels.filter(
            (q) => Math.min(2, Math.floor(((q % GEMS_W) / GEMS_W) * 3)) === stone,
        );
        if (own.length === 0) continue;
        out.set(`pedra ${stone}`, own);
        const xs = own.map((q) => q % GEMS_W);
        const ys = own.map((q) => Math.floor(q / GEMS_W));
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        own.forEach((q, i) => {
            const key = `pedra ${stone} q${(xs[i]! < cx ? 0 : 1) + (ys[i]! < cy ? 0 : 2)}`;
            let list = out.get(key);
            if (list === undefined) out.set(key, (list = []));
            list.push(q);
        });
    }
    return out;
}

/** A luminância média (8 bits, 0–1, sem desfazer a curva) dos pixels dados. */
function meanLuma(img: Uint8ClampedArray, pixels: readonly number[]): number {
    let sum = 0;
    for (const q of pixels) sum += luminanceLinear([img[q * 4]!, img[q * 4 + 1]!, img[q * 4 + 2]!]);
    return sum / Math.max(pixels.length, 1) / 255;
}

/**
 * As gemas com as luzes pequenas girando (spec 042, T045; SC-003): cada um de quatro quadros contra a cena parada no
 * mesmo ângulo das luzes, assentada (240 quadros). A comparação é na imagem apresentada, por gema e por quadrante dela
 * (≥ 200 pixels), com piso de 2 % da escala para as regiões escuras. O critério é o desvio de cada região na média dos
 * quatro quadros (≤ 3 %: o que a imagem girando tem de diferente da parada) e o pior quadro isolado (≤ 4 %): o de um
 * quadro e uma região só — o maior de 60 comparações, cada uma com o ruído das faíscas de uma amostra por pixel por
 * quadro — fica em 2,9–3,2 % com qualquer ajuste da resolução temporal (medido em 2026-12-19, rodadas repetidas) e
 * muda com a ordem em que os programas terminam de compilar (3,7–4,3 % na primeira rodada depois de trocar um shader).
 */
async function caseLightsTurning(): Promise<void> {
    const name = 'lights-turning';
    const step = (0.5 * Math.PI) / 180;
    const checks = [GEMS_SETTLE, GEMS_SETTLE + 10, GEMS_SETTLE + 20, GEMS_SETTLE + 30];
    const moving = await gemsStage(name);
    const ctx = new OffscreenCanvas(GEMS_W, GEMS_H).getContext('2d', { willReadFrequently: true })!;
    const shots = new Map<number, Uint8ClampedArray>();
    let regions = new Map<string, number[]>();
    for (let f = 0; f <= checks[checks.length - 1]!; f++) {
        moving.turn(0.4 + f * step);
        moving.app.step(1 / 60);
        // A imagem antes de qualquer leitura de volta (a leitura espera a GPU, e o canvas já foi apresentado).
        if (checks.includes(f)) {
            ctx.drawImage(moving.canvas, 0, 0);
            shots.set(f, ctx.getImageData(0, 0, GEMS_W, GEMS_H).data);
        }
        if (f === GEMS_SETTLE) regions = gemRegions(await gemPixels(moving.app));
        if (f % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    moving.app.dispose();
    moving.canvas.remove();
    let worst = 0;
    let where = '';
    // O desvio com sinal de cada região, somado nos quadros.
    const drift = new Map<string, number>();
    for (const f of checks) {
        const still = await gemsStage(name);
        still.turn(0.4 + f * step);
        for (let i = 0; i < GEMS_SETTLE; i++) {
            still.app.step(1 / 60);
            if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
        }
        const reference = presented(still.app, still.canvas, ctx);
        still.app.dispose();
        still.canvas.remove();
        const shot = shots.get(f)!;
        const lines: string[] = [];
        for (const [key, pixels] of regions) {
            if (pixels.length < 200) continue;
            const a = meanLuma(shot, pixels);
            const b = meanLuma(reference, pixels);
            const signed = (a - b) / Math.max(b, 0.02);
            const err = Math.abs(signed);
            drift.set(key, (drift.get(key) ?? 0) + signed / checks.length);
            if (!key.includes(' q')) lines.push(`${key} ${a.toFixed(3)}/${b.toFixed(3)}`);
            if (err > worst) {
                worst = err;
                where = `quadro ${f}, ${key}`;
            }
        }
        log(`${name}: quadro ${f} — girando/parado: ${lines.join(', ')}`);
    }
    let steady = 0;
    let steadyWhere = '';
    for (const [key, v] of drift)
        if (Math.abs(v) > steady) {
            steady = Math.abs(v);
            steadyWhere = key;
        }
    log(
        `${name}: contra a cena parada — o maior desvio de uma região na média dos ${checks.length} quadros ${pct(steady)} (${steadyWhere}; limite 3 %); o pior quadro isolado ${pct(worst)} (${where}; limite 4 %)`,
    );
    check(
        steady <= 0.03,
        `${name}: ${pct(steady)} contra a cena parada na média dos quadros em ${steadyWhere} (≤ 3 %)`,
    );
    check(worst <= 0.04, `${name}: ${pct(worst)} contra a cena parada em ${where} (≤ 4 %)`);
}

/** A posição da luz do `lights-turning-glass` no ângulo `a`: um círculo de 0,35 m sob a placa de vidro. */
function glassLamp(a: number): Vec3 {
    return [0.35 * Math.cos(a), 0.85, 0.1 + 0.35 * Math.sin(a)];
}

/** A cena do `lights-turning-glass` com a luz no ângulo `a`. */
function glassTurningScene(a: number): RefractionScene {
    return {
        ...SOURCE_THROUGH_GLASS,
        name: 'lights-turning-glass',
        areas: [],
        points: [{ position: glassLamp(a), intensity: 1 }],
        shadows: true,
    };
}

/** Uma cena do motor no modo `aa`, montada como as da comparação, sem acumular: avança e captura o canvas. */
async function glassStage(
    scene: RefractionScene,
    aa: AntialiasingMode,
): Promise<{
    app: Application;
    canvas: HTMLCanvasElement;
    lamp: PointLight;
}> {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        antialias: aa,
    });
    app.events.on('engineError', (e) =>
        engineErrors.push(`${scene.name}: ${e.stage}: ${e.message}`),
    );
    app.defaults.ambient.data.intensity = 0;
    buildEngine(app, scene);
    await app.whenReady({ timeoutMs: 120_000 });
    const lamp = app.world
        .queryBySchemaName(PointLight.schema.name)
        .flatMap((id) => app.world.resourcesOf(id))
        .find((r): r is PointLight => r instanceof PointLight);
    if (lamp === undefined) throw new Error(`${scene.name}: sem a luz pontual`);
    return { app, canvas, lamp };
}

/**
 * Os fins opacos com a luz que anda (spec 042, T048): o chão visto pelo vidro, iluminado por uma luz pontual com sombra
 * que gira 1° por quadro. Em quatro quadros, a imagem apresentada contra a cena parada no mesmo ponto (240 quadros),
 * por região (o vidro, o chão visto direto) e por quadrante — no modo temporal e com MSAA. O critério é o do
 * `lights-turning`: o desvio de cada região na média dos quatro quadros (≤ 3 %) e o pior quadro isolado (≤ 4 %) — no
 * quadrante de onde a sombra sai o brilho muda 3 % por quadro, e o ruído das cáusticas move a medida de um quadro só em
 * até 1,2 ponto entre rodadas (com MSAA, de 0,7 a 1,9 %).
 */
async function caseLightsTurningGlass(): Promise<void> {
    const name = 'lights-turning-glass';
    const step = Math.PI / 180;
    const checks = [240, 250, 260, 270];
    const ref = await renderReference(glassTurningScene(0), 0, 1);
    const regions = new Map<string, number[]>();
    for (const [id, pixels] of interiorRegions(ref.ids)) {
        if (pixels.length < 400) continue;
        regions.set(`região ${id}`, pixels);
        quadrants(pixels).forEach((q, k) => regions.set(`região ${id} q${k}`, q));
    }
    const ctx = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
    const luma = (img: Uint8ClampedArray, pixels: readonly number[]): number => {
        let sum = 0;
        for (const q of pixels)
            sum += luminanceLinear([img[q * 4]!, img[q * 4 + 1]!, img[q * 4 + 2]!]);
        return sum / Math.max(pixels.length, 1) / 255;
    };
    let worstAll = 0;
    let steadyAll = 0;
    for (const aa of ['temporal', 'msaa'] as const) {
        const moving = await glassStage(glassTurningScene(0), aa);
        const shots = new Map<number, Uint8ClampedArray>();
        for (let f = 0; f <= checks[checks.length - 1]!; f++) {
            moving.lamp.data.position = [...glassLamp(f * step), 1];
            moving.app.step(1 / 60);
            if (checks.includes(f)) {
                ctx.drawImage(moving.canvas, 0, 0);
                shots.set(f, ctx.getImageData(0, 0, W, H).data);
            }
            if (f % 20 === 19) await new Promise((r) => setTimeout(r, 0));
        }
        moving.app.dispose();
        moving.canvas.remove();
        let worst = 0;
        let where = '';
        // O desvio com sinal de cada região, somado nos quadros.
        const drift = new Map<string, number>();
        for (const f of checks) {
            const still = await glassStage(glassTurningScene(f * step), aa);
            for (let i = 0; i < 240; i++) {
                still.app.step(1 / 60);
                if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
            }
            still.app.step(0);
            ctx.drawImage(still.canvas, 0, 0);
            const reference = ctx.getImageData(0, 0, W, H).data;
            still.app.dispose();
            still.canvas.remove();
            const shot = shots.get(f)!;
            const lines: string[] = [];
            for (const [key, pixels] of regions) {
                const a = luma(shot, pixels);
                const b = luma(reference, pixels);
                const signed = (a - b) / Math.max(b, 0.02);
                const err = Math.abs(signed);
                drift.set(key, (drift.get(key) ?? 0) + signed / checks.length);
                if (!key.includes(' q')) lines.push(`${key} ${a.toFixed(3)}/${b.toFixed(3)}`);
                if (err > worst) {
                    worst = err;
                    where = `quadro ${f}, ${key}: ${a.toFixed(3)}/${b.toFixed(3)}`;
                }
            }
            log(`${name} ${aa}: quadro ${f} — girando/parado: ${lines.join(', ')}`);
        }
        let steady = 0;
        let steadyWhere = '';
        for (const [key, v] of drift)
            if (Math.abs(v) > steady) {
                steady = Math.abs(v);
                steadyWhere = key;
            }
        log(
            `${name} ${aa}: contra a cena parada — o maior desvio de uma região na média dos ${checks.length} quadros ${pct(steady)} (${steadyWhere}; limite 3 %); o pior quadro isolado ${pct(worst)} (${where}; limite 4 %)`,
        );
        steadyAll = Math.max(steadyAll, steady);
        worstAll = Math.max(worstAll, worst);
    }
    check(
        steadyAll <= 0.03,
        `${name}: ${pct(steadyAll)} contra a cena parada na média dos quadros (≤ 3 %)`,
    );
    check(worstAll <= 0.04, `${name}: ${pct(worstAll)} contra a cena parada num quadro (≤ 4 %)`);
}

/** O custo da refração na cena da lente a 1280 × 720 no modo temporal, por perfil do renderizador (spec 039, T106). */
async function caseCost(): Promise<void> {
    for (const profile of ['high', 'medium', 'low'] as const) {
        const on = await lensFrameMs(true, profile);
        const off = await lensFrameMs(false, profile);
        log(
            `cost ${profile}: lente a 1280 × 720, quadro ${on.toFixed(3)} ms com a refração, ${off.toFixed(3)} ms sem — refração ${(on - off).toFixed(3)} ms`,
        );
    }
}

/**
 * T065a/T065b: o dielétrico `id` com relevo da cena. Além do erro por região, os degraus da borda do xadrez vista por
 * ele contra a referência de 1024 amostras (0, como na lente), com três controles: outra referência independente dá 0
 * (a medida não acusa o ruído), a referência em blocos de 4 px dá degraus (a medida vê o pixel) e o mesmo dielétrico liso
 * dá degraus contra o com relevo (a medida vê o relevo — sem ele no motor, a cena falharia).
 */
async function caseBumped(scene: RefractionScene, id: number): Promise<void> {
    const name = scene.name;
    const { regions, engine } = await compareScene(scene);
    try {
        const slab = regions.get(id) ?? [];
        const ref = await renderReference(scene, 0, STEP_SAMPLES);
        const other = edgeSteps(
            (await renderReference(scene, STEP_SAMPLES, STEP_SAMPLES)).rgb,
            ref.rgb,
            slab,
        );
        log(
            `${name}: controle — outra referência (amostras independentes): ${other.steps} degraus em ${other.crossings} cruzamentos (p99 ${other.p99.toFixed(3)} px)`,
        );
        check(
            other.steps === 0,
            `${name}: a medida dos degraus acusa o ruído da referência (${other.steps} de ${other.crossings})`,
        );
        const blocky = new Float32Array(ref.rgb.length);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const sy = Math.min(H - 1, 4 * Math.floor(y / 4) + 2);
                const sx = Math.min(W - 1, 4 * Math.floor(x / 4) + 2);
                blocky.set(
                    ref.rgb.subarray((sy * W + sx) * 3, (sy * W + sx) * 3 + 3),
                    (y * W + x) * 3,
                );
            }
        const b = edgeSteps(blocky, ref.rgb, slab);
        log(
            `${name}: controle — a referência em blocos de 4 px: ${b.steps} degraus em ${b.crossings} cruzamentos (p99 ${b.p99.toFixed(3)} px)`,
        );
        check(
            b.steps > b.crossings / 10,
            `${name}: a medida dos degraus não acusa a imagem em blocos (${b.steps} de ${b.crossings})`,
        );
        const flat: RefractionScene = {
            ...scene,
            solids: scene.solids.map((x) =>
                x.id === id && x.glass !== undefined ? { ...x, glass: { ior: x.glass.ior } } : x,
            ),
        };
        const f = edgeSteps((await renderReference(flat, 0, STEP_SAMPLES)).rgb, ref.rgb, slab);
        log(
            `${name}: controle — o dielétrico liso: ${f.steps} degraus em ${f.crossings} cruzamentos (p99 ${f.p99.toFixed(3)} px)`,
        );
        check(
            f.steps > f.crossings / 10,
            `${name}: a medida dos degraus não distingue o dielétrico liso da com relevo (${f.steps} de ${f.crossings})`,
        );
        const e = edgeSteps(engine.rgb, ref.rgb, slab);
        log(
            `${name}: degraus da borda do xadrez vista pelo dielétrico — ${e.steps} em ${e.crossings} cruzamentos (p99 ${e.p99.toFixed(3)} px)`,
        );
        check(
            e.crossings > 200 && e.steps === 0,
            `${name}: ${e.steps} degraus de pixel na borda vista pelo dielétrico (de ${e.crossings} cruzamentos)`,
        );
    } finally {
        engine.close();
    }
}

/** Ruído relativo do sinal traçado na região: a média da variância por pixel sobre a média do quadrado da média. */
function relativeNoise(e: EngineImage, pixels: readonly number[]): number {
    let v = 0;
    let m = 0;
    for (const i of pixels) {
        v += e.tracedVariance[i]!;
        m += e.tracedMean2[i]!;
    }
    return m > 0 ? v / m : 0;
}

/**
 * T065g: o erro por região da cena `dispersed` e o ruído do sinal traçado na esfera contra o da mesma cena sem a
 * dispersão da água.
 */
async function caseDispersed(): Promise<void> {
    const { regions, engine } = await compareScene(DISPERSED);
    const plain: RefractionScene = {
        ...DISPERSED,
        solids: DISPERSED.solids.map((x) =>
            x.glass === DISPERSED_WATER ? { ...x, glass: { ior: DISPERSED_WATER.ior } } : x,
        ),
    };
    const control = await renderEngine(plain);
    try {
        const sphere = regions.get(10) ?? [];
        const noisy = relativeNoise(engine, sphere);
        const clean = relativeNoise(control, sphere);
        log(
            `dispersed: ruído relativo do sinal traçado na esfera ${noisy.toExponential(3)} com a dispersão da água, ${clean.toExponential(3)} sem — razão ${(noisy / clean).toFixed(2)}`,
        );
        // O canal sorteado com o triplo do peso soma 2 ao ruído relativo (E[X²] = 3m²): antes da T065g, 16× o da cena
        // sem dispersão nesta câmera (45× com a esfera vista de cima). Com um caminho por canal onde a dispersão começa
        // sobra o ruído da cena sem dispersão; os 25 % cobrem a roleta entre reflexão e transmissão pela soma dos canais
        // (o Fresnel de cada canal difere do único da cena sem dispersão) — medido 1,07×.
        // Variante A (2026-10-29, escolhida pelo usuário por recomendação do agente): a cena sem dispersão não sorteia mais o lobo nas interfaces lisas (o maior
        // sem sorteio, o menor na vaga do pixel), e a com dispersão ainda sorteia (as vagas são dos canais): a razão sobe
        // pela roleta que só ela tem — medido 1,78×; o teto 2× ainda acusa o canal sorteado (16× antes da T065g).
        check(
            noisy <= 2 * clean,
            `dispersed: ruído do sinal traçado na esfera ${(noisy / clean).toFixed(2)}× o da cena sem dispersão (≤ 2×)`,
        );
    } finally {
        engine.close();
        control.close();
    }
}

/**
 * Os vagalumes do sinal traçado nos pixels `pixels` (`samples`: quadro a quadro, `pixels` por quadro) — as amostras
 * acima de `FIREFLY` vezes a média do próprio pixel: a fração das amostras e a parte da energia.
 */
function fireflies(
    samples: Float32Array,
    pixels: number,
    own?: (f: number, j: number) => boolean,
): { count: number; energy: number } {
    const frames = samples.length / pixels;
    let total = 0;
    let energy = 0;
    let count = 0;
    let n = 0;
    for (let j = 0; j < pixels; j++) {
        let mean = 0;
        let m = 0;
        for (let f = 0; f < frames; f++) {
            if (own !== undefined && !own(f, j)) continue;
            mean += samples[f * pixels + j]!;
            m++;
        }
        if (m === 0) continue;
        mean /= m;
        for (let f = 0; f < frames; f++) {
            if (own !== undefined && !own(f, j)) continue;
            const v = samples[f * pixels + j]!;
            total += v;
            n++;
            if (v > FIREFLY * mean) {
                count++;
                energy += v;
            }
        }
    }
    return { count: n > 0 ? count / n : 0, energy: total > 0 ? energy / total : 0 };
}

/** A ordem da vez no bloco 2×2 (`REFRACTION_BLOCK_ORDER`, `refraction_block.wgsl`). */
const BLOCK_ORDER: readonly (readonly [number, number])[] = [
    [0, 0],
    [1, 1],
    [1, 0],
    [0, 1],
];

/**
 * O pixel `i` é o representante do bloco 2×2 dele no quadro `frame` da refração desde o corte (`refraction_block_rep`, sem o xadrez),
 * com os quatro pixels do bloco pedidos (`requested`)? Só aí a amostra dele é o próprio caminho; nos outros quadros ele
 * recebe a do representante (outro pixel, outro caminho).
 */
function ownSample(i: number, frame: number, requested: ReadonlySet<number>): boolean {
    const x = i % W;
    const y = Math.floor(i / W);
    const cx = x & ~1;
    const cy = y & ~1;
    for (const [dx, dy] of BLOCK_ORDER) if (!requested.has((cy + dy) * W + cx + dx)) return false;
    const turn = (3 * frame + Math.floor(frame / 16) + Math.floor(frame / 64)) % 4;
    const [ox, oy] = BLOCK_ORDER[turn]!;
    return cx + ox === x && cy + oy === y;
}

/**
 * Vagalume: a amostra de um quadro acima de 4× a média do pixel. Com o histórico curto da câmera andando (a resolução
 * temporal e o filtro do sinal traçado guardam da ordem de 8 quadros), uma amostra assim desloca o pixel em mais de um
 * terço da média — um ponto à vista, que a caixa de vizinhança só recorta quando os vizinhos não o têm.
 */
const FIREFLY = 4;

/**
 * T065i: a cena `glint` contra a referência (sem viés) e os vagalumes do sinal traçado na esfera — sem o antisserrilhado,
 * a amostra fica no centro do pixel e a variação entre quadros é só a do caminho (a roleta de Fresnel; sem luzes nem a
 * luz global, nada mais é sorteado nesta cena). O que se vê é a densidade deles, não a energia (que é a certa: a média
 * converge para a referência): ≤ 0,05 % das amostras — um vagalume quase nunca tem outro nos 3 × 3 em volta (≈ 0,4 %
 * das vezes) e entra no histórico só com o peso de um quadro. Medido antes da T065i: 0,31 % nesta cena e 0,43 % na
 * esfera do vídeo `ondulacao` (câmera parada no quadro 60, sem o antisserrilhado) — a mesma ordem: a cena representa o
 * vídeo.
 */
async function caseGlint(): Promise<void> {
    const { regions, engine } = await compareScene(GLINT);
    engine.close();
    const sphere = regions.get(10) ?? [];
    const still = await renderEngine(GLINT, 'absent', 'off', sphere);
    try {
        // Na meia resolução (spec 039), o pixel só traça o próprio caminho quando é o representante do bloco; nos outros
        // quadros recebe o do vizinho — a diferença entre os caminhos de pixels vizinhos (as bordas do teto 10× mais
        // claro vistas pela esfera) não é vagalume. Conta só as amostras próprias; todas, para registro.
        const inSphere = new Set(sphere);
        const f = fireflies(still.watched, sphere.length, (k, j) =>
            ownSample(sphere[j]!, still.refractionFrames[k]!, inSphere),
        );
        const all = fireflies(still.watched, sphere.length);
        log(
            `glint: vagalumes do sinal traçado na esfera (amostras próprias > ${FIREFLY}× a média do pixel) — ${(f.count * 100).toFixed(3)} % das amostras de ${sphere.length} pixels (limite 0,050 %), ${pct(f.energy)} da energia; com as recebidas do representante ${(all.count * 100).toFixed(3)} %; ruído relativo ${relativeNoise(still, sphere).toExponential(3)}`,
        );
        check(
            f.count <= 0.0005,
            `glint: ${(f.count * 100).toFixed(3)} % das amostras do sinal traçado na esfera são vagalumes (> ${FIREFLY}× a média do pixel) > 0,05 %`,
        );
    } finally {
        still.close();
    }
}

async function caseGi(): Promise<void> {
    const scene = SCENES[0]!;
    const ref = await renderReference(scene);
    const regions = interiorRegions(ref.ids);
    const images: Record<string, Float32Array> = {};
    for (const gi of ['absent', 'off', 'on'] as const) {
        const e = await renderEngine(scene, gi);
        images[gi] = e.rgb;
        check(
            e.sceneCopyFrames === 0,
            `gi ${gi}: ${e.sceneCopyFrames} quadros com o passe de cópia da tela`,
        );
        e.close();
    }
    for (const [a, b] of [
        ['off', 'absent'],
        ['on', 'absent'],
    ] as const) {
        const { worst, where } = regionErrors(images[a]!, images[b]!, regions);
        log(
            `gi: ${a} contra ${b} — maior diferença por região ${pct(worst)}${where === '' ? '' : ` (${where})`}; limite 0,50 %`,
        );
        check(worst <= 0.005, `gi: ${a} contra ${b} difere ${pct(worst)} em ${where} > 0,5 %`);
    }
}

// ── Água (SC-017; 011 SC-009) ────────────────────────────────────────────────────────────────────────────────────

/** Fresnel exato não polarizado de um raio que chega do ar a `cosi` numa interface de índice `n`. */
function fresnelExact(cosi: number, n: number): number {
    const sint = Math.sqrt(Math.max(0, 1 - cosi * cosi)) / n;
    if (sint >= 1) return 1;
    const cost = Math.sqrt(1 - sint * sint);
    const rs = (cosi - n * cost) / (cosi + n * cost);
    const rp = (n * cosi - cost) / (n * cosi + cost);
    return 0.5 * (rs * rs + rp * rp);
}

/** A direção do raio da câmera de `scene` pelo centro do pixel (`x`, `y`; y de cima para baixo). */
function cameraRay(scene: RefractionScene, x: number, y: number): Vec3 {
    const { position: o, target: t, fovY } = scene.camera;
    const f = normalize3([t[0] - o[0], t[1] - o[1], t[2] - o[2]]);
    const r = normalize3([-f[2], 0, f[0]]);
    const u: Vec3 = [
        r[1] * f[2] - r[2] * f[1],
        r[2] * f[0] - r[0] * f[2],
        r[0] * f[1] - r[1] * f[0],
    ];
    const th = Math.tan(fovY / 2);
    const a = ((2 * (x + 0.5)) / W - 1) * th * (W / H);
    const b = (1 - (2 * (y + 0.5)) / H) * th;
    return normalize3([
        f[0] + a * r[0] + b * u[0],
        f[1] + a * r[1] + b * u[1],
        f[2] + a * r[2] + b * u[2],
    ]);
}

function normalize3(v: Vec3): Vec3 {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
}

/** Altura da superfície da água das cenas `water-fresnel`. */
const FRESNEL_LEVEL = 0.5;

/**
 * O cômodo da medida do Fresnel: paredes e teto emissores de radiância 1 (albedo 0) acima da água; o chão e a faixa das
 * paredes dentro da água pretos (nem emitem nem refletem). Pela superfície lisa da água, cada pixel vê R(θ) × 1 do
 * reflexo e nada do que atravessa: a radiância é o Fresnel exato no ângulo de visão.
 */
function fresnelRoom(name: string, camera: RefractionScene['camera']): RefractionScene {
    const t = 0.1;
    const lit: Vec3 = [1, 1, 1];
    const black: Vec3 = [0, 0, 0];
    const h = FRESNEL_LEVEL;
    return {
        name,
        solids: [
            {
                id: 1,
                shape: { kind: 'box', min: [-2 - t, -t, -2 - t], max: [2 + t, 0, 2 + t] },
                albedo: black,
            },
            {
                id: 2,
                shape: { kind: 'box', min: [-2 - t, 3, -2 - t], max: [2 + t, 3 + t, 2 + t] },
                emission: lit,
            },
            {
                id: 3,
                shape: { kind: 'box', min: [-2 - t, h, -2 - t], max: [2 + t, 3, -2] },
                emission: lit,
            },
            {
                id: 4,
                shape: { kind: 'box', min: [-2 - t, h, 2], max: [2 + t, 3, 2 + t] },
                emission: lit,
            },
            {
                id: 5,
                shape: { kind: 'box', min: [-2 - t, h, -2 - t], max: [-2, 3, 2 + t] },
                emission: lit,
            },
            {
                id: 6,
                shape: { kind: 'box', min: [2, h, -2 - t], max: [2 + t, 3, 2 + t] },
                emission: lit,
            },
            {
                id: 7,
                shape: { kind: 'box', min: [-2 - t, 0, -2 - t], max: [2 + t, h, -2] },
                albedo: black,
            },
            {
                id: 8,
                shape: { kind: 'box', min: [-2 - t, 0, 2], max: [2 + t, h, 2 + t] },
                albedo: black,
            },
            {
                id: 9,
                shape: { kind: 'box', min: [-2 - t, 0, -2 - t], max: [-2, h, 2 + t] },
                albedo: black,
            },
            {
                id: 11,
                shape: { kind: 'box', min: [2, 0, -2 - t], max: [2 + t, h, 2 + t] },
                albedo: black,
            },
            {
                id: 20,
                shape: { kind: 'box', min: [-2, -0.01, -2], max: [2, h, 2] },
                glass: { ior: 1.333 },
            },
        ],
        camera,
    };
}

/**
 * `water-fresnel` (SC-017: ≤ 2 p.p.; 011 SC-009): a água lisa (IOR 1,333, o dielétrico da água pelo grafo) no cômodo de
 * `fresnelRoom`, vista de cima (0–20°) e de lado (até ~80°): por faixa de 5° do ângulo de visão, a média da radiância
 * dos pixels da superfície (a 0,5 m das paredes) contra a média do Fresnel exato nos mesmos pixels, nos três canais.
 */
async function caseWaterFresnel(): Promise<void> {
    const bins = new Map<number, { got: number; want: number; n: number }>();
    for (const scene of [
        fresnelRoom('water-fresnel-top', {
            position: [0, 2.6, 0.001],
            target: [0, 0, 0],
            fovY: 0.75,
        }),
        fresnelRoom('water-fresnel-side', {
            position: [0, 1.0, 1.9],
            target: [0, 0.5, -1.5],
            fovY: 0.9,
        }),
    ]) {
        const e = await renderEngine(scene);
        const rgb = e.rgb;
        check(
            e.sceneCopyFrames === 0,
            `${scene.name}: ${e.sceneCopyFrames} quadros com a cópia da tela`,
        );
        e.close();
        const o = scene.camera.position;
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const d = cameraRay(scene, x, y);
                if (d[1] >= 0) continue;
                const s = (FRESNEL_LEVEL - o[1]) / d[1];
                const px = o[0] + s * d[0];
                const pz = o[2] + s * d[2];
                if (Math.abs(px) > 1.5 || Math.abs(pz) > 1.5) continue;
                const cosi = -d[1];
                const deg = (Math.acos(cosi) * 180) / Math.PI;
                const bin = Math.floor(deg / 5);
                const acc = bins.get(bin) ?? { got: 0, want: 0, n: 0 };
                const i = y * W + x;
                acc.got += (rgb[i * 3]! + rgb[i * 3 + 1]! + rgb[i * 3 + 2]!) / 3;
                acc.want += fresnelExact(cosi, 1.333);
                acc.n++;
                bins.set(bin, acc);
            }
    }
    let worst = 0;
    const lines: string[] = [];
    for (const [bin, a] of [...bins].sort((p, q) => p[0] - q[0])) {
        if (a.n < 50) continue;
        const got = a.got / a.n;
        const want = a.want / a.n;
        worst = Math.max(worst, Math.abs(got - want));
        lines.push(
            `${5 * bin}–${5 * bin + 5}°: ${(100 * got).toFixed(2)} % contra ${(100 * want).toFixed(2)} %`,
        );
    }
    log(`water-fresnel: ${lines.join('; ')}`);
    log(
        `water-fresnel: maior erro ${(100 * worst).toFixed(2)} p.p. (limite 2 p.p.; ${lines.length} faixas)`,
    );
    check(lines.length >= 10, `water-fresnel: só ${lines.length} faixas de ângulo`);
    check(worst <= 0.02, `water-fresnel: erro ${(100 * worst).toFixed(2)} p.p. > 2 p.p.`);
}

/**
 * `water-absorption` (SC-017: ≤ 3 %; 011 SC-009): o xadrez emissor do cômodo visto por 1 m de água de cor
 * [0,6; 0,85; 0,9] a 1 m (a absorção da água dos smokes, Beer–Lambert) contra a referência da CPU, por região.
 */
const WATER_ABSORPTION: RefractionScene = {
    name: 'water-absorption',
    solids: [
        ...room(0.1),
        {
            id: 20,
            shape: { kind: 'box', min: [-1.2, -0.01, -1], max: [1.2, 1, 1] },
            glass: { ior: 1.333, color: [0.6, 0.85, 0.9], depth: 1 },
        },
    ],
    camera: { position: [0, 2.2, 1.9], target: [0, 0, 0], fovY: 0.75 },
};

async function caseWaterAbsorption(): Promise<void> {
    const { engine } = await compareScene(WATER_ABSORPTION);
    engine.close();
}

/**
 * `water-highlight` (SC-017: o realce > 1 no HDR; 011 SC-009): o sol (iluminância 3) refletido na água lisa (o material
 * da água dos smokes pelo grafo, rugosidade 0,02; o sol com o disco real, raio angular 0,00466), a câmera na direção do
 * espelho; a integral do pixel (acúmulo de 64 quadros) no alvo HDR: o pico da luminância acima de 1 e a energia do reflexo
 * (a radiância acima do fundo somada no ângulo sólido dos pixels) a ≤ 10 % de R(45°) E.
 */
async function caseWaterHighlight(): Promise<void> {
    const errors: string[] = [];
    const { app, canvas } = await materialApp(W, H, errors, { antialias: 'accumulate' });
    // A direção em que a luz anda: desce para +z, e o reflexo sobe para a câmera em (0, 2, 2).
    const sun = normalize3([0, -Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)]);
    app.world.insert(
        new DirectionalLight({
            direction: [...sun, 0],
            color: [1, 1, 1, 1],
            intensity: 3,
            angularRadius: 0.00466,
        }),
    );
    app.world.insert(
        // Funda (5 m): a medida é a do reflexo na face de cima. Numa placa fina, o sol também se vê pela reflexão na face
        // de baixo (a luz que atravessa, reflete embaixo e volta: quase o mesmo tanto, numa segunda imagem uns 60 pixels
        // ao lado) — real, desde que os ramos do caminho veem o sol (spec 042, T041); com 5 m ela sai do quadro.
        new BoxGeometry({ size: [6, 5, 6] })
            .add(new StandardMaterial())
            .add(new Transform({ position: [0, -2.5, 0, 1] }))
            .add(waterLook({ ripple: false })),
    );
    // A câmera no espelho do sol: o reflexo no centro da imagem.
    const eye: Vec3 = [0, 2, 2];
    app.world.insert(
        new Camera({ fov: 0.6, aspect: W / H, aspectMode: 'fixed', near: 0.02, far: 30 }).add(
            new Transform({
                position: [...eye, 1],
                rotation: Transform.lookRotation(eye, [0, 0, 0]),
            }),
        ),
    );
    const img = await renderIntegral(app, 64, 2000);
    disposeApp(app, canvas);
    if (errors.length > 0) engineErrors.push(`water-highlight: ${errors.join(' | ')}`);
    const lum: number[] = [];
    for (let i = 0; i < img.width * img.height; i++)
        lum.push(luminanceLinear([img.data[i * 4]!, img.data[i * 4 + 1]!, img.data[i * 4 + 2]!]));
    {
        const rgb = new Float32Array(W * H * 3);
        for (let i = 0; i < W * H; i++)
            for (let k = 0; k < 3; k++) rgb[i * 3 + k] = img.data[i * 4 + k]!;
        await dump('water-highlight', rgb, rgb);
    }
    const sorted = [...lum].sort((a, b) => a - b);
    const peak = sorted[sorted.length - 1]!;
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const at = lum.indexOf(peak);
    // A energia do reflexo: num espelho, a radiância refletida somada no ângulo sólido de quem vê é R(θ) E (o disco
    // inteiro na imagem); o fundo (a mediana: o hemisfério refletido e o que atravessa) descontado, pixel a pixel pelo
    // ângulo sólido dele (perspectiva: cos³ fora do eixo).
    const th = Math.tan(0.3);
    let glint = 0;
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const a = ((2 * (x + 0.5)) / W - 1) * th * (W / H);
            const b = (1 - (2 * (y + 0.5)) / H) * th;
            const omega = ((2 * th) / H) ** 2 / (1 + a * a + b * b) ** 1.5;
            glint += Math.max(0, lum[y * W + x]! - median) * omega;
        }
    const want = 3 * fresnelExact(Math.cos(Math.PI / 4), 1.333);
    log(
        `water-highlight: pico da luminância ${peak.toFixed(1)} no pixel (${at % img.width}, ${Math.floor(at / img.width)}); mediana ${median.toFixed(3)}; energia do reflexo ${glint.toFixed(4)} contra R(45°) E = ${want.toFixed(4)} (${((100 * (glint - want)) / want).toFixed(1)} %)`,
    );
    check(peak > 1, `water-highlight: pico ${peak.toFixed(3)} ≤ 1 no HDR`);
    check(
        Math.abs(glint / want - 1) <= 0.1,
        `water-highlight: energia do reflexo ${glint.toFixed(4)} contra ${want.toFixed(4)}`,
    );
}

/** A água pura a 650/550/450 nm (Pope e Fry 1997; Smith e Baker 1981) numa lâmina de 50 m. */
const DEEP_WATER: DeepWater = {
    ior: 1.333,
    absorption: [0.34, 0.0565, 0.0092],
    scattering: [0.000927, 0.001908, 0.004541],
    g: 0,
    depth: 50,
};
const DEEP_SUN = 3;
const DEEP_CAMERA: RefractionScene['camera'] = {
    position: [0, 3, 2.5],
    target: [0, 0, 0],
    fovY: 0.3,
};

/** A cena `water-deep` no app: o sol a pino, a lâmina de água pura (com o espalhamento ou sem ele) e o fundo preto. */
function buildDeepWater(app: Application, scatter: boolean, aspect: number): void {
    app.world.insert(
        new DirectionalLight({
            direction: [0, -1, 0, 0],
            color: [1, 1, 1, 1],
            intensity: DEEP_SUN,
        }),
    );
    const w = DEEP_WATER;
    const water = materialGraph(
        {
            reflect: nodes.bsdf.dielectric.with({ ior: w.ior, roughness: 0 }),
            transmit: nodes.bsdf.transmission.with({
                ior: w.ior,
                color: w.absorption.map((a) => Math.exp(-a)),
                depth: 1,
            }),
            sum: nodes.closure.add,
            medium: nodes.closure.mediumScatter.with({
                scatter: scatter ? [...w.scattering] : [0, 0, 0],
                anisotropy: w.g,
            }),
        },
        [
            ['reflect.value', 'sum.a'],
            ['transmit.value', 'sum.b'],
            ['sum.value', 'medium.c'],
        ],
        'medium.value',
    );
    // A água passa meio metro do fundo (como o tanque do `immersed`): o fundo é atingido dentro dela, sem a interface
    // água–ar embaixo (que refletiria para cima a luz do céu, menos com o espalhamento).
    app.world.insert(
        new BoxGeometry({ size: [400, w.depth + 0.5, 400] })
            .add(new StandardMaterial())
            .add(new Transform({ position: [0, -(w.depth + 0.5) / 2, 0, 1] }))
            .add(water),
    );
    // O fundo preto (nem reflete nem emite) a `depth`: o que se vê pela água é só o que ela espalha.
    app.world.insert(
        new BoxGeometry({ size: [400, 1, 400] })
            .add(new StandardMaterial())
            .add(new Transform({ position: [0, -w.depth - 0.5, 0, 1] }))
            .add(
                materialGraph(
                    { black: nodes.bsdf.diffuse.with({ color: [0, 0, 0], roughness: 0 }) },
                    [],
                    'black.value',
                ),
            ),
    );
    const eye = DEEP_CAMERA.position;
    app.world.insert(
        new Camera({
            fov: DEEP_CAMERA.fovY,
            aspect,
            aspectMode: 'fixed',
            near: 0.02,
            far: 500,
        }).add(
            new Transform({
                position: [...eye, 1],
                rotation: Transform.lookRotation(eye, DEEP_CAMERA.target),
            }),
        ),
    );
}

/** A integral do pixel da cena `water-deep`, com o espalhamento no meio ou sem ele. */
async function deepWaterImage(scatter: boolean): Promise<Float32Array> {
    const errors: string[] = [];
    const { app, canvas } = await materialApp(W, H, errors, { antialias: 'accumulate' });
    buildDeepWater(app, scatter, W / H);
    const img = await renderIntegral(app, 128, 2000);
    disposeApp(app, canvas);
    if (errors.length > 0) engineErrors.push(`water-deep: ${errors.join(' | ')}`);
    return img.data;
}

/** Um app da cena `water-deep` a 1280 × 720 no modo temporal (com o espalhamento ou sem ele), para o custo. */
async function deepWaterCostApp(
    scatter: boolean,
): Promise<{ app: Application; canvas: HTMLCanvasElement; drain: () => Promise<void> }> {
    const [width, height] = [1280, 720];
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        antialias: 'temporal',
    });
    app.events.on('engineError', (e) => engineErrors.push(`water-deep: ${e.stage}: ${e.message}`));
    buildDeepWater(app, scatter, width / height);
    await app.whenReady({ timeoutMs: 60_000 });
    const color = app.resources.textureOf(app.defaults.targets, 'color');
    if (color === undefined) throw new Error('alvo HDR não alocado');
    // A fila da GPU termina: uma leitura do alvo de cor.
    const drain = async (): Promise<void> => {
        await readHdrTexture(app, color);
    };
    return { app, canvas, drain };
}

/**
 * O custo do espalhamento na cena `water-deep` por perfil: os dois apps (com e sem) criados uma vez; em cada perfil,
 * trocado nos dois, 30 quadros de aquecimento e três blocos de 40 quadros de cada um, intercalados (com, sem, com…),
 * com a fila da GPU esvaziada no fim de cada bloco — a mediana dos blocos de cada um. Antes, quatro apps novos por
 * perfil (doze criações e o dobro dos quadros, ~90 s de 124 do caso, com o quadro de 85 ms do perfil alto).
 */
async function deepWaterCost(): Promise<void> {
    const on = await deepWaterCostApp(true);
    const off = await deepWaterCostApp(false);
    try {
        for (const profile of ['high', 'medium', 'low'] as const) {
            for (const s of [on, off]) {
                s.app.defaults.renderer.profile = profile;
                for (let i = 0; i < 30; i++) s.app.step(1 / 60);
                await s.drain();
            }
            const blocks: [number[], number[]] = [[], []];
            for (let b = 0; b < 3; b++)
                for (const [k, s] of [on, off].entries()) {
                    const t0 = performance.now();
                    for (let i = 0; i < 40; i++) s.app.step(1 / 60);
                    await s.drain();
                    blocks[k]!.push((performance.now() - t0) / 40);
                }
            const [msOn, msOff] = blocks.map((b) => [...b].sort((x, y) => x - y)[1]!);
            log(
                `water-deep custo ${profile}: 1280 × 720, quadro ${msOn!.toFixed(3)} ms com o espalhamento, ${msOff!.toFixed(3)} ms sem — ${(msOn! - msOff!).toFixed(3)} ms`,
            );
        }
    } finally {
        for (const s of [on, off]) {
            s.app.dispose();
            s.canvas.remove();
        }
    }
}

/**
 * `water-deep` (T067e): a cor da água funda pela luz que o meio espalha uma vez ao longo do caminho da refração — a
 * diferença das integrais com e sem o espalhamento (o reflexo na superfície e o fundo preto saem iguais nas duas) contra
 * a forma fechada da referência f64 em cada pixel, na média da imagem, por canal.
 */
async function caseWaterDeep(): Promise<void> {
    const on = await deepWaterImage(true);
    const off = await deepWaterImage(false);
    const got = [0, 0, 0];
    const want = [0, 0, 0];
    const scene = { camera: DEEP_CAMERA } as RefractionScene;
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            const ref = deepWaterSingleScatter(
                DEEP_WATER,
                cameraRay(scene, x, y),
                [0, -1, 0],
                [DEEP_SUN, DEEP_SUN, DEEP_SUN],
            );
            for (let k = 0; k < 3; k++) {
                got[k]! += on[i + k]! - off[i + k]!;
                want[k]! += ref[k]!;
            }
        }
    const errors = [0, 1, 2].map((k) => got[k]! / want[k]! - 1);
    log(
        `water-deep: a luz espalhada na água (média por pixel) R/G/B ${got.map((v) => (v / (W * H)).toExponential(3)).join(' / ')} contra a referência ${want.map((v) => (v / (W * H)).toExponential(3)).join(' / ')} — ${errors.map((e) => pct(e)).join(' / ')}`,
    );
    for (let k = 0; k < 3; k++)
        check(
            Math.abs(errors[k]!) <= 0.03,
            `water-deep: canal ${k} a ${pct(errors[k]!)} da referência`,
        );
    // O custo do espalhamento (registrado): o quadro com ele menos sem ele, por perfil, intercalados.
    await deepWaterCost();
}

/** O começo do caso em andamento (o tempo de parede de cada caso no registro: onde vai o prazo do smoke). */
let sectionStart: { name: string; at: number } | undefined;

/** Abre o caso `name` (ou só fecha o anterior), registrando o tempo de parede do anterior. */
function section(name: string | undefined): void {
    const now = performance.now();
    if (sectionStart !== undefined)
        log(`   ${sectionStart.name}: ${((now - sectionStart.at) / 1000).toFixed(1)} s`);
    if (name !== undefined) log(`── ${name}`);
    sectionStart = name === undefined ? undefined : { name, at: now };
}

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const scene of SCENES) {
        if (only !== null && only !== scene.name) continue;
        section(scene.name);
        const { engine } = await compareScene(scene);
        engine.close();
    }
    for (const scene of FIELD_SCENES) {
        if (only !== null && only !== scene.name) continue;
        section(scene.name);
        const { engine } = await compareScene(scene);
        engine.close();
    }
    if (only === null || only === 'fieldStones') {
        section('fieldStones');
        await caseFieldStones();
    }
    for (const scene of [
        SOURCE_SEEN,
        SOURCE_THROUGH_GLASS,
        ...SHAPE_LIGHTS,
        ...SHADOW_EVERYWHERE,
        ...PENUMBRA_LIGHTS,
    ]) {
        // `case=shadow-everywhere` roda as seis cenas da sombra.
        const wanted =
            only === scene.name
            || (only === 'shadow-everywhere'
                && scene.name.startsWith('shadow-')
                && !scene.name.includes('-radius-'))
            || (only === 'penumbra-lights' && scene.name.includes('-radius-'))
            // `case=disc-light` e `case=sphere-light` rodam as duas cenas da forma.
            || (only !== null && only.endsWith('-light') && scene.name.startsWith(only + '-'));
        if (only !== null && !wanted) continue;
        section(scene.name);
        const { engine } = await compareScene(scene);
        engine.close();
    }
    if (only === null || only === 'lens') {
        section('lens');
        await caseLens();
    }
    if (only === null || only === 'dispersed') {
        section('dispersed');
        await caseDispersed();
    }
    if (only === null || only === 'glint') {
        section('glint');
        await caseGlint();
    }
    for (const [scene, id] of [
        [RELIEF, 10],
        [RIPPLE, 20],
    ] as const) {
        if (only !== null && only !== scene.name) continue;
        section(scene.name);
        await caseBumped(scene, id);
    }
    if (only === null || only === 'gi') {
        section('gi');
        await caseGi();
    }
    for (const [name, run] of [
        ['water-fresnel', caseWaterFresnel],
        ['water-absorption', caseWaterAbsorption],
        ['water-highlight', caseWaterHighlight],
        ['water-deep', caseWaterDeep],
    ] as const) {
        if (only !== null && only !== name) continue;
        section(name);
        await run();
    }
    for (const turning of [false, true]) {
        const name = turning ? 'gems-turning' : 'gems-still';
        if (only !== null && only !== name) continue;
        section(name);
        await caseGems(turning);
    }
    if (only === null || only === 'lights-turning') {
        section('lights-turning');
        await caseLightsTurning();
    }
    if (only === null || only === 'lights-turning-glass') {
        section('lights-turning-glass');
        await caseLightsTurningGlass();
    }
    if (only === null || only === 'cost') {
        section('cost');
        await caseCost();
    }
    section(undefined);
    check(engineErrors.length === 0, `erros do motor: ${engineErrors.slice(0, 5).join(' | ')}`);
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('REFRACTION SMOKE PASSED');
}

main().catch((err: unknown) => {
    // Os erros do motor guardados até a falha (um pipeline que não compila deixa o motor sem ficar pronto).
    const errors =
        engineErrors.length > 0 ? ` | erros do motor: ${engineErrors.slice(0, 5).join(' | ')}` : '';
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}${errors}`);
});
