// As cenas do smoke `mechanics` (spec 045, T076): vigas, hastes e tecidos pelo caminho de autoria (`Rod`, `Cloth`,
// `MechanicalMaterial`), sozinhos no ar com a gravidade, cada um numa aplicação.
import {
    Application,
    type Cloth,
    createScene,
    type MechanicalMaterial,
    ParticlePhysics,
    RigidBody,
    Rod,
} from 'clayflow/web';
import { gravity } from './particleScenes';

/** Um corpo que `app.resources.read` lê. */
type Readable = Parameters<Application['resources']['read']>[0];

export type Vec3 = [number, number, number];

/** A aplicação sem desenho que importe (64 × 64), com a gravidade e os erros do motor em `failures`. */
export async function open(
    failures: string[],
    profiling?: 'frame' | 'passes',
): Promise<{ app: Application; close: () => void }> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(profiling === undefined ? {} : { profiling }),
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.message}`));
    gravity(app);
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

/** A posição das partículas de um corpo (na ordem dele). */
export async function pointsOf(app: Application, body: Readable): Promise<Vec3[]> {
    return (await fieldOf(app, body, 'pos')).map((v) => [v[0], v[1], v[2]]);
}

/** Um campo vec4 das partículas de um corpo (na ordem dele). */
export async function fieldOf(
    app: Application,
    body: Readable,
    name: string,
): Promise<[number, number, number, number][]> {
    const data = (await app.resources.read(body)) as Record<string, ArrayLike<number>> | undefined;
    const v = data?.[name] ?? [];
    const out: [number, number, number, number][] = [];
    for (let i = 0; i + 3 < v.length; i += 4) out.push([v[i]!, v[i + 1]!, v[i + 2]!, v[i + 3]!]);
    return out;
}

/**
 * O palco dos grãos e dos blocos (spec 045, T085): o domínio das partículas de espaçamento `spacing` em volta da origem
 * (1 m × 0,55 m × 1 m) e o chão rígido parado com o topo em y = 0.
 */
export function grainStage(app: Application, spacing: number): ParticlePhysics {
    const physics = new ParticlePhysics({
        particleSpacing: spacing,
        domainMin: [-0.5, -0.05, -0.5],
        domainMax: [0.5, 0.5, 0.5],
    });
    app.world.insert(physics);
    app.world.insert(
        new RigidBody({
            shape: 'box',
            motion: 'static',
            halfExtents: [0.6, 0.05, 0.6],
            position: [0, -0.05, 0],
        }),
    );
    return physics;
}

/** A altura de um corpo: do ponto mais baixo ao mais alto. */
export function heightOf(points: readonly Vec3[]): number {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
        lo = Math.min(lo, p[1]);
        hi = Math.max(hi, p[1]);
    }
    return hi - lo;
}

/** Avança `frames` quadros de 60 Hz, cedendo ao navegador a cada 30. */
export async function steps(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
}

/**
 * A média de `measure` em `samples` leituras a cada `every` quadros: a posição de equilíbrio de um corpo que ainda
 * oscila em volta dela (o XPBD não perde energia por conta própria; o amortecimento do material é pequeno).
 */
export async function settledMean(
    app: Application,
    body: Rod | Cloth,
    measure: (p: Vec3[]) => number,
    samples = 30,
    every = 4,
): Promise<number> {
    let sum = 0;
    for (let s = 0; s < samples; s++) {
        await steps(app, every);
        sum += measure(await pointsOf(app, body));
    }
    return sum / samples;
}

/** O náilon da haste: 1150 kg/m³, E = 2 GPa, ν = 0,3; o amortecimento para assentar em poucos segundos. */
export const NYLON = {
    density: 1150,
    youngModulus: 2e9,
    poissonRatio: 0.3,
    linearDamping: 2,
} as const;

/** A haste reta na horizontal ao longo de x, a 1 m de altura, de `n` pontos em `length` m. */
export function straightRod(n: number, length: number): number[] {
    return Array.from({ length: n }, (_, i) => [(i * length) / (n - 1), 1, 0]).flat();
}

/** O quadro em L: `segments` segmentos de `step` m ao longo de x, depois outros tantos ao longo de z, a 1 m de altura. */
export function lFrame(segments: number, step: number): number[] {
    const out: number[] = [];
    for (let i = 0; i <= segments; i++) out.push(i * step, 1, 0);
    for (let j = 1; j <= segments; j++) out.push(segments * step, 1, j * step);
    return out;
}

/** A haste do material dado (ou sem material: a corda ideal), presa nos pontos `pinned`. */
export function rodOf(
    position: number[],
    radius: number,
    material: MechanicalMaterial | undefined,
    pinned: number[],
): Rod {
    return new Rod({ position, radius, pinned, ...(material === undefined ? {} : { material }) });
}

/**
 * A chapa ou o tecido em grade no plano xz a 1 m de altura: `nx × nz` quadrados de lado `h` (dois triângulos cada,
 * anti-horários vistos de cima).
 */
export function sheet(
    nx: number,
    nz: number,
    h: number,
): { position: number[]; triangles: number[] } {
    const position: number[] = [];
    const triangles: number[] = [];
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) position.push(i * h, 1, j * h);
    for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const a = i + (nx + 1) * j;
            const b = a + 1;
            const c = a + nx + 1;
            const d = c + 1;
            triangles.push(a, c, b, b, c, d);
        }
    return { position, triangles };
}
