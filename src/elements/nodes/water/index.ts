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
    oceanJacobian: defineNode({
        name: 'water.oceanJacobian',
        inputs: { at: 'vec2f', footprint: 'f32' },
        outputs: { value: 'f32' },
        defaults: FOOTPRINT,
        code,
        fn: 'node_water_jacobian',
    }),
} as const;
