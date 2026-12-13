import type { MechanicalMaterial } from '../material/MechanicalMaterial';
import type { BodyMotion } from './PhysicsBody';
import { SoftBody } from './SoftBody';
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
 * desenhada e o autocontato pelos mesmos triângulos. A flexão entre triângulos vizinhos entra na fase F (T071).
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
            }
        }
        for (const i of Array.from(options.pinned ?? [])) {
            if (!(i >= 0 && i < count))
                throw new RangeError(`Cloth: o vértice preso ${i} não existe.`);
            mass[i] = 0;
        }
        const pairs = [...edges.values()];
        const material = options.material;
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
