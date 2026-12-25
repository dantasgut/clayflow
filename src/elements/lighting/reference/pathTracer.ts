// Traçador de caminhos de referência na CPU (spec 033, R8; só para testes e smokes): a luz física das cenas pequenas dos smokes de iluminação
// global (Cornell box, cômodo com janela, caixa fechada, ambiente branco, névoa) — difuso de Lambert, espelho, emissão,
// luzes da 011 (direcional em lux, pontual em candela), céu por função e meios participantes (homogêneos ou por
// densidade, fase de Henyey-Greenstein). Amostragem determinística (hash por pixel e amostra); o número de rebatimentos é
// fixo, o mesmo do alvo. Saída: a radiância HDR por pixel e a instância vista, para medir por região.
//
// Dielétricos (spec 034, R10 — a referência da refração, independente da GPU): Fresnel exato (luz não polarizada em
// cada interface, sem seguir a polarização — a convenção do motor), reflexão interna total, rugosidade GGX amostrada
// pela distribuição visível de normais (peso G1), absorção de Beer–Lambert pelo comprimento em cada meio, dispersão
// por canal (o canal sorteado na primeira interface dispersiva segue sozinho, com o próprio índice em todas as
// interfaces), pilha de meios com prioridade (na sobreposição de volumes vale o de maior prioridade; cruzar a borda de
// um meio que não é o corrente não é interface), interfaces coincidentes cruzadas juntas, parede fina (quadrilátero:
// placa de espessura zero) e a água como caixa com o topo por tabela de alturas. A radiância muda pelo quadrado da
// razão dos índices ao atravessar (L/n² se conserva). As luzes pontuais e direcionais não atravessam dielétricos (só
// chegam por um caminho que as atinja, o que um delta não permite): a sombra de vidro e água é a física sem cáusticas.

import { surfaceRipple } from '../../nodes/reference/surface';
import { pcgHash } from '../../math/reference/random';
import { sourceHit, sourceSample, type SourceShape } from '../../scene/reference/lightSource';

export type Vec3 = readonly [number, number, number];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const mul = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 => scale(a, 1 / length(a));
const exp3 = (a: Vec3): Vec3 => [Math.exp(a[0]), Math.exp(a[1]), Math.exp(a[2])];
const ZERO: Vec3 = [0, 0, 0];
const EPS = 1e-4;

/** Material de uma superfície. */
export interface PtMaterial {
    /** Albedo difuso (Lambert). */
    readonly albedo: Vec3;
    /** Radiância emitida (dos dois lados nos quadriláteros). */
    readonly emission?: Vec3;
    /**
     * A emissão da caixa (sem rotação) ou da esfera entra pela amostragem da superfície dela, com raio de sombra, e não
     * pelo acerto dos caminhos (spec 042, T027): o emissor pequeno, que os caminhos só acham por acaso. Para a face de
     * fora. Conta como luz rebatida, não como direta (`indirectOnly` a mantém): no motor ela vem da emissão do material.
     */
    readonly sampledEmission?: boolean;
    /** Espelho perfeito com esta refletância (sem difuso). */
    readonly mirror?: Vec3;
    /** Dielétrico (vidro, água): sem difuso; o volume da forma é o meio. */
    readonly dielectric?: PtDielectric;
    /** Xadrez pela posição no mundo no lugar do albedo e da emissão constantes. */
    readonly checker?: PtChecker;
}

/**
 * Xadrez procedural (spec 034, smoke `refraction`): a paridade de ⌊p[a]/size⌋ + ⌊p[b]/size⌋ nos dois eixos `axes`
 * escolhe o primeiro valor (par) ou o segundo.
 */
export interface PtChecker {
    readonly size: number;
    readonly axes: readonly [number, number];
    readonly albedo?: readonly [Vec3, Vec3];
    readonly emission?: readonly [Vec3, Vec3];
}

/** Albedo e emissão do material no ponto `p` (o xadrez, se houver). */
function surfaceAt(m: PtMaterial, p: Vec3): { albedo: Vec3; emission: Vec3 | undefined } {
    const c = m.checker;
    if (c === undefined) return { albedo: m.albedo, emission: m.emission };
    const cell = Math.floor(p[c.axes[0]]! / c.size) + Math.floor(p[c.axes[1]]! / c.size);
    const odd = ((cell % 2) + 2) % 2;
    return {
        albedo: c.albedo?.[odd] ?? m.albedo,
        emission: c.emission?.[odd] ?? m.emission,
    };
}

/** Dielétrico na convenção do `closure_transmission` do motor. */
export interface PtDielectric {
    /** Índice de refração na linha d (≥ 1). */
    readonly ior: number;
    /** Número de Abbe (0 ou ausente = sem dispersão). */
    readonly abbe?: number;
    /** Cor atingida a `depth` de percurso (Beer–Lambert); `depth` 0 ou ausente = sem absorção. */
    readonly color?: Vec3;
    readonly depth?: number;
    /** Rugosidade em [0, 1]; α do GGX = rugosidade². */
    readonly roughness?: number;
    /** Na sobreposição de volumes vale o meio de maior prioridade (padrão 0; empate: o último em que se entrou). */
    readonly priority?: number;
    /** Relevo da normal (a normal de sombreamento do `closure_normal` do motor); ausente = a geométrica. */
    readonly bump?: PtBump;
}

/** Relevo da normal: senoidal ou ondulações. */
export type PtBump = PtSines | PtRipple;

/**
 * Relevo senoidal: a altura h(p) = amplitude · sen(k·x) · sen(k·z) inclina a normal pelo gradiente dela projetado no
 * plano tangente, n_s = normalize(n − (∇h − (∇h·n) n)) — a conta que o grafo do smoke monta com nós de math.
 */
export interface PtSines {
    readonly kind: 'sines';
    readonly amplitude: number;
    /** k, em rad/m. */
    readonly wavenumber: number;
}

/** Ondulações do nó `surface.ripple` (a mesma referência, `surfaceRipple`) no instante `time`. */
export interface PtRipple {
    readonly kind: 'ripple';
    readonly strength: number;
    readonly size: number;
    readonly speed: number;
    readonly time: number;
    readonly up: Vec3;
}

/** A normal de sombreamento do relevo `bump` no ponto `p` com a normal geométrica `n` (no sentido dela). */
export function bumpNormal(bump: PtBump, p: Vec3, n: Vec3): Vec3 {
    if (bump.kind === 'ripple') {
        const r = surfaceRipple(p, n, bump.time, bump.strength, bump.size, bump.speed, bump.up);
        return [r[0]!, r[1]!, r[2]!];
    }
    const k = bump.wavenumber;
    const a = bump.amplitude * k;
    const g: Vec3 = [
        a * Math.cos(k * p[0]) * Math.sin(k * p[2]),
        0,
        a * Math.sin(k * p[0]) * Math.cos(k * p[2]),
    ];
    const tangent = sub(g, scale(n, dot(g, n)));
    return normalize(sub(n, tangent));
}

/** Caixa (opcionalmente girada em torno do eixo y pelo centro). */
export interface PtBox {
    readonly kind: 'box';
    readonly min: Vec3;
    readonly max: Vec3;
    /** Rotação em torno de y, em radianos. */
    readonly rotationY?: number;
}

/** Esfera. */
export interface PtSphere {
    readonly kind: 'sphere';
    readonly center: Vec3;
    readonly radius: number;
}

/** Quadrilátero `corner + s·u + t·v` (s, t em [0, 1]), dos dois lados. */
export interface PtQuad {
    readonly kind: 'quad';
    readonly corner: Vec3;
    readonly u: Vec3;
    readonly v: Vec3;
}

/**
 * Caixa com o topo por tabela de alturas (a água): o volume `min.y ≤ y ≤ h(x, z)` sobre `[min.x, max.x] × [min.z,
 * max.z]`; `heights` tem `nx × nz` amostras (x mais rápido) nos cantos de uma grade regular, interpoladas por bilinear;
 * `max.y` é um limite de cima das alturas.
 */
export interface PtHeightField {
    readonly kind: 'heightField';
    readonly min: Vec3;
    readonly max: Vec3;
    readonly nx: number;
    readonly nz: number;
    readonly heights: Float32Array;
}

/** Objeto da cena: forma, material e o id da região (máscara). */
export interface PtObject {
    readonly id: number;
    readonly shape: PtBox | PtSphere | PtQuad | PtHeightField;
    readonly material: PtMaterial;
}

/**
 * Luzes da 011: direcional (direção de propagação, lux) e pontual (candela). Luz de área (spec 042): a forma
 * (retângulo, disco, esfera) e a luminância que ela emite; é amostrada pela área na luz direta e, com `visible`
 * (padrão `true`), aparece em todo raio que a atinge — com oclusão pela geometria, sem tapar nada (não é geometria).
 */
export type PtLight =
    | {
          readonly kind: 'directional';
          readonly direction: Vec3;
          readonly illuminance: Vec3;
          /**
           * O raio angular do disco (rad; padrão 0): a luz chega com a iluminância inteira, e a sombra é a do disco — o
           * raio de sombra vai a uma direção uniforme do cone que ele ocupa (a penumbra do sol; spec 042, T082).
           */
          readonly angularRadius?: number;
      }
    | {
          readonly kind: 'point';
          readonly position: Vec3;
          readonly intensity: Vec3;
          /**
           * O raio da fonte (m; padrão 0): a luz chega como a do ponto, e a sombra é a da esfera — o raio de sombra vai a
           * uma direção do cone que ela ocupa (a penumbra pelo tamanho). Vale também na de foco.
           */
          readonly radius?: number;
      }
    | {
          /** De foco (candela no eixo): a transição entre os cones (rad) como a do motor, t² com t linear no cosseno. */
          readonly kind: 'spot';
          readonly position: Vec3;
          readonly direction: Vec3;
          readonly intensity: Vec3;
          readonly innerCone: number;
          readonly outerCone: number;
          readonly radius?: number;
      }
    | {
          readonly kind: 'area';
          readonly source: SourceShape;
          readonly radiance: Vec3;
          readonly visible?: boolean;
      };

/** Meio participante numa caixa: coeficientes na densidade 1 e a densidade em [0, 1] por ponto (padrão 1). */
export interface PtMedium {
    readonly min: Vec3;
    readonly max: Vec3;
    readonly scattering: Vec3;
    readonly absorption: Vec3;
    /** Anisotropia de Henyey-Greenstein. */
    readonly g: number;
    readonly density?: (p: Vec3) => number;
}

/** Cena do traçador. */
export interface PtScene {
    readonly objects: readonly PtObject[];
    readonly lights?: readonly PtLight[];
    /** Radiância do céu por direção (raios que escapam). */
    readonly sky?: (dir: Vec3) => Vec3;
    /**
     * O céu como tabela latitude-longitude (vai por mensagem aos workers, ao contrário da função): `width` × `height`
     * texels rgb, u = azimute (atan2(z, x)) e v = ângulo a partir de +y; lida pelo texel mais próximo. Vale sem `sky`.
     */
    readonly skyTable?: PtSkyTable;
    readonly media?: readonly PtMedium[];
}

/** Tabela latitude-longitude da radiância do céu. */
export interface PtSkyTable {
    readonly width: number;
    readonly height: number;
    readonly rgb: Float32Array;
}

/** Direção do centro do texel (i, j) da tabela do céu. */
export function skyTableDir(table: PtSkyTable, i: number, j: number): Vec3 {
    const phi = ((i + 0.5) / table.width) * 2 * Math.PI - Math.PI;
    const theta = ((j + 0.5) / table.height) * Math.PI;
    return [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
}

/** Radiância da tabela do céu na direção unitária `d`. */
function skyTableAt(table: PtSkyTable, d: Vec3): Vec3 {
    const u = (Math.atan2(d[2], d[0]) + Math.PI) / (2 * Math.PI);
    const v = Math.acos(Math.max(-1, Math.min(1, d[1]))) / Math.PI;
    const i = Math.min(table.width - 1, Math.max(0, Math.floor(u * table.width)));
    const j = Math.min(table.height - 1, Math.max(0, Math.floor(v * table.height)));
    const k = (j * table.width + i) * 3;
    return [table.rgb[k]!, table.rgb[k + 1]!, table.rgb[k + 2]!];
}

/** Câmera estenopeica. */
export interface PtCamera {
    readonly position: Vec3;
    readonly target: Vec3;
    /** Campo de visão vertical em radianos. */
    readonly fovY: number;
    readonly up?: Vec3;
}

/** Opções da renderização. */
export interface PtOptions {
    readonly width: number;
    readonly height: number;
    readonly samples: number;
    /** Rebatimentos indiretos (0 = só luz direta). */
    readonly bounces: number;
    /** Meio: espalhamento simples por marcha (determinístico) ou caminhos completos. Padrão `'full'`. */
    readonly media?: 'single' | 'full';
    /** Passos da marcha do espalhamento simples. Padrão 256. */
    readonly marchSteps?: number;
    /** Só a luz indireta (descarta a direta e a emissão na primeira superfície). */
    readonly indirectOnly?: boolean;
    /**
     * Faixa de linhas [início, fim) a renderizar (padrão: todas); as outras ficam zeradas. A semente é por pixel, então
     * faixas renderizadas à parte (em paralelo) compõem a mesma imagem.
     */
    readonly rows?: readonly [number, number];
    /**
     * Índice da primeira amostra (padrão 0): duas renderizações com `samples` N e `firstSample` 0 e N são independentes
     * e a média delas é a de 2N amostras — a diferença entre elas mede o ruído da própria referência.
     */
    readonly firstSample?: number;
    /** Interfaces dielétricas por caminho (padrão 64); no limite o caminho termina (a energia conta como absorvida). */
    readonly interfaces?: number;
    /**
     * Reflexões em espelho que não contam como rebatimento (padrão 0: toda reflexão conta): com `bounces: 0` e
     * `mirrors: n`, a luz direta vista por até `n` espelhos, sem a luz rebatida entre as superfícies difusas.
     */
    readonly mirrors?: number;
}

/** Imagem HDR e a instância vista por pixel (−1 = nada). */
export interface PtImage {
    readonly width: number;
    readonly height: number;
    readonly rgb: Float32Array;
    readonly ids: Int32Array;
    /** Face vista no centro do pixel: o eixo dominante da normal e o sinal (0–5; −1 sem acerto). */
    readonly faces: Int8Array;
}

interface Hit {
    readonly t: number;
    readonly normal: Vec3;
    readonly object: PtObject;
}

/** Gerador determinístico por (pixel, amostra, dimensão): hash PCG da mistura dos três. */
function hash(a: number, b: number, c: number): number {
    return pcgHash(Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77) ^ Math.imul(c, 0xc2b2ae3d));
}

class Rng {
    private dim = 0;
    constructor(
        private readonly pixel: number,
        private readonly sample: number,
    ) {}
    next(): number {
        return hash(this.pixel, this.sample, this.dim++) / 4294967296;
    }
}

function intersectBox(box: PtBox, o: Vec3, d: Vec3, tMax: number): { t: number; n: Vec3 } | null {
    const center = scale(add(box.min, box.max), 0.5);
    const rot = box.rotationY ?? 0;
    const c = Math.cos(-rot);
    const s = Math.sin(-rot);
    const toLocal = (v: Vec3): Vec3 => [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
    const lo = toLocal(sub(o, center));
    const ld = toLocal(d);
    const half = scale(sub(box.max, box.min), 0.5);
    let t0 = -Infinity;
    let t1 = Infinity;
    let axis0 = 0;
    let sign0 = 1;
    let axis1 = 0;
    let sign1 = 1;
    for (let k = 0; k < 3; k++) {
        const inv = 1 / ld[k]!;
        let a = (-half[k]! - lo[k]!) * inv;
        let b = (half[k]! - lo[k]!) * inv;
        let sa = -1;
        let sb = 1;
        if (a > b) {
            [a, b] = [b, a];
            [sa, sb] = [sb, sa];
        }
        if (a > t0) {
            t0 = a;
            axis0 = k;
            sign0 = sa;
        }
        if (b < t1) {
            t1 = b;
            axis1 = k;
            sign1 = sb;
        }
    }
    if (t0 > t1) return null;
    let t: number;
    let axis: number;
    let sign: number;
    if (t0 > EPS && t0 < tMax) {
        t = t0;
        axis = axis0;
        sign = sign0;
    } else if (t1 > EPS && t1 < tMax) {
        t = t1;
        axis = axis1;
        sign = sign1;
    } else return null;
    const ln: [number, number, number] = [0, 0, 0];
    ln[axis] = sign;
    // De volta ao mundo (rotação +rot).
    const cw = Math.cos(rot);
    const sw = Math.sin(rot);
    return { t, n: [cw * ln[0] + sw * ln[2], ln[1], -sw * ln[0] + cw * ln[2]] };
}

function intersectSphere(
    sp: PtSphere,
    o: Vec3,
    d: Vec3,
    tMax: number,
): { t: number; n: Vec3 } | null {
    const oc = sub(o, sp.center);
    const b = dot(oc, d);
    const c = dot(oc, oc) - sp.radius * sp.radius;
    const disc = b * b - c;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    let t = -b - s;
    if (t <= EPS || t >= tMax) t = -b + s;
    if (t <= EPS || t >= tMax) return null;
    return { t, n: scale(add(oc, scale(d, t)), 1 / sp.radius) };
}

function intersectQuad(q: PtQuad, o: Vec3, d: Vec3, tMax: number): { t: number; n: Vec3 } | null {
    const n = normalize(cross(q.u, q.v));
    const denom = dot(n, d);
    if (Math.abs(denom) < 1e-12) return null;
    const t = dot(sub(q.corner, o), n) / denom;
    if (t <= EPS || t >= tMax) return null;
    const p = sub(add(o, scale(d, t)), q.corner);
    const uu = dot(q.u, q.u);
    const vv = dot(q.v, q.v);
    const s = dot(p, q.u) / uu;
    const r = dot(p, q.v) / vv;
    if (s < 0 || s > 1 || r < 0 || r > 1) return null;
    return { t, n };
}

/** Altura bilinear da tabela e o gradiente (∂h/∂x, ∂h/∂z) da célula. */
function heightAt(f: PtHeightField, x: number, z: number): [number, number, number] {
    const cw = (f.max[0] - f.min[0]) / (f.nx - 1);
    const cd = (f.max[2] - f.min[2]) / (f.nz - 1);
    const gx = Math.min(f.nx - 2, Math.max(0, Math.floor((x - f.min[0]) / cw)));
    const gz = Math.min(f.nz - 2, Math.max(0, Math.floor((z - f.min[2]) / cd)));
    const fx = (x - f.min[0]) / cw - gx;
    const fz = (z - f.min[2]) / cd - gz;
    const h00 = f.heights[gz * f.nx + gx]!;
    const h10 = f.heights[gz * f.nx + gx + 1]!;
    const h01 = f.heights[(gz + 1) * f.nx + gx]!;
    const h11 = f.heights[(gz + 1) * f.nx + gx + 1]!;
    const h = (1 - fz) * ((1 - fx) * h00 + fx * h10) + fz * ((1 - fx) * h01 + fx * h11);
    const dx = ((1 - fz) * (h10 - h00) + fz * (h11 - h01)) / cw;
    const dz = ((1 - fx) * (h01 - h00) + fx * (h11 - h10)) / cd;
    return [h, dx, dz];
}

function insideHeightField(f: PtHeightField, p: Vec3): boolean {
    if (p[0] < f.min[0] || p[0] > f.max[0] || p[2] < f.min[2] || p[2] > f.max[2]) return false;
    return p[1] >= f.min[1] && p[1] <= heightAt(f, p[0], p[2])[0];
}

/**
 * Raio contra o volume da água: marcha em 512 passos pelo trecho dentro da caixa envolvente até a troca de dentro/fora,
 * refinada por bisseção; a normal é a do topo (pelo gradiente da célula) ou a da face da caixa onde a troca caiu.
 */
function intersectHeightField(
    f: PtHeightField,
    o: Vec3,
    d: Vec3,
    tMax: number,
): { t: number; n: Vec3 } | null {
    let t0 = EPS;
    let t1 = tMax;
    for (let k = 0; k < 3; k++) {
        const inv = 1 / d[k]!;
        const a = (f.min[k]! - o[k]!) * inv;
        const b = (f.max[k]! - o[k]!) * inv;
        t0 = Math.max(t0, Math.min(a, b) - EPS);
        t1 = Math.min(t1, Math.max(a, b) + EPS);
    }
    if (!(t0 < t1)) return null;
    const at = (t: number): Vec3 => add(o, scale(d, t));
    const start = insideHeightField(f, at(t0));
    const steps = 512;
    let prev = t0;
    for (let i = 1; i <= steps; i++) {
        const t = t0 + ((t1 - t0) * i) / steps;
        if (insideHeightField(f, at(t)) === start) {
            prev = t;
            continue;
        }
        let lo = prev;
        let hi = t;
        for (let k = 0; k < 48; k++) {
            const mid = 0.5 * (lo + hi);
            if (insideHeightField(f, at(mid)) === start) lo = mid;
            else hi = mid;
        }
        const th = 0.5 * (lo + hi);
        if (th <= EPS || th >= tMax) return null;
        const p = at(th);
        const tol = 1e-6 * (1 + Math.abs(th));
        const faces: [number, Vec3][] = [
            [Math.abs(p[0] - f.min[0]), [-1, 0, 0]],
            [Math.abs(p[0] - f.max[0]), [1, 0, 0]],
            [Math.abs(p[2] - f.min[2]), [0, 0, -1]],
            [Math.abs(p[2] - f.max[2]), [0, 0, 1]],
            [Math.abs(p[1] - f.min[1]), [0, -1, 0]],
        ];
        const [h, hx, hz] = heightAt(f, p[0], p[2]);
        let best: [number, Vec3] = [Math.abs(p[1] - h), normalize([-hx, 1, -hz])];
        for (const face of faces) if (face[0] < best[0] - tol) best = face;
        return { t: th, n: best[1] };
    }
    return null;
}

function intersectShape(
    sh: PtObject['shape'],
    o: Vec3,
    d: Vec3,
    tMax: number,
): { t: number; n: Vec3 } | null {
    switch (sh.kind) {
        case 'box':
            return intersectBox(sh, o, d, tMax);
        case 'sphere':
            return intersectSphere(sh, o, d, tMax);
        case 'quad':
            return intersectQuad(sh, o, d, tMax);
        case 'heightField':
            return intersectHeightField(sh, o, d, tMax);
    }
}

function intersect(scene: PtScene, o: Vec3, d: Vec3, tMax: number): Hit | null {
    let best: Hit | null = null;
    let limit = tMax;
    for (const object of scene.objects) {
        const h = intersectShape(object.shape, o, d, limit);
        if (h !== null) {
            limit = h.t;
            best = { t: h.t, normal: h.n, object };
        }
    }
    return best;
}

/** Os dielétricos cuja borda o raio cruza junto com o acerto mais próximo (interfaces coincidentes), com a normal de fora. */
function coincidentDielectrics(
    scene: PtScene,
    o: Vec3,
    d: Vec3,
    hit: Hit,
): { object: PtObject; normal: Vec3 }[] {
    const tol = 1e-5 * (1 + hit.t);
    const out: { object: PtObject; normal: Vec3 }[] = [];
    for (const object of scene.objects) {
        if (object.material.dielectric === undefined) continue;
        if (object === hit.object) {
            out.push({ object, normal: hit.normal });
            continue;
        }
        const h = intersectShape(object.shape, o, d, hit.t + tol);
        if (h !== null && h.t >= hit.t - tol) out.push({ object, normal: h.n });
    }
    return out;
}

/** Ponto dentro do volume da forma (o quadrilátero não tem volume). */
function contains(sh: PtObject['shape'], p: Vec3): boolean {
    switch (sh.kind) {
        case 'box': {
            const center = scale(add(sh.min, sh.max), 0.5);
            const rot = sh.rotationY ?? 0;
            const c = Math.cos(-rot);
            const s = Math.sin(-rot);
            const v = sub(p, center);
            const l: Vec3 = [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
            const half = scale(sub(sh.max, sh.min), 0.5);
            return (
                Math.abs(l[0]) <= half[0] && Math.abs(l[1]) <= half[1] && Math.abs(l[2]) <= half[2]
            );
        }
        case 'sphere':
            return length(sub(p, sh.center)) <= sh.radius;
        case 'quad':
            return false;
        case 'heightField':
            return insideHeightField(sh, p);
    }
}

/** Entrada e saída de um raio numa caixa de meio (ou `null`). */
function mediumSpan(m: PtMedium, o: Vec3, d: Vec3, tMax: number): [number, number] | null {
    let t0 = 0;
    let t1 = tMax;
    for (let k = 0; k < 3; k++) {
        const inv = 1 / d[k]!;
        const a = (m.min[k]! - o[k]!) * inv;
        const b = (m.max[k]! - o[k]!) * inv;
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
    }
    return t0 < t1 ? [t0, t1] : null;
}

const densityAt = (m: PtMedium, p: Vec3): number => (m.density === undefined ? 1 : m.density(p));

/** Transmitância dos meios ao longo de [0, tMax] (marcha com passos finos; exata para densidade constante). */
export function mediaTransmittance(
    scene: PtScene,
    o: Vec3,
    d: Vec3,
    tMax: number,
    steps = 64,
): Vec3 {
    let depth: Vec3 = ZERO;
    for (const m of scene.media ?? []) {
        const span = mediumSpan(m, o, d, tMax);
        if (span === null) continue;
        const ext = add(m.scattering, m.absorption);
        if (m.density === undefined) {
            depth = add(depth, scale(ext, span[1] - span[0]));
            continue;
        }
        const dt = (span[1] - span[0]) / steps;
        for (let i = 0; i < steps; i++) {
            const p = add(o, scale(d, span[0] + (i + 0.5) * dt));
            depth = add(depth, scale(ext, densityAt(m, p) * dt));
        }
    }
    return exp3(scale(depth, -1));
}

/** Fase de Henyey-Greenstein (cosseno entre a direção de chegada da luz e a de saída). */
export function henyeyGreenstein(cosTheta: number, g: number): number {
    const d = 1 + g * g - 2 * g * cosTheta;
    return (1 - g * g) / (4 * Math.PI * d * Math.sqrt(d));
}

/** Direção amostrada pela fase HG em torno de `w`. */
function sampleHg(w: Vec3, g: number, r1: number, r2: number): Vec3 {
    let cosT: number;
    if (Math.abs(g) < 1e-3) cosT = 1 - 2 * r1;
    else {
        const s = (1 - g * g) / (1 - g + 2 * g * r1);
        cosT = (1 + g * g - s * s) / (2 * g);
    }
    const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
    const phi = 2 * Math.PI * r2;
    const [t, b] = basis(w);
    return normalize(
        add(add(scale(t, sinT * Math.cos(phi)), scale(b, sinT * Math.sin(phi))), scale(w, cosT)),
    );
}

function basis(n: Vec3): [Vec3, Vec3] {
    const a: Vec3 = Math.abs(n[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
    const t = normalize(cross(a, n));
    return [t, cross(n, t)];
}

function cosineSample(n: Vec3, r1: number, r2: number): Vec3 {
    const r = Math.sqrt(r1);
    const phi = 2 * Math.PI * r2;
    const [t, b] = basis(n);
    return normalize(
        add(
            add(scale(t, r * Math.cos(phi)), scale(b, r * Math.sin(phi))),
            scale(n, Math.sqrt(1 - r1)),
        ),
    );
}

/** Refletâncias s e p de Fresnel na interface n1 → n2 com o cosseno de incidência `cosI` (1 e 1 na reflexão interna total). */
function fresnelSP(cosI: number, n1: number, n2: number): [number, number] {
    const ci = Math.min(1, Math.abs(cosI));
    const sin2t = (n1 / n2) ** 2 * (1 - ci * ci);
    if (sin2t >= 1) return [1, 1];
    const ct = Math.sqrt(1 - sin2t);
    const rs = (n1 * ci - n2 * ct) / (n1 * ci + n2 * ct);
    const rp = (n2 * ci - n1 * ct) / (n2 * ci + n1 * ct);
    return [rs * rs, rp * rp];
}

/** Refletância de Fresnel exata (luz não polarizada) da interface dielétrica n1 → n2; 1 acima do ângulo crítico. */
export function fresnelDielectric(cosI: number, n1: number, n2: number): number {
    const [rs, rp] = fresnelSP(cosI, n1, n2);
    return 0.5 * (rs + rp);
}

/** Índices por canal (R, G, B) pelo número de Abbe: n_d + (n_d − 1)/V · (−½, 0, ½), V ≥ 10 (a convenção do motor). */
export function dispersionIors(m: PtDielectric): Vec3 {
    const abbe = m.abbe ?? 0;
    const k = abbe > 0 ? (m.ior - 1) / Math.max(abbe, 10) : 0;
    return [m.ior - 0.5 * k, m.ior, m.ior + 0.5 * k];
}

/** Mascaramento de Smith do GGX para a direção com cosseno `cos` em relação à normal de macro-superfície. */
export function smithG1(cos: number, alpha: number): number {
    const c = Math.min(1, Math.abs(cos));
    if (c <= 0) return 0;
    const tan2 = (1 - c * c) / (c * c);
    return 2 / (1 + Math.sqrt(1 + alpha * alpha * tan2));
}

/** Normal de microfaceta GGX amostrada pela distribuição visível (Heitz 2018) para `wo` no referencial com z = normal. */
function sampleVndf(wo: Vec3, alpha: number, u1: number, u2: number): Vec3 {
    const vh = normalize([alpha * wo[0], alpha * wo[1], wo[2]]);
    const lensq = vh[0] * vh[0] + vh[1] * vh[1];
    const t1: Vec3 = lensq > 0 ? scale([-vh[1], vh[0], 0], 1 / Math.sqrt(lensq)) : [1, 0, 0];
    const t2 = cross(vh, t1);
    const r = Math.sqrt(u1);
    const phi = 2 * Math.PI * u2;
    const p1 = r * Math.cos(phi);
    const sv = 0.5 * (1 + vh[2]);
    const p2 = (1 - sv) * Math.sqrt(Math.max(0, 1 - p1 * p1)) + sv * r * Math.sin(phi);
    const nh = add(
        add(scale(t1, p1), scale(t2, p2)),
        scale(vh, Math.sqrt(Math.max(0, 1 - p1 * p1 - p2 * p2))),
    );
    return normalize([alpha * nh[0], alpha * nh[1], Math.max(1e-7, nh[2])]);
}

/** Amostra de uma interface dielétrica: a direção seguinte, o peso e se atravessou. */
export interface PtInterfaceSample {
    readonly dir: Vec3;
    readonly weight: number;
    readonly transmitted: boolean;
}

/**
 * A normal de sombreamento na face `nf` (a geométrica `normal` voltada para o raio `d`): `shading` (no sentido de
 * `normal`; ausente = a geométrica) no sentido de `nf`; se o raio a vê por trás, inclinada até vê-la de frente; e se o
 * reflexo especular nela cairia atrás da face, inclinada até ele sair rente a ela — a regra de
 * `refraction_shading_normal` do motor.
 */
function shadingFace(shading: Vec3 | undefined, normal: Vec3, nf: Vec3, d: Vec3): Vec3 {
    if (shading === undefined) return nf;
    const raw = dot(normal, nf) < 0 ? scale(shading, -1) : shading;
    const v = scale(d, -1);
    const c = dot(raw, v);
    const ns = c <= 0 ? normalize(sub(raw, scale(v, c - 1e-3))) : raw;
    // O reflexo especular nela não cai atrás da face geométrica: inclinada para `nf` o mínimo que o deixa rente à face.
    const iz = Math.max(dot(v, nf), 0);
    const threshold = Math.min(0.9 * iz, 0.01);
    const reflected = sub(scale(ns, 2 * dot(ns, v)), v);
    if (dot(nf, reflected) >= threshold) return ns;
    const side = sub(ns, scale(nf, dot(ns, nf)));
    if (dot(side, side) <= 1e-12) return nf;
    const x = normalize(side);
    const ix = dot(v, x);
    const a = Math.max(ix * ix + iz * iz, 1e-12);
    const b = 2 * (a + iz * threshold);
    const root = Math.sqrt(Math.max(b * b - 4 * a * (threshold + iz) ** 2, 0));
    const nz2 = Math.min(Math.max((0.25 * (ix < 0 ? b + root : b - root)) / a, 0), 1);
    return normalize(add(scale(x, Math.sqrt(1 - nz2)), scale(nf, Math.sqrt(nz2))));
}

/**
 * Interface dielétrica n1 (lado de onde o raio `d` vem) → n2 com a normal geométrica `normal` (qualquer sentido), a de
 * sombreamento `shading` (no sentido de `normal`; ausente = a geométrica) e o α do GGX (0 = lisa). A microfaceta vem da
 * distribuição visível em volta da normal de sombreamento; reflete com a probabilidade de Fresnel na microfaceta, senão
 * refrata por Snell. Peso: G1 da direção de saída na normal de sombreamento (0 se a saída cai do lado errado da face
 * geométrica) e, ao atravessar, (n1/n2)² — a radiância vista do lado n1. `u` em [0, 1)³. `null`: caminho perdido.
 */
export function sampleDielectricInterface(
    d: Vec3,
    normal: Vec3,
    n1: number,
    n2: number,
    alpha: number,
    u: readonly [number, number, number],
    shading?: Vec3,
): PtInterfaceSample | null {
    const nf = dot(normal, d) < 0 ? normal : scale(normal, -1);
    const ns = shadingFace(shading, normal, nf, d);
    const wo = scale(d, -1);
    let m = ns;
    if (alpha > 1e-4) {
        const [t, b] = basis(ns);
        const local: Vec3 = [dot(wo, t), dot(wo, b), dot(wo, ns)];
        const ml = sampleVndf(local, alpha, u[0], u[1]);
        m = normalize(add(add(scale(t, ml[0]), scale(b, ml[1])), scale(ns, ml[2])));
    }
    const c = dot(wo, m);
    if (c <= 0) return null;
    const eta = n1 / n2;
    const sin2t = eta * eta * (1 - c * c);
    const f = fresnelDielectric(c, n1, n2);
    let dir: Vec3;
    let transmitted: boolean;
    if (u[2] < f) {
        dir = sub(scale(m, 2 * c), wo);
        transmitted = false;
        if (dot(dir, nf) <= 0) return null;
    } else {
        dir = normalize(add(scale(d, eta), scale(m, eta * c - Math.sqrt(1 - sin2t))));
        transmitted = true;
        if (dot(dir, nf) >= 0) return null;
    }
    let weight = alpha > 1e-4 ? smithG1(dot(dir, ns), alpha) : 1;
    if (transmitted) weight *= eta * eta;
    return { dir, weight, transmitted };
}

/** Meio da pilha: o objeto dielétrico em que o caminho está. */
interface StackEntry {
    readonly object: PtObject;
    readonly medium: PtDielectric;
}

/** O meio corrente: o de maior prioridade; no empate, o último em que se entrou (`null` = ar, índice 1). */
function currentMedium(stack: readonly StackEntry[]): StackEntry | null {
    let best: StackEntry | null = null;
    for (const e of stack)
        if (best === null || (e.medium.priority ?? 0) >= (best.medium.priority ?? 0)) best = e;
    return best;
}

/** Pilha inicial: os dielétricos cujo volume contém o ponto, por prioridade crescente. */
function initialStack(scene: PtScene, p: Vec3): StackEntry[] {
    const out: StackEntry[] = [];
    for (const object of scene.objects) {
        const medium = object.material.dielectric;
        if (medium !== undefined && contains(object.shape, p)) out.push({ object, medium });
    }
    return out.sort((a, b) => (a.medium.priority ?? 0) - (b.medium.priority ?? 0));
}

/** Coeficiente de absorção por canal (−ln cor / profundidade). */
function absorptionOf(m: PtDielectric): Vec3 {
    const depth = m.depth ?? 0;
    const color = m.color ?? [1, 1, 1];
    if (depth <= 0) return ZERO;
    return color.map((c) => (c >= 1 ? 0 : -Math.log(Math.max(c, 1e-9)) / depth)) as unknown as Vec3;
}

/** A energia que resta depois de `t` de percurso no meio (Beer–Lambert; o ar não absorve). */
function absorbed(throughput: Vec3, inside: StackEntry | null, t: number): Vec3 {
    if (inside === null) return throughput;
    const sigma = absorptionOf(inside.medium);
    return throughput.map((v, c) =>
        sigma[c]! > 0 ? v * Math.exp(-sigma[c]! * t) : v,
    ) as unknown as Vec3;
}

/** Índice do meio no canal (−1 = todos: o da linha d). */
function iorOf(m: StackEntry | null, channel: number): number {
    if (m === null) return 1;
    return channel < 0 ? m.medium.ior : dispersionIors(m.medium)[channel]!;
}

/** A emissão do objeto entra pela amostragem da superfície dele (`sampledEmission`: a caixa sem rotação, a esfera)? */
function surfaceSampled(object: PtObject): boolean {
    if (object.material.sampledEmission !== true || object.material.emission === undefined)
        return false;
    const shape = object.shape;
    return shape.kind === 'sphere' || (shape.kind === 'box' && (shape.rotationY ?? 0) === 0);
}

/**
 * A luz das superfícies emissoras amostradas (`sampledEmission`) que chega a `p`, com a função de resposta: um ponto
 * uniforme na superfície de cada uma (na esfera, na esfera inteira; na caixa, a face pela área), a face de fora, com o
 * raio de sombra até ele — radiância × área × cosseno na fonte / d².
 */
function emitterLight(
    scene: PtScene,
    p: Vec3,
    respond: (l: Vec3) => Vec3,
    rng: Rng,
    surfaceNormal: Vec3 | null,
): Vec3 {
    let sum: Vec3 = ZERO;
    for (const object of scene.objects) {
        if (!surfaceSampled(object)) continue;
        const e = object.material.emission!;
        const shape = object.shape;
        let target: Vec3;
        let outward: Vec3;
        let area: number;
        if (shape.kind === 'sphere') {
            const z = 1 - 2 * rng.next();
            const r = Math.sqrt(Math.max(0, 1 - z * z));
            const phi = 2 * Math.PI * rng.next();
            outward = [r * Math.cos(phi), z, r * Math.sin(phi)];
            target = add(shape.center, scale(outward, shape.radius));
            area = 4 * Math.PI * shape.radius * shape.radius;
        } else if (shape.kind === 'box') {
            const size = sub(shape.max, shape.min);
            // As faces por eixo: duas de área igual em cada um.
            const faces = [size[1] * size[2], size[0] * size[2], size[0] * size[1]];
            area = 2 * (faces[0]! + faces[1]! + faces[2]!);
            let pick = rng.next() * area;
            let axis = 0;
            let side = 0;
            for (let k = 0; k < 6; k++) {
                axis = k >> 1;
                side = k & 1;
                if (pick < faces[axis]!) break;
                pick -= faces[axis]!;
            }
            const q: [number, number, number] = [
                shape.min[0] + size[0] * rng.next(),
                shape.min[1] + size[1] * rng.next(),
                shape.min[2] + size[2] * rng.next(),
            ];
            q[axis] = side === 0 ? shape.min[axis]! : shape.max[axis]!;
            const n: [number, number, number] = [0, 0, 0];
            n[axis] = side === 0 ? -1 : 1;
            target = q;
            outward = n;
        } else continue;
        const dv = sub(target, p);
        const dist = length(dv);
        if (dist <= EPS * 40) continue;
        const l = scale(dv, 1 / dist);
        if (surfaceNormal !== null && dot(surfaceNormal, l) <= 0) continue;
        const cosL = -dot(outward, l);
        if (cosL <= 0) continue;
        const origin = surfaceNormal === null ? p : add(p, scale(surfaceNormal, EPS * 10));
        if (intersect(scene, origin, l, dist - EPS * 20) !== null) continue;
        const tr = mediaTransmittance(scene, origin, l, dist);
        sum = add(sum, mul(mul(scale(e, (area * cosL) / (dist * dist)), tr), respond(l)));
    }
    return sum;
}

/** Luz direta (luzes da 011 e emissores quadriláteros) que chega a `p` vinda de cada fonte, com a função de resposta. */
function directLight(
    scene: PtScene,
    p: Vec3,
    respond: (l: Vec3) => Vec3,
    rng: Rng,
    surfaceNormal: Vec3 | null,
): Vec3 {
    let sum: Vec3 = ZERO;
    for (const light of scene.lights ?? []) {
        let l: Vec3;
        let dist: number;
        let radiance: Vec3;
        if (light.kind === 'area') {
            // Uma amostra da fonte pela área: a luminância pelo ângulo sólido que a amostra representa, com o raio de
            // sombra até o ponto amostrado.
            const sample = sourceSample(light.source, p, [rng.next(), rng.next()]);
            if (sample.weight <= 0) continue;
            if (surfaceNormal !== null && dot(surfaceNormal, sample.l) <= 0) continue;
            const from = surfaceNormal === null ? p : add(p, scale(surfaceNormal, EPS * 10));
            if (intersect(scene, from, sample.l, sample.dist - EPS * 20) !== null) continue;
            const through = mediaTransmittance(scene, from, sample.l, sample.dist);
            sum = add(
                sum,
                mul(mul(scale(light.radiance, sample.weight), through), respond(sample.l)),
            );
            continue;
        }
        if (light.kind === 'directional') {
            l = normalize(scale(light.direction, -1));
            dist = Infinity;
            radiance = light.illuminance;
            const angular = light.angularRadius ?? 0;
            if (angular > 0) {
                // Uma direção uniforme no cone do disco, em volta da direção para a luz.
                const [bu, bv] = basis(l);
                const cosT = 1 - rng.next() * (1 - Math.cos(angular));
                const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
                const phi = 2 * Math.PI * rng.next();
                l = normalize(
                    add(
                        add(scale(bu, sinT * Math.cos(phi)), scale(bv, sinT * Math.sin(phi))),
                        scale(l, cosT),
                    ),
                );
            }
        } else {
            const dv = sub(light.position, p);
            dist = length(dv);
            l = scale(dv, 1 / dist);
            radiance = scale(light.intensity, 1 / (dist * dist));
            if (light.kind === 'spot') {
                const cosIn = Math.cos(light.innerCone);
                const cosOut = Math.cos(light.outerCone);
                const along = dot(scale(l, -1), normalize(light.direction));
                const t = Math.min(
                    1,
                    Math.max(0, (along - cosOut) / Math.max(cosIn - cosOut, 1e-4)),
                );
                radiance = scale(radiance, t * t);
            }
            const radius = light.radius ?? 0;
            if (radius > 0) {
                // A esfera da fonte: a direção e a distância do raio de sombra (e da resposta) são as de um ponto dela.
                const sample = sourceSample(
                    {
                        shape: 'sphere',
                        center: light.position,
                        normal: [0, 1, 0],
                        axis: [1, 0, 0],
                        a: radius,
                        b: 0,
                    },
                    p,
                    [rng.next(), rng.next()],
                );
                l = sample.l;
                dist = sample.dist;
            }
        }
        if (surfaceNormal !== null && dot(surfaceNormal, l) <= 0) continue;
        const origin = surfaceNormal === null ? p : add(p, scale(surfaceNormal, EPS * 10));
        if (intersect(scene, origin, l, dist) !== null) continue;
        const tr = mediaTransmittance(scene, origin, l, dist === Infinity ? 1e6 : dist);
        sum = add(sum, mul(mul(radiance, tr), respond(l)));
    }
    // Emissores de área (quadriláteros): uma amostra por emissor.
    for (const object of scene.objects) {
        const e = object.material.emission;
        if (e === undefined || object.shape.kind !== 'quad') continue;
        const q = object.shape;
        const target = add(add(q.corner, scale(q.u, rng.next())), scale(q.v, rng.next()));
        const dv = sub(target, p);
        const dist = length(dv);
        const l = scale(dv, 1 / dist);
        if (surfaceNormal !== null && dot(surfaceNormal, l) <= 0) continue;
        const area = length(cross(q.u, q.v));
        const ln = normalize(cross(q.u, q.v));
        const cosL = Math.abs(dot(ln, l));
        if (cosL <= 0) continue;
        const origin = surfaceNormal === null ? p : add(p, scale(surfaceNormal, EPS * 10));
        const blocker = intersect(scene, origin, l, dist - EPS * 20);
        if (blocker !== null) continue;
        const tr = mediaTransmittance(scene, origin, l, dist);
        // Radiância × ângulo sólido (área · cos / d²).
        sum = add(sum, mul(mul(scale(e, (area * cosL) / (dist * dist)), tr), respond(l)));
    }
    return sum;
}

/**
 * A luminância das luzes de área visíveis que o raio `(o, d)` atinge antes de `tMax` (a superfície ou o evento de
 * espalhamento seguinte): a fonte vista por raio (spec 042, G3 e G4). Disco e retângulo só pelo lado que emite.
 */
function sourcesSeen(
    scene: PtScene,
    o: Vec3,
    d: Vec3,
    tMax: number,
): { t: number; radiance: Vec3 }[] {
    const seen: { t: number; radiance: Vec3 }[] = [];
    for (const light of scene.lights ?? []) {
        if (light.kind !== 'area' || light.visible === false) continue;
        const t = sourceHit(light.source, o, d, tMax);
        if (t !== undefined) seen.push({ t, radiance: light.radiance });
    }
    return seen;
}

/** Radiância que chega à origem do raio `d` (caminho completo com o número de rebatimentos dado). */
function radiance(
    scene: PtScene,
    o0: Vec3,
    d0: Vec3,
    opts: PtOptions,
    rng: Rng,
    scatter = true,
): Vec3 {
    let o = o0;
    let d = d0;
    let throughput: Vec3 = [1, 1, 1];
    let sum: Vec3 = ZERO;
    let countEmission = true;
    // Pilha de meios dielétricos, o canal da dispersão (−1 = os três juntos) e as interfaces atravessadas.
    let stack = initialStack(scene, o0);
    let channel = -1;
    let interfaces = 0;
    const maxInterfaces = opts.interfaces ?? 64;
    let mirrors = opts.mirrors ?? 0;
    let depth = 0;
    while (depth <= opts.bounces) {
        const hit = intersect(scene, o, d, Infinity);
        const tSurf = hit === null ? Infinity : hit.t;
        // Meio de cor por canal no trecho (T067a): o caminho segue um canal sorteado (× 3, como a dispersão) e o voo
        // livre usa a extinção exata dele — com a média dos canais, cada canal atenuava pela média.
        if (scatter && channel < 0 && chromaticMedia(scene, o, d, tSurf)) {
            channel = Math.min(2, Math.floor(rng.next() * 3));
            throughput = throughput.map((v, c) => (c === channel ? 3 * v : 0)) as unknown as Vec3;
        }
        // Meio: amostragem de voo livre por rastreamento delta (majorante = coeficiente na densidade 1).
        // Sem espalhamento (modo simples): o meio só atenua, aplicado por quem chama e nas luzes diretas.
        const scatterEvent = scatter ? sampleMedia(scene, o, d, tSurf, rng, channel) : null;
        // As luzes de área vistas neste trecho (antes da superfície e do evento de espalhamento), quando a luz direta
        // não as amostrou no nó anterior (a câmera, o espelho, a interface): com a amostragem direta, contá-las aqui
        // seria contar duas vezes. No modo simples o primeiro trecho é de quem chama (`singleScatter`, com o meio).
        const firstSegment = depth === 0 && interfaces === 0;
        if (
            countEmission
            && (scatter || !firstSegment)
            && !(opts.indirectOnly === true && depth === 0)
        )
            for (const seen of sourcesSeen(scene, o, d, scatterEvent?.t ?? tSurf))
                sum = add(
                    sum,
                    mul(absorbed(throughput, currentMedium(stack), seen.t), seen.radiance),
                );
        // Beer–Lambert no meio dielétrico corrente pelo trecho percorrido: até o evento de espalhamento, se houver
        // (T067a: antes ia até a superfície e o caminho que espalhava absorvia de novo a partir do evento).
        throughput = absorbed(throughput, currentMedium(stack), scatterEvent?.t ?? tSurf);
        if (scatterEvent !== null) {
            const { p, medium } = scatterEvent;
            const albedo: Vec3 = [0, 1, 2].map((c) => {
                const ext = medium.scattering[c]! + medium.absorption[c]!;
                return ext > 0 ? medium.scattering[c]! / ext : 0;
            }) as unknown as Vec3;
            throughput = mul(throughput, albedo);
            const wo = scale(d, -1);
            const direct = directLight(
                scene,
                p,
                (l) => {
                    const ph = henyeyGreenstein(dot(l, scale(wo, -1)), medium.g);
                    return [ph, ph, ph];
                },
                rng,
                null,
            );
            if (!(opts.indirectOnly === true && depth === 0))
                sum = add(sum, mul(throughput, direct));
            // As superfícies emissoras amostradas: luz rebatida também no primeiro ponto.
            sum = add(
                sum,
                mul(
                    throughput,
                    emitterLight(
                        scene,
                        p,
                        (l) => {
                            const ph = henyeyGreenstein(dot(l, scale(wo, -1)), medium.g);
                            return [ph, ph, ph];
                        },
                        rng,
                        null,
                    ),
                ),
            );
            o = p;
            d = sampleHg(d, medium.g, rng.next(), rng.next());
            countEmission = false;
            depth++;
            continue;
        }
        if (hit === null) {
            if (scene.sky !== undefined && !(opts.indirectOnly === true && depth === 0)) {
                sum = add(sum, mul(throughput, scene.sky(d)));
            }
            break;
        }
        const p = add(o, scale(d, hit.t));
        const mat = hit.object.material;
        const surf = surfaceAt(mat, p);
        if (mat.dielectric !== undefined) {
            if (++interfaces > maxInterfaces) break;
            const next = crossDielectric(scene, o, d, hit, stack, channel, rng);
            if (next === null) break;
            throughput = afterCrossing(throughput, channel, next);
            channel = next.channel;
            stack = next.stack;
            o = next.origin;
            d = next.dir;
            countEmission = true;
            continue;
        }
        let n = hit.normal;
        if (dot(n, d) > 0) n = scale(n, -1);
        // Quadriláteros emissores (e a caixa e a esfera com `sampledEmission`) entram pela amostragem direta; as outras
        // formas emissoras, pelo acerto.
        const sampledEmitter = hit.object.shape.kind === 'quad' || surfaceSampled(hit.object);
        const firstHitDirect = opts.indirectOnly === true && depth === 0;
        if (surf.emission !== undefined && (countEmission || !sampledEmitter) && !firstHitDirect) {
            sum = add(sum, mul(throughput, surf.emission));
        }
        if (mat.mirror !== undefined) {
            throughput = mul(throughput, mat.mirror);
            d = sub(d, scale(n, 2 * dot(d, n)));
            o = add(p, scale(n, EPS * 10));
            countEmission = true;
            if (mirrors > 0) mirrors--;
            else depth++;
            continue;
        }
        const brdf = scale(surf.albedo, 1 / Math.PI);
        const direct = directLight(scene, p, (l) => scale(brdf, Math.max(0, dot(n, l))), rng, n);
        if (!(opts.indirectOnly === true && depth === 0)) sum = add(sum, mul(throughput, direct));
        // As superfícies emissoras amostradas: luz rebatida também no primeiro ponto.
        sum = add(
            sum,
            mul(
                throughput,
                emitterLight(scene, p, (l) => scale(brdf, Math.max(0, dot(n, l))), rng, n),
            ),
        );
        // Rebatimento difuso por cosseno: o peso é o albedo.
        throughput = mul(throughput, surf.albedo);
        d = cosineSample(n, rng.next(), rng.next());
        o = add(p, scale(n, EPS * 10));
        // A emissão de área já entrou pela amostragem direta.
        countEmission = false;
        depth++;
    }
    return sum;
}

/** Estado do caminho depois de uma interface dielétrica. */
interface Crossing {
    readonly stack: StackEntry[];
    readonly channel: number;
    readonly dir: Vec3;
    readonly origin: Vec3;
    readonly weight: number;
    /**
     * O fator da radiância que o peso leva ao atravessar, (n1/n2)² no sentido do caminho (1 na reflexão e na parede
     * fina): o fluxo de um fóton não tem ele (`lightTrace`).
     */
    readonly radianceScale: number;
}

/** O canal que segue: sorteado na primeira interface com meio dispersivo, depois o mesmo. */
function channelAt(channel: number, dispersive: boolean, pick: number): number {
    return dispersive && channel < 0 ? Math.min(2, Math.floor(pick * 3)) : channel;
}

/**
 * Saída de uma interface: o raio seguinte parte do próprio ponto (a interseção ignora acertos a menos de `EPS`). Nada
 * de afastar a origem pela normal: o deslocamento lateral muda onde o raio cai, e numa lupa (ampliação forte perto das
 * dobras da cáustica) 1 mm no ponto de saída cria ou apaga traços inteiros da imagem.
 */
function leave(p: Vec3, rest: Omit<Crossing, 'origin'>): Crossing {
    return { ...rest, origin: p };
}

/**
 * Parede fina (quadrilátero): placa de espessura zero no meio corrente, sem mudar a pilha; as reflexões múltiplas entre
 * as duas faces somadas (R + T²R/(1 − R²) = 2R/(1 + R), luz não polarizada como nas outras interfaces); atravessa sem
 * desviar.
 */
function crossThinWall(
    p: Vec3,
    d: Vec3,
    hit: Hit,
    stack: readonly StackEntry[],
    channel0: number,
    u: number,
    pick: number,
): Crossing | null {
    const slab = hit.object.material.dielectric!;
    const before = currentMedium(stack);
    const channel = channelAt(
        channel0,
        (slab.abbe ?? 0) > 0 || (before?.medium.abbe ?? 0) > 0,
        pick,
    );
    const nIn = channel < 0 ? slab.ior : dispersionIors(slab)[channel]!;
    const nf = dot(hit.normal, d) < 0 ? hit.normal : scale(hit.normal, -1);
    const shading = slab.bump === undefined ? undefined : bumpNormal(slab.bump, p, hit.normal);
    const ns = shadingFace(shading, hit.normal, nf, d);
    const r = fresnelDielectric(Math.abs(dot(d, ns)), iorOf(before, channel), nIn);
    const reflected = u < (2 * r) / (1 + r);
    const dir = reflected ? sub(d, scale(ns, 2 * dot(d, ns))) : d;
    // O reflexo pela normal de sombreamento que cai atrás da face: caminho perdido (como o motor).
    if (reflected && dot(dir, nf) <= 0) return null;
    return leave(p, { stack: [...stack], channel, dir, weight: 1, radianceScale: 1 });
}

/** A pilha depois de cruzar as bordas dadas: sai de quem a normal aponta para fora no sentido do raio, entra nos outros. */
function stackAfter(
    stack: readonly StackEntry[],
    d: Vec3,
    crossings: readonly { object: PtObject; normal: Vec3 }[],
): StackEntry[] {
    let after: StackEntry[] = [...stack];
    for (const c of crossings) {
        if (dot(c.normal, d) > 0) after = after.filter((e) => e.object !== c.object);
        else if (!after.some((e) => e.object === c.object))
            after.push({ object: c.object, medium: c.object.material.dielectric! });
    }
    return after;
}

/** A energia depois da interface: o peso dela e, se a dispersão acabou de separar os canais, só o sorteado (× 3). */
function afterCrossing(throughput: Vec3, channel: number, next: Crossing): Vec3 {
    const w = scale(throughput, next.weight);
    if (next.channel === channel) return w;
    return w.map((v, c) => (c === next.channel ? 3 * v : 0)) as unknown as Vec3;
}

/** Travessia de uma interface dielétrica (com as coincidentes): pilha, canal, direção, origem e peso seguintes. */
function crossDielectric(
    scene: PtScene,
    o: Vec3,
    d: Vec3,
    hit: Hit,
    stack: readonly StackEntry[],
    channel0: number,
    rng: Rng,
): Crossing | null {
    const p = add(o, scale(d, hit.t));
    const u: [number, number, number] = [rng.next(), rng.next(), rng.next()];
    const pick = rng.next();
    if (hit.object.shape.kind === 'quad')
        return crossThinWall(p, d, hit, stack, channel0, u[2], pick);
    // Interfaces coincidentes cruzadas juntas.
    const crossings = coincidentDielectrics(scene, o, d, hit);
    const after = stackAfter(stack, d, crossings);
    const before = currentMedium(stack);
    const next = currentMedium(after);
    // A borda de um meio que não é o corrente nem passa a ser: não é interface, o raio segue.
    if (before?.object === next?.object) {
        return leave(p, { stack: after, channel: channel0, dir: d, weight: 1, radianceScale: 1 });
    }
    const dispersive = (before?.medium.abbe ?? 0) > 0 || (next?.medium.abbe ?? 0) > 0;
    const channel = channelAt(channel0, dispersive, pick);
    // Rugosidade: a da superfície cruzada (a maior entre as coincidentes).
    const roughness = Math.max(
        ...crossings.map((c) => c.object.material.dielectric!.roughness ?? 0),
    );
    // A normal de sombreamento: a do relevo da superfície atingida (as coincidentes cruzam pela dela, como o motor).
    const bump = hit.object.material.dielectric!.bump;
    const sample = sampleDielectricInterface(
        d,
        hit.normal,
        iorOf(before, channel),
        iorOf(next, channel),
        roughness * roughness,
        u,
        bump === undefined ? undefined : bumpNormal(bump, p, hit.normal),
    );
    if (sample === null) return null;
    return leave(p, {
        stack: sample.transmitted ? after : [...stack],
        channel,
        dir: sample.dir,
        weight: sample.weight,
        radianceScale: sample.transmitted
            ? (iorOf(before, channel) / iorOf(next, channel)) ** 2
            : 1,
    });
}

/** Algum meio com coeficientes diferentes por canal cruza o trecho [0, tMax]? */
function chromaticMedia(scene: PtScene, o: Vec3, d: Vec3, tMax: number): boolean {
    for (const m of scene.media ?? []) {
        const ext = add(m.scattering, m.absorption);
        const gray =
            ext[0] === ext[1]
            && ext[1] === ext[2]
            && m.scattering[0] === m.scattering[1]
            && m.scattering[1] === m.scattering[2];
        if (!gray && mediumSpan(m, o, d, tMax) !== null) return true;
    }
    return false;
}

/**
 * Evento de espalhamento antes de `tMax` (rastreamento delta em cada meio, a extinção do canal `channel` — o caminho
 * num meio de cor por canal segue um só; −1 nos meios cinza), ou `null`.
 */
function sampleMedia(
    scene: PtScene,
    o: Vec3,
    d: Vec3,
    tMax: number,
    rng: Rng,
    channel: number,
): { p: Vec3; t: number; medium: PtMedium } | null {
    let best: { t: number; medium: PtMedium } | null = null;
    for (const m of scene.media ?? []) {
        const span = mediumSpan(m, o, d, tMax);
        if (span === null) continue;
        // Majorante: a extinção do canal na densidade 1 (a densidade, ≤ 1, decide as colisões nulas).
        const ext = add(m.scattering, m.absorption);
        const major = channel < 0 ? (ext[0] + ext[1] + ext[2]) / 3 : ext[channel]!;
        if (major <= 0) continue;
        let t = span[0];
        for (;;) {
            t -= Math.log(1 - rng.next()) / major;
            if (t >= span[1] || (best !== null && t >= best.t)) break;
            const p = add(o, scale(d, t));
            if (rng.next() < densityAt(m, p)) {
                best = { t, medium: m };
                break;
            }
        }
    }
    return best === null ? null : { p: add(o, scale(d, best.t)), t: best.t, medium: best.medium };
}

/** Espalhamento simples de um raio de câmera (marcha determinística) somado à superfície atenuada. */
function singleScatter(scene: PtScene, o: Vec3, d: Vec3, opts: PtOptions, rng: Rng): Vec3 {
    const hit = intersect(scene, o, d, Infinity);
    const tSurf = hit === null ? Infinity : hit.t;
    let sum: Vec3 = ZERO;
    const steps = opts.marchSteps ?? 256;
    for (const m of scene.media ?? []) {
        const span = mediumSpan(m, o, d, tSurf === Infinity ? 1e6 : tSurf);
        if (span === null) continue;
        const dt = (span[1] - span[0]) / steps;
        for (let i = 0; i < steps; i++) {
            const t = span[0] + (i + 0.5) * dt;
            const p = add(o, scale(d, t));
            const tr = mediaTransmittance(scene, o, d, t);
            const sigma = scale(m.scattering, densityAt(m, p) * dt);
            const inscatter = directLight(
                scene,
                p,
                (l) => {
                    const ph = henyeyGreenstein(dot(l, d), m.g);
                    return [ph, ph, ph];
                },
                rng,
                null,
            );
            sum = add(sum, mul(mul(tr, sigma), inscatter));
        }
    }
    // As luzes de área vistas pelo raio da câmera antes da superfície, atenuadas pelo meio até elas.
    for (const seen of sourcesSeen(scene, o, d, tSurf))
        sum = add(sum, mul(mediaTransmittance(scene, o, d, seen.t), seen.radiance));
    if (hit !== null) {
        const surf = radiance(scene, o, d, opts, rng, false);
        sum = add(sum, mul(mediaTransmittance(scene, o, d, tSurf), surf));
    } else if (scene.sky !== undefined) {
        sum = add(sum, mul(mediaTransmittance(scene, o, d, 1e6), scene.sky(d)));
    }
    return sum;
}

/** Renderiza a cena: radiância HDR média por pixel e a instância vista no centro do pixel. */
export function renderPathTraced(input: PtScene, camera: PtCamera, opts: PtOptions): PtImage {
    const table = input.skyTable;
    const scene: PtScene =
        input.sky === undefined && table !== undefined
            ? { ...input, sky: (d) => skyTableAt(table, d) }
            : input;
    const { width, height } = opts;
    const rgb = new Float32Array(width * height * 3);
    const ids = new Int32Array(width * height).fill(-1);
    const faces = new Int8Array(width * height).fill(-1);
    const forward = normalize(sub(camera.target, camera.position));
    const right = normalize(cross(forward, camera.up ?? [0, 1, 0]));
    const up = cross(right, forward);
    const tanY = Math.tan(camera.fovY / 2);
    const tanX = tanY * (width / height);
    const dirAt = (x: number, y: number): Vec3 =>
        normalize(
            add(
                add(forward, scale(right, ((2 * x) / width - 1) * tanX)),
                scale(up, (1 - (2 * y) / height) * tanY),
            ),
        );
    const [y0, y1] = opts.rows ?? [0, height];
    for (let y = y0; y < y1; y++) {
        for (let x = 0; x < width; x++) {
            const pixel = y * width + x;
            const center = intersect(scene, camera.position, dirAt(x + 0.5, y + 0.5), Infinity);
            ids[pixel] = center === null ? -1 : center.object.id;
            if (center !== null) {
                const a = center.normal.map(Math.abs);
                const axis = a[0]! >= a[1]! && a[0]! >= a[2]! ? 0 : a[1]! >= a[2]! ? 1 : 2;
                faces[pixel] = axis * 2 + (center.normal[axis] > 0 ? 1 : 0);
            }
            let acc: Vec3 = ZERO;
            const first = opts.firstSample ?? 0;
            for (let s = first; s < first + opts.samples; s++) {
                const rng = new Rng(pixel, s);
                const d = dirAt(x + rng.next(), y + rng.next());
                const l =
                    opts.media === 'single'
                        ? singleScatter(scene, camera.position, d, opts, rng)
                        : radiance(scene, camera.position, d, opts, rng);
                acc = add(acc, l);
            }
            rgb[pixel * 3] = acc[0] / opts.samples;
            rgb[pixel * 3 + 1] = acc[1] / opts.samples;
            rgb[pixel * 3 + 2] = acc[2] / opts.samples;
        }
    }
    return { width, height, rgb, ids, faces };
}

/** Radiância que sai de um ponto de superfície em direção a `view` (para medir pontos isolados). */
export function radianceAt(scene: PtScene, origin: Vec3, dir: Vec3, opts: PtOptions): Vec3 {
    let acc: Vec3 = ZERO;
    for (let s = 0; s < opts.samples; s++)
        acc = add(acc, radiance(scene, origin, normalize(dir), opts, new Rng(7, s)));
    return scale(acc, 1 / opts.samples);
}

/** Radiância média por região (id da instância vista), contando só os pixels inteiros dentro dela. */
export function regionMeans(image: PtImage): Map<number, Vec3> {
    const sums = new Map<number, { s: [number, number, number]; n: number }>();
    for (let i = 0; i < image.ids.length; i++) {
        const id = image.ids[i]!;
        if (id < 0) continue;
        let e = sums.get(id);
        if (e === undefined) sums.set(id, (e = { s: [0, 0, 0], n: 0 }));
        e.s[0] += image.rgb[i * 3]!;
        e.s[1] += image.rgb[i * 3 + 1]!;
        e.s[2] += image.rgb[i * 3 + 2]!;
        e.n++;
    }
    const out = new Map<number, Vec3>();
    for (const [id, e] of sums) out.set(id, [e.s[0] / e.n, e.s[1] / e.n, e.s[2] / e.n]);
    return out;
}

/** Receptor das cáusticas: um retângulo sobre a superfície do objeto `objectId`, em `nx` × `ny` células. */
export interface PtReceiver {
    readonly objectId: number;
    /** Canto do retângulo e os dois lados (o primeiro ao longo das `nx` células, o segundo das `ny`). */
    readonly corner: Vec3;
    readonly u: Vec3;
    readonly v: Vec3;
    readonly nx: number;
    readonly ny: number;
}

/** Opções do traçado a partir da luz. */
export interface PtLightTraceOptions {
    /**
     * Estratos da janela (o mais próximo quadrado perfeito, k × k, uma posição por estrato); de cada um saem três fótons,
     * um por canal, cada um com a energia só do seu — a dispersão e os meios de cor seguem o canal sem sortear.
     */
    readonly photons: number;
    /**
     * A janela de onde os fótons saem: o quadrado perpendicular à luz, de centro `center` e meio lado `halfWidth`, acima
     * de toda a cena no sentido contrário à luz — o fluxo dela é a iluminância × (2 · halfWidth)².
     */
    readonly center: Vec3;
    readonly halfWidth: number;
    /** Eventos de espalhamento nos meios por fóton (padrão 64). */
    readonly scatterings?: number;
    /** Interfaces dielétricas por fóton (padrão 64). */
    readonly interfaces?: number;
    /** Índice do primeiro estrato (padrão 0): duas metades independentes medem o ruído da própria referência. */
    readonly firstPhoton?: number;
}

/** Irradiância no receptor (por célula e canal, nas unidades da iluminância da luz) e o balanço do fluxo. */
export interface PtIrradianceMap {
    readonly nx: number;
    readonly ny: number;
    readonly rgb: Float32Array;
    /** Fluxo que saiu da janela, que chegou ao objeto receptor (dentro ou fora do retângulo), a outras superfícies
     * difusas, e que escapou da cena; o resto foi absorvido (dielétricos, meios) ou perdido no teto de interfaces. */
    readonly emitted: Vec3;
    readonly received: Vec3;
    readonly landedElsewhere: Vec3;
    readonly escaped: Vec3;
}

/**
 * Cáusticas da referência (spec 034, T067a): traçado a partir da luz direcional. Os fótons saem estratificados da
 * janela perpendicular à luz, atravessam os dielétricos pelo mesmo cruzamento do traçado da câmera (Fresnel por roleta,
 * GGX, relevo da normal, pilha de meios, dispersão por canal) com o peso de fluxo — sem o (n1/n2)² da radiância —,
 * perdem energia por Beer–Lambert e espalham nos meios participantes, e param na primeira superfície difusa: no objeto
 * receptor, o fluxo entra na célula do retângulo. A irradiância de cada célula é o fluxo dela sobre a área: a luz que
 * chega pela cadeia especular (a cáustica) e a direta, sem a luz rebatida pelas superfícies difusas.
 */
export function lightTrace(
    scene: PtScene,
    light: { readonly direction: Vec3; readonly illuminance: Vec3 },
    receiver: PtReceiver,
    opts: PtLightTraceOptions,
): PtIrradianceMap {
    const dir = normalize(light.direction);
    const [wu, wv] = basis(dir);
    const k = Math.max(1, Math.round(Math.sqrt(opts.photons)));
    const side = 2 * opts.halfWidth;
    const photonFlux = scale(light.illuminance, (side * side) / (k * k));
    const channelFlux = (c: number): Vec3 =>
        [0, 1, 2].map((j) => (j === c ? photonFlux[j]! : 0)) as unknown as Vec3;
    const cells = new Float64Array(receiver.nx * receiver.ny * 3);
    let received: Vec3 = ZERO;
    let elsewhere: Vec3 = ZERO;
    let escaped: Vec3 = ZERO;
    const uu = dot(receiver.u, receiver.u);
    const vv = dot(receiver.v, receiver.v);
    const cellArea = length(cross(receiver.u, receiver.v)) / (receiver.nx * receiver.ny);
    const maxScatter = opts.scatterings ?? 64;
    const maxInterfaces = opts.interfaces ?? 64;
    const first = opts.firstPhoton ?? 0;
    for (let n = 0; n < 3 * k * k; n++) {
        const i = Math.floor(n / 3);
        const place = new Rng(i, first + 0x51ed);
        const a = (((i % k) + place.next()) / k - 0.5) * side;
        const b = ((Math.floor(i / k) + place.next()) / k - 0.5) * side;
        const rng = new Rng(n, first + 0x7a11);
        let o: Vec3 = add(opts.center, add(scale(wu, a), scale(wv, b)));
        let d = dir;
        let channel = n % 3;
        let flux: Vec3 = channelFlux(channel);
        let stack = initialStack(scene, o);
        let interfaces = 0;
        let scatterings = 0;
        for (;;) {
            const hit = intersect(scene, o, d, Infinity);
            const tSurf = hit === null ? Infinity : hit.t;
            const event = sampleMedia(scene, o, d, tSurf, rng, channel);
            flux = absorbed(flux, currentMedium(stack), event?.t ?? tSurf);
            if (event !== null) {
                if (++scatterings > maxScatter) break;
                const m = event.medium;
                flux = flux.map((v, c) => {
                    const ext = m.scattering[c]! + m.absorption[c]!;
                    return ext > 0 ? (v * m.scattering[c]!) / ext : 0;
                }) as unknown as Vec3;
                o = event.p;
                d = sampleHg(d, m.g, rng.next(), rng.next());
                continue;
            }
            if (hit === null) {
                escaped = add(escaped, flux);
                break;
            }
            const p = add(o, scale(d, hit.t));
            const mat = hit.object.material;
            if (mat.dielectric !== undefined) {
                if (++interfaces > maxInterfaces) break;
                const next = crossDielectric(scene, o, d, hit, stack, channel, rng);
                if (next === null) break;
                flux = scale(afterCrossing(flux, channel, next), 1 / next.radianceScale);
                channel = next.channel;
                stack = next.stack;
                o = next.origin;
                d = next.dir;
                continue;
            }
            if (mat.mirror !== undefined) {
                let n = hit.normal;
                if (dot(n, d) > 0) n = scale(n, -1);
                flux = mul(flux, mat.mirror);
                d = sub(d, scale(n, 2 * dot(d, n)));
                o = add(p, scale(n, EPS * 10));
                continue;
            }
            if (hit.object.id !== receiver.objectId) {
                elsewhere = add(elsewhere, flux);
                break;
            }
            received = add(received, flux);
            const rel = sub(p, receiver.corner);
            const s = dot(rel, receiver.u) / uu;
            const t = dot(rel, receiver.v) / vv;
            if (s >= 0 && s < 1 && t >= 0 && t < 1) {
                const cell =
                    Math.floor(t * receiver.ny) * receiver.nx + Math.floor(s * receiver.nx);
                for (let c = 0; c < 3; c++) cells[cell * 3 + c] = cells[cell * 3 + c]! + flux[c]!;
            }
            break;
        }
    }
    const rgb = new Float32Array(cells.length);
    for (let j = 0; j < cells.length; j++) rgb[j] = cells[j]! / cellArea;
    return {
        nx: receiver.nx,
        ny: receiver.ny,
        rgb,
        emitted: scale(photonFlux, k * k),
        received,
        landedElsewhere: elsewhere,
        escaped,
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// Meios de quilômetros (spec 041, R16): fase arbitrária amostrada por tabela inversa e rastreamento delta com majorante
// (Novák et al. 2018) — eventos nulos no lugar da marcha de passo fixo, sem viés em meios densos e grandes; a
// transmitância até a luz por rastreamento de razão. A verdade contra a qual as oitavas das nuvens são calibradas.

/** Fase arbitrária (normalizada a 1 em 4π) com a amostragem pela inversa da distribuição tabelada. */
export interface PtPhase {
    readonly value: (cosTheta: number) => number;
    /** Cosseno amostrado a partir de `u` ∈ [0, 1). */
    readonly sampleCos: (u: number) => number;
}

/**
 * Tabela da distribuição acumulada de uma fase em `cos θ`, numa grade `c = 1 − 2x⁴` (densa perto da frente, onde a
 * fase das gotículas tem o pico); a amostra interpola linearmente dentro da célula.
 */
export function tabulatePhase(value: (cosTheta: number) => number, cells = 8192): PtPhase {
    const cs: number[] = [];
    const cdf: number[] = [0];
    for (let i = 0; i <= cells; i++) cs.push(1 - 2 * (i / cells) ** 4);
    let acc = 0;
    for (let i = 0; i < cells; i++) {
        // Trapézio em c (c decresce: da frente para trás).
        const dc = cs[i]! - cs[i + 1]!;
        acc += 0.5 * (value(cs[i]!) + value(cs[i + 1]!)) * dc * 2 * Math.PI;
        cdf.push(acc);
    }
    const total = acc;
    return {
        value,
        sampleCos: (u: number): number => {
            const target = u * total;
            let lo = 0;
            let hi = cells;
            while (hi - lo > 1) {
                const mid = (lo + hi) >> 1;
                if (cdf[mid]! <= target) lo = mid;
                else hi = mid;
            }
            const span = cdf[lo + 1]! - cdf[lo]!;
            const f = span > 0 ? (target - cdf[lo]!) / span : 0;
            return cs[lo]! + (cs[lo + 1]! - cs[lo]!) * f;
        },
    };
}

/** Meio heterogêneo para o rastreamento delta. */
export interface PtDeltaMedium {
    /** Majorante: ≥ a extinção em todo ponto (1/m). */
    readonly majorant: number;
    /** Extinção (1/m) no ponto. */
    readonly extinction: (p: Vec3) => number;
    /** Albedo de espalhamento simples. */
    readonly albedo: number;
    readonly phase: PtPhase;
    /** Trechos do raio onde pode haver meio, até `tMax` (fora deles a extinção é 0). */
    readonly spans: (o: Vec3, d: Vec3, tMax: number) => readonly (readonly [number, number])[];
}

/** Cena do rastreamento delta: o meio, o sol (direção para ele e irradiância já atenuada pela atmosfera), o céu e o chão. */
export interface PtDeltaScene {
    readonly medium: PtDeltaMedium;
    readonly sunDir: Vec3;
    readonly sun: Vec3;
    /** Radiância do céu numa direção (sem o disco do sol). */
    readonly sky: (d: Vec3) => Vec3;
    /** Chão difuso no plano `y = height` (opcional): albedo de Lambert. */
    readonly ground?: { readonly height: number; readonly albedo: Vec3 };
}

/** Gerador para o rastreamento delta: semente por pixel e amostra. */
export function deltaRng(pixel: number, sample: number): () => number {
    const r = new Rng(pixel, sample);
    return () => r.next();
}

/** Distância até o chão (ou ∞). */
function groundHit(scene: PtDeltaScene, o: Vec3, d: Vec3): number {
    const g = scene.ground;
    if (g === undefined || d[1] >= 0 || o[1] <= g.height) return Infinity;
    return (g.height - o[1]) / d[1];
}

/** Transmitância por rastreamento de razão (Novák 2018) de `o` ao longo de `d` até `tMax`. */
export function ratioTrackTransmittance(
    medium: PtDeltaMedium,
    o: Vec3,
    d: Vec3,
    tMax: number,
    rng: () => number,
): number {
    let T = 1;
    for (const [a, b] of medium.spans(o, d, tMax)) {
        let t = a;
        for (;;) {
            t -= Math.log(1 - rng()) / medium.majorant;
            if (t >= b) break;
            T *= 1 - medium.extinction(add(o, scale(d, t))) / medium.majorant;
            if (T <= 0) return 0;
        }
    }
    return T;
}

/** Primeira colisão real por rastreamento delta (eventos nulos rejeitados): a distância ou ∞. */
function deltaTrack(
    medium: PtDeltaMedium,
    o: Vec3,
    d: Vec3,
    tMax: number,
    rng: () => number,
): number {
    for (const [a, b] of medium.spans(o, d, tMax)) {
        let t = a;
        for (;;) {
            t -= Math.log(1 - rng()) / medium.majorant;
            if (t >= b) break;
            if (rng() < medium.extinction(add(o, scale(d, t))) / medium.majorant) return t;
        }
    }
    return Infinity;
}

/** A direção depois de espalhar em `w` com o cosseno `cos` e o azimute `phi`. */
function rotateTo(w: Vec3, cos: number, phi: number): Vec3 {
    const [t, b] = basis(w);
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    return normalize(
        add(add(scale(t, sin * Math.cos(phi)), scale(b, sin * Math.sin(phi))), scale(w, cos)),
    );
}

/**
 * Radiância que chega a `o` vinda de `-d` (o raio da câmera em `d`) pelo transporte completo no meio: rastreamento
 * delta até a colisão real, espalhamento pela fase amostrada (o peso é o albedo), a luz do sol em cada colisão pela
 * fase e pela transmitância de razão até ela (estimador de próximo evento), o céu quando o caminho escapa (sem o disco
 * do sol, que é a luz direta), o chão de Lambert com a luz do sol sombreada e o rebatimento amostrado pelo cosseno.
 * `maxBounces` colisões; roleta russa depois de 8.
 */
export function deltaTrackRadiance(
    scene: PtDeltaScene,
    origin: Vec3,
    dir: Vec3,
    rng: () => number,
    maxBounces = 256,
): Vec3 {
    const m = scene.medium;
    let o = origin;
    let d = dir;
    let throughput: Vec3 = [1, 1, 1];
    let L: Vec3 = ZERO;
    for (let bounce = 0; bounce <= maxBounces; bounce++) {
        const tg = groundHit(scene, o, d);
        const t = deltaTrack(m, o, d, tg, rng);
        if (t === Infinity && tg === Infinity) {
            // Escapa: o céu (o sol é luz direta, já contado nas colisões).
            return add(L, mul(throughput, scene.sky(d)));
        }
        if (t === Infinity) {
            // Chão de Lambert.
            const g = scene.ground!;
            const p = add(o, scale(d, tg));
            const p1: Vec3 = [p[0], g.height + EPS, p[2]];
            const cosSun = Math.max(0, scene.sunDir[1]);
            const Ts = cosSun > 0 ? ratioTrackTransmittance(m, p1, scene.sunDir, Infinity, rng) : 0;
            L = add(L, mul(throughput, scale(mul(g.albedo, scene.sun), (Ts * cosSun) / Math.PI)));
            throughput = mul(throughput, g.albedo);
            o = p1;
            d = cosineSample([0, 1, 0], rng(), rng());
        } else {
            o = add(o, scale(d, t));
            throughput = scale(throughput, m.albedo);
            const cosSun = dot(d, scene.sunDir);
            const Ts = ratioTrackTransmittance(
                m,
                o,
                scene.sunDir,
                groundHit(scene, o, scene.sunDir),
                rng,
            );
            L = add(L, mul(throughput, scale(scene.sun, Ts * m.phase.value(cosSun))));
            d = rotateTo(d, m.phase.sampleCos(rng()), 2 * Math.PI * rng());
        }
        if (bounce >= 8) {
            const q = Math.min(0.99, Math.max(throughput[0], throughput[1], throughput[2]));
            if (rng() >= q) break;
            throughput = scale(throughput, 1 / q);
        }
    }
    return L;
}
