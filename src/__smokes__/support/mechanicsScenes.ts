// As cenas do smoke `mechanics` (spec 045, T076): vigas, hastes e tecidos pelo caminho de autoria (`Rod`, `Cloth`,
// `MechanicalMaterial`), sozinhos no ar com a gravidade, cada um numa aplicação.
import { Application, type Cloth, createScene, type MechanicalMaterial, Rod } from 'clayflow/web';
import { gravity } from './particleScenes';

export type Vec3 = [number, number, number];

/** A aplicação sem desenho que importe (64 × 64), com a gravidade e os erros do motor em `failures`. */
export async function open(
    failures: string[],
    profiling?: 'frame',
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
export async function pointsOf(app: Application, body: Rod | Cloth): Promise<Vec3[]> {
    const data = (await app.resources.read(body)) as { pos?: ArrayLike<number> } | undefined;
    const pos = data?.pos ?? [];
    const out: Vec3[] = [];
    for (let i = 0; i + 3 < pos.length; i += 4) out.push([pos[i]!, pos[i + 1]!, pos[i + 2]!]);
    return out;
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
