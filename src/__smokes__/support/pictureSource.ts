// A fonte de uma imagem virtual dos smokes: o papel da aplicação (a original e os níveis que a GPU prepara; responde só
// com cópia de bytes aos pedidos do motor) e a imagem de teste (detalhe em todas as escalas).
import type { Application, VirtualTextures } from 'clayflow/web';
import type { VirtualTextureLevelPayload, VirtualTextureRequestPayload } from 'clayflow/web';
import { vtLevelSize, vtLevels } from '../../elements/material/virtual/reference/virtualTexture';
import { hash2 } from '../../elements/math/reference/random';

/** A imagem de teste: detalhe em todas as escalas (xadrez fino, faixas, um gradiente e ruído determinístico). */
export function picture(width: number, height: number): Uint8Array {
    const p = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            const checker = ((x >> 3) + (y >> 3)) & 1;
            const band = (Math.floor(x / 37) * 7 + Math.floor(y / 53) * 13) % 11;
            const n = hash2(x, y) >>> 27;
            p[o] = Math.min(255, 40 + checker * 120 + n);
            p[o + 1] = Math.min(255, Math.floor((x / width) * 200) + band * 5);
            p[o + 2] = Math.min(255, Math.floor((y / height) * 180) + (checker ? 0 : 60));
            p[o + 3] = 255;
        }
    return p;
}

/**
 * A fonte da imagem — o papel da aplicação (o arquivo, a rede ou a memória dela): a original e os níveis que a GPU
 * prepara e entrega. Responde aos pedidos do motor só com cópia dos bytes do retângulo (linhas inteiras ou trechos delas;
 * fora do nível, a volta ou a borda pelo endereçamento).
 */
export class PictureSource {
    readonly levels: (Uint8Array | undefined)[];
    private readonly received: number[];
    private readonly stop: (() => void)[] = [];

    constructor(
        private readonly app: Application,
        private readonly textures: VirtualTextures,
        private readonly index: number,
        private readonly width: number,
        private readonly height: number,
        original: Uint8Array,
    ) {
        const count = vtLevels(width, height);
        this.levels = Array.from({ length: count }, (_, l) => (l === 0 ? original : undefined));
        this.received = Array.from({ length: count }, () => 0);
        this.stop.push(
            app.events.on('virtualTextureRequest', (e) => {
                this.answer(e);
            }),
            app.events.on('virtualTextureLevel', (e) => {
                this.keep(e);
            }),
        );
    }

    /** A pirâmide inteira está guardada? */
    get complete(): boolean {
        return this.received.every((n, l) => {
            if (l === 0) return true;
            const [w, h] = vtLevelSize(this.width, this.height, l);
            return n >= w * h;
        });
    }

    dispose(): void {
        for (const off of this.stop) off();
    }

    /** Copia o retângulo pedido e responde. */
    private answer(e: VirtualTextureRequestPayload): void {
        if (e.textures !== this.textures || e.image !== this.index) return;
        const src = this.levels[e.level];
        if (src === undefined) return;
        const [lw, lh] = vtLevelSize(this.width, this.height, e.level);
        const out = new Uint8Array(e.width * e.height * 4);
        const wrap = (i: number, n: number): number =>
            e.wrap === 'repeat' ? ((i % n) + n) % n : Math.min(Math.max(i, 0), n - 1);
        for (let j = 0; j < e.height; j++) {
            const row = wrap(e.y + j, lh) * lw;
            let i = 0;
            while (i < e.width) {
                const x = e.x + i;
                const sx = wrap(x, lw);
                // Fora do nível com a borda presa: o texel da borda; senão, o trecho contíguo da linha.
                const n =
                    e.wrap === 'clamp' && (x < 0 || x >= lw) ? 1 : Math.min(e.width - i, lw - sx);
                out.set(src.subarray((row + sx) * 4, (row + sx + n) * 4), (j * e.width + i) * 4);
                i += n;
            }
        }
        this.app.events.emit('virtualTextureDelivery', {
            textures: this.textures,
            request: e.request,
            texels: out,
        });
    }

    /** Guarda um retângulo de um nível preparado pela GPU. */
    private keep(e: VirtualTextureLevelPayload): void {
        if (e.textures !== this.textures || e.image !== this.index) return;
        const [lw, lh] = vtLevelSize(this.width, this.height, e.level);
        const level = (this.levels[e.level] ??= new Uint8Array(lw * lh * 4));
        for (let j = 0; j < e.height; j++)
            level.set(
                e.texels.subarray(j * e.width * 4, (j + 1) * e.width * 4),
                ((e.y + j) * lw + e.x) * 4,
            );
        this.received[e.level]! += e.width * e.height;
    }
}
