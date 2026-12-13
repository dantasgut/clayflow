// Spec 004 — Smoke dos contatos compactados do LCP (SC-013).
//
// Valida na GPU real pilhas de esferas e caixas (colunas em grade, camadas sobrepostas) soltas dentro de um recinto
// estático (chão e quatro paredes), com 1 000 e com 10 000 corpos. Após 12 s simulados:
//   - nenhum corpo atravessa o chão (ponto mais baixo ≥ topo do chão − folga − 1 cm) nem sai do recinto;
//   - repouso: ≥ 99 % dos corpos abaixo de 0,05 m/s (limiar de sono) e velocidade média < 0,01 m/s — numa pilha de
//     milhares de corpos sempre resta algum se acomodando nas bordas (o monte de esferas ainda desliza aos 12 s: uma
//     esfera que desce dele rola a até 1–2 m/s);
//   - sem explosão: nenhum corpo acima da velocidade de queda livre da altura do monte no começo, √(2·g·H) — a energia
//     não vem de outro lugar;
//   - nenhum contato acima da capacidade.
// Registra o tempo de GPU por quadro (quadro sincronizado por leitura de volta).
//
// Para rodar: `npm run smoke -- rigidContacts` (servidor do bench). Resultado: `RIGIDCONTACTS SMOKE PASSED` ou `FAIL`.
import { Application, createScene, LCPSchema } from 'clayflow/web';
import type { StagingBufferSpec } from 'clayflow/web';
import {
    BOX_HALF,
    buildRigidPile,
    ENCLOSURE_BODIES,
    GROUND_HALF,
    RADIUS,
} from './support/rigidPile';

/** f32 por corpo no pool (RigidBody: pos(0) vel(4) ...; o tamanho pelo schema — spec 044 acrescentou o bloco). */
const BODY_STRIDE_F32 = LCPSchema.stride / 4;
const SLOP = 0.005;
const SIM_SECONDS = 12;
const REST_SPEED = 0.05;
const REST_FRACTION = 0.99;
const MEAN_SPEED = 0.01;

function log(msg: string): void {
    console.log(`[rigidContacts] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

/** Ponto mais baixo do corpo: esfera pelo raio; caixa pelo canto mais baixo (rotação no quatérnio em f32 12..15). */
/**
 * O ponto mais baixo do corpo do slot `slot`. A forma não está no registro do corpo (é do colisor): a pilha alterna
 * esferas e caixas na ordem de inserção, depois do chão e das quatro paredes (`buildRigidPile`).
 */
function lowestPoint(pool: Float32Array, slot: number): number {
    const base = slot * BODY_STRIDE_F32;
    const y = pool[base + 1]!;
    if ((slot - ENCLOSURE_BODIES) % 2 === 0) return y - RADIUS;
    const [qx, qy, qz, qw] = [
        pool[base + 12]!,
        pool[base + 13]!,
        pool[base + 14]!,
        pool[base + 15]!,
    ];
    // Linha y da matriz de rotação: extensão vertical da caixa = Σ |R_yk| · h_k.
    const ry = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
    return y - (Math.abs(ry[0]!) + Math.abs(ry[1]!) + Math.abs(ry[2]!)) * BOX_HALF;
}

async function readPool(app: Application): Promise<Float32Array> {
    const pool = app.resources.poolBufferSpec('LCPSchema')!;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `rigid_contacts_staging_${pool.byteSize}_${app.time.frame}`,
        byteSize: pool.byteSize,
    });
    app.core.record('rigid-contacts-readback', (frame) => {
        frame.copy(pool, staging, pool.byteSize);
    });
    app.core.submit();
    const data = new Float32Array(await app.core.readback(staging));
    app.core.destroy(staging);
    return data;
}

async function scenario(count: number, failures: string[]): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        // Antisserrilhado com que as medidas deste smoke foram calibradas (MSAA, o padrão antes da 034; o
        // temporal, padrão agora, tem o smoke `antialiasing`).
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
        originalWarn(...args);
    };
    let engineErrors = 0;
    app.events.on('engineError', (e) => {
        engineErrors++;
        if (engineErrors <= 3) log(`!! engineError: ${e.message}`);
    });
    buildRigidPile(app, count);

    // Tempo de GPU por quadro: 4 quadros sincronizados por leitura de volta.
    app.step(1 / 60, 2);
    // A altura do monte no começo: nenhum corpo pode passar da velocidade de queda livre dela (a energia não vem de
    // outro lugar).
    const start = await readPool(app);
    let top = 0;
    for (let slot = 0; slot < app.resources.poolCount('LCPSchema'); slot++)
        if (start[slot * BODY_STRIDE_F32 + 3] !== 0)
            top = Math.max(top, start[slot * BODY_STRIDE_F32 + 1]!);
    const fall = Math.sqrt(2 * 9.81 * top);
    const gpuTimes: number[] = [];
    for (let i = 0; i < 4; i++) {
        const t0 = performance.now();
        app.step(1 / 60);
        await readPool(app);
        gpuTimes.push(performance.now() - t0);
    }
    // Restante da simulação, aguardando a GPU a cada 30 quadros (não acumula trabalho sem limite).
    const remaining = SIM_SECONDS * 60 - 6;
    for (let done = 0; done < remaining; done += 30) {
        app.step(1 / 60, Math.min(30, remaining - done));
        await readPool(app);
    }
    const pool = await readPool(app);
    const bodies = app.resources.poolCount('LCPSchema');
    let lowest = Infinity;
    let fastest = 0;
    let resting = 0;
    let speedSum = 0;
    let dynamic = 0;
    let through = 0;
    let escaped = 0;
    for (let slot = 0; slot < bodies; slot++) {
        const base = slot * BODY_STRIDE_F32;
        if (pool[base + 3] === 0) continue; // recinto estático (inv_mass 0)
        const bottom = lowestPoint(pool, slot);
        lowest = Math.min(lowest, bottom);
        if (bottom < -(SLOP + 0.01)) through++;
        if (Math.max(Math.abs(pool[base]!), Math.abs(pool[base + 2]!)) > GROUND_HALF) escaped++;
        const speed = Math.hypot(pool[base + 4]!, pool[base + 5]!, pool[base + 6]!);
        fastest = Math.max(fastest, speed);
        speedSum += speed;
        dynamic++;
        if (speed < REST_SPEED) resting++;
    }
    const overflow = warnings.filter((w) => w.includes('acima da capacidade'));
    const gpuMean = gpuTimes.reduce((a, b) => a + b, 0) / gpuTimes.length;
    const restFraction = resting / Math.max(1, dynamic);
    const meanSpeed = speedSum / Math.max(1, dynamic);
    log(
        `${count} corpos: GPU+CPU por quadro ${gpuMean.toFixed(1)} ms; após ${SIM_SECONDS} s: base mais baixa `
            + `${lowest.toFixed(4)} m, ${through} abaixo do chão, ${escaped} fora do recinto, `
            + `${(restFraction * 100).toFixed(2)} % em repouso, velocidade média ${meanSpeed.toFixed(4)} m/s, `
            + `máxima ${fastest.toFixed(4)} m/s, memória ${(app.core.memoryUsage().totalBytes / 1048576).toFixed(1)} MiB`,
    );
    if (through > 0)
        failures.push(
            `${count}: ${through} corpos atravessaram o chão (base mais baixa ${lowest})`,
        );
    if (!(restFraction >= REST_FRACTION))
        failures.push(`${count}: só ${(restFraction * 100).toFixed(2)} % dos corpos em repouso`);
    if (!(meanSpeed < MEAN_SPEED))
        failures.push(`${count}: velocidade média ${meanSpeed} m/s — corpos não repousaram`);
    if (!(fastest < fall))
        failures.push(
            `${count}: corpo a ${fastest} m/s, acima da queda livre do alto do monte (${fall.toFixed(2)} m/s) — explosão do solver`,
        );
    if (escaped > 0) failures.push(`${count}: ${escaped} corpos saíram do recinto`);
    if (overflow.length > 0) failures.push(`${count}: excedente de contatos — ${overflow[0]}`);
    if (engineErrors > 0) failures.push(`${count}: engineErrors=${engineErrors}`);
    console.warn = originalWarn;
    app.dispose();
}

async function main(): Promise<void> {
    const failures: string[] = [];
    await scenario(1000, failures);
    await scenario(10_000, failures);
    if (failures.length > 0) {
        for (const f of failures) log(`  ✗ ${f}`);
        throw new Error(`${failures.length} verificações falharam`);
    }
    log('RIGIDCONTACTS SMOKE PASSED');
}

main().catch((err: unknown) => {
    console.error('[rigidContacts] FATAL:', err);
    const msg = err instanceof Error ? err.message : String(err);
    log(`FAIL: ${msg}`);
});
