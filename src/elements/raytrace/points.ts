import { frameReferenceResource } from '../scene/resources';
import { positionBlock } from '../gpu/shaders/math';
import { mediumPhase } from '../gpu/shaders/math';
import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import type { ContributionPoint } from '../../scene/shaders/WgslPoint';
import { closure } from '../material/pbr/shaders';
import { materialPointTypes } from '../material/point/types/shaders';
import { StandardMaterialSchema } from '../material/StandardMaterialSchema';

// Pontos de cena dos volumes atravessados por raios (spec 033, R11): quem traça raios (as sondas e a tela da luz
// rebatida, a refração recalculada, os fótons) chama estas funções sem conhecer quem as implementa — hoje o campo dos
// fluidos (`FluidField`); sem contribuinte, fica o pronto (nenhum volume). As superfícies opacas continuam na estrutura
// de raios (`ray_scene_hit`); os volumes são transmissivos: o raio os atravessa. O material no acerto
// (`ray_volume_surface`, spec 034 T065d) é do contribuinte que acertou (`source`): a referência da função `material`
// nas funções da estrutura de raios (a mesma das malhas: quem traça a grava na onda dos acertos e o kernel da classe a
// avalia, spec 039) e o meio do corpo (o fechamento dele avaliado uma vez por quadro, que a absorção dos trechos lê:
// `ray_volume_closure`, módulo `rayVolumeMaterial`).

/**
 * Acerto de um raio na superfície de um volume: distância, ponto, normal (para fora), o material no contribuinte, lado
 * da origem, o contribuinte (`source`, a ordem dele no ponto: escrito pela combinação) e se a superfície mudou desde o
 * quadro anterior (`moved`: quem acumula o que os raios veem encurta o histórico por ela, como pelas instâncias que se
 * moveram).
 */
export const rayVolumeTypes = wgslModule({
    name: 'ray_volume_types',
    source: `/** Acerto na superfície de um volume: \`hit\` falso sem acerto; \`inside\` com a origem dentro dele. */
struct RayVolumeHit {
    t: f32,
    position: vec3f,
    normal: vec3f,
    material: u32,
    hit: bool,
    inside: bool,
    source: u32,
    moved: bool,
    /**
     * Alcance do contato com os sólidos (m): o volume não resolve a superfície dele encostada num sólido abaixo disso
     * (o campo dos fluidos: o espaçamento das partículas) — a saída dele a menos disso antes de uma malha é o contato.
     */
    contact: f32,
    /**
     * Curvatura da superfície no acerto (1/m; a raiz da média dos quadrados das duas principais; 0 sem medida): a lente
     * que ela é para o cone de um raio que a atravessa.
     */
    curvature: f32,
}

/**
 * O material num acerto de volume: o índice da função \`material\` na composição dos acertos (0 = nenhuma: vale
 * \`closure\`), o slot dos parâmetros dela e o fechamento pronto do contribuinte quando não há função.
 */
struct RayVolumeSurface {
    index: u32,
    slot: u32,
    closure: Closure,
}`,
    requires: [closure],
});

/**
 * `fn ray_volume_hit(origin: vec3f, dir: vec3f, t_max: f32, side: i32) -> RayVolumeHit` — o cruzamento mais próximo do
 * raio (direção unitária) com a superfície de um volume até `t_max` (entrando, ou saindo quando a origem está dentro);
 * `side`: o lado da origem quando quem chama o sabe (0 fora, 1 dentro: a partida de uma superfície que ele acabou de
 * cruzar ou em que refletiu — a superfície de partida não é reacertada), −1 quando não; pronto: sem acerto.
 */
export const rayVolumeHitReady = wgslModule({
    name: 'ray_volume_hit_ready',
    requires: [rayVolumeTypes],
    source: `fn ray_volume_hit(origin: vec3f, dir: vec3f, t_max: f32, side: i32) -> RayVolumeHit {
    return RayVolumeHit(t_max, origin + dir * t_max, -dir, 0u, false, false, 0u, false, 0.0, 0.0);
}`,
});

/**
 * `fn ray_volume_transmittance(origin: vec3f, dir: vec3f, t_max: f32, time: f32) -> vec3f` — a fração da luz que
 * atravessa os volumes no segmento (absorção pelo trecho dentro de cada um; `time`, o tempo simulado das funções
 * `material`); pronto: 1.
 */
export const rayVolumeTransmittanceReady = wgslModule({
    name: 'ray_volume_transmittance_ready',
    source: `fn ray_volume_transmittance(origin: vec3f, dir: vec3f, t_max: f32, time: f32) -> vec3f {
    return vec3f(1.0);
}`,
});

/**
 * `fn ray_media_transmittance(origin: vec3f, dir: vec3f, t_max: f32) -> vec3f` — a fração da luz que atravessa só os
 * meios participantes (a névoa) no segmento, sem os volumes que quem traça já conta como meio próprio (a água do campo
 * dos fluidos na pilha da refração); pronto: 1.
 */
export const rayMediaTransmittanceReady = wgslModule({
    name: 'ray_media_transmittance_ready',
    source: `fn ray_media_transmittance(origin: vec3f, dir: vec3f, t_max: f32) -> vec3f {
    return vec3f(1.0);
}`,
});

/** O espalhamento dos meios num ponto (`ray_volume_scatter`, `ray_media_scatter`). */
export const rayVolumeScatterTypes = wgslModule({
    name: 'ray_volume_scatter_types',
    source: `/**
 * O que os meios espalham num ponto (spec 042, T090): o coeficiente de espalhamento por canal (por metro), o albedo
 * (espalhamento sobre extinção) e a fase do meio nele (MediumPhase). Quem lê sorteia o ponto no trecho do raio e pesa
 * pela transmitância da origem até ele e pelo comprimento do trecho — a luz que chega ao ponto vezes a fase e esse peso
 * é a estimativa da luz espalhada para a origem ao longo do trecho. Coeficiente 0: nada espalha.
 */
struct RayVolumeScatter {
    scatter: vec3f,
    albedo: f32,
    phase: MediumPhase,
}

/** A soma de dois meios no mesmo ponto: os coeficientes, o albedo pesado pelo espalhamento e a fase do que espalha mais. */
fn ray_volume_scatter_sum(a: RayVolumeScatter, b: RayVolumeScatter) -> RayVolumeScatter {
    let ma = a.scatter.r + a.scatter.g + a.scatter.b;
    let mb = b.scatter.r + b.scatter.g + b.scatter.b;
    if (mb <= 0.0) { return a; }
    if (ma <= 0.0) { return b; }
    var out = b;
    if (ma >= mb) { out = a; }
    out.scatter = a.scatter + b.scatter;
    out.albedo = (a.albedo * ma + b.albedo * mb) / (ma + mb);
    return out;
}`,
    requires: [mediumPhase],
});

/**
 * \`fn ray_volume_scatter(p: vec3f) -> RayVolumeScatter\` — o que os meios da cena espalham no ponto \`p\` (spec 034,
 * T058; spec 042, T090): a névoa e o corpo dos volumes (a água do campo dos fluidos). Quem transporta luz por raios
 * sorteia o ponto no trecho, pesa pela \`ray_volume_transmittance\` até ele e soma a luz das fontes que chega ao ponto;
 * pronto: nada espalha.
 */
export const rayVolumeScatterReady = wgslModule({
    name: 'ray_volume_scatter_ready',
    requires: [rayVolumeScatterTypes],
    source: `fn ray_volume_scatter(p: vec3f) -> RayVolumeScatter {
    return RayVolumeScatter(vec3f(0.0), 0.0, medium_phase_of_hg(0.0));
}`,
});

/**
 * \`fn ray_media_scatter(p: vec3f) -> RayVolumeScatter\` — o mesmo, só dos meios participantes (a névoa), sem os volumes
 * que quem traça já conta como meio próprio (a água do campo na pilha da refração, que espalha no trecho dela); o par
 * da \`ray_media_transmittance\`; pronto: nada espalha.
 */
export const rayMediaScatterReady = wgslModule({
    name: 'ray_media_scatter_ready',
    requires: [rayVolumeScatterTypes],
    source: `fn ray_media_scatter(p: vec3f) -> RayVolumeScatter {
    return RayVolumeScatter(vec3f(0.0), 0.0, medium_phase_of_hg(0.0));
}`,
});

/**
 * `fn ray_volume_surface(hit: RayVolumeHit) -> RayVolumeSurface` — o material da superfície do volume no acerto `hit`;
 * pronto: nenhum (sem volume não há acerto).
 */
export const rayVolumeSurfaceReady = wgslModule({
    name: 'ray_volume_surface_ready',
    requires: [rayVolumeTypes, closure],
    source: `fn ray_volume_surface(hit: RayVolumeHit) -> RayVolumeSurface {
    return RayVolumeSurface(0u, 0u, closure_zero());
}`,
});

/**
 * `fn ray_volume_bounds() -> array<vec3f, 2>` — a caixa em mundo que contém os volumes atravessados por raios (spec 034,
 * T067c: os alvos dos fótons das cáusticas); pronto: vazia (lo ≥ hi).
 */
export const rayVolumeBoundsReady = wgslModule({
    name: 'ray_volume_bounds_ready',
    source: `fn ray_volume_bounds() -> array<vec3f, 2> {
    return array<vec3f, 2>(vec3f(1.0), vec3f(-1.0));
}`,
});

/**
 * `fn ray_volume_occupied(origin: vec3f, dir: vec3f, t_max: f32) -> bool` — o raio passa por onde um volume pode ter
 * superfície (spec 034, T067c: a emissão dos fótons das cáusticas descarta os que não passam por nenhum; conservador —
 * verdadeiro na dúvida); pronto: falso (sem volume).
 */
export const rayVolumeOccupiedReady = wgslModule({
    name: 'ray_volume_occupied_ready',
    source: `fn ray_volume_occupied(origin: vec3f, dir: vec3f, t_max: f32) -> bool {
    return false;
}`,
});

/**
 * `fn ray_volume_begin()` — o começo do trabalho de um raio (spec 039 refeita): quem traça o chama antes de cada raio de
 * um laço em passo de grade (uma invocação traça vários), e cada volume renova o próprio orçamento de passos — o teto é
 * por raio, não dividido entre os raios da invocação; pronto: nada.
 */
export const rayVolumeBeginReady = wgslModule({
    name: 'ray_volume_begin_ready',
    source: `fn ray_volume_begin() {
}`,
});

/**
 * `fn ray_volume_light(light: u32, p: vec3f) -> vec3f` — a fração da luz `light` que atravessa os volumes (só eles, sem a
 * atmosfera nem os meios) em linha reta até `p` (spec 039 refeita: as cáusticas sabem se a reta da luz cruzou água sem
 * marchar); pronto: 1.
 */
export const rayVolumeLightReady = wgslModule({
    name: 'ray_volume_light_ready',
    source: `fn ray_volume_light(light: u32, p: vec3f) -> vec3f {
    return vec3f(1.0);
}`,
});

const combined = new Map<string, WgslModule>();

function memo(key: string, make: () => WgslModule): WgslModule {
    let m = combined.get(key);
    if (m === undefined) combined.set(key, (m = make()));
    return m;
}

/** Acerto nos volumes: o mais próximo entre os contribuintes. */
export const rayVolumeHitPoint: ContributionPoint = {
    name: 'ray_volume_hit',
    ready: rayVolumeHitReady,
    functionName: 'ray_volume_hit',
    combine: (modules) =>
        memo(`rvh:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_hit:${modules.map((m) => m.name).join('+')}`,
                requires: [rayVolumeTypes, ...modules],
                source: `fn ray_volume_hit(origin: vec3f, dir: vec3f, t_max: f32, side: i32) -> RayVolumeHit {
    var best = RayVolumeHit(t_max, origin + dir * t_max, -dir, 0u, false, false, 0u, false, 0.0, 0.0);
${modules
    .map(
        (_, k) => `    let h${k} = ray_volume_hit_${k}(origin, dir, best.t, side);
    if (h${k}.hit && h${k}.t < best.t) {
        best = h${k};
        best.source = ${k}u;
    }`,
    )
    .join('\n')}
    return best;
}`,
            }),
        ),
};

/** Caixa dos volumes: a que contém as dos contribuintes (as vazias de fora). */
export const rayVolumeBoundsPoint: ContributionPoint = {
    name: 'ray_volume_bounds',
    ready: rayVolumeBoundsReady,
    functionName: 'ray_volume_bounds',
    combine: (modules) =>
        memo(`rvb:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_bounds:${modules.map((m) => m.name).join('+')}`,
                requires: modules,
                source: `fn ray_volume_bounds() -> array<vec3f, 2> {
    var lo = vec3f(1e30);
    var hi = vec3f(-1e30);
${modules
    .map(
        (_, k) => `    let b${k} = ray_volume_bounds_${k}();
    if (all(b${k}[0] < b${k}[1])) {
        lo = min(lo, b${k}[0]);
        hi = max(hi, b${k}[1]);
    }`,
    )
    .join('\n')}
    return array<vec3f, 2>(lo, hi);
}`,
            }),
        ),
};

/** A luz pelos volumes: o produto dos contribuintes. */
export const rayVolumeLightPoint: ContributionPoint = {
    name: 'ray_volume_light',
    ready: rayVolumeLightReady,
    functionName: 'ray_volume_light',
    combine: (modules) =>
        memo(`rvl:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_light:${modules.map((m) => m.name).join('+')}`,
                requires: modules,
                source: `fn ray_volume_light(light: u32, p: vec3f) -> vec3f {
    return ${modules.map((_, k) => `ray_volume_light_${k}(light, p)`).join(' * ')};
}`,
            }),
        ),
};

/** O começo do trabalho de um raio: o de cada contribuinte. */
export const rayVolumeBeginPoint: ContributionPoint = {
    name: 'ray_volume_begin',
    ready: rayVolumeBeginReady,
    functionName: 'ray_volume_begin',
    combine: (modules) =>
        memo(`rvbg:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_begin:${modules.map((m) => m.name).join('+')}`,
                requires: modules,
                source: `fn ray_volume_begin() {
${modules.map((_, k) => `    ray_volume_begin_${k}();`).join('\n')}
}`,
            }),
        ),
};

/** Ocupação dos volumes ao longo do raio: a de algum contribuinte. */
export const rayVolumeOccupiedPoint: ContributionPoint = {
    name: 'ray_volume_occupied',
    ready: rayVolumeOccupiedReady,
    functionName: 'ray_volume_occupied',
    combine: (modules) =>
        memo(`rvo:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_occupied:${modules.map((m) => m.name).join('+')}`,
                requires: modules,
                source: `fn ray_volume_occupied(origin: vec3f, dir: vec3f, t_max: f32) -> bool {
    return ${modules.map((_, k) => `ray_volume_occupied_${k}(origin, dir, t_max)`).join(' || ')};
}`,
            }),
        ),
};

/** Transmitância dos volumes: o produto dos contribuintes. */
export const rayVolumeTransmittancePoint: ContributionPoint = {
    name: 'ray_volume_transmittance',
    ready: rayVolumeTransmittanceReady,
    functionName: 'ray_volume_transmittance',
    combine: (modules) =>
        memo(`rvt:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_transmittance:${modules.map((m) => m.name).join('+')}`,
                requires: modules,
                source: `fn ray_volume_transmittance(origin: vec3f, dir: vec3f, t_max: f32, time: f32) -> vec3f {
    return ${modules.map((_, k) => `ray_volume_transmittance_${k}(origin, dir, t_max, time)`).join(' * ')};
}`,
            }),
        ),
};

/** Transmitância só dos meios participantes: o produto dos contribuintes. */
export const rayMediaTransmittancePoint: ContributionPoint = {
    name: 'ray_media_transmittance',
    ready: rayMediaTransmittanceReady,
    functionName: 'ray_media_transmittance',
    combine: (modules) =>
        memo(`rmt:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_media_transmittance:${modules.map((m) => m.name).join('+')}`,
                requires: modules,
                source: `fn ray_media_transmittance(origin: vec3f, dir: vec3f, t_max: f32) -> vec3f {
    return ${modules.map((_, k) => `ray_media_transmittance_${k}(origin, dir, t_max)`).join(' * ')};
}`,
            }),
        ),
};

/** Soma dos contribuintes de um ponto de espalhamento (`ray_volume_scatter_sum`, na ordem deles). */
function scatterSum(name: string, count: number): string {
    let sum = `${name}_0(p)`;
    for (let k = 1; k < count; k++) sum = `ray_volume_scatter_sum(${sum}, ${name}_${k}(p))`;
    return `fn ${name}(p: vec3f) -> RayVolumeScatter {\n    return ${sum};\n}`;
}

/** Espalhamento dos meios num ponto: a soma dos contribuintes (a névoa, o corpo da água). */
export const rayVolumeScatterPoint: ContributionPoint = {
    name: 'ray_volume_scatter',
    ready: rayVolumeScatterReady,
    functionName: 'ray_volume_scatter',
    combine: (modules) =>
        memo(`rvs:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_scatter:${modules.map((m) => m.name).join('+')}`,
                requires: [rayVolumeScatterTypes, ...modules],
                source: scatterSum('ray_volume_scatter', modules.length),
            }),
        ),
};

/** Espalhamento só dos meios participantes num ponto: a soma dos contribuintes. */
export const rayMediaScatterPoint: ContributionPoint = {
    name: 'ray_media_scatter',
    ready: rayMediaScatterReady,
    functionName: 'ray_media_scatter',
    combine: (modules) =>
        memo(`rms:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_media_scatter:${modules.map((m) => m.name).join('+')}`,
                requires: [rayVolumeScatterTypes, ...modules],
                source: scatterSum('ray_media_scatter', modules.length),
            }),
        ),
};

/**
 * Material no acerto de um volume: o do contribuinte que acertou (`hit.source`, a mesma ordem da combinação do
 * `ray_volume_hit` — os dois pontos recebem os contribuintes na ordem deles).
 */
export const rayVolumeSurfacePoint: ContributionPoint = {
    name: 'ray_volume_surface',
    ready: rayVolumeSurfaceReady,
    functionName: 'ray_volume_surface',
    combine: (modules) =>
        memo(`rvs:${modules.map((m) => m.name).join('+')}`, () =>
            wgslModule({
                name: `ray_volume_surface:${modules.map((m) => m.name).join('+')}`,
                requires: [rayVolumeTypes, closure, ...modules],
                source: `fn ray_volume_surface(hit: RayVolumeHit) -> RayVolumeSurface {
    switch (hit.source) {
${modules.map((_, k) => `        case ${k}u: { return ray_volume_surface_${k}(hit); }`).join('\n')}
        default: { return RayVolumeSurface(0u, 0u, closure_zero()); }
    }
}`,
            }),
        ),
};

/**
 * O material de um acerto de volume avaliado: a amostra de superfície do acerto (\`ray_volume_sample\`: o ponto, a
 * normal e o tempo; sem uv nem geometria diferencial), as constantes padrão do \`StandardMaterial\` (o volume não tem
 * material de desenho, \`ray_volume_standard\`) e \`ray_volume_closure(hit, time)\` — a função pela composição dos
 * acertos ou o fechamento pronto do contribuinte.
 */
export const rayVolumeMaterial = wgslModule({
    name: 'ray_volume_material',
    requires: [
        rayVolumeTypes,
        rayVolumeSurfaceReady,
        materialPointTypes,
        closure,
        positionBlock,
        frameReferenceResource,
    ],
    structs: [StandardMaterialSchema],
    source: `/** A amostra de superfície no acerto de volume \`hit\` no tempo simulado \`time\` (spec 044: a posição de mundo
 * absoluta para o material, a do quadro para o motor). */
fn ray_volume_sample(hit: RayVolumeHit, time: f32) -> SurfaceSample {
    let reference = frame_reference[0];
    let world = hit.position + block_absolute(reference.block.xyz, reference.origin.xyz);
    return SurfaceSample(world, hit.normal, vec2f(0.0), time, vec3f(0.0), vec4f(0.0), vec3f(0.0), 0.0,
        vec2f(0.0), vec2f(0.0), vec3f(0.0), vec3f(0.0), world, vec3f(0.0), vec3f(0.0), hit.position,
        WorldPoint(reference.block.xyz, reference.origin.xyz + hit.position), vec4f(0.0), vec4f(0.0));
}

/** As constantes do material de um volume: as padrão do \`StandardMaterial\`. */
fn ray_volume_standard() -> StandardMaterial {
    return StandardMaterial(vec4f(1.0), 0.5, 0.0, 0.0, 0.0);
}

/**
 * O fechamento do meio no acerto de volume \`hit\` com o material \`s\` dele: o do contribuinte (o do corpo, avaliado
 * fora da marcha pela onda dos acertos, spec 039) — sem avaliar material aqui.
 */
fn ray_volume_surface_closure(hit: RayVolumeHit, s: RayVolumeSurface, time: f32) -> Closure {
    return s.closure;
}

/** O fechamento no acerto de volume \`hit\` no tempo simulado \`time\`. */
fn ray_volume_closure(hit: RayVolumeHit, time: f32) -> Closure {
    return ray_volume_surface_closure(hit, ray_volume_surface(hit), time);
}`,
});
