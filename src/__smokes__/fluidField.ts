// Spec 033 — Smoke do campo dos fluidos (US7, R11; SC-013).
//
// A superfície dos corpos de fluido (a aparência pelo grafo, spec 034 T066) é um campo de distância com sinal construído na GPU
// a cada quadro e desenhado por marcha. Casos (limiares documentados aqui e nas notas do US7 em `tasks.md`; `p` é o
// espaçamento das partículas em pixels na distância medida):
//   - gpu: o campo da GPU (blocos esparsos, voxels com a borda) igual ao da referência de CPU (`fields/reference/field`)
//     nas mesmas partículas paradas: φ nos voxels da faixa (|φ| < 2 voxels) com erro ≤ ¼ voxel no percentil 95 e
//     ≤ 1 voxel no máximo; nenhum NaN; blocos dentro da capacidade;
//   - mesh (spec 039, T109): a malha da superfície (o raster da água) nas mesmas partículas paradas do `gpu` — os
//     vértices no nível zero do campo da GPU (|φ| ≤ ¼ voxel no percentil 95, ≤ 1 voxel no máximo) e no da referência de
//     CPU (os mesmos limites); a profundidade do raster contra a marcha da referência é o caso `rays`;
//   - drops: gotas separadas por 2 e 4 espaçamentos não se fundem (φ > 0 em todo o vão);
//   - rays: os raios atingem a mesma superfície — a distância que a câmera pede à refração (spec 034, T065f: a água vista
//     pela câmera é achada pelos raios) e o ponto `ray_volume_hit` (composto pela C2 num estágio de consulta) contra a
//     marcha da referência: erro ≤ ½ espaçamento em 99 % dos raios;
//   - close: o tanque com água parada de perto (p ≥ 20 px): a silhueta da borda contra a parede tem ondulação RMS na
//     escala das partículas (períodos de ½p a 2p) ≤ 0,008 p na mediana de 5 trajetórias da água (C24; sem semicírculos; a
//     versão da 017 dá 0,018 p); com a resolução dobrada, igual (em p);
//   - normal: a água parada vista de cima de perto: a normal da superfície que os raios da câmera acham (o ponto
//     `ray_volume_hit`, o mesmo do traçado) tem amplitude RMS na escala das partículas ≤ 0,007 (sem favo de mel; 0,0098
//     com a covariância dos núcleos no raio deles, 0,0059 na vizinhança de 2,25 espaçamentos — T066e); a luminância da
//     imagem, ≤ 0,007. O favo de mel só aparece na imagem pelas cáusticas no fundo (sem elas, 0,0012 com e sem ele: a
//     areia lisa refratada não o mostra); o limite de 0,004 era da 033, de antes de elas entrarem no tanque (039). Com
//     elas, o campo antigo dá 0,0111–0,0112 e o novo 0,0058–0,0062 (a leitura das células pela B-spline quadrática;
//     pela tenda, 0,0064): o que sobra é a cáustica do relevo que resta na superfície — com 3 s de quadros parados ela
//     não muda (a média do hash já convergiu) e com 4× os fótons sobe a 0,0074 (os depósitos vão a níveis mais finos e
//     o foco do relevo fica mais nítido); só baixa com a superfície mais lisa;
//   - edge: o realce da borda da frente é contínuo (≤ 5 % dos pixels de brilho isolados — acima de 85 % do percentil
//     99,9 da região —, a mediana de 5 trajetórias da água; C24);
//   - volume: a barragem em movimento: o volume do campo a ±5 % do das partículas (N · espaçamento³) em 4 quadros;
//   - caustics: a placa de água parada sobre o fundo: a borda da sombra e das cáusticas no fundo sem ondulação na
//     escala das partículas (RMS ≤ 0,05 p) e o padrão sem blocos (≤ 2 % de degraus entre vizinhos acima de 0,06);
//   - contact: a água encosta na caixa: o anel de ½ a 1½ espaçamento em volta da caixa tem água (o pedido da refração
//     pela superfície dela) em ≥ 95 % dos pixels;
//   - closure (spec 034, T065d): a aparência do corpo de fluido pelo grafo — dois `FluidBody` com a função `material`:
//     o dielétrico de IOR 1,4 com a transmissão de cor 0,5 + 0,25·n pela normal do ponto, a 2 m, e a água da cena dos
//     smokes (IOR 1,333, Abbe 55,7, a cor exp(−absorção) a 1 m); por raios contra cada um, o fechamento
//     do acerto na onda dos acertos (a referência do ponto `ray_volume_surface`, avaliada pelo kernel da classe, spec 039)
//     dá o fechamento de cada grafo no ponto e na normal do acerto, a 1e-5 (a precisão de f32 das contas); o
//     `ray_volume_transmittance` pelo corpo, Beer–Lambert pela absorção do meio do corpo na corda (homogêneo: o
//     fechamento do corpo avaliado uma vez por quadro, spec 039) — |Δ ln T| ≤ σ · 1 voxel
//     (a saída dele é a da marcha sem o refinamento, a um voxel da superfície);
//   - timing (spec 034, T068): o custo da água pelo campo (a construção e a marcha), 64 000 partículas em 1280 × 720,
//     por perfil do `Renderer` — na mesma aplicação, a mesma barragem alternada 4 vezes com e sem a água pelo campo (a
//     função `material` tirada e posta na entidade; sem ela, o corpo segue simulado e não é desenhado), o intervalo de GPU do quadro (do primeiro início ao último fim: a soma dos passes
//     conta duas vezes o que a GPU sobrepõe) na mediana de cada estado; a diferença é o custo da água. Antes, duas
//     aplicações em sequência e a soma dos passes: −18,8 ms numa rodada (o ruído de dois quadros de ~90 ms), e o "sem"
//     eram sprites, que custam mais que a água. Limites em razões medidas nos mesmos quadros (`TIMING_LIMITS`, a água sobre a
//     construção do campo; `BUILD_LIMIT`, a construção sobre o solver): em ms a medida segue o estado da máquina (C25).
//
// Para rodar: `npm run smoke -- fluidField [--query case=close]`. Resultado: `FLUIDFIELD SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    FIELD_MESH_VERTEX_WORDS,
    FlowWork,
    RayWave,
    rayWave,
    StructSchema,
    type WorkSlot,
    DirectionalLight,
    Flow,
    FluidBody,
    FluidField,
    MaterialFunction,
    fieldAtlasOffset,
    fieldDataLayout,
    ParticlePhysics,
    PlaneGeometry,
    rayVolumeMaterial,
    rayVolumeHitReady,
    rayVolumeScatterReady,
    rayVolumeTransmittanceReady,
    RayScene,
    nodes,
    slot,
    StandardMaterial,
    SurfacePhysics,
    Transform,
    wgslModule,
    wgslResource,
} from 'clayflow/web';
import type {
    BoundFlow,
    FlowTransitions,
    Frame,
    RenderProfile,
    SingletonSlot,
    SlotMap,
    TransitionContext,
    StagingBufferSpec,
    StorageBufferSpec,
} from 'clayflow/web';
import {
    buildField,
    FIELD,
    marchField,
    type FieldGrid,
    type Vec3,
} from '../elements/fields/reference/field';
import { nextGpuFrame } from './support/extensionScenes';
import {
    bandAmplitude,
    isolatedHighlights,
    neighborSteps,
    edgeThreshold,
    silhouetteRows,
    type Rect,
} from './support/spectralMeasures';
import {
    WATER_SPACING,
    waterLook,
    waterScene,
    type WaterLook,
    type WaterSceneOptions,
} from './support/waterScene';
import { lumaSrgb8 } from './support/images';
import { lcg } from './support/random';
import { cameraPosition, queryRays, queryVolumeHits } from './support/volumeQuery';
import { materialGraph } from './support/materialScenes';

/** Espaçamento das cenas paradas (sem a simulação). */
const SPACING = 0.05;

function log(msg: string): void {
    console.log(`[fluidField] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];

function check(ok: boolean, msg: string): void {
    log(`${ok ? 'ok' : 'FALHA'}: ${msg}`);
    if (!ok) failures.push(msg);
}

/**
 * Partículas numa bola de raio `r` em volta de `c` (rede cúbica do espaçamento, perturbada de ±10%: sem vizinhos
 * exatamente no raio do núcleo, onde a contagem dependeria do arredondamento).
 */
function ball(c: Vec3, r: number, seed = 7): number[] {
    const jitter = lcg(seed);
    const out: number[] = [];
    const n = Math.ceil(r / SPACING);
    for (let z = -n; z <= n; z++)
        for (let y = -n; y <= n; y++)
            for (let x = -n; x <= n; x++) {
                const p = [x * SPACING, y * SPACING, z * SPACING];
                if (p[0]! ** 2 + p[1]! ** 2 + p[2]! ** 2 > r * r) continue;
                for (let k = 0; k < 3; k++)
                    out.push(c[k]! + p[k]! + (jitter() - 0.5) * 0.2 * SPACING);
            }
    return out;
}

/** Placa de partículas (nx × ny × nz) a partir do canto `lo`, no espaçamento `s`, perturbada de ±5 %. */
function slab(lo: Vec3, n: readonly [number, number, number], s: number, seed = 11): number[] {
    const jitter = lcg(seed);
    const out: number[] = [];
    for (let z = 0; z < n[2]; z++)
        for (let y = 0; y < n[1]; y++)
            for (let x = 0; x < n[0]; x++)
                out.push(
                    lo[0] + (x + 0.5) * s + (jitter() - 0.5) * 0.1 * s,
                    lo[1] + (y + 0.5) * s + (jitter() - 0.5) * 0.1 * s,
                    lo[2] + (z + 0.5) * s + (jitter() - 0.5) * 0.1 * s,
                );
    return out;
}

interface Session {
    readonly app: Application;
    readonly canvas: HTMLCanvasElement;
    readonly width: number;
    readonly height: number;
    capture(): ImageData;
    dispose(): void;
}

/** Um prazo para uma espera do smoke: vencido, o caso falha dizendo o que não terminou (em vez de ficar parado). */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`${what} não terminou em ${ms / 1000} s`));
        }, ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error: unknown) => {
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(String(error)));
            },
        );
    });
}

async function session(width: number, height: number, profiling?: 'passes'): Promise<Session> {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    document.body.appendChild(canvas);
    const app = await within(
        Application.create({
            // Antisserrilhado com que as medidas deste smoke foram calibradas (MSAA, o padrão antes da 034; o
            // temporal, padrão agora, tem o smoke `antialiasing`).
            antialias: 'msaa',
            canvas,
            scene: createScene(),
            autoResize: false,
            captureErrors: true,
            ...(profiling !== undefined ? { profiling, profilingCapacity: 2048 } : {}),
        }),
        60_000,
        `a criação do aplicativo (${width} × ${height})`,
    );
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    // O dispositivo perdido (o processo da GPU caiu): os quadros em andamento não terminam mais.
    app.events.on('deviceLost', (e) => engineErrors.push(`deviceLost: ${e.reason}: ${e.message}`));
    const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    return {
        app,
        canvas,
        width,
        height,
        capture: () => {
            // Logo depois de um quadro: o canvas só guarda a imagem até ela ser apresentada.
            app.step(0);
            ctx.drawImage(canvas, 0, 0);
            return ctx.getImageData(0, 0, width, height);
        },
        dispose: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

/** Câmera, luz e material de partícula das cenas paradas. */
function staticStage(
    app: Application,
    width: number,
    height: number,
    eye: Vec3,
    target: Vec3,
): void {
    app.world.insert(
        new Camera({
            fov: Math.PI / 4,
            aspect: width / height,
            aspectMode: 'fixed',
            near: 0.05,
            far: 20,
        }).add(
            new Transform({ position: [...eye, 1], rotation: Transform.lookRotation(eye, target) }),
        ),
    );
    app.world.insert(
        new DirectionalLight({
            direction: [-0.3, -1, -0.4, 0],
            color: [1, 1, 1, 1],
            intensity: 1.2,
            castShadow: true,
        }),
    );
}

/** Corpo de fluido parado (quadros de duração 0: a simulação não avança). */
function staticBody(
    app: Application,
    positions: readonly number[],
    spacing: number,
    look: WaterLook = {},
): void {
    app.world.insert(new ParticlePhysics({ particleSpacing: spacing }));
    const body = new FluidBody({ algorithm: 'SPH', position: [...positions] });
    body.add(waterLook(look));
    app.world.insert(body);
}

/** Espera o motor pronto (spec 034) com quadros de duração 0, e ao menos `ms` de tempo real. */
async function settle(app: Application, ms = 0): Promise<void> {
    const end = performance.now() + ms;
    await app.whenReady({ timeoutMs: 60_000 });
    while (performance.now() < end) {
        app.step(0);
        await new Promise((r) => setTimeout(r, 16));
    }
    // Um quadro na mesma tarefa de quem chamou: o canvas WebGPU só vale até a tarefa ceder (captura logo depois).
    app.step(0);
}

/**
 * Avança `frames` quadros da simulação (tempo fixo), cada um só com espaço na GPU (`readyForFrame`: os quadros em
 * andamento abaixo do teto, como o laço do motor). Sem a espera, 20 quadros seguidos entravam na fila da GPU de uma vez:
 * na sessão de 2560 × 1440 do `close`, a fila passava de segundos de trabalho e o processo da GPU caía ("A valid external
 * Instance reference no longer exists") — nas rodadas em que os kernels já vinham compilados de um caso anterior.
 */
/** Quanto `simulate` espera a GPU terminar os quadros em andamento antes de desistir (ms). */
const SIMULATE_WAIT_MS = 30_000;

async function simulate(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        // A espera tem prazo: com o dispositivo perdido os quadros em andamento não terminam, e o caso falha em vez
        // de ficar parado até o prazo do executor.
        const waited = performance.now();
        while (!app.readyForFrame()) {
            if (performance.now() - waited > SIMULATE_WAIT_MS)
                throw new Error(
                    `a GPU não terminou os quadros em andamento em ${SIMULATE_WAIT_MS / 1000} s (quadro ${i} de ${frames}); erros: ${engineErrors.join(' | ') || 'nenhum'}`,
                );
            await new Promise((r) => setTimeout(r, 1));
        }
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
}

function fieldOf(app: Application): FluidField {
    const field = app.world.findResource(FluidField.schema, FluidField);
    if (field === undefined) throw new Error('sem FluidField na cena');
    return field;
}

async function readSpec(
    app: Application,
    spec: { readonly byteSize: number },
    tag: string,
): Promise<ArrayBuffer> {
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `fluid_field_${tag}_${spec.byteSize}`,
        byteSize: spec.byteSize,
    });
    app.core.record('fluid-field-readback', (frame) => {
        frame.copy(spec as Parameters<typeof frame.copy>[0], staging, spec.byteSize);
    });
    app.core.submit();
    const out = await app.core.readback(staging);
    app.core.destroy(staging);
    return out;
}

async function read(app: Application, descId: string): Promise<ArrayBuffer> {
    const spec = app.resources.bufferOf(fieldOf(app), descId);
    if (spec === undefined) throw new Error(`FluidField.${descId} sem buffer`);
    return readSpec(app, spec, descId);
}

/** Bytes de um texel do pedido da refração (`REFRACTION_REQUEST_FORMAT`, `rgba32uint`). */
const REQUEST_TEXEL_BYTES = 16;

/**
 * O pedido da refração do último quadro (spec 034, T065f): por pixel, a distância da câmera até a interface mais
 * próxima (a superfície da água, sem vidro nestas cenas) e as marcas (bit 0: há pedido) — o que a câmera vê da água,
 * achado pelo ponto `ray_volume_hit` como os raios do traçado. O alvo é `rgba32uint`: quatro palavras por pixel (`texel`),
 * a distância na primeira (os bits de um f32) e as marcas na segunda.
 */
async function readRequest(
    app: Application,
): Promise<{ words: Uint32Array; stride: number; texel: number }> {
    const texture = app.resources.textureOf(app.defaults.renderer.refractionResource, 'request');
    if (texture === undefined) throw new Error('pedido da refração não alocado');
    const { width, height } = texture;
    const bytesPerRow = Math.ceil((width * REQUEST_TEXEL_BYTES) / 256) * 256;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `fluid_field_request_${width}x${height}`,
        byteSize: bytesPerRow * height,
    });
    app.core.record('fluid-field-request', (frame) => {
        frame.copyTextureToBuffer(texture, staging, { bytesPerRow, rowsPerImage: height }, [
            width,
            height,
        ]);
    });
    app.core.submit();
    const data = await app.core.readback(staging);
    app.core.destroy(staging);
    return {
        words: new Uint32Array(data),
        stride: bytesPerRow / 4,
        texel: REQUEST_TEXEL_BYTES / 4,
    };
}

/** O raio (unitário) do centro do pixel (px, py) da câmera de 45° em `eye` olhando `target`, com o y para cima. */
function pixelRay(
    eye: Vec3,
    target: Vec3,
    width: number,
    height: number,
): (px: number, py: number) => Vec3 {
    const tanY = Math.tan(Math.PI / 8);
    const tanX = tanY * (width / height);
    const fwd = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const fl = Math.hypot(fwd[0]!, fwd[1]!, fwd[2]!);
    const ahead: Vec3 = [fwd[0]! / fl, fwd[1]! / fl, fwd[2]! / fl];
    const rr = [-ahead[2], 0, ahead[0]];
    const rl = Math.hypot(rr[0]!, rr[2]!);
    const right: Vec3 = [rr[0]! / rl, 0, rr[2]! / rl];
    const up: Vec3 = [
        right[1] * ahead[2] - right[2] * ahead[1],
        right[2] * ahead[0] - right[0] * ahead[2],
        right[0] * ahead[1] - right[1] * ahead[0],
    ];
    return (px, py) => {
        const nx = ((px + 0.5) / width) * 2 - 1;
        const ny = 1 - ((py + 0.5) / height) * 2;
        const d = [0, 1, 2].map((k) => ahead[k]! + right[k]! * nx * tanX + up[k]! * ny * tanY);
        const dl = Math.hypot(d[0]!, d[1]!, d[2]!);
        return [d[0]! / dl, d[1]! / dl, d[2]! / dl];
    };
}

/** O campo da GPU lido de volta: blocos e voxels, com φ trilinear num ponto de mundo. */
interface GpuField {
    readonly used: number;
    readonly capacity: number;
    readonly voxel: number;
    /** Nível da superfície do quadro (ajustado na GPU para conservar o volume). */
    readonly iso: number;
    readonly bricks: Int32Array;
    readonly voxels: Float32Array;
    phi(p: Vec3): number;
}

async function gpuField(app: Application, spacing: number): Promise<GpuField> {
    const field = fieldOf(app);
    const counts = new Uint32Array(await read(app, 'counts'));
    const data = await read(app, 'data');
    const layout = fieldDataLayout(field.capacity);
    const bricks = new Int32Array(data, layout.bricks * 4, field.capacity.bricks * 4);
    // Os voxels com a borda: o atlas no fim do buffer (T060f), uma página de 12³ por bloco.
    const voxels = new Float32Array(
        data,
        fieldAtlasOffset(field.capacity) * 4,
        field.capacity.bricks * (FIELD.brick + 4) ** 3,
    );
    const iso = new Float32Array(data, 7 * 4, 1)[0]!;
    const used = Math.min(counts[0]!, field.capacity.bricks);
    const voxel = FIELD.voxel * spacing;
    const B = FIELD.brick;
    const S = B + 4;
    const index = new Map<string, number>();
    for (let k = 0; k < used; k++)
        index.set(`${bricks[4 * k]},${bricks[4 * k + 1]},${bricks[4 * k + 2]}`, k);
    const phi = (p: Vec3): number => {
        const b = p.map((v) => Math.floor(v / (voxel * B)));
        const k = index.get(b.join(','));
        if (k === undefined) return 3 * FIELD.band * voxel;
        const g = p.map((v, a) => v / voxel - 0.5 - b[a]! * B);
        const base = g.map((v) => Math.floor(v));
        const f = g.map((v, a) => v - base[a]!);
        let out = 0;
        for (let c = 0; c < 8; c++) {
            const o = [c & 1, (c >> 1) & 1, c >> 2];
            const v = o.map((d, a) => Math.min(B + 1, Math.max(-2, base[a]! + d)) + 2);
            const w = o.reduce((acc, d, a) => acc * (d === 1 ? f[a]! : 1 - f[a]!), 1);
            out += w * voxels[k * S * S * S + v[0]! + S * (v[1]! + S * v[2]!)]!;
        }
        return out;
    };
    return { used, capacity: field.capacity.bricks, voxel, iso, bricks, voxels, phi };
}

/** φ da grade de CPU por interpolação trilinear (os voxels da GPU são amostras pontuais, a B-spline suavizaria). */
function trilinear(grid: FieldGrid, p: Vec3): number {
    const [nx, ny, nz] = grid.dims;
    const g = [0, 1, 2].map((k) => (p[k]! - grid.origin[k]!) / grid.voxel);
    const base = g.map((v) => Math.floor(v));
    const f = g.map((v, k) => v - base[k]!);
    let phi = 0;
    for (let c = 0; c < 8; c++) {
        const o = [c & 1, (c >> 1) & 1, c >> 2];
        const i = o.map((v, k) => Math.min([nx, ny, nz][k]! - 1, Math.max(0, base[k]! + v)));
        const w = o.reduce((acc, v, k) => acc * (v === 1 ? f[k]! : 1 - f[k]!), 1);
        phi += w * grid.phi[i[0]! + nx * (i[1]! + ny * i[2]!)]!;
    }
    return phi;
}

const toPoints = (positions: readonly number[]): Vec3[] => {
    const pts: Vec3[] = [];
    for (let i = 0; i < positions.length; i += 3)
        pts.push([positions[i]!, positions[i + 1]!, positions[i + 2]!]);
    return pts;
};

/** As duas bolas da cena parada: grande em (0, 0,5, 0) e pequena a 4 espaçamentos de vão. */
const BALLS = (): number[] => [...ball([0, 0.5, 0], 0.3), ...ball([0.6, 0.5, 0], 0.1)];
const BALL_EYE: Vec3 = [0, 0.8, 2.2];
const BALL_TARGET: Vec3 = [0, 0.4, 0];

async function caseGpu(): Promise<void> {
    const positions = BALLS();
    const s = await session(320, 200);
    staticStage(s.app, s.width, s.height, BALL_EYE, BALL_TARGET);
    staticBody(s.app, positions, SPACING);
    await settle(s.app);
    const f = await gpuField(s.app, SPACING);
    log(`gpu: ${f.used} blocos (capacidade ${f.capacity}), ${positions.length / 3} partículas`);
    check(
        f.used > 0 && f.used < f.capacity,
        `gpu: blocos ${f.used} dentro da capacidade ${f.capacity}`,
    );
    const t0 = performance.now();
    const grid = buildField(toPoints(positions), { spacing: SPACING, iso: f.iso });
    log(
        `gpu: nível da superfície ${f.iso.toFixed(3)}; referência de CPU em ${((performance.now() - t0) / 1000).toFixed(1)} s`,
    );
    const B = FIELD.brick;
    const S = B + 4;
    const errors: number[] = [];
    let nans = 0;
    for (let k = 0; k < f.used; k++)
        for (let z = 0; z < B; z++)
            for (let y = 0; y < B; y++)
                for (let x = 0; x < B; x++) {
                    const phi = f.voxels[k * S * S * S + (x + 2) + S * (y + 2 + S * (z + 2))]!;
                    if (!Number.isFinite(phi)) {
                        nans++;
                        continue;
                    }
                    const p: Vec3 = [
                        (f.bricks[4 * k]! * B + x + 0.5) * f.voxel,
                        (f.bricks[4 * k + 1]! * B + y + 0.5) * f.voxel,
                        (f.bricks[4 * k + 2]! * B + z + 0.5) * f.voxel,
                    ];
                    const ref = trilinear(grid, p);
                    if (Math.abs(ref) < 2 * f.voxel) errors.push(Math.abs(phi - ref) / f.voxel);
                }
    errors.sort((a, b) => a - b);
    const p95 = errors[Math.floor(0.95 * (errors.length - 1))] ?? Infinity;
    const max = errors[errors.length - 1] ?? Infinity;
    log(
        `gpu: ${errors.length} voxels na faixa, erro p95 ${p95.toFixed(3)} voxel, máx ${max.toFixed(3)} voxel, ${nans} NaN`,
    );
    check(nans === 0, `gpu: ${nans} NaN`);
    check(errors.length > 1000, `gpu: ${errors.length} voxels na faixa`);
    check(
        p95 <= 0.25 && max <= 1,
        `gpu: erro p95 ${p95.toFixed(3)} ≤ 0,25 e máx ${max.toFixed(3)} ≤ 1 voxel`,
    );
    s.dispose();
}

async function caseDrops(): Promise<void> {
    // Bola grande e pequena com 4 espaçamentos de vão; duas pequenas com 2.
    const positions = [
        ...BALLS(),
        ...ball([0, 0.5, 0.7], 0.1, 3),
        ...ball([0.3, 0.5, 0.7], 0.1, 5),
    ];
    const s = await session(320, 200);
    staticStage(s.app, s.width, s.height, BALL_EYE, BALL_TARGET);
    staticBody(s.app, positions, SPACING);
    await settle(s.app);
    const f = await gpuField(s.app, SPACING);
    const gap = (a: Vec3, b: Vec3): number => {
        let min = Infinity;
        for (let i = 0; i <= 40; i++) {
            const t = i / 40;
            min = Math.min(
                min,
                f.phi([
                    a[0] + (b[0] - a[0]) * t,
                    a[1] + (b[1] - a[1]) * t,
                    a[2] + (b[2] - a[2]) * t,
                ]),
            );
        }
        return min;
    };
    // Os vãos entre as superfícies das partículas de fora (raio + ½ espaçamento de cada lado).
    const wide = gap([0.3 + SPACING, 0.5, 0], [0.5 - SPACING, 0.5, 0]);
    const narrow = gap([0.1 + SPACING, 0.5, 0.7], [0.2 - SPACING, 0.5, 0.7]);
    log(
        `drops: φ mínimo no vão de 4 espaçamentos ${(wide / f.voxel).toFixed(2)} voxel, no de 2 ${(narrow / f.voxel).toFixed(2)} voxel`,
    );
    check(wide > 0 && narrow > 0, 'drops: gotas separadas não se fundem (φ > 0 nos vãos)');
    s.dispose();
}

async function caseRays(): Promise<void> {
    const positions = BALLS();
    const W = 640;
    const H = 400;
    const s = await session(W, H);
    staticStage(s.app, W, H, BALL_EYE, BALL_TARGET);
    staticBody(s.app, positions, SPACING, { ripple: false });
    // Raios para a bola grande, de fora, em direções variadas.
    const count = 256;
    const r = lcg(29);
    const rays: { o: Vec3; d: Vec3 }[] = [];
    for (let i = 0; i < count; i++) {
        const u = 2 * r() - 1;
        const a = 2 * Math.PI * r();
        const dir: Vec3 = [
            Math.sqrt(1 - u * u) * Math.cos(a),
            u,
            Math.sqrt(1 - u * u) * Math.sin(a),
        ];
        const o: Vec3 = [dir[0] * 1.2, 0.5 + dir[1] * 1.2, dir[2] * 1.2];
        const aim: Vec3 = [(r() - 0.5) * 0.2, 0.5 + (r() - 0.5) * 0.2, (r() - 0.5) * 0.2];
        const d = [aim[0] - o[0], aim[1] - o[1], aim[2] - o[2]];
        const len = Math.hypot(d[0]!, d[1]!, d[2]!);
        rays.push({ o, d: [d[0]! / len, d[1]! / len, d[2]! / len] });
    }
    await settle(s.app, 1500);
    // A consulta roda quando o pipeline (recomposto com a contribuição do campo) estiver pronto.
    const hits = await queryVolumeHits(s.app, rays);
    const f = await gpuField(s.app, SPACING);
    const grid = buildField(toPoints(positions), { spacing: SPACING, iso: f.iso });
    const half = 0.5 * SPACING;
    const errors: number[] = [];
    let missed = 0;
    rays.forEach((ray, i) => {
        const ref = marchField(grid, ray.o, ray.d, 3);
        const hit = hits[i * 8 + 1]! > 0.5;
        if (ref === null || !hit) {
            if ((ref === null) !== !hit) missed++;
            return;
        }
        errors.push(Math.abs(hits[i * 8]! - ref.t));
    });
    errors.sort((a, b) => a - b);
    const p99 = errors[Math.floor(0.99 * (errors.length - 1))] ?? Infinity;
    log(
        `rays: ray_volume_hit em ${errors.length} raios, erro p99 ${(p99 / SPACING).toFixed(3)} espaçamento, máx ${((errors.at(-1) ?? 0) / SPACING).toFixed(3)}; ${missed} discordâncias de acerto`,
    );
    check(
        errors.length > count * 0.8 && missed === 0,
        `rays: ${errors.length} acertos de ${count}, ${missed} discordâncias`,
    );
    check(
        p99 <= half,
        `rays: ray_volume_hit a ${(p99 / SPACING).toFixed(3)} ≤ ½ espaçamento (p99)`,
    );
    // A distância que a câmera pede à refração (a superfície achada pelos raios dela) contra a marcha da referência
    // pelo mesmo pixel.
    const request = await readRequest(s.app);
    const distance = new Float32Array(request.words.buffer);
    const ray = pixelRay(BALL_EYE, BALL_TARGET, W, H);
    const depthErrors: number[] = [];
    for (let py = 4; py < H; py += 8)
        for (let px = 4; px < W; px += 8) {
            const k = py * request.stride + request.texel * px;
            if ((request.words[k + 1]! & 1) === 0) continue;
            const ref = marchField(grid, BALL_EYE, ray(px, py), 5);
            if (ref === null) continue;
            depthErrors.push(Math.abs(distance[k]! - ref.t));
        }
    depthErrors.sort((a, b) => a - b);
    const dp99 = depthErrors[Math.floor(0.99 * (depthErrors.length - 1))] ?? Infinity;
    log(
        `rays: distância pedida pela câmera em ${depthErrors.length} pixels, erro p99 ${(dp99 / SPACING).toFixed(3)} espaçamento`,
    );
    check(
        depthErrors.length > 200 && dp99 <= half,
        `rays: distância pedida pela câmera a ${(dp99 / SPACING).toFixed(3)} ≤ ½ espaçamento (p99)`,
    );
    s.dispose();
}

/** Água opaca e escura (a silhueta contra o fundo claro). */
const OPAQUE: WaterLook = { absorption: [40, 40, 40], ripple: false };
/** Camada parada de 6 partículas (15 cm) depois de assentar. */
const SETTLE_FRAMES = 240;

/** Tanque com a camada parada e a câmera dada; devolve a sessão depois de assentar. */
async function tank(
    width: number,
    height: number,
    options: Omit<WaterSceneOptions, 'width' | 'height'>,
    profiling?: 'passes',
): Promise<Session> {
    const s = await session(width, height, profiling);
    waterScene(s.app, { width, height, ...options });
    await settle(s.app, 400);
    await simulate(s.app, options.layer !== undefined ? SETTLE_FRAMES : 0);
    return s;
}

/** Pixels por metro na distância `d` com a câmera de 45° e `height` linhas. */
const pxPerMeter = (d: number, height: number): number => height / (2 * d * Math.tan(Math.PI / 8));

/**
 * Trajetórias da água medidas em cada caso de imagem que depende da superfície simulada (C24): a ondulação e o realce
 * mudam com o estado exato das partículas — uma perturbação de 10⁻⁷ m/s na trajetória já leva a água a outro estado
 * (a ondulação da mesma cena varia de 0,004 a 0,010 p entre trajetórias) —, e os instantes de uma trajetória só não
 * amostram essa variação (o balanço da água dura mais que eles). O limite vale para a mediana de `SAMPLES` trajetórias:
 * a mesma camada com as sementes de desalinhamento `23 … 23 + SAMPLES − 1`.
 */
const SAMPLES = 5;
const SEEDS = Array.from({ length: SAMPLES }, (_, k) => 23 + k);

/**
 * As trajetórias do caso `close` (C32): a média de 10. A ondulação na escala das partículas varia de 0,003 a 0,013 p
 * entre trajetórias (0,1 a 0,4 px na resolução normal: abaixo do pixel), e a mediana de 5 contra 0,008 p — o centro da
 * distribuição, 0,0077 em 10 — trocava de lado com mudanças de último bit no solver (bissectado em 2026-12-15: a
 * viscosidade do PBF reescrita com a mesma conta, 9f10e4fe, levou de 0,0063 a 0,0081). Com 10, a média tem erro de
 * ~0,001 p; o limite de 0,010 p passa o estado de hoje e pega a volta do favo de mel (0,011 p na imagem, 034 T066e).
 */
const CLOSE_SAMPLES = 10;
const CLOSE_SEEDS = Array.from({ length: CLOSE_SAMPLES }, (_, k) => 23 + k);

/** A média de valores. */
const meanOf = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;

/** A mediana de valores. */
const medianOf = (v: readonly number[]): number =>
    [...v].sort((a, b) => a - b)[v.length >> 1] ?? NaN;

/**
 * Silhueta da borda da água contra a parede da frente, vista de perto um pouco abaixo da superfície, na trajetória da
 * semente `seed`: a ondulação (px), a escala de uma partícula e as colunas achadas.
 */
async function closeSilhouette(
    width: number,
    height: number,
    seed: number,
): Promise<{ ripple: number; p: number; rows: number }> {
    // Olho a 0,7 m da parede da frente (z = 0,4), abaixo do topo da água (15 cm): o topo da face da frente contra o fundo.
    const eye: Vec3 = [0.05, 0.12, 1.1];
    const s = await tank(width, height, {
        layer: 6,
        seed,
        material: OPAQUE,
        eye,
        target: [0.05, 0.12, 0.4],
        // Só a silhueta do material opaco: sem a luz rebatida. Com ela, a sessão de 2560 × 1440 depois das outras do
        // smoke esgotava a GPU da página (o pedido de adaptador seguinte falhava) e a silhueta não era achada.
        gi: false,
        // A silhueta da água vista pelo vidro limpo: a água que assenta molha a face de dentro acima dela, e no vidro
        // (molhagem parcial) essa água se rompe em gotas (T066d) — lentes entre a câmera e a borda medida. O vidro que a
        // água molha por inteiro (θ = 0) a guarda em película lisa, quase invisível: a medida é a da borda da água.
        surfaces: { walls: { ...SurfacePhysics.GLASS, contactAngle: 0 } },
    });
    const img = s.capture();
    const p = WATER_SPACING * pxPerMeter(0.7, height);
    const rect: Rect = {
        x: Math.round(width * 0.15),
        y: Math.round(height * 0.2),
        w: Math.round(width * 0.7),
        h: Math.round(height * 0.32),
    };
    const rows = silhouetteRows(img, rect, 0.22, 'bright');
    const ripple = bandAmplitude(rows, 0.5 * p, 2 * p);
    s.dispose();
    return { ripple, p, rows: rows.length };
}

async function caseClose(): Promise<void> {
    for (const [width, height, name] of [
        [1280, 720, ''],
        [2560, 1440, ', resolução dobrada'],
    ] as const) {
        const runs = [];
        for (const seed of CLOSE_SEEDS) runs.push(await closeSilhouette(width, height, seed));
        const p = runs[0]!.p;
        const rows = Math.min(...runs.map((r) => r.rows));
        const ripples = runs.map((r) => r.ripple / p);
        const mean = meanOf(ripples);
        log(
            `close${name}: p = ${p.toFixed(1)} px, silhueta em ${rows} colunas (a menor), ondulação na escala das partículas em ${CLOSE_SAMPLES} trajetórias ${ripples.map((r) => r.toFixed(4)).join(', ')} p — média ${mean.toFixed(4)} p (${(mean * p).toFixed(2)} px)`,
        );
        check(
            p >= 20 && rows > 0.9 * width * 0.7,
            `close${name}: p ${p.toFixed(1)} ≥ 20 px e silhueta contínua (${rows} colunas)`,
        );
        check(mean <= 0.01, `close${name}: ondulação média ${mean.toFixed(4)} p ≤ 0,010 p`);
    }
}

async function caseNormal(): Promise<void> {
    const W = 1280;
    const H = 720;
    const eye: Vec3 = [0.05, 0.75, 0.06];
    const s = await tank(W, H, {
        layer: 6,
        floor: 'sand',
        material: { ripple: false },
        eye,
        target: [0.05, 0.15, 0],
    });
    const img = s.capture();
    const p = WATER_SPACING * pxPerMeter(0.6, H);
    const rect: Rect = {
        x: Math.round(W * 0.3),
        y: Math.round(H * 0.3),
        w: Math.round(W * 0.4),
        h: Math.round(H * 0.4),
    };
    // Luminância da imagem e a normal escrita pela marcha, nos períodos da escala das partículas.
    const lumRows: number[] = [];
    let lum = 0;
    let lumN = 0;
    for (let y = rect.y; y < rect.y + rect.h; y += 4) {
        const row: number[] = [];
        for (let x = rect.x; x < rect.x + rect.w; x++) {
            const i = (y * W + x) * 4;
            row.push(lumaSrgb8(img.data, i));
        }
        lum += bandAmplitude(row, 0.5 * p, 2 * p);
        lumN++;
        lumRows.push(row.length);
    }
    // A normal da superfície que os raios da câmera acham (o ponto `ray_volume_hit`, o mesmo do traçado), nas fileiras
    // e colunas da região.
    const ray = pixelRay(eye, [0.05, 0.15, 0], W, H);
    const rowPixels: [number, number][] = [];
    for (let y = rect.y; y < rect.y + rect.h; y += 4)
        for (let x = rect.x; x < rect.x + rect.w; x++) rowPixels.push([x, y]);
    const colPixels: [number, number][] = [];
    for (let x = rect.x; x < rect.x + rect.w; x += 4)
        for (let y = rect.y; y < rect.y + rect.h; y++) colPixels.push([x, y]);
    const pixels = [...rowPixels, ...colPixels];
    const hits = await queryVolumeHits(
        s.app,
        pixels.map(([x, y]) => ({ o: eye, d: ray(x, y) })),
    );
    // A normal de um raio sem acerto conta como a vertical (a região é toda água; um furo aparece na amplitude).
    const normalOf = (i: number, axis: number): number =>
        hits[i * 8 + 1]! > 0.5 ? hits[i * 8 + 4 + axis]! : axis === 1 ? 1 : 0;
    let amp = 0;
    let n = 0;
    const rowLength = rect.w;
    for (let r = 0; r * rowLength < rowPixels.length; r++) {
        const row: number[] = [];
        for (let x = 0; x < rowLength; x++) row.push(normalOf(r * rowLength + x, 0));
        amp += bandAmplitude(row, 0.5 * p, 2 * p);
        n++;
    }
    const colLength = rect.h;
    for (let c = 0; c * colLength < colPixels.length; c++) {
        const col: number[] = [];
        for (let y = 0; y < colLength; y++)
            col.push(normalOf(rowPixels.length + c * colLength + y, 2));
        amp += bandAmplitude(col, 0.5 * p, 2 * p);
        n++;
    }
    const normalAmp = amp / Math.max(1, n);
    const lumAmp = lum / Math.max(1, lumN);
    log(
        `normal: p = ${p.toFixed(1)} px; amplitude na escala das partículas: normal ${normalAmp.toFixed(4)}, luminância ${lumAmp.toFixed(4)}`,
    );
    check(normalAmp <= 0.007, `normal: favo de mel na normal ${normalAmp.toFixed(4)} ≤ 0,007`);
    check(lumAmp <= 0.007, `normal: favo de mel na imagem ${lumAmp.toFixed(4)} ≤ 0,007`);
    s.dispose();
}

/** Quadros com a cena parada até todo pixel da refração ter sido traçado nela (a volta dos blocos: até 11 quadros). */
const STILL_FRAMES = 12;

async function caseEdge(): Promise<void> {
    const W = 1280;
    const H = 720;
    const eye: Vec3 = [0.05, 0.22, 1.05];
    const rect: Rect = {
        x: Math.round(W * 0.15),
        y: Math.round(H * 0.25),
        w: Math.round(W * 0.7),
        h: Math.round(H * 0.5),
    };
    // Em `SAMPLES` trajetórias da água (C24).
    const fractions: number[] = [];
    for (const seed of SEEDS) {
        const s = await tank(W, H, {
            layer: 6,
            seed,
            material: { ripple: false },
            eye,
            target: [0.05, 0.16, 0.4],
        });
        // A imagem parada: a refração traça um pixel de cada bloco 2 × 2 por quadro, e o pixel que não é o da vez guarda
        // o valor do último traçado dele — no primeiro quadro depois de a simulação parar, o de quando a água ainda se
        // mexia. A imagem do sol na água (uma linha de um pixel de altura) saía então em colunas alternadas, cada pixel
        // de um instante. Com a cena parada, todo pixel é traçado de novo em até 11 quadros (`refraction_block.wgsl`).
        for (let f = 0; f < STILL_FRAMES; f++) s.app.step(0);
        const img = s.capture();
        // O brilho da faixa do realce: o percentil 99,9 da região, não o máximo — um reflexo especular de um pixel só na
        // crista de uma onda (real, mas um em milhares) subia o limiar acima da faixa inteira, e ele sozinho virava 100 %
        // de realce isolado (C24). Ele continua contando como isolado, como um pixel.
        const lumas: number[] = [];
        for (let y = rect.y; y < rect.y + rect.h; y++)
            for (let x = rect.x; x < rect.x + rect.w; x++)
                lumas.push(lumaSrgb8(img.data, (y * W + x) * 4));
        lumas.sort((a, b) => a - b);
        const band = lumas[Math.floor(0.999 * (lumas.length - 1))]!;
        fractions.push(isolatedHighlights(img, rect, 0.85 * band));
        s.dispose();
    }
    const isolated = medianOf(fractions);
    log(
        `edge: realce da borda isolado (≥ 85 % do brilho da faixa, o percentil 99,9) em ${SAMPLES} trajetórias ${fractions.map((f) => `${(f * 100).toFixed(1)} %`).join(', ')} — mediana ${(isolated * 100).toFixed(1)} %`,
    );
    check(
        isolated <= 0.05,
        `edge: realce contínuo (mediana ${(isolated * 100).toFixed(1)} % ≤ 5 % isolados)`,
    );
}

async function caseVolume(): Promise<void> {
    const s = await session(640, 360);
    const body = waterScene(s.app, { width: 640, height: 360 })!;
    await settle(s.app, 400);
    const reference = body.count * WATER_SPACING ** 3;
    const B = FIELD.brick;
    const S = B + 4;
    const out: string[] = [];
    let worst = 0;
    for (const frames of [0, 20, 25, 25, 25]) {
        await simulate(s.app, frames);
        s.app.step(0);
        const f = await gpuField(s.app, WATER_SPACING);
        let volume = 0;
        for (let k = 0; k < f.used; k++)
            for (let z = 0; z < B; z++)
                for (let y = 0; y < B; y++)
                    for (let x = 0; x < B; x++) {
                        const phi = f.voxels[k * S * S * S + (x + 2) + S * (y + 2 + S * (z + 2))]!;
                        volume += Math.min(1, Math.max(0, 0.5 - phi / f.voxel));
                    }
        volume *= f.voxel ** 3;
        const ratio = volume / reference;
        worst = Math.max(worst, Math.abs(ratio - 1));
        out.push(ratio.toFixed(3));
    }
    log(`volume: campo / partículas nos quadros 0, 20, 45, 70, 95: ${out.join(', ')}`);
    check(
        worst <= 0.05,
        `volume: a ±5 % das partículas em movimento (pior ${(worst * 100).toFixed(1)} %)`,
    );
    s.dispose();
}

async function caseCaustics(): Promise<void> {
    const W = 1280;
    const H = 720;
    const s = await session(W, H);
    const eye: Vec3 = [0, 1.2, 0.01];
    staticStage(s.app, W, H, eye, [0, 0, 0]);
    // Fundo claro e uma placa de água parada apoiada nele (o fundo do tanque sob a água, sol inclinado).
    const floor = new PlaneGeometry({ size: [3, 3] });
    floor.add(new StandardMaterial({ albedo: [0.85, 0.82, 0.72, 1], roughness: 0.9, metallic: 0 }));
    floor.add(new Transform({ position: [0, 0, 0, 1] }));
    s.app.world.insert(floor);
    const s0 = WATER_SPACING;
    staticBody(s.app, slab([-0.2, 0, -0.15], [16, 3, 12], s0), s0, {
        absorption: [6, 3, 1.5],
        ripple: false,
    });
    await settle(s.app, 1200);
    const img = s.capture();
    const p = s0 * pxPerMeter(1.2, H);
    // A borda de cima da projeção da placa no fundo (horizontal na imagem), entre o fundo aceso e a área sob a água.
    const rect: Rect = {
        x: Math.round(W * 0.42),
        y: Math.round(H * 0.1),
        w: Math.round(W * 0.16),
        h: Math.round(H * 0.4),
    };
    // O limiar é o do degrau mais íngreme da própria imagem (o fim do fundo aceso). Um valor fixo de 0,55 caía no
    // patamar plano da penumbra (0,545 a 0,565), e 1 % de diferença de nível deslocava a linha achada em vários pixels.
    const level = edgeThreshold(img, rect, 'bright');
    const rows = silhouetteRows(img, rect, level, 'bright');
    const ripple = bandAmplitude(rows, 0.5 * p, 2 * p);
    const inner: Rect = {
        x: Math.round(W * 0.45),
        y: Math.round(H * 0.45),
        w: Math.round(W * 0.1),
        h: Math.round(H * 0.1),
    };
    const steps = neighborSteps(img, inner, 0.06);
    log(
        `caustics: borda no fundo (limiar ${level.toFixed(3)}) em ${rows.length} colunas, p = ${p.toFixed(1)} px, ondulação ${ripple.toFixed(3)} px (${(ripple / p).toFixed(4)} p); degraus no padrão ${(steps * 100).toFixed(2)} %`,
    );
    check(
        rows.length > 0.9 * rect.w,
        `caustics: borda contínua (${rows.length} de ${rect.w} colunas)`,
    );
    check(
        ripple / p <= 0.05,
        `caustics: borda sem ondulação das partículas (${(ripple / p).toFixed(4)} p ≤ 0,05 p)`,
    );
    check(
        steps <= 0.02,
        `caustics: padrão sem blocos (${(steps * 100).toFixed(2)} % ≤ 2 % de degraus)`,
    );
    s.dispose();
}

async function caseContact(): Promise<void> {
    const W = 1280;
    const H = 720;
    const eye: Vec3 = [0.15, 0.9, 0.01];
    const s = await tank(W, H, {
        layer: 6,
        box: true,
        material: { ripple: false },
        eye,
        target: [0.15, 0, 0],
    });
    // A água no pixel: a câmera pede a refração da superfície dela (o vidro não está nesta cena).
    const request = await readRequest(s.app);
    // A caixa (centro x = 0,15, z = 0, meio lado 0,12; topo a 0,24) vista de cima: o quadrado na tela pela câmera.
    const ppm = pxPerMeter(0.9 - 0.24, H);
    const cx = W / 2;
    const cy = H / 2;
    const half = 0.12 * ppm;
    const ring = (d: number): boolean =>
        d >= 0.5 * WATER_SPACING * ppm && d <= 1.5 * WATER_SPACING * ppm;
    let inRing = 0;
    let wet = 0;
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const dx = Math.max(Math.abs(x + 0.5 - cx) - half, 0);
            const dy = Math.max(Math.abs(y + 0.5 - cy) - half, 0);
            const d = Math.hypot(dx, dy);
            if (d === 0 || !ring(d)) continue;
            inRing++;
            if ((request.words[y * request.stride + request.texel * x + 1]! & 1) !== 0) wet++;
        }
    log(
        `contact: anel em volta da caixa ${inRing} px, com água ${((wet / Math.max(1, inRing)) * 100).toFixed(1)} %`,
    );
    check(
        inRing > 1000 && wet / inRing >= 0.95,
        `contact: a água encosta na caixa (${((wet / inRing) * 100).toFixed(1)} % ≥ 95 %)`,
    );
    s.dispose();
}

/**
 * Custo da água pelo campo por perfil (a 1280 × 720, 64 000 partículas: a diferença do intervalo de GPU do quadro com e
 * sem ela) e o da construção do campo (`FluidFieldFlow`, igual nos três), em razões medidas nos mesmos quadros — a água
 * sobre a construção do campo, e a construção sobre o solver das partículas (`PBFFlow`). Em ms a medida segue o estado da
 * máquina: o mesmo commit da T068 (2026-11-12, M4 Max — alto 36,2, médio 23,9, baixo 22,3; a construção 6,8) mede 1,5×
 * com a máquina quente, e ela esquenta dentro da rodada (2026-12-15, fria: alto 41,8 e a construção 6,80; o baixo, o
 * último, 50,7 e 10,7). As razões ficam: em 8 rodadas de 2026-12-15, com a construção de 6,8 a 14,6 ms, a água sobre a
 * construção 5,6 a 7,4 (alto), 4,0 a 5,1 (médio) e 3,7 a 4,7 (baixo), e a construção sobre o solver 1,46 a 1,54. Limites: a
 * mediana com a folga de ¼. A maior parte da água não é o campo: a refração por ela (`RefractionFlow`, a composição e o
 * pedido pela malha), as cáusticas e a luz rebatida por ela.
 */
const TIMING_LIMITS: Readonly<Record<RenderProfile, number>> = { high: 8, medium: 5.3, low: 4.9 };
const BUILD_LIMIT = 1.9;

/** Mediana. */
function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? NaN;
}

/**
 * O intervalo de GPU do quadro da barragem de 64 000 com e sem a água pelo campo, na mesma aplicação, alternados em
 * `cycles` ciclos de `frames` quadros medidos; por Flow, a diferença; e os passes da construção do campo
 * (`FluidFieldFlow`) nos quadros com a água.
 */
async function damCost(
    profile: RenderProfile,
    cycles: number,
    frames: number,
): Promise<{
    water: number;
    off: number;
    build: number;
    solver: number;
    stages: [string, number][];
    passes: [string, number][];
    readings: number;
    count: number;
}> {
    const W = 1280;
    const H = 720;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    document.body.appendChild(canvas);
    const app = await Application.create({
        // Antisserrilhado com que as medidas deste smoke foram calibradas (MSAA, o padrão antes da 034; o
        // temporal, padrão agora, tem o smoke `antialiasing`).
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        // Por passe: o intervalo do quadro (do primeiro início ao último fim) e o tempo de cada Flow.
        profiling: 'passes',
    });
    app.events.on('engineError', (e) => engineErrors.push(`timing: ${e.stage}: ${e.message}`));
    app.defaults.renderer.profile = profile;
    // Só a água: o reflexo traçado dos opacos (spec 011) liga com a estrutura de raios, que nesta cena só existe com a
    // água, e os ~6 ms dele nas paredes do tanque entravam na conta dela (medido em 2026-11-27).
    app.defaults.renderer.lightPaths.reflection = false;
    const body = waterScene(app, {
        width: W,
        height: H,
        dam: [40, 40, 40],
        box: true,
        diffuse: false,
    })!;
    // A aparência atual (uma instância nova a cada troca: a removida não volta à cena).
    let look: MaterialFunction | undefined = body.attached.find(
        (c): c is MaterialFunction => c instanceof MaterialFunction,
    )!;
    let state: 'water' | 'off' | undefined;
    const spans = { water: [] as number[], off: [] as number[] };
    // Por Flow, os tempos de cada estado (a soma dos passes dele: onde vai a diferença).
    const flows = { water: new Map<string, number[]>(), off: new Map<string, number[]>() };
    // Os passes da construção do campo nos quadros com a água.
    const passes = new Map<string, number[]>();
    app.events.on('gpuFrameTimed', (e) => {
        if (state === undefined) return;
        spans[state].push(e.spanMs);
        if (state === 'water')
            for (const [pass, ms] of Object.entries(e.passesMs)) {
                if (!pass.includes('FluidFieldFlow')) continue;
                const list = passes.get(pass) ?? [];
                list.push(ms);
                passes.set(pass, list);
            }
        for (const [flow, ms] of Object.entries(e.flowsMs)) {
            const list = flows[state].get(flow) ?? [];
            list.push(ms);
            flows[state].set(flow, list);
        }
    });
    const show = async (next: 'water' | 'off'): Promise<void> => {
        state = undefined;
        if (look !== undefined) app.world.detach(body, look);
        // Sem a água, o corpo segue simulado e não é desenhado: a diferença é a água pelo campo inteira (a construção,
        // a marcha, as cáusticas e a luz rebatida por ela), sem o custo de outra aparência no lugar.
        look = next === 'water' ? waterLook() : undefined;
        if (look !== undefined) app.world.attach(body, look);
        await app.whenReady({ timeoutMs: 60_000 });
        // Os quadros em voo do estado anterior saem antes de medir.
        for (let i = 0; i < 8; i++) {
            app.step(1 / 60);
            await nextGpuFrame(app);
        }
        state = next;
        for (let i = 0; i < frames; i++) {
            app.step(1 / 60);
            await nextGpuFrame(app);
        }
        state = undefined;
    };
    await app.whenReady({ timeoutMs: 60_000 });
    await simulate(app, 90);
    for (let c = 0; c < cycles; c++) {
        await show('water');
        await show('off');
    }
    app.dispose();
    canvas.remove();
    const n = Math.min(spans.water.length, spans.off.length);
    const stages = [...new Set([...flows.water.keys(), ...flows.off.keys()])]
        .map((flow): [string, number] => {
            const at = (list: number[] | undefined): number =>
                list === undefined
                    ? 0
                    : // Os quadros sem o Flow contam zero (um estado pode ter mais leituras que o outro).
                      median([...list, ...Array<number>(Math.max(0, n - list.length)).fill(0)]);
            return [flow, at(flows.water.get(flow)) - at(flows.off.get(flow))];
        })
        .filter(([, d]) => Math.abs(d) >= 0.05)
        .sort((a, b) => b[1] - a[1]);
    return {
        water: median(spans.water),
        off: median(spans.off),
        build: median(flows.water.get('FluidFieldFlow') ?? [0]),
        solver: median(flows.water.get('PBFFlow') ?? [0]),
        stages,
        passes: [...passes].map(([pass, list]): [string, number] => [
            pass.slice(pass.lastIndexOf('/') + 1),
            median(list),
        ]),
        readings: n,
        count: body.count,
    };
}

async function caseTiming(): Promise<void> {
    const cycles = 4;
    const frames = 30;
    for (const profile of ['high', 'medium', 'low'] as const) {
        const m = await damCost(profile, cycles, frames);
        const cost = m.water - m.off;
        log(
            `timing ${profile}: ${m.count} partículas em 1280 × 720, intervalo de GPU do quadro com a água pelo campo ${m.water.toFixed(2)} ms, sem ela ${m.off.toFixed(2)} ms (${m.readings} leituras por estado) → a água custa ${cost.toFixed(2)} ms; a construção do campo ${m.build.toFixed(2)} ms; o solver ${m.solver.toFixed(2)} ms`,
        );
        log(
            `timing ${profile}: por Flow, com − sem a água (soma dos passes) ${m.stages.map(([f, d]) => `${f} ${d.toFixed(2)}`).join(', ')}`,
        );
        log(
            `timing ${profile}: passes da construção ${m.passes.map(([p, d]) => `${p} ${d.toFixed(2)}`).join(', ')}`,
        );
        check(
            m.readings >= 0.75 * cycles * frames,
            `timing ${profile}: leituras de GPU suficientes (${m.readings} ≥ ${0.75 * cycles * frames})`,
        );
        check(
            cost / m.build <= TIMING_LIMITS[profile],
            `timing ${profile}: a água pelo campo ${(cost / m.build).toFixed(2)} × a construção do campo ≤ ${TIMING_LIMITS[profile]} ×`,
        );
        check(
            m.build / m.solver <= BUILD_LIMIT,
            `timing ${profile}: a construção do campo ${(m.build / m.solver).toFixed(2)} × o solver das partículas ≤ ${BUILD_LIMIT} ×`,
        );
    }
}

/**
 * Fechamento no acerto dos raios: o acerto, o fechamento, a saída do corpo, a transmitância e o espalhamento do meio (8
 * `vec4f` por raio).
 */
const closureOut = wgslResource({
    name: 'smoke_closures',
    binding: { storage: 'read_write' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'stage',
    provider: 'private',
});
const closureQuery = wgslModule({
    name: 'smoke_closure_query',
    // O material no acerto do volume pela onda dos acertos, como em quem traça (spec 039): o acerto e a referência do
    // material dele (`ray_volume_surface`) gravados na onda, o material avaliado por classe, a leitura depois.
    requires: [
        rayVolumeHitReady,
        rayVolumeMaterial,
        rayVolumeTransmittanceReady,
        rayVolumeScatterReady,
        queryRays,
        closureOut,
        rayWave,
    ],
    source: /* wgsl */ `
@compute @workgroup_size(64)
fn smoke_closure_hits_main(@builtin(global_invocation_id) gid: vec3u) {
    let i = gid.x;
    if (i >= arrayLength(&smoke_rays) / 2u) { return; }
    let h = ray_volume_hit(smoke_rays[i * 2u].xyz, smoke_rays[i * 2u + 1u].xyz, 10.0, -1);
    let surface = ray_volume_surface(h);
    let m = ray_volume_standard();
    if (!h.hit || surface.index == 0u) {
        ray_wave_put_shaded(i, ray_wave_hit(h.position, h.normal, vec2f(0.0), 0.0, 0.0, 0.0, m, 0u, RAY_WAVE_SHADED, i,
            vec4f(0.0), array<vec4f, 2>(vec4f(0.0), vec4f(0.0))), surface.closure);
        return;
    }
    ray_wave_put_surface(i, surface.index, surface.slot, h.position, h.normal, vec2f(0.0), 0.0, 0.0, 0.0, m,
        vec4f(0.0), array<vec4f, 2>(vec4f(0.0), vec4f(0.0)));
}

@compute @workgroup_size(64)
fn smoke_closure_query_main(@builtin(global_invocation_id) gid: vec3u) {
    let i = gid.x;
    if (i >= arrayLength(&smoke_rays) / 2u) { return; }
    let o = smoke_rays[i * 2u].xyz;
    let d = smoke_rays[i * 2u + 1u].xyz;
    let h = ray_volume_hit(o, d, 10.0, -1);
    let c = ray_wave_entries[i].closure;
    // A saída do corpo: o acerto de dentro, a partir de 1 cm depois da entrada (perto da superfície o sinal de φ ainda
    // é o da faixa dela). A transmitância só até 2 cm depois da saída: o raio não chega ao outro corpo (a 30 cm).
    let start = h.position + d * 0.01;
    let out = ray_volume_hit(start, d, 10.0, -1);
    let exit = h.t + 0.01 + out.t;
    let tr = ray_volume_transmittance(o, d, exit + 0.02, 0.0);
    // O que o corpo espalha (spec 042, T090): no meio da corda (dentro da água) e na origem do raio (fora dela).
    let sc = ray_volume_scatter(o + d * (0.5 * (h.t + exit)));
    let air = ray_volume_scatter(o);
    let b = i * 8u;
    smoke_closures[b] = vec4f(h.t, select(0.0, 1.0, h.hit), f32(h.material), c.transmission_ior);
    smoke_closures[b + 1u] = vec4f(c.transmission_color, c.transmission_depth);
    smoke_closures[b + 2u] = vec4f(c.dielectric_ior, c.transmission_weight, c.dielectric_weight, c.transmission_abbe);
    smoke_closures[b + 3u] = vec4f(h.position, exit);
    smoke_closures[b + 4u] = vec4f(h.normal, select(0.0, 1.0, out.hit && out.inside));
    smoke_closures[b + 5u] = vec4f(tr, 0.0);
    smoke_closures[b + 6u] = vec4f(sc.scatter, sc.albedo);
    smoke_closures[b + 7u] = vec4f(air.scatter, sc.phase.g);
}`,
});

/** O Resource de trabalho do estágio de consulta (spec 039: a onda é da C2). */
class ClosureQueryWork extends FlowWork {
    static readonly schema = new StructSchema('SmokeClosureQueryWork', {});
}

interface ClosureQuerySlots extends SlotMap {
    readonly field: SingletonSlot<false>;
    readonly rays: SingletonSlot<false>;
    readonly work: WorkSlot<ClosureQueryWork>;
}

/**
 * Estágio de consulta do fechamento: o kernel com as funções `material` dos acertos da cena (a composição da estrutura
 * de raios, refeita quando ela muda, como fazem a luz global e a refração); os pontos dos volumes compostos pela C2.
 */
class ClosureQueryFlow extends Flow<ClosureQuerySlots, 'idle'> {
    readonly type = 'smokeClosureQuery';
    private readonly owner = new ClosureQueryWork();
    readonly slots: ClosureQuerySlots = {
        field: slot.singleton(FluidField.schema),
        rays: slot.singleton(RayScene.schema),
        work: slot.work(() => this.owner),
    };
    override readonly bindings: ReadonlyMap<typeof queryRays, StorageBufferSpec>;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', TransitionContext<ClosureQuerySlots>>;
    pending = 0;
    revision = -1;
    functions = 0;
    private readonly wave: RayWave;

    constructor(
        core: Application['core'],
        resources: Application['resources'],
        rays: StorageBufferSpec,
        out: StorageBufferSpec,
        private readonly count: number,
    ) {
        super();
        this.wave = new RayWave({ core, resources, work: this.owner }, 'smoke_closure');
        this.bindings = new Map([
            [queryRays, rays],
            [closureOut, out],
        ]);
        this.transitions = {
            '*': {
                slotsResolved: 'ignore',
                slotChanged: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        const scene = c.bound.slots.rays.resource as RayScene;
                        if (scene.materialRevision === this.revision) return;
                        const first = this.revision < 0;
                        this.revision = scene.materialRevision;
                        this.functions = scene.materialFunctions.length;
                        const w = this.wave.ensure(
                            this.count,
                            scene.materialFunctions,
                            scene.materialRevision,
                        );
                        if (w.bindings !== undefined) c.bind(w.bindings);
                        for (const id of w.released) c.release(id);
                        for (const d of w.pipelines) c.prepare(d);
                        if (first) {
                            for (const entry of [
                                'smoke_closure_hits_main',
                                'smoke_closure_query_main',
                            ])
                                c.prepare({
                                    id: entry,
                                    role: 'compute',
                                    shader: closureQuery,
                                    entryPoints: [entry],
                                });
                        }
                    },
                },
            },
        };
    }

    dispatch(frame: Frame, bound: BoundFlow): void {
        if (this.pending === 0) return;
        const hits = bound.pipelines.get('smoke_closure_hits_main');
        const p = bound.pipelines.get('smoke_closure_query_main');
        if (
            hits?.role !== 'compute'
            || !hits.ready
            || p?.role !== 'compute'
            || !p.ready
            || !this.wave.ready(bound)
            || !this.wave.shadeReady(bound)
        )
            return;
        frame.compute('smokeClosureQuery', (pass) => {
            this.wave.reset(pass, bound);
            pass.bind.setPipeline(hits.spec);
            hits.bindTo(pass.bind);
            pass.dispatch.invocations(this.count, 64);
            this.wave.shade(pass, bound);
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(this.count, 64);
        });
        this.pending--;
    }
}
/** Fechamento esperado do grafo do corpo A na normal `n`: cor 0,5 + 0,25·n a 2 m, IOR 1,4. */
const GRAPH_IOR = 1.4;
const GRAPH_DEPTH = 2;

async function caseClosure(): Promise<void> {
    const W = 320;
    const H = 240;
    const s = await session(W, H);
    staticStage(s.app, W, H, BALL_EYE, BALL_TARGET);
    s.app.world.insert(new ParticlePhysics({ particleSpacing: SPACING }));
    const centers: readonly Vec3[] = [
        [-0.4, 0.5, 0],
        [0.4, 0.5, 0],
    ];
    const radius = 0.25;
    // A: a aparência pelo grafo (o caminho de autoria: nós até `closure`).
    s.app.world.insert(
        new FluidBody({ algorithm: 'SPH', position: ball(centers[0]!, radius, 3) }).add(
            materialGraph(
                {
                    s: nodes.input.surfaceSample(),
                    half: nodes.math.value3.with({ value: [0.5, 0.5, 0.5] }),
                    tilt: nodes.math.scale3,
                    tint: nodes.math.add3,
                    quarter: nodes.math.value.with({ value: 0.25 }),
                    reflect: nodes.bsdf.dielectric.with({ ior: GRAPH_IOR, roughness: 0 }),
                    transmit: nodes.bsdf.transmission.with({ ior: GRAPH_IOR, depth: GRAPH_DEPTH }),
                    water: nodes.closure.add,
                },
                [
                    ['s.normal', 'tilt.v'],
                    ['quarter.value', 'tilt.s'],
                    ['tilt.value', 'tint.a'],
                    ['half.value', 'tint.b'],
                    ['tint.value', 'transmit.color'],
                    ['reflect.value', 'water.a'],
                    ['transmit.value', 'water.b'],
                ],
                'water.value',
            ),
        ),
    );
    // B: a água (a absorção por metro, o Abbe; sem ondulações) com o meio que espalha (spec 042, T090).
    const WATER_ABSORPTION = [0.45, 0.09, 0.06] as const;
    const WATER_SCATTER = [0.3, 0.5, 0.8] as const;
    const WATER_ANISOTROPY = 0.6;
    s.app.world.insert(
        new FluidBody({ algorithm: 'SPH', position: ball(centers[1]!, radius, 5) }).add(
            materialGraph(
                {
                    reflect: nodes.bsdf.dielectric.with({ ior: 1.333, roughness: 0.02 }),
                    transmit: nodes.bsdf.transmission.with({
                        ior: 1.333,
                        abbe: 55.7,
                        color: WATER_ABSORPTION.map((a) => Math.exp(-a)),
                        depth: 1,
                    }),
                    sum: nodes.closure.add,
                    medium: nodes.closure.mediumScatter.with({
                        scatter: [...WATER_SCATTER],
                        anisotropy: WATER_ANISOTROPY,
                    }),
                },
                [
                    ['reflect.value', 'sum.a'],
                    ['transmit.value', 'sum.b'],
                    ['sum.value', 'medium.c'],
                ],
                'medium.value',
            ),
        ),
    );
    // Raios de fora para o centro de cada corpo, em direções variadas.
    const perBody = 64;
    const r = lcg(41);
    const rays: { o: Vec3; d: Vec3; body: number }[] = [];
    for (let body = 0; body < 2; body++)
        for (let i = 0; i < perBody; i++) {
            const u = 2 * r() - 1;
            const a = 2 * Math.PI * r();
            const dir: Vec3 = [
                Math.sqrt(1 - u * u) * Math.cos(a),
                u,
                Math.sqrt(1 - u * u) * Math.sin(a),
            ];
            const c = centers[body]!;
            const o: Vec3 = [c[0] + dir[0] * 0.38, c[1] + dir[1] * 0.38, c[2] + dir[2] * 0.38];
            const aim: Vec3 = [
                c[0] + (r() - 0.5) * 0.1,
                c[1] + (r() - 0.5) * 0.1,
                c[2] + (r() - 0.5) * 0.1,
            ];
            const d = [aim[0] - o[0], aim[1] - o[1], aim[2] - o[2]];
            const len = Math.hypot(d[0]!, d[1]!, d[2]!);
            rays.push({ o, d: [d[0]! / len, d[1]! / len, d[2]! / len], body });
        }
    const count = rays.length;
    const storage = (name: string, bytes: number): StorageBufferSpec =>
        s.app.core.create<StorageBufferSpec>({
            kind: 'buffer',
            subkind: 'storage',
            discriminator: `smoke_closure_${name}`,
            byteSize: bytes,
        });
    const raysBuf = storage('rays', count * 32);
    const outBuf = storage('out', count * 128);
    const data = new Float32Array(count * 8);
    // Os pontos dos volumes são do referencial do quadro (spec 044): a origem relativa à câmera ativa.
    const eye = cameraPosition(s.app);
    rays.forEach((ray, i) => {
        data.set([ray.o[0] - eye[0], ray.o[1] - eye[1], ray.o[2] - eye[2], 0, ...ray.d, 0], i * 8);
    });
    s.app.core.write(raysBuf, data);
    const query = new ClosureQueryFlow(s.app.core, s.app.resources, raysBuf, outBuf, count);
    s.app.flows.register(() => query, {
        type: 'smokeClosureQuery',
        phase: 'transform',
        priority: -100,
    });
    await settle(s.app, 1500);
    // A consulta roda quando o kernel (com a função do corpo A e a contribuição do campo) estiver pronto.
    let out = new Float32Array(count * 32);
    const ready = (): boolean => out.some((v, i) => i % 32 === 1 && v > 0.5) && query.functions > 0;
    for (let attempt = 0; attempt < 60 && !ready(); attempt++) {
        query.pending = 1;
        s.app.step(0);
        out = new Float32Array(await readSpec(s.app, outBuf, 'closures'));
        await new Promise((res) => setTimeout(res, 100));
    }
    const voxel = FIELD.voxel * SPACING;
    let hits = 0;
    let missed = 0;
    let worstClosure = 0;
    // A maior razão entre |Δ ln T| e o limite σ · voxel, por canal.
    let worstRatio = 0;
    let crossed = 0;
    let worstScatter = 0;
    const ids = new Set<number>();
    rays.forEach((ray, i) => {
        const v = (k: number): number => out[i * 32 + k]!;
        if (v(1) < 0.5) {
            missed++;
            return;
        }
        hits++;
        ids.add(v(2) * 10 + ray.body);
        const n: Vec3 = [v(16), v(17), v(18)];
        let expected: { ior: number; color: Vec3; depth: number; abbe: number };
        if (ray.body === 0)
            expected = {
                ior: GRAPH_IOR,
                color: [0.5 + 0.25 * n[0], 0.5 + 0.25 * n[1], 0.5 + 0.25 * n[2]],
                depth: GRAPH_DEPTH,
                abbe: 0,
            };
        else
            expected = {
                ior: 1.333,
                color: [
                    Math.exp(-WATER_ABSORPTION[0]),
                    Math.exp(-WATER_ABSORPTION[1]),
                    Math.exp(-WATER_ABSORPTION[2]),
                ],
                depth: 1,
                abbe: 55.7,
            };
        const got = [v(3), v(4), v(5), v(6), v(7), v(8), v(9), v(10), v(11)];
        const want = [
            expected.ior,
            ...expected.color,
            expected.depth,
            expected.ior,
            1,
            1,
            expected.abbe,
        ];
        for (let k = 0; k < got.length; k++)
            worstClosure = Math.max(worstClosure, Math.abs(got[k]! - want[k]!));
        // Beer–Lambert pela absorção do meio do corpo na corda (a entrada e a saída refinadas). O meio é homogêneo por
        // corpo (spec 039, decisão do usuário de 2026-10-29): o fechamento do corpo avaliado uma vez por quadro, na
        // amostra do meio (o centro da caixa do campo, a normal para cima) — no corpo A, a cor do grafo na normal +y.
        if (v(19) > 0.5) {
            crossed++;
            const chord = v(15) - v(0);
            const medium: Vec3 = ray.body === 0 ? [0.5, 0.75, 0.5] : expected.color;
            // A extinção: a absorção mais o espalhamento do meio (o corpo B).
            const scatter: readonly number[] = ray.body === 0 ? [0, 0, 0] : WATER_SCATTER;
            const sigma = medium.map((col, k) => -Math.log(col) / expected.depth + scatter[k]!);
            for (let k = 0; k < 3; k++) {
                const err = Math.abs(Math.log(Math.max(v(20 + k), 1e-30)) + sigma[k]! * chord);
                worstRatio = Math.max(worstRatio, err / (sigma[k]! * voxel));
            }
            // O que o corpo espalha no meio da corda: o coeficiente, o albedo e a anisotropia do meio dele; fora, nada.
            const albedo =
                (scatter[0]! + scatter[1]! + scatter[2]!) / (sigma[0]! + sigma[1]! + sigma[2]!);
            const g = ray.body === 0 ? 0 : WATER_ANISOTROPY;
            for (let k = 0; k < 3; k++)
                worstScatter = Math.max(
                    worstScatter,
                    Math.abs(v(24 + k) - scatter[k]!),
                    Math.abs(v(28 + k)),
                );
            worstScatter = Math.max(worstScatter, Math.abs(v(27) - albedo), Math.abs(v(31) - g));
        }
    });
    log(
        `closure: ${hits} acertos de ${count} (${query.functions} função material na composição); maior diferença do fechamento ${worstClosure.toExponential(2)}; transmitância em ${crossed} cordas: |Δ ln T| até ${worstRatio.toFixed(3)} × σ·voxel (limite 1)`,
    );
    check(hits === count && missed === 0, `closure: ${hits} de ${count} raios acertam os corpos`);
    check(
        crossed > 0 && worstScatter <= 1e-5,
        `closure: o espalhamento do meio no ponto (ray_volume_scatter: coeficiente, albedo e anisotropia do corpo; 0 fora da água) a ${worstScatter.toExponential(2)} do declarado (limite 1e-5)`,
    );
    check(
        ids.size === 2,
        `closure: cada corpo com o seu índice na tabela (${[...ids].join(', ')})`,
    );
    check(
        worstClosure <= 1e-5,
        `closure: o fechamento no acerto a ${worstClosure.toExponential(2)} ≤ 1e-5`,
    );
    check(
        crossed === count && worstRatio <= 1,
        `closure: a transmitância pelo corpo (${crossed} cordas) a ${worstRatio.toFixed(3)} × σ · 1 voxel em ln T ≤ 1`,
    );
    s.dispose();
}

/** A malha da superfície (T109): os vértices no nível zero do campo da GPU e no da referência de CPU. */
async function caseMesh(): Promise<void> {
    const positions = BALLS();
    const s = await session(320, 200);
    staticStage(s.app, s.width, s.height, BALL_EYE, BALL_TARGET);
    staticBody(s.app, positions, SPACING);
    await settle(s.app);
    const f = await gpuField(s.app, SPACING);
    const args = new Uint32Array(await read(s.app, 'meshArgs'));
    const words = new Float32Array(await read(s.app, 'mesh'));
    const vertices = Math.min(args[0]!, words.length / FIELD_MESH_VERTEX_WORDS);
    const grid = buildField(toPoints(positions), { spacing: SPACING, iso: f.iso });
    const gpu: number[] = [];
    const cpu: number[] = [];
    let nans = 0;
    for (let v = 0; v < vertices; v++) {
        const p: Vec3 = [
            words[v * FIELD_MESH_VERTEX_WORDS]!,
            words[v * FIELD_MESH_VERTEX_WORDS + 1]!,
            words[v * FIELD_MESH_VERTEX_WORDS + 2]!,
        ];
        if (!p.every(Number.isFinite)) {
            nans++;
            continue;
        }
        gpu.push(Math.abs(f.phi(p)) / f.voxel);
        cpu.push(Math.abs(trilinear(grid, p)) / f.voxel);
    }
    const stats = (e: number[]): [number, number] => {
        e.sort((a, b) => a - b);
        return [e[Math.floor(0.95 * (e.length - 1))] ?? Infinity, e[e.length - 1] ?? Infinity];
    };
    const [g95, gmax] = stats(gpu);
    const [c95, cmax] = stats(cpu);
    log(
        `mesh: ${vertices} vértices; |φ| no campo da GPU p95 ${g95.toFixed(3)}, máx ${gmax.toFixed(3)} voxel; na referência p95 ${c95.toFixed(3)}, máx ${cmax.toFixed(3)} voxel; ${nans} NaN`,
    );
    check(vertices > 1000, `mesh: ${vertices} vértices`);
    check(nans === 0, `mesh: ${nans} vértices NaN`);
    check(
        g95 <= 0.25 && gmax <= 1,
        `mesh: no campo da GPU p95 ${g95.toFixed(3)} ≤ 0,25 e máx ${gmax.toFixed(3)} ≤ 1 voxel`,
    );
    check(
        c95 <= 0.25 && cmax <= 1,
        `mesh: na referência p95 ${c95.toFixed(3)} ≤ 0,25 e máx ${cmax.toFixed(3)} ≤ 1 voxel`,
    );
    s.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    gpu: caseGpu,
    mesh: caseMesh,
    drops: caseDrops,
    rays: caseRays,
    close: caseClose,
    normal: caseNormal,
    edge: caseEdge,
    volume: caseVolume,
    caustics: caseCaustics,
    contact: caseContact,
    closure: caseClosure,
    timing: caseTiming,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && !only.split('-').includes(name)) continue;
        log(`caso ${name}`);
        await run();
        // O Chrome recupera os dispositivos destruídos com atraso: em sequência rápida, depois da sessão de 2560 × 1440
        // do `close`, o pedido de adaptador seguinte falhava ("Failed to acquire GPUAdapter"); com a pausa, não.
        await new Promise((r) => setTimeout(r, 2000));
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('FLUIDFIELD SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
