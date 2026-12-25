import { defineNode } from '../../../scene/graph/NodeDefinition';
import { ANIMATED_TAG } from '../../../scene/graph/compileSetGraph';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { oceanSample } from '../../water/shaders';

// Nós de regra das águas (spec 050): as ondas do mar da cena (`Ocean`) num ponto — para a malha que as desenha (o
// deslocamento por vértice, num grafo de geometria) e para o material (a normal por pixel).

const code = wgslModule({
    name: 'node_water',
    source: /* wgsl */ `
// O deslocamento da superfície do mar no ponto do plano \`position.xz\`: (x, altura sobre o nível, z), em metros.
fn node_water_displacement(position: vec3f, footprint: f32) -> vec3f {
    return ocean_sample(position.xz, footprint).displacement;
}

// A altura da superfície do mar (o nível mais a onda) no ponto do plano \`position.xz\`.
fn node_water_height(position: vec3f, footprint: f32) -> f32 {
    return ocean.level + ocean_sample(position.xz, footprint).displacement.y;
}

// A normal da superfície do mar no ponto do plano \`at\` (antes do deslocamento horizontal).
fn node_water_normal(at: vec2f, footprint: f32) -> vec3f {
    return ocean_normal(at, footprint);
}

// A rugosidade da superfície do mar para uma amostra de largura \`footprint\`: a das ondas que a amostra não representa
// (as inclinações delas têm variância α², a largura do lobo; a rugosidade do material é √α).
fn node_water_roughness(footprint: f32) -> f32 {
    return sqrt(sqrt(ocean_unresolved_slopes(footprint)));
}

// A largura no plano da água (m) da amostra cujas derivadas da posição no plano são \`dx\` e \`dy\`: a raiz da área
// dela (a média geométrica dos dois eixos). De raspão a amostra é comprida na direção da vista: pelo eixo maior as
// ondas que ainda se distinguem de lado sumiriam; pelo menor, as que não se distinguem ao longo dela virariam grão.
fn node_water_footprint(dx: vec2f, dy: vec2f) -> f32 {
    return sqrt(abs(dx.x * dy.y - dx.y * dy.x));
}

// O Jacobiano do deslocamento horizontal: abaixo de zero a onda dobrou sobre si (a quebra).
fn node_water_jacobian(at: vec2f, footprint: f32) -> f32 {
    return ocean_sample(at, footprint).jacobian;
}
`,
    requires: [oceanSample],
});

const FOOTPRINT = { footprint: '0.0' } as const;

/**
 * Nós das águas. As ondas são as do `Ocean` da cena, calculadas a cada quadro; `footprint` é a largura da amostra em
 * metros (o lado da célula do nível, o tamanho do pixel no mundo): as ondas menores que ela ficam de fora.
 *
 * - `oceanDisplacement(position)`: o deslocamento (x, altura sobre o nível, z) do ponto do plano `position.xz`.
 * - `oceanHeight(position)`: a altura da superfície (o nível mais a onda).
 * - `oceanNormal(at)`: a normal no ponto do plano `at` (o do vértice antes do deslocamento horizontal).
 * - `oceanJacobian(at)`: abaixo de zero, a onda dobrou sobre si.
 * - `oceanRoughness()`: a rugosidade das ondas que a amostra não representa (o que não vai na normal vai no lobo).
 * - `planeFootprint(dx, dy)`: a largura da amostra no plano da água, das derivadas da posição no plano (`s.duvdx`,
 *   `s.duvdy` na malha do mar): a raiz da área dela.
 *
 * Num grafo de geometria, o grafo que usa `oceanDisplacement` ou `oceanHeight` é refeito a cada quadro.
 */
export const water = {
    oceanDisplacement: defineNode({
        name: 'water.oceanDisplacement',
        inputs: { position: 'vec3f', footprint: 'f32' },
        outputs: { value: 'vec3f' },
        defaults: FOOTPRINT,
        code,
        fn: 'node_water_displacement',
        tags: [ANIMATED_TAG],
    }),
    oceanHeight: defineNode({
        name: 'water.oceanHeight',
        inputs: { position: 'vec3f', footprint: 'f32' },
        outputs: { value: 'f32' },
        defaults: FOOTPRINT,
        code,
        fn: 'node_water_height',
        tags: [ANIMATED_TAG],
    }),
    oceanNormal: defineNode({
        name: 'water.oceanNormal',
        inputs: { at: 'vec2f', footprint: 'f32' },
        outputs: { value: 'vec3f' },
        defaults: FOOTPRINT,
        code,
        fn: 'node_water_normal',
    }),
    oceanRoughness: defineNode({
        name: 'water.oceanRoughness',
        inputs: { footprint: 'f32' },
        outputs: { value: 'f32' },
        defaults: FOOTPRINT,
        code,
        fn: 'node_water_roughness',
    }),
    planeFootprint: defineNode({
        name: 'water.planeFootprint',
        inputs: { dx: 'vec2f', dy: 'vec2f' },
        outputs: { value: 'f32' },
        code,
        fn: 'node_water_footprint',
    }),
    oceanJacobian: defineNode({
        name: 'water.oceanJacobian',
        inputs: { at: 'vec2f', footprint: 'f32' },
        outputs: { value: 'f32' },
        defaults: FOOTPRINT,
        code,
        fn: 'node_water_jacobian',
    }),
} as const;
