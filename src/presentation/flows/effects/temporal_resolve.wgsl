// Resolução temporal (spec 034, R3): a cor da cena deste quadro (com a amostra deslocada dentro do pixel) somada ao
// histórico reprojetado. A posição do ponto do pixel no quadro anterior vem do vetor de movimento do objeto (passe de
// movimento do forward) ou, no fundo, da câmera; o histórico é lido com Catmull–Rom (5 leituras bilineares). Desoclusão
// (a distância à câmera guardada no quadro anterior difere em mais de 5 % — parado, mais o quanto ela muda num pixel
// em volta),
// corte de câmera, primeiro quadro e ponto
// que sai da tela recomeçam o histórico. Parado na tela, sem recorte: o detalhe menor que o pixel converge para a
// integral do pixel. Perto de movimento, a caixa da variância da vizinhança 3 × 3 recorta o histórico, e o quadro atual
// entra reconstruído das amostras vizinhas. Média exponencial na radiância linear, sem viés. No modo de acumulação, média
// uniforme dos quadros desde o corte, sem recorte (a referência de imagem parada). O alfa guarda quantos quadros o
// histórico tem. Parado, a luz direta que chega ao ponto (o alvo da luz da cena: a radiância sobre a refletância, sem a
// textura) comparada à do quadro anterior separa a mudança de iluminação — a sombra ou a luz que passa sobre a superfície
// parada — do detalhe menor que o pixel: o histórico é reiluminado pela razão da luz total e tratado como em movimento
// (no fundo, cuja luz é a radiância dele, só reiluminado). Onde a luz direta é suave em volta do pixel, a acumulada segue
// a do centro dele quadro a quadro (a luz que muda devagar não fica para trás).
// A máscara reativa (`taa_reactive`, no modo temporal) marca onde o que o pixel mostra mudou sem que o vetor de movimento
// o leve até lá: acima de ¾ (o conteúdo visto pelo vidro, cuja imagem a lente desloca e inverte; o fundo que o disco do
// sol acabou de deixar, spec 041) o histórico recomeça; entre ¼ e ¾ (o disco do sol de agora) ele é tratado como em movimento — recortado pela caixa da
// vizinhança, o quadro novo entrando depressa — sem recomeçar.
// Requer: fullscreen, CameraMatrices (cameras), taa_params, src_tex (cor), taa_light (r direta, g total), taa_history,
// taa_history_distance, taa_history_light, taa_depth, taa_motion, taa_reactive, src_smp.

const TAA_ACCUMULATE: u32 = 3u;
/** A distância do fundo (m): o longe da projeção é infinito (spec 044); o histórico guarda esta, além de qualquer cena. */
const TAA_BACKGROUND_DISTANCE: f32 = 1.0e9;
/**
 * Peso mínimo do quadro novo no modo temporal: parado, 256 quadros de memória (quatro voltas da sequência de 64
 * posições da amostra; a média de n quadros até lá); em movimento, ≈ 10 (responde rápido ao que muda). Com 64, cada
 * amostra pesava 1/64 no pixel: numa faceta de gema, onde uma amostra pode ser cem vezes mais clara que a média, 1,2 %
 * dos pixels mudavam mais de 2 % de um quadro para o outro com tudo parado (`gems-still`); com 256, 0,07 a 0,15 %.
 */
const TAA_MIN_ALPHA_STILL: f32 = 1.0 / 256.0;
const TAA_MIN_ALPHA_MOVING: f32 = 0.25;
/**
 * Onde só a luz mudou (a marca reativa da refração entre ¼ e 0,45: nada andou na tela, e cada pixel tem uma amostra
 * nova por quadro): o peso mínimo do quadro novo e a largura da caixa do recorte. O histórico de ~8 quadros é o tempo
 * em que o padrão das faíscas muda por inteiro com as luzes a 0,5° por quadro; com o de 4 (`TAA_MIN_ALPHA_MOVING`) a
 * imagem de poucas amostras saía mais escura que a integrada. Medido no `lights-turning` (2026-12-09): de 0,09 a 0,18
 * e de 1 a 2 σ, 2,6–2,75 % contra a cena parada (3,13 % com 0,25 e 1 σ).
 */
const TAA_MIN_ALPHA_LIT: f32 = 0.125;
const TAA_GAMMA_LIT: f32 = 1.5;
/**
 * Onde só a luz mudou e o conteúdo é suave (o desvio-padrão do brilho na vizinhança 3 × 3 abaixo de
 * `TAA_LIT_CONTRAST_LOW` do brilho médio; inteiro até `TAA_LIT_CONTRAST_HIGH`, as facetas com faíscas): não há detalhe
 * menor que o pixel a integrar, e o quadro novo entra com este peso — a penumbra que anda vista pelo vidro ficava ~2
 * quadros atrás com o peso das faíscas. Medido no `lights-turning-glass` (2026-12-19): o quadrante da sombra que sai,
 * de 4,1–5,3 % para 2,5–2,6 % contra a cena parada; com 0,25 no lugar de 0,5, 3,5 %; com a faixa em 0,25–0,75, 3,3 %.
 */
const TAA_MIN_ALPHA_LIT_SMOOTH: f32 = 0.5;
const TAA_LIT_CONTRAST_LOW: f32 = 0.5;
const TAA_LIT_CONTRAST_HIGH: f32 = 1.0;
/** Largura da caixa da variância (desvios-padrão) com o ponto em movimento na tela. */
const TAA_GAMMA_MOVING: f32 = 1.0;
/**
 * Piso da caixa (fração do brilho médio da vizinhança): num eixo sem variância (a croma de uma região cinza), o
 * arredondamento do histórico não pode bastar para recortá-lo inteiro para a média.
 */
const TAA_CLIP_FLOOR: f32 = 0.01;
/**
 * Em movimento, o quadro atual entra reconstruído das amostras 3 × 3 (cada uma no seu ponto deslocado), pesadas por
 * uma gaussiana da distância ao centro do pixel (ajuste da Blackman–Harris de raio 1,5 px): o histórico curto não
 * integra o serrilhado de uma amostra pontual.
 */
const TAA_FILTER_SHARPNESS: f32 = 4.0;
/**
 * Mudança de iluminação: a luz que chegava ao pixel no quadro anterior fora da faixa da vizinhança 3 × 3 de agora por
 * mais que esta fração (o dobro: inteira). Abaixo, a variação da amostra deslocada numa penumbra ou numa aresta.
 */
const TAA_LIGHT_CHANGE: f32 = 0.1;
/**
 * Folga (fração) da faixa da luz da vizinhança 3 × 3 dentro da qual a luz acumulada fica como está: a variação de uma
 * amostra deslocada que as nove de agora não pegam (um detalhe de luz menor que o pixel). Fora dela, o histórico é
 * reiluminado continuamente até a borda da faixa.
 */
const TAA_LIGHT_TOLERANCE: f32 = 0.02;
/**
 * A luz direta é suave em volta do pixel quando a média de cada par de vizinhos opostos difere da do centro em menos
 * que `TAA_LIGHT_BEND_LOW` dela (nada a partir de `TAA_LIGHT_BEND_HIGH`): um gradiente, sem borda de sombra nem detalhe
 * menor que o pixel (e a rampa não é íngreme, `TAA_LIGHT_SLOPE_LOW`). Ali a luz direta acumulada segue a do centro do pixel — a da amostra levada de volta pelo
 * gradiente —, e não só até a borda da faixa da vizinhança: sob uma luz pontual a faixa 3 × 3 já tem ±1–2 % só do
 * gradiente, e com a folga a luz acumulada ficava até 4 % atrás da luz que muda devagar (o chão sob a lâmpada que gira
 * 2,5–3 % mais claro que parado, `lights-turning-glass`; agora 0,1 %).
 */
const TAA_LIGHT_BEND_LOW: f32 = 0.005;
const TAA_LIGHT_BEND_HIGH: f32 = 0.02;
/**
 * E a rampa da luz direta não é íngreme: a soma dos gradientes por pixel abaixo desta fração dela (nada a partir da
 * segunda). O gradiente de uma luz pontual sobre o chão fica em 1–3 % por pixel; a penumbra de uma sombra, em 10–50 %.
 */
const TAA_LIGHT_SLOPE_LOW: f32 = 0.05;
const TAA_LIGHT_SLOPE_HIGH: f32 = 0.1;
/**
 * Diferença mínima (fração) entre a luz direta acumulada e a do centro para segui-la: abaixo de alguns passos da
 * precisão de 16 bits em que a luz acumulada é guardada, somar a diferença só acumularia o erro do arredondamento.
 */
const TAA_LIGHT_STEP: f32 = 1.0 / 512.0;
/** Quadros máximos do histórico no modo de acumulação. */
const TAA_MAX_FRAMES: f32 = 4096.0;

/**
 * A cor `c` com componentes finitas (sem NaN nem infinito, pelos bits: a comparação `x != x` o compilador pode
 * eliminar); a componente inválida vira 0. Um valor inválido que entrasse no histórico se espalharia pelos vizinhos a
 * cada quadro pela leitura Catmull–Rom — blocos pretos que crescem e só somem no recomeço.
 */
fn taa_finite(c: vec3f) -> vec3f {
    let bits = bitcast<vec3u>(c) & vec3u(0x7FFFFFFFu);
    return select(c, vec3f(0.0), bits >= vec3u(0x7F800000u));
}

/**
 * `v` arredondado para o valor de 16 bits mais próximo (10 bits de fração, na faixa normal do meio-float): a luz
 * acumulada é guardada em 16 bits, e a conversão da GPU pode truncar — com a média de peso pequeno, o valor guardado
 * descia um passo a cada quadro em que a amostra vinha abaixo dele e nunca subia.
 */
fn taa_half_nearest(v: vec2f) -> vec2f {
    return bitcast<vec2f>((bitcast<vec2u>(max(v, vec2f(0.0))) + vec2u(0x1000u)) & vec2u(0xFFFFE000u));
}

/** Histórico em `uv` por Catmull–Rom com 5 leituras bilineares (Jimenez 2016). */
fn taa_history_catmull(uv: vec2f, size: vec2f) -> vec4f {
    let pos = uv * size;
    let center = floor(pos - 0.5) + 0.5;
    let f = pos - center;
    let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
    let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
    let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
    let w3 = f * f * (-0.5 + 0.5 * f);
    let w12 = w1 + w2;
    let tc12 = (center + w2 / w12) / size;
    let tc0 = (center - 1.0) / size;
    let tc3 = (center + 2.0) / size;
    var sum = vec4f(0.0);
    sum += textureSampleLevel(taa_history, src_smp, vec2f(tc12.x, tc0.y), 0.0) * (w12.x * w0.y);
    sum += textureSampleLevel(taa_history, src_smp, vec2f(tc0.x, tc12.y), 0.0) * (w0.x * w12.y);
    sum += textureSampleLevel(taa_history, src_smp, tc12, 0.0) * (w12.x * w12.y);
    sum += textureSampleLevel(taa_history, src_smp, vec2f(tc3.x, tc12.y), 0.0) * (w3.x * w12.y);
    sum += textureSampleLevel(taa_history, src_smp, vec2f(tc12.x, tc3.y), 0.0) * (w12.x * w3.y);
    let weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
    // Sem passar da faixa dos quatro texels em volta do ponto: os lóbulos negativos do filtro, junto a uma borda de
    // muito contraste, deixam o histórico abaixo dos dois lados dela, e relido a cada quadro numa posição fracionária —
    // a borda que anda devagar, abaixo do que aciona o recorte pela vizinhança — o erro se acumulava: uma linha escura
    // ao longo da borda de um objeto claro sobre o fundo escuro (C40).
    let dims = vec2i(size);
    let base = vec2i(center - 0.5);
    var lo = vec3f(3.0e38);
    var hi = vec3f(0.0);
    for (var dy = 0; dy <= 1; dy++) {
        for (var dx = 0; dx <= 1; dx++) {
            let t = taa_finite(textureLoad(taa_history, clamp(base + vec2i(dx, dy), vec2i(0), dims - 1), 0).rgb);
            lo = min(lo, t);
            hi = max(hi, t);
        }
    }
    return vec4f(clamp(taa_finite(sum.rgb / weight), max(lo, vec3f(0.0)), hi), sum.a / weight);
}

/**
 * Onde o ponto do pixel estava no quadro anterior (uv): o vetor de movimento do objeto; no fundo, pela câmera. `behind`:
 * onde estava o que está atrás dele (difere só sob um transmissivo, que mostra o que está atrás).
 */
struct TaaReprojection {
    prev_uv: vec2f,
    world: vec3f,
    depth: f32,
    behind_uv: vec2f,
}

/**
 * O ponto de mundo da profundidade `depth` no NDC `ndc`. No fundo (profundidade 0: a projeção invertida tem o longe no
 * infinito, spec 044), o ponto do raio a `TAA_BACKGROUND_DISTANCE` — o papel do plano distante de antes, finito para as
 * distâncias guardadas no histórico.
 */
fn taa_world(cam: CameraMatrices, ndc: vec2f, depth: f32) -> vec3f {
    let h = projective_inverse(cam.unjitteredViewProjection) * vec4f(ndc, depth, 1.0);
    return select(h.xyz / h.w, cam.position.xyz + normalize(h.xyz) * TAA_BACKGROUND_DISTANCE, depth <= 0.0);
}

/** A distância à frente da câmera da profundidade `depth` (no fundo, `TAA_BACKGROUND_DISTANCE`). */
fn taa_view_distance(cam: CameraMatrices, depth: f32) -> f32 {
    return select(view_depth(depth, cam.projection), TAA_BACKGROUND_DISTANCE, depth <= 0.0);
}

fn taa_reproject(pixel: vec2i, uv: vec2f) -> TaaReprojection {
    let cam = cameras[active_camera.slot];
    let depth = textureLoad(taa_depth, pixel, 0);
    let ndc = uv_to_ndc(uv);
    let world_h = projective_inverse(cam.unjitteredViewProjection) * vec4f(ndc, depth, 1.0);
    let world = taa_world(cam, ndc, depth);
    let motion = textureLoad(taa_motion, pixel, 0);
    var prev_uv = uv + motion.xy;
    if (depth <= 0.0) {
        // O fundo: a direção (w 0) pela projeção anterior — só a rotação da câmera move o céu.
        let prev = cam.previousViewProjection * world_h;
        prev_uv = ndc_to_uv(prev.xy / prev.w);
    }
    return TaaReprojection(prev_uv, world, depth, uv + motion.zw);
}

/** Distância da câmera ao ponto do pixel `pixel` (o centro dele, sem o deslocamento da amostra; no fundo, o plano distante). */
fn taa_pixel_distance(pixel: vec2i, size: vec2f) -> f32 {
    let cam = cameras[active_camera.slot];
    let q = clamp(pixel, vec2i(0), vec2i(size) - 1);
    let ndc = uv_to_ndc((vec2f(q) + 0.5) / size);
    return length(taa_world(cam, ndc, textureLoad(taa_depth, q, 0)) - cam.position.xyz);
}

/**
 * Quanto a distância do ponto muda num pixel em volta deste (m): em cada eixo, a menor das duas diferenças para os
 * vizinhos (na silhueta, a do lado da mesma superfície). A amostra deslocada anda até um pixel entre dois quadros: num
 * chão visto rente (perto do horizonte, a distância dobra de uma linha para a seguinte), a distância da amostra varia
 * muito mais que 5 % sem desoclusão nenhuma — o teste recomeçava o histórico ali a cada quadro e a borda do chão contra
 * o céu tremia.
 */
fn taa_distance_slope(pixel: vec2i, size: vec2f, here: f32) -> f32 {
    let e = abs(taa_pixel_distance(pixel + vec2i(1, 0), size) - here);
    let w = abs(taa_pixel_distance(pixel - vec2i(1, 0), size) - here);
    let n = abs(taa_pixel_distance(pixel - vec2i(0, 1), size) - here);
    let s = abs(taa_pixel_distance(pixel + vec2i(0, 1), size) - here);
    return min(e, w) + min(n, s);
}

/**
 * Quanto o pixel se move na tela: 0 parado (abaixo de 0,01 pixel por quadro), 1 a partir de 0,1 pixel — com o histórico
 * reamostrado a cada quadro numa posição fracionária, o histórico longo de parado só vale sem movimento. Conta o maior
 * movimento num raio de 4 pixels (5 × 5 pontos a cada 2): a borda de um objeto parado tem amostras do que passa atrás
 * ou ao lado, e o que um objeto descobre ao começar a andar fica a até um passo dele. Sob um transmissivo, conta também
 * o movimento do que está atrás (a cor dele muda mesmo com a superfície parada).
 */
fn taa_moving(r: TaaReprojection, pixel: vec2i, uv: vec2f, size: vec2f) -> f32 {
    var m = max(length((r.prev_uv - uv) * size), length((r.behind_uv - uv) * size));
    let dims = vec2i(size);
    for (var dy = -2; dy <= 2; dy++) {
        for (var dx = -2; dx <= 2; dx++) {
            let q = clamp(pixel + 2 * vec2i(dx, dy), vec2i(0), dims - 1);
            let v = textureLoad(taa_motion, q, 0);
            m = max(m, max(length(v.xy * size), length(v.zw * size)));
        }
    }
    return smoothstep(0.01, 0.1, m);
}

struct TaaOut {
    @location(0) color: vec4f,
    /**
     * Distância da câmera ao ponto do pixel, quanto ele se movia (a desoclusão do quadro seguinte) e os quadros do
     * histórico (em 32 bits: exatos até `TAA_MAX_FRAMES`; spec 037).
     */
    @location(1) state: vec4f,
    /**
     * A luz que chega ao ponto do pixel (direta, total), acumulada com os pesos da cor (a mudança de iluminação do quadro
     * seguinte).
     */
    @location(2) light: vec2f,
}

@fragment
fn fs_temporal_resolve(in: VsOut) -> TaaOut {
    let dims = textureDimensions(src_tex, 0);
    let size = vec2f(dims);
    let pixel = vec2i(in.clip_position.xy);
    let current = taa_finite(textureLoad(src_tex, pixel, 0).rgb);
    let light = textureLoad(taa_light, pixel, 0).rg;
    let cam = cameras[active_camera.slot];
    let r = taa_reproject(pixel, in.uv);
    let depth = r.depth;
    // No fundo, o ponto no plano distante.
    let distance = length(r.world - cam.position.xyz);
    // Na silhueta, o pixel anda com a superfície da frente (o ponto mais perto da câmera na vizinhança 3 × 3; Karis
    // 2014): o histórico dele é a mistura das duas superfícies (a borda antisserrilhada), que acompanha a da frente. Com
    // o movimento da amostra do próprio pixel — ora a superfície, ora o que está atrás, conforme o deslocamento do quadro
    // — o histórico era buscado ora num lugar, ora no outro, e comparado com a distância de uma amostra só: a borda
    // recomeçava em metade dos quadros e alternava entre a cor do objeto e a do fundo (uma linha de um pixel piscando no
    // contorno, com a câmera andando mais de um pixel por quadro).
    var near_pixel = pixel;
    var near_depth = depth;
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            let q = clamp(pixel + vec2i(dx, dy), vec2i(0), vec2i(dims) - 1);
            let dq = textureLoad(taa_depth, q, 0);
            // Profundidade invertida (spec 044): o mais perto é o maior.
            if (dq > near_depth) {
                near_depth = dq;
                near_pixel = q;
            }
        }
    }
    var prev_uv = r.prev_uv;
    var near_distance = distance;
    if (any(near_pixel != pixel)) {
        let near_uv = (vec2f(near_pixel) + 0.5) / size;
        let nr = taa_reproject(near_pixel, near_uv);
        let d = length(nr.world - cam.position.xyz);
        // Só na silhueta (a da frente a mais de 5 % de distância): dentro de uma superfície, o movimento do próprio ponto.
        if (abs(d - distance) > 0.05 * distance) {
            prev_uv = in.uv + (nr.prev_uv - near_uv);
            near_distance = d;
        }
    }
    let inside = all(prev_uv >= vec2f(0.0)) && all(prev_uv <= vec2f(1.0));
    let history = taa_history_catmull(prev_uv, size);
    let moving = taa_moving(r, pixel, in.uv, size);
    // Desoclusão: o que estava ali no quadro anterior era outra superfície (distância diferente em mais de 5 %). Com tudo
    // parado em volta (neste quadro e no anterior), vale qualquer ponto da vizinhança 3 × 3 anterior: na silhueta, a
    // amostra deslocada cai ora num objeto, ora no que está atrás, e o pixel não recomeça a cada quadro. Com movimento,
    // só o ponto reprojetado: o que um objeto deixa para trás recomeça — também quando ele some atrás de outro, pelo
    // movimento guardado do quadro anterior.
    let prev_pixel = clamp(vec2i(prev_uv * size), vec2i(0), vec2i(dims) - 1);
    let prev_moving = textureLoad(taa_history_distance, prev_pixel, 0).g;
    // Movimento agora ou no quadro anterior: no quadro em que um objeto some (atrás de outro), o que ele deixou no
    // histórico ainda é recortado.
    var stirred = max(moving, prev_moving);
    let reach = select(1, 0, stirred > 0.0);
    // A tolerância: 5 % mais, parado, o quanto a distância muda num pixel (a amostra deslocada numa superfície vista
    // rente). Em movimento, só os 5 %: o ponto reprojetado é o do mesmo lugar da superfície, e a folga deixaria passar o
    // histórico do que andou (o meio turvo da água com a câmera girando, `waterOrbit` do `antialiasing`).
    let tolerance = 0.05 * near_distance
        + select(0.0, taa_distance_slope(pixel, size, distance), stirred <= 0.0 && depth > 0.0);
    var occluded = true;
    for (var dy = -reach; dy <= reach; dy++) {
        for (var dx = -reach; dx <= reach; dx++) {
            let q = clamp(prev_pixel + vec2i(dx, dy), vec2i(0), vec2i(dims) - 1);
            // A distância da superfície da frente na vizinhança do quadro anterior (o canal a).
            let prev_distance = textureLoad(taa_history_distance, q, 0).a;
            if (abs(prev_distance - near_distance) <= tolerance) { occluded = false; }
        }
    }
    // O conteúdo traçado mudou (máscara reativa acima de ¾): como uma desoclusão. Na acumulação ninguém a escreve.
    let reactive = select(0.0, textureLoad(taa_reactive, pixel, 0).r, taa_params.mode != TAA_ACCUMULATE);
    let reacted = reactive > 0.75;
    // O que anda sem vetor de movimento (entre ¼ e ¾: o disco do sol no fundo): como em movimento, sem recomeçar.
    stirred = max(stirred, select(0.0, 1.0, reactive > 0.25 && !reacted));
    let prev_frames = textureLoad(taa_history_distance, prev_pixel, 0).b;
    let frames_before = select(0.0, prev_frames, inside && !occluded && !reacted && !temporal_cut(cam.history));
    var out: TaaOut;
    out.state = vec4f(distance, moving, 0.0, near_distance);
    if (taa_params.mode == TAA_ACCUMULATE) {
        out.light = light;
        let n = min(frames_before, TAA_MAX_FRAMES - 1.0);
        out.color = vec4f(select(current, mix(history.rgb, current, temporal_weight_count(n, TAA_MAX_FRAMES)), n > 0.0), 1.0);
        out.state.z = n + 1.0;
        return out;
    }
    // Em movimento (perto de algo que se move), a caixa da variância da vizinhança 3 × 3 em YCoCg (Salvi) recorta o
    // histórico (o que saiu do pixel não deixa rastro). Parado, sem recorte: o histórico de um detalhe menor que o pixel
    // converge para a integral do pixel. A caixa com toda a vizinhança: no pixel da silhueta o histórico é a mistura das
    // duas superfícies (a borda antisserrilhada), e a caixa só da superfície do centro o recortava para a cor de um
    // lado. A reconstrução só com as amostras da mesma superfície do centro (a profundidade de vista a até 5 %, o
    // critério da desoclusão): a amostra de um objeto vizinho (um sprite, a borda de outro objeto) não entra na cor do
    // fundo.
    let center_depth = taa_view_distance(cam, depth);
    var m1 = vec3f(0.0);
    var m2 = vec3f(0.0);
    var count = 0.0;
    var filtered = vec3f(0.0);
    var wsum = 0.0;
    var light_lo = light;
    var light_hi = light;
    var direct_near: array<f32, 9>;
    // O movimento na tela, agora ou no quadro anterior (sem a marca reativa nem a mudança de luz).
    let travelling = max(moving, prev_moving);
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            let q = clamp(pixel + vec2i(dx, dy), vec2i(0), vec2i(dims) - 1);
            let rgb = taa_finite(textureLoad(src_tex, q, 0).rgb);
            let lq = textureLoad(taa_light, q, 0).rg;
            // A faixa da luz com todos os vizinhos: numa silhueta, a amostra deslocada cai ora numa superfície, ora na
            // outra, e a luz acumulada é a mistura das duas.
            light_lo = min(light_lo, lq);
            light_hi = max(light_hi, lq);
            direct_near[(dy + 1) * 3 + dx + 1] = lq.r;
            // Só em movimento a reconstrução vale: parado, sem as leituras da profundidade.
            let c = ycocg(rgb);
            m1 += c;
            m2 += c * c;
            count += 1.0;
            if (stirred > 0.0) {
                let near = taa_view_distance(cam, textureLoad(taa_depth, q, 0));
                if (abs(near - center_depth) > 0.05 * center_depth) { continue; }
            }
            // A amostra do vizinho caiu em (vizinho − deslocamento): o peso é o da distância dela ao centro. Com movimento
            // na tela, dividido por (1 + brilho) — uma amostra muito clara (uma luz, radiância ≫ 1) não domina o pixel
            // vizinho, que o histórico guardaria depois que ela passa. Onde nada se move e só a luz mudou (a marca
            // reativa, a reiluminação), sem a divisão: a média fica sem viés na radiância linear — com ela, as faíscas
            // das gemas sob luzes girando saíam 2 a 3 % mais escuras que na cena parada.
            let o = vec2f(f32(dx), f32(dy)) - cam.jitter.zw;
            let w = exp(-TAA_FILTER_SHARPNESS * dot(o, o)) / (1.0 + c.x * travelling);
            filtered += rgb * w;
            wsum += w;
        }
    }
    // Mudança de iluminação: a luz acumulada com o histórico levada à faixa da vizinhança 3 × 3 de agora (com a folga
    // `TAA_LIGHT_TOLERANCE`), e o histórico reiluminado pela mesma razão — contínuo: a luz que muda devagar (o sol que
    // desce, a sombra de uma nuvem que chega) é acompanhada quadro a quadro. Antes a reiluminação só entrava com a luz
    // acumulada 10–20 % fora da faixa: com a luz caindo ~3 % por quadro, o histórico parado (1/64 por quadro) ficava para
    // trás até passar o limiar e saltava — o chão andava em degraus de dois quadros (medido no `solposto`, 19° e 4,4°).
    // A mudança grande (a luz direta acumulada mais de 10–20 % fora da faixa: uma sombra que passa) é também tratada
    // como em movimento na superfície — recortada, com o quadro novo entrando depressa — e reiluminada pela luz do pixel
    // (a textura integrada fica; a sombra que passou sai, a luz rebatida fica). No fundo (o céu e as nuvens, spec 041) só
    // reiluminado: o histórico de 64 quadros em radiância linear guardava por segundos o céu e as nuvens do crepúsculo,
    // que escurecem ~100× com a sombra da Terra; recortado, ele perdia a acumulação das nuvens (os blocos da marcha). No
    // fundo a luz é a radiância do céu atrás das nuvens (a composição delas não a muda): lisa, ela segue o crepúsculo sem
    // levar o histórico das nuvens à faixa 3 × 3 de cada quadro — o detalhe da nuvem menor que o texel da marcha, que
    // aparece em uns quadros e não em outros, é integrado como qualquer detalhe menor que o pixel.
    let prev_light = textureLoad(taa_history_light, prev_pixel, 0).rg;
    let beyond = max(prev_light.r - light_hi.r, light_lo.r - prev_light.r) / max(max(light_hi.r, prev_light.r), 1e-4);
    let relit_before = select(0.0, smoothstep(TAA_LIGHT_CHANGE, 2.0 * TAA_LIGHT_CHANGE, beyond), frames_before > 0.0);
    let background = depth <= 0.0;
    // O objeto que acabou de sair da vizinhança de um pixel de fundo (C40): no quadro anterior havia uma superfície na
    // vizinhança 3 × 3 dele (a distância da frente guardada), agora só fundo, e a luz acumulada — a mistura com a do
    // objeto, da borda que passou devagar, abaixo do que conta como movimento — está fora da faixa do fundo. Reiluminar
    // esse histórico pela razão das luzes (a do fundo sobre a do objeto, muito menor que 1) deixava o pixel quase preto
    // por dezenas de quadros, um risco escuro atrás da borda; ele recomeça.
    let left = background && near_depth <= 0.0 && relit_before > 0.0
        && textureLoad(taa_history_distance, prev_pixel, 0).a < 0.5 * TAA_BACKGROUND_DISTANCE;
    let frames = select(frames_before, 0.0, left);
    let relit = select(relit_before, 0.0, left);
    let kept_lo = light_lo * (1.0 - TAA_LIGHT_TOLERANCE);
    let kept_hi = light_hi * (1.0 + TAA_LIGHT_TOLERANCE);
    // A luz direta (sem o ruído da rebatida): onde ela é suave em volta, a acumulada segue a do centro do pixel; onde
    // não é (a borda de uma sombra, um detalhe menor que o pixel), fica dentro da faixa da vizinhança, como antes. A
    // total leva a mesma diferença da direta (a rebatida acumulada fica), dentro da faixa dela.
    let bend = max(
        max(abs(0.5 * (direct_near[3] + direct_near[5]) - light.r), abs(0.5 * (direct_near[1] + direct_near[7]) - light.r)),
        max(abs(0.5 * (direct_near[0] + direct_near[8]) - light.r), abs(0.5 * (direct_near[2] + direct_near[6]) - light.r)),
    );
    let slope = 0.5 * vec2f(direct_near[5] - direct_near[3], direct_near[7] - direct_near[1]);
    // Suave: sem curvatura e sem rampa íngreme (a penumbra de uma sombra, linear no meio dela, tem a estrutura do mapa
    // de sombra abaixo do pixel — a do centro estimada pelo gradiente tremia ali, `shadowEdge` do `antialiasing`).
    let steep = (abs(slope.x) + abs(slope.y)) / max(light.r, 1e-4);
    let smooth_direct = select(0.0, (1.0 - smoothstep(TAA_LIGHT_BEND_LOW, TAA_LIGHT_BEND_HIGH, bend / max(light.r, 1e-4)))
        * (1.0 - smoothstep(TAA_LIGHT_SLOPE_LOW, TAA_LIGHT_SLOPE_HIGH, steep)), light.r > 1e-4);
    let centered = max(light.r + dot(slope, cam.jitter.zw), 0.0);
    let follows = abs(centered - prev_light.r) > TAA_LIGHT_STEP * max(centered, prev_light.r);
    let kept_direct = mix(clamp(prev_light.r, kept_lo.r, kept_hi.r), select(prev_light.r, centered, follows), smooth_direct);
    let kept = vec2f(kept_direct, clamp(prev_light.g + (kept_direct - prev_light.r), kept_lo.g, kept_hi.g));
    // A luz acumulada depois da reiluminação (direta, total).
    let relight_to = select(mix(kept, light, relit), vec2f(kept.r), background);
    // A razão contínua só com luz acumulada mensurável (a de um ponto sem luz, ~0, não diz quanto a luz mudou: dividir pelo
    // piso escureceria o histórico a cada quadro); sem ela, só a mudança grande reilumina, como antes.
    let raw_ratio = clamp(relight_to.y / max(prev_light.g, 1e-4), 0.0, 16.0);
    let ratio = select(select(mix(1.0, raw_ratio, relit), raw_ratio, prev_light.g > 1e-4), 1.0, frames <= 0.0);
    var relighted = history.rgb * ratio;
    if (background) {
        // No fundo a cor da luz muda com ela (o céu e as nuvens do branco ao laranja e ao violeta): a croma reiluminada é
        // a da vizinhança de agora (de baixa frequência), sobre o brilho do histórico reiluminado (o detalhe dele).
        let h = ycocg(relighted);
        let now = select(h.yz / max(h.x, 1e-6), m1.yz / max(m1.x, 1e-6), m1.x > 1e-6);
        relighted = ycocg_inverse(vec3f(h.x, mix(h.yz, h.x * now, relit)));
    }
    stirred = max(stirred, select(relit, 0.0, background));
    let reconstructed = mix(current, filtered / wsum, stirred);
    let lit_only = reactive > 0.25 && reactive < 0.45 && travelling <= 0.0 && relit <= 0.0;
    let mean = m1 / count;
    let sigma = sqrt(max(m2 / count - mean * mean, vec3f(0.0)));
    let floor_extent = vec3f(TAA_CLIP_FLOOR * max(mean.x, 1e-4));
    let extent = max(select(TAA_GAMMA_MOVING, TAA_GAMMA_LIT, lit_only) * sigma, floor_extent);
    let d = ycocg(relighted) - mean;
    let scale = max(abs(d) / extent, vec3f(1.0));
    let clipped = mix(relighted, ycocg_inverse(mean + d / max(scale.x, max(scale.y, scale.z))), stirred);
    // Média exponencial na radiância linear (sem peso por luminância: a média fica sem viés).
    // Onde só a luz mudou, o conteúdo suave segue depressa; o de muito contraste (as faíscas) guarda os ~8 quadros.
    let contrast = sigma.x / max(mean.x, 1e-4);
    let alpha_lit = mix(TAA_MIN_ALPHA_LIT_SMOOTH, TAA_MIN_ALPHA_LIT, smoothstep(TAA_LIT_CONTRAST_LOW, TAA_LIT_CONTRAST_HIGH, contrast));
    let alpha = max(1.0 / (frames + 1.0), select(mix(TAA_MIN_ALPHA_STILL, TAA_MIN_ALPHA_MOVING, stirred), alpha_lit, lit_only));
    out.color = vec4f(taa_finite(select(reconstructed, mix(clipped, reconstructed, alpha), frames > 0.0)), 1.0);
    out.state.z = min(frames + 1.0, TAA_MAX_FRAMES);
    // A luz acumulada como a cor: reiluminada, ela é a de agora.
    out.light = taa_half_nearest(select(light, mix(relight_to, light, alpha), frames > 0.0));
    return out;
}

/** Nitidez máxima (em movimento): o peso da diferença para a média em cruz. */
const TAA_SHARPEN: f32 = 0.7;

/**
 * Nitidez adaptativa depois da resolução (spec 034, decisão do usuário): em movimento, a reamostragem do histórico a
 * cada quadro amacia a imagem; a diferença do pixel para a média em cruz é somada de volta, proporcional ao movimento
 * do pixel e limitada aos extremos da cruz (sem halo). Parado, a imagem resolvida passa intacta. O histórico fica sem
 * a nitidez (a próxima resolução não a acumula).
 */
fn taa_sharpened(pixel: vec2i) -> vec3f {
    let dims = vec2i(textureDimensions(taa_history, 0));
    let c = textureLoad(taa_history, pixel, 0).rgb;
    // O movimento do pixel, já medido pela resolução deste quadro (o estado que ela acabou de escrever).
    let k = TAA_SHARPEN * textureLoad(taa_history_distance, pixel, 0).g;
    if (k <= 0.0) { return c; }
    let n = textureLoad(taa_history, clamp(pixel + vec2i(0, -1), vec2i(0), dims - 1), 0).rgb;
    let s = textureLoad(taa_history, clamp(pixel + vec2i(0, 1), vec2i(0), dims - 1), 0).rgb;
    let w = textureLoad(taa_history, clamp(pixel + vec2i(-1, 0), vec2i(0), dims - 1), 0).rgb;
    let e = textureLoad(taa_history, clamp(pixel + vec2i(1, 0), vec2i(0), dims - 1), 0).rgb;
    let lo = min(c, min(min(n, s), min(w, e)));
    let hi = max(c, max(max(n, s), max(w, e)));
    let sharp = c + k * (c - 0.25 * (n + s + w + e));
    return clamp(sharp, lo, hi);
}

/** A imagem resolvida com a nitidez, em HDR, para os efeitos de pós. */
@fragment
fn fs_temporal_sharpen(in: VsOut) -> @location(0) vec4f {
    return vec4f(taa_sharpened(vec2i(in.clip_position.xy)), 1.0);
}
