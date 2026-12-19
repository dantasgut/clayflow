// Referências em CPU dos nós de conjunto da C3 (spec 031, US3): a mesma regra em f64 — a mesma ordem de elementos, os
// mesmos hashes inteiros e as mesmas decisões —, para os testes e o smoke `nodeGraphs` (parte b) compararem com a GPU.
import { hash3, randomUnit } from '../../math/reference/random';

/** Malha de referência: 8 números por vértice (posição, normal, uv — o layout `MeshVertex`) e 3 índices por triângulo. */
export interface ReferenceMesh {
    readonly vertices: Float64Array;
    readonly triangles: Uint32Array;
}

/** Pontos de referência: 6 números por ponto (posição, normal — o layout `SetPoint`). */
export interface ReferencePoints {
    readonly points: Float64Array;
    /**
     * Menor |hash − densidade| entre os candidatos: a folga da decisão de aceite (abaixo de ~1e-6 a GPU, em f32, pode
     * decidir diferente).
     */
    readonly margin: number;
}

/** Campo por elemento das entradas de ponto (`height`, `density`): posição, normal e uv. */
export type VertexField = (
    position: readonly [number, number, number],
    normal: readonly [number, number, number],
    uv: readonly [number, number],
) => number;

/** `set.grid`: (v, 0, u), normal +y, uv; triângulos (a, b, c), (b, d, c) por célula. */
export function grid(nu: number, nv: number, sizeU: number, sizeV: number): ReferenceMesh {
    const vertices = new Float64Array(nu * nv * 8);
    for (let i = 0; i < nu * nv; i++) {
        const su = (i % nu) / (nu - 1);
        const sv = Math.floor(i / nu) / (nv - 1);
        vertices.set([(sv - 0.5) * sizeV, 0, (su - 0.5) * sizeU, 0, 1, 0, su, sv], i * 8);
    }
    const cells = (nu - 1) * (nv - 1);
    const triangles = new Uint32Array(cells * 6);
    for (let i = 0; i < cells; i++) {
        const a = Math.floor(i / (nu - 1)) * nu + (i % (nu - 1));
        const b = a + 1;
        const c = a + nu;
        const d = c + 1;
        triangles.set([a, b, c, b, d, c], i * 6);
    }
    return { vertices, triangles };
}

const position = (v: Float64Array, k: number): [number, number, number] => [
    v[k * 8]!,
    v[k * 8 + 1]!,
    v[k * 8 + 2]!,
];
const normal = (v: Float64Array, k: number): [number, number, number] => [
    v[k * 8 + 3]!,
    v[k * 8 + 4]!,
    v[k * 8 + 5]!,
];
const uvOf = (v: Float64Array, k: number): [number, number] => [v[k * 8 + 6]!, v[k * 8 + 7]!];

/** `set.displace`: p + n · scale · height(p, n, uv). */
export function displace(mesh: ReferenceMesh, height: VertexField, scale: number): ReferenceMesh {
    const vertices = Float64Array.from(mesh.vertices);
    for (let k = 0; k < vertices.length / 8; k++) {
        const p = position(mesh.vertices, k);
        const n = normal(mesh.vertices, k);
        const h = scale * height(p, n, uvOf(mesh.vertices, k));
        for (let j = 0; j < 3; j++) vertices[k * 8 + j] = p[j]! + n[j]! * h;
    }
    return { vertices, triangles: mesh.triangles };
}

/** `set.recomputeNormals`: média normalizada das normais unitárias das faces adjacentes; sem face, a de entrada. */
export function recomputeNormals(mesh: ReferenceMesh): ReferenceMesh {
    const v = mesh.vertices;
    const count = v.length / 8;
    const sum = new Float64Array(count * 3);
    const t = mesh.triangles;
    for (let i = 0; i + 2 < t.length; i += 3) {
        const [a, b, c] = [t[i]!, t[i + 1]!, t[i + 2]!];
        if (Math.max(a, b, c) >= count) continue;
        const pa = position(v, a);
        const pb = position(v, b);
        const pc = position(v, c);
        const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
        const e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
        const f = [
            e1[1]! * e2[2]! - e1[2]! * e2[1]!,
            e1[2]! * e2[0]! - e1[0]! * e2[2]!,
            e1[0]! * e2[1]! - e1[1]! * e2[0]!,
        ];
        const len = Math.hypot(f[0]!, f[1]!, f[2]!);
        if (!(len > 0)) continue;
        for (const k of [a, b, c]) for (let j = 0; j < 3; j++) sum[k * 3 + j]! += f[j]! / len;
    }
    const vertices = Float64Array.from(v);
    for (let k = 0; k < count; k++) {
        const len = Math.hypot(sum[k * 3]!, sum[k * 3 + 1]!, sum[k * 3 + 2]!);
        if (!(len > 0)) continue;
        for (let j = 0; j < 3; j++) vertices[k * 8 + 3 + j] = sum[k * 3 + j]! / len;
    }
    return { vertices, triangles: mesh.triangles };
}

/**
 * `set.distributeOnMesh`: candidatos (t, k) em ordem, baricêntricas s = √r₁, w = (1 − s, s(1 − r₂), s·r₂) pelos hashes
 * (semente, t, 3k) e (semente, t, 3k + 1), aceitos quando o hash (semente, t, 3k + 2) fica abaixo da densidade presa
 * em [0, 1].
 */
export function distributeOnMesh(
    mesh: ReferenceMesh,
    density: VertexField,
    perTriangle: number,
    seed: number,
): ReferencePoints {
    const v = mesh.vertices;
    const t = mesh.triangles;
    const out: number[] = [];
    let margin = Infinity;
    for (let tri = 0; tri < t.length / 3; tri++) {
        const ids = [t[tri * 3]!, t[tri * 3 + 1]!, t[tri * 3 + 2]!];
        for (let k = 0; k < perTriangle; k++) {
            const r1 = randomUnit(hash3(seed >>> 0, tri, 3 * k));
            const r2 = randomUnit(hash3(seed >>> 0, tri, 3 * k + 1));
            const s = Math.sqrt(r1);
            const w = [1 - s, s * (1 - r2), s * r2];
            const p: [number, number, number] = [0, 0, 0];
            const m: [number, number, number] = [0, 0, 0];
            const uv: [number, number] = [0, 0];
            ids.forEach((id, j) => {
                for (let q = 0; q < 3; q++) {
                    p[q] = p[q]! + w[j]! * v[id * 8 + q]!;
                    m[q] = m[q]! + w[j]! * v[id * 8 + 3 + q]!;
                }
                uv[0] += w[j]! * v[id * 8 + 6]!;
                uv[1] += w[j]! * v[id * 8 + 7]!;
            });
            const len = Math.hypot(...m);
            const n: [number, number, number] =
                len > 0 ? [m[0] / len, m[1] / len, m[2] / len] : [0, 1, 0];
            const d = Math.min(1, Math.max(0, density(p, n, uv)));
            const h = randomUnit(hash3(seed >>> 0, tri, 3 * k + 2));
            margin = Math.min(margin, Math.abs(h - d));
            if (h < d) out.push(...p, ...n);
        }
    }
    return { points: Float64Array.from(out), margin };
}

/** Tabela da esfera de `set.realizeInstances` em f64: (sen θ, cos θ) por anel e (cos φ, sen φ) por segmento. */
function sphereTable(segments: number, rings: number): { theta: number[][]; phi: number[][] } {
    const theta: number[][] = [];
    const phi: number[][] = [];
    for (let r = 0; r <= rings; r++)
        theta.push([Math.sin((Math.PI * r) / rings), Math.cos((Math.PI * r) / rings)]);
    for (let s = 0; s <= segments; s++)
        phi.push([Math.cos((2 * Math.PI * s) / segments), Math.sin((2 * Math.PI * s) / segments)]);
    return { theta, phi };
}

/** `set.realizeInstances`: uma esfera UV por ponto; triângulos (a, b, c), (b, d, c) por célula. */
export function realizeInstances(
    points: Float64Array,
    radius: number,
    segments: number,
    rings: number,
): ReferenceMesh {
    const count = points.length / 6;
    const columns = segments + 1;
    const perVertex = columns * (rings + 1);
    const { theta, phi } = sphereTable(segments, rings);
    const vertices = new Float64Array(count * perVertex * 8);
    const triangles = new Uint32Array(count * segments * rings * 6);
    for (let p = 0; p < count; p++) {
        for (let r = 0; r <= rings; r++) {
            for (let s = 0; s <= segments; s++) {
                const [st, ct] = theta[r]!;
                const [cp, sp] = phi[s]!;
                const d = [st! * cp!, ct!, st! * sp!];
                const i = p * perVertex + r * columns + s;
                vertices.set(
                    [
                        points[p * 6]! + radius * d[0]!,
                        points[p * 6 + 1]! + radius * d[1]!,
                        points[p * 6 + 2]! + radius * d[2]!,
                        d[0]!,
                        d[1]!,
                        d[2]!,
                        s / segments,
                        r / rings,
                    ],
                    i * 8,
                );
            }
        }
        for (let cell = 0; cell < segments * rings; cell++) {
            const a = p * perVertex + Math.floor(cell / segments) * columns + (cell % segments);
            const b = a + 1;
            const c = a + columns;
            const d = c + 1;
            triangles.set([a, b, c, b, d, c], (p * segments * rings + cell) * 6);
        }
    }
    return { vertices, triangles };
}

/** `set.prefixSum`: exclusiva (ou inclusiva), u32 com estouro modular. */
export function prefixSum(values: ArrayLike<number>, inclusive = false): Uint32Array {
    const out = new Uint32Array(values.length);
    let acc = 0;
    for (let i = 0; i < values.length; i++) {
        if (inclusive) acc = (acc + values[i]!) >>> 0;
        out[i] = acc;
        if (!inclusive) acc = (acc + values[i]!) >>> 0;
    }
    return out;
}

/** `set.sort`: crescente pelos `bits` menos significativos, estável. */
export function sort(values: ArrayLike<number>, bits = 32): Uint32Array {
    const mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1;
    return Uint32Array.from(
        Array.from(values, (v, i) => [v >>> 0, i] as const)
            .sort((x, y) => ((x[0] & mask) >>> 0) - ((y[0] & mask) >>> 0) || x[1] - y[1])
            .map(([v]) => v),
    );
}

/** `set.compact`: índices dos não nulos, em ordem. */
export function compact(values: ArrayLike<number>): Uint32Array {
    const out: number[] = [];
    for (let i = 0; i < values.length; i++) if (values[i] !== 0) out.push(i);
    return Uint32Array.from(out);
}

/** `set.reduce`: soma (u32 modular), mínimo ou máximo; vazio → 0. */
export function reduce(values: ArrayLike<number>, op: 'sum' | 'min' | 'max'): number {
    if (values.length === 0) return 0;
    let acc = op === 'sum' ? 0 : values[0]! >>> 0;
    for (let i = op === 'sum' ? 0 : 1; i < values.length; i++) {
        const v = values[i]! >>> 0;
        acc = op === 'sum' ? (acc + v) >>> 0 : op === 'min' ? Math.min(acc, v) : Math.max(acc, v);
    }
    return acc;
}

/** `set.sequence`: `start + i · step` (u32 modular). */
export function sequence(count: number, start: number, step: number): Uint32Array {
    return Uint32Array.from({ length: count }, (_, i) => (start + Math.imul(i, step)) >>> 0);
}

// ── Atributos e posição por regra (spec 049) ────────────────────────────────────────────────────────────────────────

type Vec3 = readonly [number, number, number];

/** O contexto de um elemento para uma regra: a posição, a normal, a coordenada de textura e o índice. */
export interface ElementContext {
    readonly position: Vec3;
    readonly normal: Vec3;
    readonly uv: readonly [number, number];
    readonly index: number;
}

/** Uma regra avaliada por elemento. */
export type ElementField<T> = (element: ElementContext) => T;

/**
 * O contexto de cada elemento da malha no domínio: por ponto, o vértice; por face, o centro, a normal unitária da face
 * ((b − a) × (c − a); zero na face degenerada) e a média das coordenadas de textura.
 */
export function elementContexts(mesh: ReferenceMesh, domain: 'point' | 'face'): ElementContext[] {
    const v = mesh.vertices;
    if (domain === 'point')
        return Array.from({ length: v.length / 8 }, (_, k) => ({
            position: position(v, k),
            normal: normal(v, k),
            uv: uvOf(v, k),
            index: k,
        }));
    return Array.from({ length: mesh.triangles.length / 3 }, (_, t) => {
        const [a, b, c] = [0, 1, 2].map((k) => mesh.triangles[t * 3 + k]!) as [
            number,
            number,
            number,
        ];
        const [pa, pb, pc] = [position(v, a), position(v, b), position(v, c)];
        const e1 = pb.map((x, j) => x - pa[j]!);
        const e2 = pc.map((x, j) => x - pa[j]!);
        const across = [
            e1[1]! * e2[2]! - e1[2]! * e2[1]!,
            e1[2]! * e2[0]! - e1[0]! * e2[2]!,
            e1[0]! * e2[1]! - e1[1]! * e2[0]!,
        ];
        const area = Math.hypot(across[0]!, across[1]!, across[2]!);
        const uvs = [uvOf(v, a), uvOf(v, b), uvOf(v, c)];
        return {
            position: [0, 1, 2].map((j) => (pa[j]! + pb[j]! + pc[j]!) / 3) as unknown as Vec3,
            normal: (area > 0 ? across.map((x) => x / area) : [0, 0, 0]) as unknown as Vec3,
            uv: [0, 1].map((j) => (uvs[0]![j]! + uvs[1]![j]! + uvs[2]![j]!) / 3) as unknown as [
                number,
                number,
            ],
            index: t,
        };
    });
}

/** `set.storeAttribute`: o valor da regra em cada elemento do domínio (um número por elemento). */
export function storeAttribute(
    mesh: ReferenceMesh,
    domain: 'point' | 'face',
    value: ElementField<number>,
): Float64Array {
    return Float64Array.from(elementContexts(mesh, domain).map(value));
}

/**
 * `set.convertDomain` de um atributo de número: de ponto para face, a média dos três vértices; de face para ponto, a
 * média das faces que tocam o vértice (o vértice sem face fica com `before`, o valor que tinha).
 */
export function convertDomain(
    mesh: ReferenceMesh,
    values: ArrayLike<number>,
    from: 'point' | 'face',
    before?: ArrayLike<number>,
): Float64Array {
    const faces = mesh.triangles.length / 3;
    if (from === 'point')
        return Float64Array.from(
            { length: faces },
            (_, t) =>
                [0, 1, 2].reduce((sum, k) => sum + values[mesh.triangles[t * 3 + k]!]!, 0) / 3,
        );
    const count = mesh.vertices.length / 8;
    const sum = new Float64Array(count);
    const touching = new Uint32Array(count);
    for (let t = 0; t < faces; t++)
        for (let k = 0; k < 3; k++) {
            const vertex = mesh.triangles[t * 3 + k]!;
            sum[vertex]! += values[t]!;
            touching[vertex]!++;
        }
    return Float64Array.from({ length: count }, (_, k) =>
        touching[k]! > 0 ? sum[k]! / touching[k]! : (before?.[k] ?? 0),
    );
}

/**
 * `set.setPosition`: cada vértice selecionado (a regra acima de 0,5; sem regra, todos) vai para `position + offset`
 * (sem regra: a posição atual e zero); os outros ficam. Normais, uv e triângulos seguem iguais.
 */
export function setPosition(
    mesh: ReferenceMesh,
    rules: {
        readonly position?: ElementField<Vec3>;
        readonly offset?: ElementField<Vec3>;
        readonly selection?: ElementField<number>;
    },
): ReferenceMesh {
    const vertices = Float64Array.from(mesh.vertices);
    for (const element of elementContexts(mesh, 'point')) {
        if ((rules.selection?.(element) ?? 1) <= 0.5) continue;
        const p = rules.position?.(element) ?? element.position;
        const o = rules.offset?.(element) ?? [0, 0, 0];
        for (let j = 0; j < 3; j++) vertices[element.index * 8 + j] = p[j]! + o[j]!;
    }
    return { vertices, triangles: mesh.triangles };
}

// ── Primitivas e transformação (spec 049, US4) ──────────────────────────────────────────────────────────────────────

/** `set.box`: quatro vértices por face (a face `f` no eixo `f / 2`, lado + ou −), dois triângulos por face. */
export function box(size: Vec3): ReferenceMesh {
    const vertices = new Float64Array(24 * 8);
    const axis = (k: number): number[] => [0, 1, 2].map((j) => (j === k ? 1 : 0));
    for (let i = 0; i < 24; i++) {
        const f = Math.floor(i / 4);
        const c = i % 4;
        const k = Math.floor(f / 2);
        const side = 1 - 2 * (f % 2);
        const n = axis(k).map((x) => x * side);
        const u = axis((k + 1) % 3).map((x) => x * side);
        const v = axis((k + 2) % 3);
        const a = c & 1;
        const b = c >> 1;
        const p = [0, 1, 2].map(
            (j) => 0.5 * size[j]! * (n[j]! + u[j]! * (2 * a - 1) + v[j]! * (2 * b - 1)),
        );
        vertices.set([...p, ...n, a, b], i * 8);
    }
    const triangles = new Uint32Array(36);
    for (let f = 0; f < 6; f++) {
        const o = 4 * f;
        triangles.set([o, o + 1, o + 2, o + 1, o + 3, o + 2], f * 6);
    }
    return { vertices, triangles };
}

/** `set.sphere`: (segments + 1)(rings + 1) vértices, os polos em ±y; triângulos (a, b, c) e (b, d, c) por célula. */
export function sphere(radius: number, segments: number, rings: number): ReferenceMesh {
    const row = segments + 1;
    const vertices = new Float64Array(row * (rings + 1) * 8);
    for (let i = 0; i < row * (rings + 1); i++) {
        const su = (i % row) / segments;
        const sv = Math.floor(i / row) / rings;
        const theta = sv * Math.PI;
        const phi = su * 2 * Math.PI;
        const n = [
            Math.sin(theta) * Math.cos(phi),
            Math.cos(theta),
            Math.sin(theta) * Math.sin(phi),
        ];
        vertices.set([...n.map((x) => x * radius), ...n, su, sv], i * 8);
    }
    const triangles = new Uint32Array(segments * rings * 6);
    for (let i = 0; i < segments * rings; i++) {
        const a = Math.floor(i / segments) * row + (i % segments);
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        triangles.set([a, b, c, b, d, c], i * 6);
    }
    return { vertices, triangles };
}

/**
 * `set.cylinder` e `set.cone`: o tronco de cone de eixo y (o cone tem `radiusTop` zero): a lateral em dois anéis e,
 * com `caps`, as duas tampas (um centro e segments + 1 vértices na borda cada).
 */
export function cylinder(
    radiusTop: number,
    radiusBottom: number,
    height: number,
    segments: number,
    caps: boolean,
): ReferenceMesh {
    const row = segments + 1;
    const side = 2 * row;
    const cap = segments + 2;
    const half = 0.5 * height;
    const vertices = new Float64Array((side + (caps ? 2 * cap : 0)) * 8);
    const rim = (j: number, radius: number, y: number): number[] => {
        const phi = (2 * Math.PI * j) / segments;
        return [radius * Math.cos(phi), y, radius * Math.sin(phi)];
    };
    for (let i = 0; i < side; i++) {
        const j = i % row;
        const ring = Math.floor(i / row);
        const phi = (2 * Math.PI * j) / segments;
        const raw = [Math.cos(phi) * height, radiusBottom - radiusTop, Math.sin(phi) * height];
        const len = Math.hypot(raw[0]!, raw[1]!, raw[2]!);
        vertices.set(
            [
                ...rim(j, ring === 1 ? radiusTop : radiusBottom, (ring * 2 - 1) * half),
                ...raw.map((x) => x / len),
                j / segments,
                ring,
            ],
            i * 8,
        );
    }
    if (caps)
        for (let k = 0; k < 2 * cap; k++) {
            const top = Math.floor(k / cap);
            const local = k % cap;
            const y = (top * 2 - 1) * half;
            let p = [0, y, 0];
            let uv = [0.5, 0.5];
            if (local > 0) {
                const phi = (2 * Math.PI * (local - 1)) / segments;
                p = rim(local - 1, top === 1 ? radiusTop : radiusBottom, y);
                uv = [0.5 + 0.5 * Math.cos(phi), 0.5 + 0.5 * Math.sin(phi)];
            }
            vertices.set([...p, 0, top * 2 - 1, 0, ...uv], (side + k) * 8);
        }
    const triangles = new Uint32Array((2 * segments + (caps ? 2 * segments : 0)) * 3);
    for (let i = 0; i < segments; i++) {
        const [a, b, c] = [i, i + 1, i + row];
        const d = c + 1;
        triangles.set([a, c, b, b, c, d], i * 6);
        if (caps) {
            const bottom = side;
            const above = side + cap;
            triangles.set([bottom, bottom + 1 + i, bottom + 2 + i], (2 * segments + i) * 3);
            triangles.set([above, above + 2 + i, above + 1 + i], (3 * segments + i) * 3);
        }
    }
    return { vertices, triangles };
}

/** `set.disc`: um centro e segments + 1 vértices na borda, normal +y; o triângulo (centro, j + 1, j) por fatia. */
export function disc(radius: number, segments: number): ReferenceMesh {
    const vertices = new Float64Array((segments + 2) * 8);
    vertices.set([0, 0, 0, 0, 1, 0, 0.5, 0.5], 0);
    for (let i = 1; i < segments + 2; i++) {
        const phi = (2 * Math.PI * (i - 1)) / segments;
        vertices.set(
            [
                radius * Math.cos(phi),
                0,
                radius * Math.sin(phi),
                0,
                1,
                0,
                0.5 + 0.5 * Math.cos(phi),
                0.5 + 0.5 * Math.sin(phi),
            ],
            i * 8,
        );
    }
    const triangles = new Uint32Array(segments * 3);
    for (let i = 0; i < segments; i++) triangles.set([0, 2 + i, 1 + i], i * 3);
    return { vertices, triangles };
}

/** `q · v` do quatérnio unitário `q` (x, y, z, w). */
function rotate(q: readonly number[], v: readonly number[]): number[] {
    const cross = (a: readonly number[], b: readonly number[]): number[] => [
        a[1]! * b[2]! - a[2]! * b[1]!,
        a[2]! * b[0]! - a[0]! * b[2]!,
        a[0]! * b[1]! - a[1]! * b[0]!,
    ];
    const t = cross(q, v).map((x) => 2 * x);
    const u = cross(q, t);
    return v.map((x, j) => x + q[3]! * t[j]! + u[j]!);
}

/** `set.transform`: R · (S · p) + T; a normal por R · (n / S), normalizada (esmagada a zero pela escala, só girada). */
export function transform(
    mesh: ReferenceMesh,
    translation: Vec3,
    rotation: readonly [number, number, number, number],
    scale: Vec3,
): ReferenceMesh {
    const vertices = Float64Array.from(mesh.vertices);
    for (let k = 0; k < vertices.length / 8; k++) {
        const p = rotate(
            rotation,
            position(mesh.vertices, k).map((x, j) => x * scale[j]!),
        ).map((x, j) => x + translation[j]!);
        // n / S pelos cofatores, com o sinal do determinante: vale também com um eixo de escala zero.
        const side = scale[0] * scale[1] * scale[2] < 0 ? -1 : 1;
        const cofactors = [scale[1] * scale[2], scale[0] * scale[2], scale[0] * scale[1]];
        let n = rotate(
            rotation,
            normal(mesh.vertices, k).map((x, j) => x * cofactors[j]! * side),
        );
        const len = Math.hypot(n[0]!, n[1]!, n[2]!);
        n = len > 0 ? n.map((x) => x / len) : rotate(rotation, normal(mesh.vertices, k));
        vertices.set([...p, ...n], k * 8);
    }
    return { vertices, triangles: mesh.triangles };
}

// ── Operações que mudam a quantidade de elementos (spec 049, US4) ───────────────────────────────────────────────────

/** A origem de cada elemento novo de uma operação: os índices na entrada e os pesos (e a entrada, no juntar). */
export interface ReferenceOrigin {
    readonly indices: readonly number[];
    readonly weights: readonly number[];
    readonly source: number;
}

/** Uma malha de referência com as origens dos vértices e das faces. */
export interface ReferenceRemapped extends ReferenceMesh {
    readonly pointOrigins: readonly ReferenceOrigin[];
    readonly faceOrigins: readonly ReferenceOrigin[];
}

const one = (index: number, source = 0): ReferenceOrigin => ({
    indices: [index],
    weights: [1],
    source,
});

/** O atributo de número levado pelas origens: a soma pesada dos valores de origem (de `sources[origem.source]`). */
export function transferAttribute(
    origins: readonly ReferenceOrigin[],
    ...sources: readonly ArrayLike<number>[]
): Float64Array {
    return Float64Array.from(origins, (o) =>
        o.indices.reduce((sum, index, k) => sum + sources[o.source]![index]! * o.weights[k]!, 0),
    );
}

/** `set.joinGeometry`: `a` seguida de `b`, com os índices de `b` deslocados. */
export function joinGeometry(a: ReferenceMesh, b: ReferenceMesh): ReferenceRemapped {
    const shift = a.vertices.length / 8;
    const vertices = new Float64Array(a.vertices.length + b.vertices.length);
    vertices.set(a.vertices);
    vertices.set(b.vertices, a.vertices.length);
    const triangles = new Uint32Array(a.triangles.length + b.triangles.length);
    triangles.set(a.triangles);
    triangles.set(
        b.triangles.map((v) => v + shift),
        a.triangles.length,
    );
    const origins = (first: number, second: number): ReferenceOrigin[] => [
        ...Array.from({ length: first }, (_, k) => one(k, 0)),
        ...Array.from({ length: second }, (_, k) => one(k, 1)),
    ];
    return {
        vertices,
        triangles,
        pointOrigins: origins(shift, b.vertices.length / 8),
        faceOrigins: origins(a.triangles.length / 3, b.triangles.length / 3),
    };
}

/**
 * `set.deleteGeometry`: por ponto, saem os vértices selecionados (a regra acima de 0,5) e as faces que usavam algum
 * deles; por face, saem as faces selecionadas e os vértices ficam todos. A ordem dos que ficam é a da entrada.
 */
export function deleteGeometry(
    mesh: ReferenceMesh,
    domain: 'point' | 'face',
    selection: ElementField<number>,
): ReferenceRemapped {
    const selected = elementContexts(mesh, domain).map((e) => selection(e) > 0.5);
    const count = mesh.vertices.length / 8;
    const keptVertices =
        domain === 'point'
            ? Array.from({ length: count }, (_, k) => k).filter((k) => !selected[k])
            : Array.from({ length: count }, (_, k) => k);
    const renumbered = new Map(keptVertices.map((old, k) => [old, k]));
    const keptFaces: number[] = [];
    for (let t = 0; t < mesh.triangles.length / 3; t++) {
        const corners = [0, 1, 2].map((k) => mesh.triangles[t * 3 + k]!);
        if (domain === 'point' ? corners.every((v) => renumbered.has(v)) : !selected[t])
            keptFaces.push(t);
    }
    const vertices = new Float64Array(keptVertices.length * 8);
    keptVertices.forEach((old, k) =>
        vertices.set(mesh.vertices.subarray(old * 8, old * 8 + 8), k * 8),
    );
    const triangles = new Uint32Array(keptFaces.length * 3);
    keptFaces.forEach((t, k) => {
        for (let j = 0; j < 3; j++)
            triangles[k * 3 + j] = renumbered.get(mesh.triangles[t * 3 + j]!)!;
    });
    return {
        vertices,
        triangles,
        pointOrigins: keptVertices.map((k) => one(k)),
        faceOrigins: keptFaces.map((t) => one(t)),
    };
}

/**
 * `set.subdivide`: os vértices da entrada, depois um por aresta (na ordem da primeira aresta 3 · t + k de cada par de
 * vértices), no meio dos dois; cada triângulo (a, b, c) vira (a, m_ab, m_ca), (m_ab, b, m_bc), (m_ca, m_bc, c) e
 * (m_ab, m_bc, m_ca).
 */
export function subdivide(mesh: ReferenceMesh): ReferenceRemapped {
    const v = mesh.vertices;
    const count = v.length / 8;
    const faces = mesh.triangles.length / 3;
    const ends = (e: number): [number, number] => {
        const t = Math.floor(e / 3);
        const k = e % 3;
        const a = mesh.triangles[t * 3 + k]!;
        const b = mesh.triangles[t * 3 + ((k + 1) % 3)]!;
        return [Math.min(a, b), Math.max(a, b)];
    };
    const middle = new Map<string, number>();
    const added: number[] = [];
    const pointOrigins: ReferenceOrigin[] = Array.from({ length: count }, (_, k) => one(k));
    for (let e = 0; e < 3 * faces; e++) {
        const [lo, hi] = ends(e);
        const key = `${lo}:${hi}`;
        if (middle.has(key)) continue;
        middle.set(key, count + middle.size);
        const n = normal(v, lo).map((x, j) => x + normal(v, hi)[j]!);
        const len = Math.hypot(n[0]!, n[1]!, n[2]!);
        added.push(
            ...position(v, lo).map((x, j) => 0.5 * (x + position(v, hi)[j]!)),
            ...(len > 0 ? n.map((x) => x / len) : normal(v, lo)),
            ...uvOf(v, lo).map((x, j) => 0.5 * (x + uvOf(v, hi)[j]!)),
        );
        pointOrigins.push({ indices: [lo, hi], weights: [0.5, 0.5], source: 0 });
    }
    const vertices = new Float64Array(v.length + added.length);
    vertices.set(v);
    vertices.set(added, v.length);
    const triangles = new Uint32Array(faces * 12);
    const faceOrigins: ReferenceOrigin[] = [];
    for (let t = 0; t < faces; t++) {
        const [a, b, c] = [0, 1, 2].map((k) => mesh.triangles[t * 3 + k]!) as [
            number,
            number,
            number,
        ];
        const [ab, bc, ca] = [0, 1, 2].map((k) => middle.get(ends(3 * t + k).join(':'))!) as [
            number,
            number,
            number,
        ];
        triangles.set([a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca], t * 12);
        for (let j = 0; j < 4; j++) faceOrigins.push(one(t));
    }
    return { vertices, triangles, pointOrigins, faceOrigins };
}

/** `set.meshToPoints`: um ponto por vértice, ou um no centro de cada face (a normal da face; a origem, os três vértices). */
export function meshToPoints(
    mesh: ReferenceMesh,
    mode: 'vertices' | 'faces',
): { points: Float64Array; origins: readonly ReferenceOrigin[] } {
    const v = mesh.vertices;
    if (mode === 'vertices') {
        const count = v.length / 8;
        const points = new Float64Array(count * 6);
        for (let k = 0; k < count; k++) points.set(v.subarray(k * 8, k * 8 + 6), k * 6);
        return { points, origins: Array.from({ length: count }, (_, k) => one(k)) };
    }
    const faces = elementContexts(mesh, 'face');
    const points = new Float64Array(faces.length * 6);
    const origins: ReferenceOrigin[] = [];
    faces.forEach((f, t) => {
        const corners = [0, 1, 2].map((k) => mesh.triangles[t * 3 + k]!);
        const flat = f.normal.every((x) => x === 0);
        points.set([...f.position, ...(flat ? normal(v, corners[0]!) : f.normal)], t * 6);
        origins.push({ indices: corners, weights: [1 / 3, 1 / 3, 1 / 3], source: 0 });
    });
    return { points, origins };
}

/**
 * A distância mínima de `set.distributeSpaced`: dos pontos `positions` (três números cada; os aceitos pela densidade,
 * em ordem, com o número do candidato de cada um em `candidates`), os índices dos que ficam. As mesmas rodadas da GPU:
 * a prioridade é o hash (semente, candidato, 0x5bd1e995), com o desempate pelo índice; em cada rodada sai quem tem um
 * vizinho a menos de `distance` que já ficou, e fica quem não tem vizinho por decidir com prioridade maior.
 */
export function spacePoints(
    positions: ArrayLike<number>,
    candidates: ArrayLike<number>,
    distance: number,
    seed: number,
    rounds: number,
): number[] {
    const count = candidates.length;
    const priority = Array.from({ length: count }, (_, i) =>
        hash3(seed >>> 0, candidates[i]!, 0x5bd1e995),
    );
    const near: number[][] = Array.from({ length: count }, () => []);
    for (let i = 0; i < count; i++)
        for (let j = i + 1; j < count; j++) {
            const d = Math.hypot(
                positions[i * 3]! - positions[j * 3]!,
                positions[i * 3 + 1]! - positions[j * 3 + 1]!,
                positions[i * 3 + 2]! - positions[j * 3 + 2]!,
            );
            if (d < distance) {
                near[i]!.push(j);
                near[j]!.push(i);
            }
        }
    let state = new Uint8Array(count);
    for (let r = 0; r < rounds; r++) {
        const next = new Uint8Array(count);
        for (let i = 0; i < count; i++) {
            if (state[i] !== 0) {
                next[i] = state[i]!;
                continue;
            }
            let waits = false;
            let leaves = false;
            for (const j of near[i]!) {
                if (state[j] === 1) leaves = true;
                const before =
                    priority[j]! < priority[i]! || (priority[j] === priority[i] && j < i);
                if (state[j] === 0 && before) waits = true;
            }
            next[i] = leaves ? 2 : waits ? 0 : 1;
        }
        state = next;
    }
    return Array.from({ length: count }, (_, i) => i).filter((i) => state[i] === 1);
}

// ── Cópias (spec 049, US3) ──────────────────────────────────────────────────────────────────────────────────────────

/** O quatérnio (x, y, z, w) dos ângulos de Euler aplicados em x, depois y, depois z. */
export function eulerQuaternion(e: Vec3): [number, number, number, number] {
    const c = e.map((a) => Math.cos(0.5 * a));
    const s = e.map((a) => Math.sin(0.5 * a));
    return [
        s[0]! * c[1]! * c[2]! - c[0]! * s[1]! * s[2]!,
        c[0]! * s[1]! * c[2]! + s[0]! * c[1]! * s[2]!,
        c[0]! * c[1]! * s[2]! - s[0]! * s[1]! * c[2]!,
        c[0]! * c[1]! * c[2]! + s[0]! * s[1]! * s[2]!,
    ];
}

/** O menor giro que leva +y a `n` (unitária); meia-volta em torno de x quando `n` = −y. */
export function alignQuaternion(n: Vec3): [number, number, number, number] {
    if (n[1] < -0.999999) return [1, 0, 0, 0];
    const q = [n[2], 0, -n[0], 1 + n[1]];
    const len = Math.hypot(...q);
    return q.map((x) => x / len) as [number, number, number, number];
}

/** O produto de quatérnios `a · b` (o giro `b` primeiro). */
function composeQuaternions(a: readonly number[], b: readonly number[]): number[] {
    return [
        a[3]! * b[0]! + b[3]! * a[0]! + a[1]! * b[2]! - a[2]! * b[1]!,
        a[3]! * b[1]! + b[3]! * a[1]! + a[2]! * b[0]! - a[0]! * b[2]!,
        a[3]! * b[2]! + b[3]! * a[2]! + a[0]! * b[1]! - a[1]! * b[0]!,
        a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
    ];
}

/**
 * `set.instanceOnPoints`: uma cópia por ponto selecionado, na ordem dos pontos — 12 números por cópia (a posição, a
 * peça, o quatérnio, a escala e o ponto de origem). `points` tem 6 números por ponto (posição e normal).
 */
export function instanceOnPoints(
    points: ArrayLike<number>,
    rules: {
        readonly piece?: ElementField<number>;
        readonly rotation?: ElementField<Vec3>;
        readonly scale?: ElementField<Vec3>;
        readonly selection?: ElementField<number>;
    },
    align = true,
): Float64Array {
    const out: number[] = [];
    for (let k = 0; k < points.length / 6; k++) {
        const element: ElementContext = {
            position: [points[k * 6]!, points[k * 6 + 1]!, points[k * 6 + 2]!],
            normal: [points[k * 6 + 3]!, points[k * 6 + 4]!, points[k * 6 + 5]!],
            uv: [0, 0],
            index: k,
        };
        if ((rules.selection?.(element) ?? 1) <= 0.5) continue;
        let q: number[] = eulerQuaternion(rules.rotation?.(element) ?? [0, 0, 0]);
        const len = Math.hypot(...element.normal);
        if (align && len > 0)
            q = composeQuaternions(
                alignQuaternion(element.normal.map((x) => x / len) as unknown as Vec3),
                q,
            );
        out.push(
            ...element.position,
            Math.floor(Math.max(rules.piece?.(element) ?? 0, 0)),
            ...q,
            ...(rules.scale?.(element) ?? [1, 1, 1]),
            k,
        );
    }
    return Float64Array.from(out);
}

/**
 * `set.realizeCopies`: as cópias (12 números cada, como em `instanceOnPoints`) da peça de número `piece` como malha —
 * por cópia, os vértices da peça em R · (S · p) + T, com a normal por R · (n / S), e os triângulos com os índices
 * deslocados. A origem de cada elemento é o da peça.
 */
export function realizeCopies(
    instances: ArrayLike<number>,
    pieceMesh: ReferenceMesh,
    piece = 0,
): ReferenceRemapped {
    const per = pieceMesh.vertices.length / 8;
    const perFaces = pieceMesh.triangles.length / 3;
    const vertices: number[] = [];
    const triangles: number[] = [];
    const pointOrigins: ReferenceOrigin[] = [];
    const faceOrigins: ReferenceOrigin[] = [];
    let copies = 0;
    for (let k = 0; k < instances.length / 12; k++) {
        const at = (j: number): number => instances[k * 12 + j]!;
        if (at(3) !== piece) continue;
        const moved = transform(
            pieceMesh,
            [at(0), at(1), at(2)],
            [at(4), at(5), at(6), at(7)],
            [at(8), at(9), at(10)],
        );
        vertices.push(...moved.vertices);
        for (let v = 0; v < per; v++) pointOrigins.push(one(v));
        for (let t = 0; t < perFaces; t++) {
            for (let j = 0; j < 3; j++)
                triangles.push(pieceMesh.triangles[t * 3 + j]! + copies * per);
            faceOrigins.push(one(t));
        }
        copies++;
    }
    return {
        vertices: Float64Array.from(vertices),
        triangles: Uint32Array.from(triangles),
        pointOrigins,
        faceOrigins,
    };
}
