import { execFile, spawn } from 'node:child_process';
import { chromium, type Browser } from 'playwright';

/** Erro de ambiente: o runner termina cedo com exit 3 (`contracts/cli.md`). */
export class EnvironmentError extends Error {
    override readonly name = 'EnvironmentError';
}

/**
 * Flags do Chrome: WebGPU, sem vsync nem limite de quadros (FPS comparável — R3) e sem
 * estrangular a página em segundo plano (rAF continua com a janela atrás de outras).
 */
export const CHROME_ARGS = [
    '--enable-unsafe-webgpu',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
] as const;

/**
 * Vigia destacado: se este processo morrer sem fechar o navegador (SIGKILL, tempo esgotado do terminal — nenhum
 * handler roda), mata o Chrome; o crashpad e os auxiliares saem com ele. Termina sozinho quando o Chrome fecha.
 * Sem isso, cada execução interrompida deixava um Chrome inteiro órfão segurando memória e GPU.
 */
function watchOwner(chromePid: number | undefined): void {
    if (chromePid === undefined || process.platform === 'win32') return;
    const owner = process.pid;
    const script =
        `while kill -0 ${owner} 2>/dev/null && kill -0 ${chromePid} 2>/dev/null; do sleep 1; done; `
        + `kill -0 ${owner} 2>/dev/null || kill -9 ${chromePid} 2>/dev/null`;
    spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
}

/** Saída de um comando, vazia se ele falhar (processo que já saiu, comando ausente na plataforma). */
function output(command: string, args: readonly string[]): Promise<string> {
    return new Promise((resolve) => {
        execFile(command, [...args], (_err, stdout) => {
            resolve(stdout);
        });
    });
}

/** O processo `root` e todos os descendentes dele (o processo de GPU, as abas). */
async function processTree(root: number): Promise<number[]> {
    const all = [root];
    // A lista cresce durante a iteração: os filhos de cada processo entram no fim dela.
    for (const parent of all) {
        const children = await output('pgrep', ['-P', String(parent)]);
        for (const pid of children.split('\n')) if (pid !== '') all.push(Number(pid));
    }
    return all;
}

/**
 * Soma do uso de CPU (%) da árvore do navegador e dos serviços de compilação de shaders do sistema (no macOS a
 * compilação do Metal roda neles, fora da árvore do Chrome).
 */
async function browserCpu(root: number): Promise<number> {
    const pids = await processTree(root);
    const compilers = await output('pgrep', ['-x', 'MTLCompilerService']);
    for (const pid of compilers.split('\n')) if (pid !== '') pids.push(Number(pid));
    const cpu = await output('ps', ['-o', 'pcpu=', '-p', pids.join(',')]);
    let sum = 0;
    for (const line of cpu.split('\n')) sum += Number(line.replace(',', '.')) || 0;
    return sum;
}

/** Uso de CPU abaixo do qual o navegador conta como parado, e por quantas amostras seguidas (uma a cada 2 s). */
const IDLE_CPU = 10;
const IDLE_SAMPLES = 4;

/** Navegador conectado + encerramento garantido do processo. */
export interface LaunchedBrowser {
    readonly browser: Browser;
    /**
     * Espera o navegador parar de trabalhar (as compilações de pipeline em curso acabarem), até `ms`. Fechar a página
     * ou o navegador com compilações em curso deixou a memória de GPU presa no sistema, sem dono, e travou o servidor
     * de janelas (2026-12-16, duas vezes): a página só é fechada depois desta espera. `false` se o prazo venceu.
     */
    quiesce(ms?: number): Promise<boolean>;
    /**
     * Fecha o navegador só depois de ele parar de trabalhar (repete `quiesce` sem prazo); se não fechar em `ms` (ex.: aba que caiu por falta de memória), pede o
     * término e, só se nem assim sair, mata a árvore de processos.
     */
    shutdown(ms?: number): Promise<void>;
}

/**
 * Abre o Chrome instalado na máquina (Playwright não baixa navegadores). `extraArgs` acrescenta argumentos (ex.: os
 * smokes expõem `gc()` para medir memória retida).
 */
export async function launchBrowser(
    headless: boolean,
    extraArgs: readonly string[] = [],
): Promise<LaunchedBrowser> {
    let server: Awaited<ReturnType<typeof chromium.launchServer>>;
    try {
        server = await chromium.launchServer({
            channel: 'chrome',
            headless,
            args: [...CHROME_ARGS, ...extraArgs],
        });
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        throw new EnvironmentError(
            `Chrome não encontrado ou não pôde ser aberto (${message.split('\n')[0] ?? ''}). `
                + 'Instale o Google Chrome estável — o harness usa o Chrome da máquina (channel: chrome).',
        );
    }
    watchOwner(server.process().pid);
    const browser = await chromium.connect(server.wsEndpoint());
    const pid = server.process().pid;
    const quiesce = async (ms = 600_000): Promise<boolean> => {
        if (pid === undefined || process.platform === 'win32') return true;
        const deadline = Date.now() + ms;
        let idle = 0;
        let warned = false;
        while (Date.now() < deadline) {
            idle = (await browserCpu(pid)) < IDLE_CPU ? idle + 1 : 0;
            if (idle >= IDLE_SAMPLES) return true;
            if (idle === 0 && !warned) {
                warned = true;
                console.warn(
                    '  o navegador ainda trabalha (compilações em curso): esperando antes de fechar…',
                );
            }
            await new Promise((resolve) => setTimeout(resolve, 2000));
        }
        console.warn('AVISO: o navegador não parou de trabalhar no prazo da espera.');
        return false;
    };
    return {
        browser,
        quiesce,
        async shutdown(ms = 120_000) {
            // Sem prazo: fechar com compilação em curso é o que prende a memória de GPU. Enquanto o navegador não
            // parar, o executor fica vivo e avisa a cada volta — quem decide encerrar é a pessoa.
            while (!(await quiesce())) {
                console.warn(
                    'AVISO: o navegador continua trabalhando; não será fechado enquanto não parar.',
                );
            }
            let timer: ReturnType<typeof setTimeout> | undefined;
            const closed = await Promise.race([
                browser.close().then(
                    () => server.close().then(() => true),
                    () => false,
                ),
                new Promise<boolean>((resolve) => {
                    timer = setTimeout(() => {
                        resolve(false);
                    }, ms);
                }),
            ]);
            clearTimeout(timer);
            if (!closed) {
                console.warn('AVISO: navegador não fechou — pedindo o término do processo.');
                // `server.kill()` também pendura com a aba caída: sinal direto no processo. Primeiro o término
                // pedido (o Chrome libera a GPU ao sair); o SIGKILL só se ele não sair em 60 s.
                const child = server.process();
                child.kill('SIGTERM');
                const exited = await new Promise<boolean>((resolve) => {
                    const t = setTimeout(() => {
                        resolve(false);
                    }, 60_000);
                    child.once('exit', () => {
                        clearTimeout(t);
                        resolve(true);
                    });
                });
                if (!exited) {
                    console.warn(
                        'AVISO: o navegador não saiu em 60 s — SIGKILL (a memória de GPU pode ficar presa).',
                    );
                    child.kill('SIGKILL');
                }
            }
        },
    };
}
