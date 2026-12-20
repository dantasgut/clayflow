import { defineNode } from '../../../scene/graph/NodeDefinition';
import type { NodeDefinition } from '../../../scene/graph/NodeDefinition';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { color } from '../../gpu/shaders/math';
import { nodeImage } from '../../material/virtual/shaders';

// Nó da imagem virtual (spec 034, T060c). Referência: `material/virtual/reference/virtualTexture.ts` (`vtSample`).

/** A marca do nó que lê a imagem virtual: o grafo que o contém é relido quando as páginas ficam residentes. */
export const VIRTUAL_IMAGE_TAG = 'scene:virtualImage';

/**
 * A cor (luz linear) e a opacidade da `VirtualImage` de índice `image` nas `VirtualTextures` da cena, no uv `uv` (padrão
 * o da amostra), filtrada pelas derivadas do uv na tela (`duvdx`, `duvdy`; padrão as da amostra — no acerto de um raio,
 * as do cone): o nível pela pegada do pixel, a página residente mais fina a partir dele e a mistura entre dois níveis. A
 * página que faltava é pedida e chega em poucos quadros; até lá, a de um nível mais grosso. Depende de um recurso da cena
 * (as `VirtualTextures`): fica fora dos nós de ponto da biblioteca (`pointNodes`), com a referência e os testes próprios.
 */
const virtual = defineNode({
    name: 'image.virtual',
    inputs: { uv: 'vec2f', duvdx: 'vec2f', duvdy: 'vec2f' },
    outputs: { color: 'vec3f', alpha: 'f32' },
    defaults: { uv: 's.uv', duvdx: 's.duvdx', duvdy: 's.duvdy' },
    params: { image: { type: 'u32', default: 0 } },
    code: nodeImage,
    fn: 'node_image_virtual',
    // Lido numa regra de um grafo de geometria, o valor muda quando páginas ficam residentes (spec 049).
    tags: [VIRTUAL_IMAGE_TAG],
});

const views = new Map<string, NodeDefinition>();

/**
 * A imagem de uma vista do quadro (spec 044, US6): a cor (luz linear) do que a `View` de nome `name` apresentou no alvo
 * fora da tela dela — o retrovisor, o monitor —, no uv `uv` (padrão o da amostra; (0, 0) no canto de cima à esquerda),
 * com o filtro bilinear. O estágio que desenha quem usa o nó roda depois da vista lida (a ordem sai do grafo do
 * quadro). `encoded` (padrão 1): o alvo guarda a imagem na curva sRGB (os alvos de 8 bits) e o nó a decodifica; 0 lê
 * o valor como está (um alvo em ponto flutuante). Sem a vista na cena, o material espera. Um nó por nome de vista
 * (criado na primeira chamada); fica fora do registro da serialização dos grafos.
 */
function view(name: string): NodeDefinition {
    const known = views.get(name);
    if (known !== undefined) return known;
    const id = name.replace(/[^A-Za-z0-9_]/g, '_');
    const texture = wgslResource({
        name: `view_image_${id}`,
        binding: { texture: { sample: 'f32' } },
        frequency: 'frame',
        provider: { consumer: `view:${name}` },
    });
    const code = wgslModule({
        name: `node_image_view_${id}`,
        requires: [color, texture],
        source: `fn node_image_view_${id}(uv: vec2f, encoded: u32) -> vec3f {
    let size = vec2i(textureDimensions(view_image_${id}));
    let x = clamp(uv, vec2f(0.0), vec2f(1.0)) * vec2f(size) - 0.5;
    let base = vec2i(floor(x));
    let f = x - floor(x);
    let lo = clamp(base, vec2i(0), size - 1);
    let hi = clamp(base + 1, vec2i(0), size - 1);
    let a = textureLoad(view_image_${id}, lo, 0).rgb;
    let b = textureLoad(view_image_${id}, vec2i(hi.x, lo.y), 0).rgb;
    let c = textureLoad(view_image_${id}, vec2i(lo.x, hi.y), 0).rgb;
    let d = textureLoad(view_image_${id}, hi, 0).rgb;
    if (encoded != 0u) {
        // O filtro em luz linear: cada texel decodificado antes da mistura.
        return mix(mix(srgb_decode(a), srgb_decode(b), f.x), mix(srgb_decode(c), srgb_decode(d), f.x), f.y);
    }
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`,
    });
    const node = defineNode({
        name: `image.view:${name}`,
        inputs: { uv: 'vec2f' },
        outputs: { color: 'vec3f' },
        defaults: { uv: 's.uv' },
        params: { encoded: { type: 'u32', default: 1 } },
        code,
        fn: `node_image_view_${id}`,
    });
    views.set(name, node);
    return node;
}

/** Imagens nos materiais. */
export const image = { virtual, view } as const;
