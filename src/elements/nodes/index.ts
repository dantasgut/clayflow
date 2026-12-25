import type { NodeDefinition } from '../../scene/graph/NodeDefinition';
import type { AttributeDomain, AttributeType } from '../../scene/graph/AttributeLayout';
import { NodeRegistry } from '../../scene/graph/NodeRegistry';
import { attribute, convertDomain, storeAttribute, type AttributeCarrier } from './set/attributes';
import { cellEdge, cellNeighbor, cellSize } from './set/cellNeighbor';
import { cellsMesh } from './set/cells';
import { viewPosition as viewPositionNode } from './set/view';
import { instanceOnPoints } from './set/instances';
import { instancesOutput } from './set/instancesOutput';
import { nearest, raycast } from './set/query';
import { viewPosition } from './set/view';
import { meshOutputWith } from './set/output';
import { attributeChannels } from '../geometry/AttributeChannels';
import { deleteGeometry, meshToPoints } from './set/meshOps';
import { condition } from './condition';
import { field } from './field';
import { input } from './input';
import { map } from './map';
import { color } from './color';
import { bsdf } from './bsdf';
import { closure } from './closure';
import { geometry } from './geometry';
import { image } from './image';
import { height, material, relief } from './material';
import { math } from './math';
import { noise } from './noise';
import { pattern } from './pattern';
import { output } from './output';
import {
    compact,
    cullTriangles,
    displace,
    distributeOnMesh,
    distributeSpaced,
    grid,
    meshOutput,
    pointsOutput,
    prefixSum,
    realizeInstances,
    recomputeNormals,
    reduce,
    sequence,
    setPointsPosition,
    setPosition,
    sort,
    box,
    sphere,
    cylinder,
    cone,
    disc,
    transform,
    joinGeometry,
    subdivide,
    realizeCopies,
    cells,
    cellsRepeatBegin,
    cellsRepeatEnd,
} from './set';
import { space } from './space';
import { surface } from './surface';
import { terrain as terrainRules } from './terrain';
import { water } from './water';

export { compareOps } from './condition';
export { SetNodeKernels } from './set/SetNodeKernels';
/**
 * Os tipos de porta dos nós de conjunto e os registros deles (spec 031, N6): com eles um nó de conjunto escrito fora do
 * motor (`defineSetNode`) liga as portas de malha, de pontos e de inteiros aos nós da biblioteca.
 */
export {
    MESH,
    POINTS,
    INSTANCES,
    CELLS,
    U32S,
    MeshTriangleSchema,
    SetPointSchema,
    SetInstanceSchema,
    SetU32Schema,
} from './set';
/**
 * Os atributos com nome na geometria de um grafo (spec 049): `storeAttribute(nome, tipo, domínio)` é o nó de conjunto
 * que guarda o valor de uma regra; `attributeInput(nome, tipo, domínio)`, o nó de ponto que o lê numa regra;
 * `convertDomain(nome, tipo, de)` leva um atributo da malha de ponto para face ou de face para ponto.
 */
export {
    storeAttribute,
    convertDomain,
    attribute as attributeInput,
    type AttributeCarrier,
    type AveragedAttributeType,
} from './set/attributes';
/**
 * Nós de malha com modo (spec 049): `deleteGeometry('point' | 'face')` apaga os elementos selecionados por uma regra;
 * `meshToPoints('vertices' | 'faces')` devolve a malha como nuvem de pontos.
 */
export {
    deleteGeometry,
    meshToPoints,
    instanceOnPoints,
    meshOutputWith,
    instancesOutput,
    type CarriedAttribute,
} from './set';
/**
 * O campo em grade (spec 050): `cellNeighbor(nome, tipo, [colunas, linhas])` é o nó de ponto que lê, na regra de uma
 * célula, o atributo de uma célula vizinha. O campo nasce em `nodes.set.cells`, os valores entram com
 * `storeAttribute(nome, tipo, 'cell', 'cells')` e um trecho se repete entre `nodes.set.cellsRepeatBegin` e
 * `nodes.set.cellsRepeatEnd`.
 */
export { cellNeighbor } from './set/cellNeighbor';
/** `cellsMesh(altura)`: a malha em anéis de um campo em grade de vários níveis (spec 050). */
export { cellsMesh } from './set/cells';
/** `meshSource(geometry.data)`: o nó de conjunto fonte de uma malha dada (`set.mesh`). */
export { mesh as meshSource, type MeshSourceData } from './set';
export type { CameraArgument, ParticleArgument } from './input';

/** Nós de conjunto (spec 031, US3): malha, pontos, as primitivas paralelas sobre conjuntos u32 (FR-027) e as saídas. */
const set = {
    grid,
    displace,
    cullTriangles,
    recomputeNormals,
    distributeOnMesh,
    distributeSpaced,
    realizeInstances,
    sequence,
    prefixSum,
    sort,
    compact,
    reduce,
    meshOutput,
    pointsOutput,
    setPosition,
    setPointsPosition,
    box,
    sphere,
    cylinder,
    cone,
    disc,
    transform,
    joinGeometry,
    subdivide,
    instanceOnPoints: instanceOnPoints(),
    realizeCopies,
    cells,
    cellsRepeatBegin,
    cellsRepeatEnd,
} as const;

/**
 * Biblioteca base de nós da C3 (spec 031, R12): entradas de contexto (`input`: argumentos do ponto alvo, sem código),
 * matemática, mapeamentos, rampas de cor, ruídos, condições, conversões de espaço, campo da cena, geometria diferencial e
 * saídas — nós de ponto, cada um com a referência da CPU em `reference/` e a tolerância documentada em
 * `reference/library.ts` —; os materiais prontos (`material`) e os relevos deles (`relief`, spec 011: a altura em
 * milímetros que inclina a normal no material e move a geometria na `DisplacementFunction`); a imagem virtual (`image`, spec 034 T060c: depende das `VirtualTextures` da cena) e os nós de
 * conjunto (`set`). Os de ponto valem em todos os estágios, salvo os que dizem o
 * contrário (`output.surfaceParams`, só `fragment`).
 */
export const nodes = {
    input,
    math,
    map,
    color,
    noise,
    pattern,
    condition,
    space,
    field,
    surface,
    geometry,
    bsdf,
    closure,
    output,
    material,
    relief,
    height,
    image,
    /** As consultas a outra geometria nas regras de um grafo de geometria (spec 049). */
    query: { raycast, nearest },
    /** A vista ativa numa regra (spec 050): `position`, a câmera no espaço local do dono do grafo. */
    view: { position: viewPosition },
    /** As ondas do mar da cena numa regra (spec 050). */
    water,
    /** As regras por célula da rede de água de um relevo (spec 050). */
    terrain: terrainRules,
    /** Na regra de um campo em grade (spec 050): `size`, o lado da célula do nível em avaliação. */
    cell: { size: cellSize, edge: cellEdge },
    set,
} as const;

/** Os nós de ponto da biblioteca (os de `nodes`, menos as entradas e os de conjunto). */
export const pointNodes: readonly NodeDefinition[] = Object.freeze(
    [
        math,
        map,
        color,
        noise,
        pattern,
        condition,
        space,
        field,
        surface,
        geometry,
        bsdf,
        closure,
        output,
    ].flatMap((group) => Object.values(group)),
);

/** Registro com os nós da C3 — de ponto e de conjunto (serialização: `fromJSON`). */
export const defaultNodeRegistry = new NodeRegistry([
    ...pointNodes,
    ...Object.values(set),
    cellSize,
    cellEdge,
    ...Object.values(material),
    ...Object.values(relief),
    ...Object.values(height),
    // O nó da imagem de uma vista é criado por nome de vista (`image.view(nome)`): fora do registro.
    image.virtual,
    viewPositionNode,
    ...Object.values(water),
    ...Object.values(terrainRules),
    deleteGeometry('point'),
    deleteGeometry('face'),
    meshToPoints('vertices'),
    meshToPoints('faces'),
]);

// Os nós de atributo são criados por função, com o nome, o tipo e o domínio do atributo no nome do nó (spec 049): o
// registro os refaz pelo nome.
const ATTRIBUTE_TYPES: readonly string[] = ['f32', 'vec3f', 'color', 'i32', 'bool'];
const ATTRIBUTE_DOMAINS: readonly string[] = ['point', 'face', 'instance', 'cell'];
/** As partes de `a.b.c…` quando são exatamente `count`; senão `undefined`. */
const parts = (rest: string, count: number): string[] | undefined => {
    const list = rest.split('.');
    return list.length === count ? list : undefined;
};
defaultNodeRegistry.family('input.attribute.', (rest) => {
    const p = parts(rest, 3);
    if (p === undefined || !ATTRIBUTE_DOMAINS.includes(p[0]!) || !ATTRIBUTE_TYPES.includes(p[2]!))
        return undefined;
    return attribute(p[1]!, p[2] as AttributeType, p[0] as AttributeDomain);
});
defaultNodeRegistry.family('set.storeAttribute.', (rest) => {
    const p = parts(rest, 4);
    if (p === undefined || !ATTRIBUTE_TYPES.includes(p[3]!)) return undefined;
    const known = ['mesh.point', 'mesh.face', 'points.point', 'instances.instance', 'cells.cell'];
    if (!known.includes(`${p[0]}.${p[1]}`)) return undefined;
    return storeAttribute(
        p[2]!,
        p[3] as AttributeType,
        p[1] as AttributeDomain,
        p[0] as AttributeCarrier,
    );
});
// A malha em anéis leva o nome do atributo de altura no nome (spec 050).
defaultNodeRegistry.family('set.cellsMesh.', (rest) => {
    // altura[.deslocamento[.marcas]]; '-' no lugar do deslocamento = sem ele.
    const [height, shift, marks, ...more] = rest.split('.');
    const ident = /^[A-Za-z_][A-Za-z0-9_]*$/;
    if (height === undefined || !ident.test(height) || more.length > 0) return undefined;
    if (shift !== undefined && shift !== '-' && !ident.test(shift)) return undefined;
    if (marks !== undefined && !ident.test(marks)) return undefined;
    return cellsMesh(height, shift === '-' ? undefined : shift, marks);
});
// O nó que lê uma célula vizinha leva o atributo, o tipo e o deslocamento no nome (spec 050).
defaultNodeRegistry.family('input.cellNeighbor.', (rest) => {
    const p = parts(rest, 4);
    if (p === undefined || !ATTRIBUTE_TYPES.includes(p[1]!)) return undefined;
    const offset = [Number(p[2]), Number(p[3])] as const;
    if (!offset.every(Number.isInteger)) return undefined;
    return cellNeighbor(p[0]!, p[1] as AttributeType, offset);
});
defaultNodeRegistry.family('set.instanceOnPoints.carry.', (rest) => {
    const list = rest.split('.');
    if (list.length === 0 || list.length % 2 !== 0) return undefined;
    const carry: { name: string; type: AttributeType }[] = [];
    for (let k = 0; k < list.length; k += 2) {
        if (!ATTRIBUTE_TYPES.includes(list[k + 1]!)) return undefined;
        carry.push({ name: list[k]!, type: list[k + 1] as AttributeType });
    }
    return instanceOnPoints(carry);
});
defaultNodeRegistry.family('set.meshOutput.attributes.', (rest) => {
    const list = rest.split('.');
    if (list.length === 0 || list.length % 2 !== 0) return undefined;
    const attributes: { name: string; type: AttributeType }[] = [];
    for (let k = 0; k < list.length; k += 2) {
        if (!ATTRIBUTE_TYPES.includes(list[k + 1]!)) return undefined;
        attributes.push({ name: list[k]!, type: list[k + 1] as AttributeType });
    }
    return meshOutputWith(attributeChannels(attributes));
});
defaultNodeRegistry.family('set.instancesOutput.', (rest) => {
    const list = rest.split('.');
    const pieces = Number(list[0]);
    if (!Number.isInteger(pieces) || pieces < 1) return undefined;
    if (list.length === 1) return instancesOutput(pieces);
    if (list[1] !== 'attributes' || list.length % 2 !== 0) return undefined;
    const attributes: { name: string; type: AttributeType }[] = [];
    for (let k = 2; k < list.length; k += 2) {
        if (!ATTRIBUTE_TYPES.includes(list[k + 1]!)) return undefined;
        attributes.push({ name: list[k]!, type: list[k + 1] as AttributeType });
    }
    return instancesOutput(pieces, attributeChannels(attributes));
});
defaultNodeRegistry.family('set.convertDomain.', (rest) => {
    const p = parts(rest, 3);
    if (p === undefined || (p[0] !== 'point' && p[0] !== 'face')) return undefined;
    if (p[2] !== 'f32' && p[2] !== 'vec3f' && p[2] !== 'color') return undefined;
    return convertDomain(p[1]!, p[2], p[0]);
});
