import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, EnvironmentError } from './browser';
import { startServer } from './server';

/**
 * Executa smokes de navegador pelo servidor do bench:
 *
 *   npm run smoke -- <nome>[,<nome>…] [--dist] [--headless] [--timeout <s>] [--record] [--query <k=v&…>]
 *
 * Para cada smoke abre `smoke.html?name=<nome>` numa página nova do Chrome (WebGPU) e espera `SMOKE PASSED` ou
 * `FAIL:` no `#log`. `--dist` resolve `clayflow` para o build minificado (`dist/index.js`, gere antes com
 * `npm run build:lib`). `--record` abre a página com `?record=1`: smokes com fixture gravam o resultado em vez de
 * comparar. `--query` acrescenta parâmetros de diagnóstico à URL da página (ex.: `--query f32=1`). A página lê e grava fixtures (`src/__smokes__/fixtures/<nome>`) pelas funções expostas
 * `__smokeFixtureRead`/`__smokeFixtureWrite` (base64). Saída: 0 se todos passaram, 1 se algum falhou, 3 em erro de
 * ambiente.
 */

interface SmokeArgs {
    readonly names: readonly string[];
    readonly dist: boolean;
    readonly headless: boolean;
    readonly timeoutMs: number;
    readonly record: boolean;
    /** Parâmetros extras da URL da página (`--query`), sem `?`. */
    readonly query: string;
}

const PORT = 5181;
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../src/__smokes__/fixtures');

/** Caminho de uma fixture; só nomes simples (sem diretórios). */
function fixturePath(name: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.'))
        throw new Error(`nome de fixture inválido: ${name}`);
    return join(FIXTURES, name);
}

function parse(argv: readonly string[]): SmokeArgs {
    const names: string[] = [];
    let dist = false;
    let headless = false;
    let timeoutMs = 120_000;
    let record = false;
    let query = '';
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i] ?? '';
        if (a === '--dist') dist = true;
        else if (a === '--headless') headless = true;
        else if (a === '--record') record = true;
        else if (a === '--query') {
            query = argv[++i] ?? '';
            if (!/^[A-Za-z0-9_=&.,-]+$/.test(query)) throw new Error('--query espera k=v&k2=v2');
        } else if (a === '--timeout') {
            const v = Number(argv[++i]);
            if (!Number.isFinite(v) || v <= 0) throw new Error('--timeout espera segundos > 0');
            timeoutMs = v * 1000;
        } else if (a.startsWith('--')) throw new Error(`opção desconhecida: ${a}`);
        else names.push(...a.split(',').filter((n) => n.length > 0));
    }
    if (names.length === 0)
        throw new Error('informe ao menos um smoke (ex.: npm run smoke -- time)');
    return { names, dist, headless, timeoutMs, record, query };
}

async function main(): Promise<number> {
    const args = parse(process.argv.slice(2));
    let server;
    let launched;
    try {
        server = await startServer(PORT, { dist: args.dist });
        // `gc()` exposto: smokes de memória medem o heap retido, não o lixo ainda não coletado.
        launched = await launchBrowser(args.headless, ['--js-flags=--expose-gc']);
    } catch (e) {
        await server?.close();
        if (e instanceof EnvironmentError) {
            console.error(e.message);
            return 3;
        }
        throw e;
    }
    const failed: string[] = [];
    try {
        for (const name of args.names) {
            const context = await launched.browser.newContext({
                viewport: { width: 800, height: 600 },
            });
            await context.exposeFunction('__smokeFixtureRead', async (file: string) => {
                try {
                    return (await readFile(fixturePath(file))).toString('base64');
                } catch {
                    return null;
                }
            });
            await context.exposeFunction(
                '__smokeFixtureWrite',
                async (file: string, base64: string) => {
                    await mkdir(FIXTURES, { recursive: true });
                    await writeFile(fixturePath(file), Buffer.from(base64, 'base64'));
                },
            );
            const page = await context.newPage();
            // Erros do WebGPU que nenhum escopo capturou: o Chrome os escreve como aviso, com o contexto do Dawn
            // (`- While …`) — o smoke falha, mesmo que a página não ouça `engineError`.
            const gpuErrors: string[] = [];
            page.on('console', (msg) => {
                if (msg.type() === 'error') console.error(`  [console] ${msg.text()}`);
                else if (msg.type() === 'warning' && /\n\s*- While /.test(msg.text())) {
                    gpuErrors.push(msg.text());
                    console.error(`  [webgpu] ${msg.text()}`);
                }
            });
            page.on('pageerror', (err) => {
                console.error(`  [pageerror] ${err.message}`);
            });
            const started = Date.now();
            console.log(
                `▶ ${name}${args.dist ? ' (dist)' : ''}${args.record ? ' (gravação)' : ''}`,
            );
            await page.goto(
                `${server.url}smoke.html?name=${name}${args.record ? '&record=1' : ''}${args.query === '' ? '' : `&${args.query}`}`,
            );
            let text = '';
            let outcome: 'passed' | 'failed' | 'timeout' = 'timeout';
            while (Date.now() - started < args.timeoutMs) {
                // A leitura tem prazo próprio (30 s): a página ocupada além dele (uma compilação longa) não encerra
                // o smoke — vale o prazo total.
                text =
                    (await page
                        .locator('#log')
                        .textContent()
                        .catch(() => text)) ?? '';
                if (text.includes('FAIL:')) {
                    outcome = 'failed';
                    break;
                }
                if (text.includes('SMOKE PASSED')) {
                    outcome = 'passed';
                    break;
                }
                await page.waitForTimeout(250);
            }
            if (outcome === 'passed' && gpuErrors.length > 0) outcome = 'failed';
            const secs = ((Date.now() - started) / 1000).toFixed(1);
            for (const line of text.split('\n')) if (line.length > 0) console.log(`  ${line}`);
            if (gpuErrors.length > 0)
                console.log(
                    `  ${gpuErrors.length} erro(s) do WebGPU sem escopo (avisos do console)`,
                );
            console.log(`${outcome === 'passed' ? '✔' : '✘'} ${name}: ${outcome} em ${secs} s`);
            if (outcome !== 'passed') failed.push(name);
            // A página só fecha com o navegador parado: nada de fechar com compilação em curso (`quiesce`).
            while (!(await launched.quiesce()))
                console.warn(
                    'AVISO: o navegador continua trabalhando; a página fica aberta até ele parar.',
                );
            await context.close().catch(() => undefined);
        }
    } finally {
        await launched.shutdown();
        await server.close();
    }
    if (failed.length > 0) console.error(`Falharam: ${failed.join(', ')}`);
    return failed.length > 0 ? 1 : 0;
}

main().then(
    (code) => process.exit(code),
    (err: unknown) => {
        console.error(err instanceof Error ? err.message : err);
        process.exit(3);
    },
);
