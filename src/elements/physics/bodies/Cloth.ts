import type { MechanicalMaterial } from '../material/MechanicalMaterial';
import type { BodyMotion } from './PhysicsBody';
import { SoftBody, type SoftBodyBends } from './SoftBody';
import type { ParticlePositions } from './ParticleBody';

/** Opções de um `Cloth`: a malha do tecido e o que ele é feito. */
export interface ClothOptions {
    /** Os vértices da malha (mundo): `x, y, z` por vértice. */
    readonly position: ParticlePositions;
    /** Os triângulos: 3 índices de vértice por triângulo (anti-horário visto de fora). */
    readonly triangles: ArrayLike<number>;
    /** Coordenadas de textura: `u, v` por vértice. */
    readonly uvs?: ArrayLike<number>;
    /** O material mecânico do tecido: a densidade (com a espessura) e o módulo de Young dão a massa e o esticamento. */
    readonly material?: MechanicalMaterial;
    /** A espessura do tecido (m; padrão 1 mm): com a densidade do material, a densidade por área. */
    readonly thickness?: number;
    /**
     * A densidade por área (kg/m²), no lugar da do material vezes a espessura. Sem as duas, 0,2 kg/m² (um algodão
     * médio).
     */
    readonly arealDensity?: number;
    /** Os vértices presos (índices): não se movem nem respondem a força. */
    readonly pinned?: ArrayLike<number>;
    /** Como o tecido se move (`dynamic`, `kinematic` ou `static`; spec 045, T043). */
    readonly motion?: BodyMotion;
    /** A maior velocidade de um vértice (m/s; spec 045, T038). */
    readonly maxSpeed?: number;
}

/** A espessura padrão de um tecido (m). */
const DEFAULT_THICKNESS = 0.001;
/** A densidade por área padrão sem material (kg/m²): um algodão médio. */
const DEFAULT_AREAL_DENSITY = 0.2;

/**
 * Cloth — um tecido (spec 045, T059): o autor dá a malha, o material e a espessura; o tecido traduz para o corpo mole
 * do XPBD — a massa de cada vértice, um terço da área de cada triângulo em volta dele vezes a densidade por área; uma
 * restrição de distância por aresta dos triângulos (sem repetir), com a complacência de uma membrana do material,
 * 1 / (E · espessura) (o módulo de esticamento de uma tira da largura da aresta; sem material, inextensível); a malha
 * desenhada e o autocontato pelos mesmos triângulos; com material, a flexão entre triângulos vizinhos (T071): uma
 * dobradiça por aresta comum a dois triângulos, de rigidez k = D·|e|² / (A₁ + A₂), com D = E·t³ / (12 (1 − ν²)) a
 * rigidez de placa do material na espessura (a soma das dobradiças dá a energia da placa curvada, D/2 ∫ κ² dA, nas
 * malhas em grade e nas equiláteras, em qualquer direção — medido em `cloth.test.ts`).
 */
export class Cloth extends SoftBody {
    /** A área da malha em repouso (m²). */
    readonly area: number;
    /** A densidade por área (kg/m²). */
    readonly arealDensity: number;

    constructor(options: ClothOptions) {
        const { position, triangles } = options;
        if (triangles.length === 0 || triangles.length % 3 !== 0)
            throw new RangeError(
                `Cloth: os triângulos têm ${triangles.length} índices (3 por triângulo, ao menos um).`,
            );
        const count = position.length / 3;
        const thickness = options.thickness ?? DEFAULT_THICKNESS;
        if (!(thickness > 0)) throw new RangeError(`Cloth: thickness ${thickness} deve ser > 0.`);
        const areal =
            options.arealDensity
            ?? (options.material === undefined
                ? DEFAULT_AREAL_DENSITY
                : options.material.density * thickness);
        if (!(areal > 0)) throw new RangeError(`Cloth: arealDensity ${areal} deve ser > 0.`);
        const mass = new Float64Array(count);
        const edges = new Map<string, [number, number]>();
        // As asas de cada aresta: o vértice oposto e a área de cada triângulo que a contém (a aresta de borda tem um).
        const wings = new Map<string, { p: number; q: number; w: number; area: number }[]>();
        let area = 0;
        const at = (i: number): [number, number, number] => [
            position[3 * i]!,
            position[3 * i + 1]!,
            position[3 * i + 2]!,
        ];
        for (let t = 0; t < triangles.length; t += 3) {
            const tri = [triangles[t]!, triangles[t + 1]!, triangles[t + 2]!];
            for (const i of tri)
                if (!(i >= 0 && i < count && Number.isInteger(i)))
                    throw new RangeError(
                        `Cloth: o triângulo ${t / 3} aponta o vértice ${i} (há ${count}).`,
                    );
            const a = at(tri[0]!);
            const b = at(tri[1]!);
            const c = at(tri[2]!);
            const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
            const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
            const triangle =
                0.5
                * Math.hypot(
                    u[1] * v[2] - u[2] * v[1],
                    u[2] * v[0] - u[0] * v[2],
                    u[0] * v[1] - u[1] * v[0],
                );
            if (!(triangle > 0)) throw new RangeError(`Cloth: o triângulo ${t / 3} tem área zero.`);
            area += triangle;
            for (const i of tri) mass[i]! += (areal * triangle) / 3;
            for (let k = 0; k < 3; k++) {
                const p = tri[k]!;
                const q = tri[(k + 1) % 3]!;
                const key = p < q ? `${p}:${q}` : `${q}:${p}`;
                if (!edges.has(key)) edges.set(key, [Math.min(p, q), Math.max(p, q)]);
                const list = wings.get(key) ?? [];
                list.push({ p, q, w: tri[(k + 2) % 3]!, area: triangle });
                wings.set(key, list);
            }
        }
        for (const i of Array.from(options.pinned ?? [])) {
            if (!(i >= 0 && i < count))
                throw new RangeError(`Cloth: o vértice preso ${i} não existe.`);
            mass[i] = 0;
        }
        const pairs = [...edges.values()];
        const material = options.material;
        const bends = material === undefined ? undefined : hinges(wings, at, material, thickness);
        super({
            solver: 'XPBD',
            position,
            mass,
            edges: {
                a: pairs.map((e) => e[0]),
                b: pairs.map((e) => e[1]),
                compliance:
                    material === undefined ? 0 : 1 / (material.options().youngModulus * thickness),
            },
            ...(bends === undefined ? {} : { bends }),
            surface: {
                triangles,
                ...(options.uvs === undefined ? {} : { uvs: options.uvs }),
            },
            ...(material === undefined ? {} : { material }),
            ...(options.motion === undefined ? {} : { motion: options.motion }),
            ...(options.maxSpeed === undefined ? {} : { maxSpeed: options.maxSpeed }),
        });
        this.area = area;
        this.arealDensity = areal;
    }
}

/**
 * As dobradiças do tecido: cada aresta comum a dois triângulos (na ordem do primeiro, `p → q`, com a asa `w`), a
 * complacência 1/k com k = D·|e|² / (A₁ + A₂). Sem nenhuma aresta comum, nenhuma.
 */
function hinges(
    wings: ReadonlyMap<string, readonly { p: number; q: number; w: number; area: number }[]>,
    at: (i: number) => [number, number, number],
    material: MechanicalMaterial,
    thickness: number,
): SoftBodyBends | undefined {
    const m = material.options();
    const plate = (m.youngModulus * thickness ** 3) / (12 * (1 - m.poissonRatio ** 2));
    const a: number[] = [];
    const b: number[] = [];
    const c: number[] = [];
    const d: number[] = [];
    const compliance: number[] = [];
    for (const list of wings.values()) {
        if (list.length !== 2) continue;
        const [first, second] = list as [(typeof list)[0], (typeof list)[0]];
        const p = at(first.p);
        const q = at(first.q);
        const e2 = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
        // A asa do primeiro triângulo (`w, p, q` no sentido dele) e a do segundo: o triângulo `a, c, d` e o `b, d, c`.
        a.push(first.w);
        b.push(second.w);
        c.push(first.p);
        d.push(first.q);
        compliance.push((first.area + second.area) / (plate * e2));
    }
    return a.length === 0 ? undefined : { a, b, c, d, compliance };
}
