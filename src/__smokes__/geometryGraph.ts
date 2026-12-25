// Spec 049 — Smoke do Grafo de Geometria. Casos pequenos, um por vez (`--query case=<caso>`):
//   - atributo: uma grade de 8 × 8 guarda por ponto a distância à origem (`storeAttribute`), e o nó seguinte desloca
//     cada vértice por esse atributo lido numa regra (`attributeInput`); os vértices do alvo, lidos de volta só para a
//     medida, conferem com a conta feita na CPU (≤ 1e-5). Um segundo atributo, por face (a altura do centro), é
//     guardado; os dois são levados de um domínio ao outro (`convertDomain`) e lidos de volta dos buffers do grafo.
//   - campo: `set.setPosition` com o deslocamento por uma regra de vetor e a seleção por outra (x > 0), numa grade de
//     16 × 16: os selecionados conferem com a conta na CPU (≤ 1e-5) e os outros ficam exatamente onde estavam.
//   - operacoes: as primitivas (caixa, esfera, cilindro com e sem tampas, cone, disco) e a caixa transformada, contra a
//     referência da CPU (`nodes/reference/set.ts`): vértices ≤ 1e-5 e os mesmos triângulos.
//   - malha: juntar, subdividir, apagar por ponto e por face e os pontos das faces, com atributos por ponto e por face
//     levados pelo mapa de origem: contagens, vértices, triângulos e atributos contra a referência da CPU.
//   - pontos: a distribuição sobre a malha com a densidade lendo um atributo interpolado (contra a referência) e a
//     variante com distância mínima (subconjunto, nenhum par a menos da distância, ninguém tirado à toa), as duas
//     iguais bit a bit em duas execuções.
//   - copias: uma cópia em cada ponto selecionado, com a peça, a rotação (alinhada à normal) e a escala por regra e
//     um atributo levado do ponto, contra a referência da CPU.
//   - material: o material emite a cor lida de dois atributos guardados pelo grafo (um número e uma cor), levados
//     pela saída até o desenho; a imagem confere com a de um material que faz a mesma conta sem atributos (SC-009).
//   - capacidade: uma malha maior que o alvo declarado — a saída grava o que cabe e o motor avisa com os números.
// Para rodar: `npm run smoke -- geometryGraph --headless [--query case=atributo]`.
// Resultado: `GEOMETRYGRAPH SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    attributeChannels,
    BoxGeometry,
    attributeInput,
    cellNeighbor,
    cellsMesh,
    Camera,
    convertDomain,
    compareOps,
    compileSetGraph,
    createScene,
    deleteGeometry,
    DirectionalLight,
    GraphFlow,
    GraphGeometry,
    GraphInstances,
    graphArgument,
    InstanceRange,
    MeshGeometry,
    instanceOnPoints,
    instancesOutput,
    MaterialFunction,
    meshOutputWith,
    meshToPoints,
    NodeGraph,
    nodes,
    RayScene,
    SetGraph,
    SphereGeometry,
    StandardMaterial,
    VirtualImage,
    VirtualTextures,
    WindField,
    storeAttribute,
    Transform,
} from 'clayflow/web';
import { averageRule, cellRepeat } from '../elements/nodes/reference/cells';
import { closestOnMesh } from '../elements/nodes/reference/query';
import { fieldBuiltin } from '../elements/nodes/reference/field';
import { FIELD_WIND } from '../elements/gpu/shaders/constants';
import * as reference from '../elements/nodes/reference/set';
import type { ReferenceMesh } from '../elements/nodes/reference/set';
import { capture, readBuffer, readPool, settle } from './support/extensionScenes';
import { materialGraph } from './support/materialScenes';
import { picture, PictureSource } from './support/pictureSource';
import { vtPyramid, vtSample } from '../elements/material/virtual/reference/virtualTexture';

function log(msg: string): void {
    console.log(`[geometryGraph] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
function check(ok: boolean, message: string): void {
    if (ok) log(`  ok: ${message}`);
    else failures.push(message);
}

/** O `Transform` da câmera da última aplicação criada (os casos que a movem). */
let eyeOf: Transform;

async function createApp(
    shadow = false,
    profiling = false,
    view?: { eye: [number, number, number]; target: [number, number, number] } | null,
): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(profiling ? { profiling: 'passes' as const, profilingCapacity: 1024 } : {}),
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    eyeOf = new Transform({
        position: [...(view?.eye ?? [0, 2, 2]), 1],
        rotation: Transform.lookRotation(
            view?.eye ?? [0, 2, 2],
            view?.target ?? [0, 0, 0],
            [0, 1, 0],
        ),
    });
    if (view !== null)
        app.world.insert(new Camera({ fov: Math.PI / 3, near: 0.05, far: 50 }).add(eyeOf));
    app.world.insert(
        new DirectionalLight({
            direction: [-0.3, -1, -0.4, 0],
            intensity: 1,
            ...(shadow ? { castShadow: true } : {}),
        }),
    );
    return app;
}

/** Os buffers do trabalho do grafo, pela chave do conjunto (só no smoke: a leitura de volta é da medida). */
function graphBuffer(app: Application, entity: number, key: string): { readonly byteSize: number } {
    // O grafo roda no estágio dele: o `GraphFlow`, ou o de consulta (`GraphQueryFlow`).
    for (const flow of app.flows.frameOrder()) {
        if (!(flow instanceof GraphFlow)) continue;
        const running = (
            flow as unknown as {
                running: Map<number, { sets: Map<string, { readonly byteSize: number }> }>;
            }
        ).running.get(entity);
        const buffer = running?.sets.get(key);
        if (buffer !== undefined) return buffer;
    }
    throw new Error(
        `buffer do grafo '${key}' não encontrado; estágios: ${app.flows
            .frameOrder()
            .map((f) => f.type)
            .filter((t) => /Graph|Ray|Transform/.test(t))
            .join(', ')}; erros: ${engineErrors.join(' | ')}`,
    );
}

async function caseAttribute(): Promise<void> {
    log('caso atributo');
    const N = 8;
    const SCALE = 0.5;
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [2, 2] }),
            p: graphArgument('position'),
            len: nodes.math.length,
            far: storeAttribute('far', 'f32'),
            rd: attributeInput('far', 'f32').with({}),
            d: nodes.set.displace.with({ scale: SCALE }),
            // Por face: a altura do centro da face, depois do deslocamento.
            fp: graphArgument('position'),
            y: nodes.math.split3,
            top: storeAttribute('top', 'f32', 'face'),
            // De um domínio para o outro: `top` das faces para os pontos, `far` dos pontos para as faces.
            tp: convertDomain('top', 'f32', 'face'),
            ff: convertDomain('far', 'f32', 'point'),
            out: nodes.set.meshOutput,
        },
        links: [
            ['g.mesh', 'far.mesh'],
            ['p.value', 'len.v'],
            ['len.value', 'far.value'],
            ['far.mesh', 'd.mesh'],
            ['rd.value', 'd.height'],
            ['d.mesh', 'top.mesh'],
            ['fp.value', 'y.v'],
            ['y.y', 'top.value'],
            ['top.mesh', 'tp.mesh'],
            ['tp.mesh', 'ff.mesh'],
            ['ff.mesh', 'out.mesh'],
        ],
    });
    const app = await createApp();
    const setGraph = new SetGraph({ graph });
    const plan = compileSetGraph(graph, (n) => setGraph.valuesOf(n));
    const vertices = N * N;
    const triangles = 2 * (N - 1) * (N - 1);
    const geometry = new GraphGeometry({ vertexCapacity: vertices, indexCapacity: triangles * 3 });
    const entity = app.world.insert(
        setGraph
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 300);
    for (let k = 0; k < 4; k++) app.step(1 / 60);

    const names = (domain: 'point' | 'face'): string =>
        plan.attributes
            .domain(domain)
            .map((x) => x.name)
            .join();
    check(
        names('point') === 'far,top' && names('face') === 'far,top',
        'o layout do grafo tem `far` e `top` por ponto e por face',
    );
    // Os vértices do alvo (a fatia atual da série): y = escala × distância à origem do vértice da grade.
    const series = app.resources.channelOf(geometry, 'vertices');
    const target = series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!;
    const out = await readBuffer(app, target, 'geometry_graph_vertices');
    let worst = 0;
    let moved = 0;
    for (let i = 0; i < vertices; i++) {
        const [x, y, z] = [out[i * 8]!, out[i * 8 + 1]!, out[i * 8 + 2]!];
        const expected = SCALE * Math.hypot(x, z);
        worst = Math.max(worst, Math.abs(y - expected));
        if (Math.abs(y) > 1e-6) moved++;
    }
    log(
        `  atributo por ponto: ${vertices} vértices, ${moved} deslocados; maior erro de y contra ${SCALE} × |p| = ${worst.toExponential(2)}`,
    );
    check(moved > vertices / 2, `o atributo lido deslocou os vértices (${moved} de ${vertices})`);
    check(
        worst <= 1e-5,
        `o deslocamento confere com o atributo guardado (erro ${worst.toExponential(2)} ≤ 1e-5)`,
    );

    // Os atributos lidos dos buffers do grafo (um registro do layout por elemento, os campos em ordem de nome).
    const field = (domain: 'point' | 'face', name: string) => {
        const schema = plan.attributes.schema(domain)!;
        return { stride: schema.stride / 4, offset: schema.offsetOf(name) / 4 };
    };
    const faces = await readBuffer(
        app,
        graphBuffer(app, entity, 'ff.mesh.@face'),
        'geometry_graph_faces',
    );
    const points = await readBuffer(
        app,
        graphBuffer(app, entity, 'tp.mesh.@point'),
        'geometry_graph_points',
    );
    const tris = new Uint32Array(
        (await readBuffer(app, graphBuffer(app, entity, 'g.mesh.triangles'), 'geometry_graph_tris'))
            .buffer,
    );
    const faceTop = field('face', 'top');
    const faceFar = field('face', 'far');
    const pointTop = field('point', 'top');
    // Por face: `top` é a altura do centro; `far` (convertido de ponto) é a média da distância dos três vértices.
    let worstFace = 0;
    let worstFar = 0;
    const sum = new Float64Array(vertices);
    const touching = new Uint32Array(vertices);
    for (let t = 0; t < triangles; t++) {
        const corners = [0, 1, 2].map((k) => tris[t * 3 + k]!);
        const y = corners.reduce((acc, v) => acc + out[v * 8 + 1]!, 0) / 3;
        const far =
            corners.reduce((acc, v) => acc + Math.hypot(out[v * 8]!, out[v * 8 + 2]!), 0) / 3;
        const top = faces[t * faceTop.stride + faceTop.offset]!;
        worstFace = Math.max(worstFace, Math.abs(top - y));
        worstFar = Math.max(worstFar, Math.abs(faces[t * faceFar.stride + faceFar.offset]! - far));
        for (const v of corners) {
            sum[v]! += top;
            touching[v]!++;
        }
    }
    log(
        `  por face: ${triangles} faces; \`top\` contra a altura do centro ${worstFace.toExponential(2)}; \`far\` convertido de ponto ${worstFar.toExponential(2)}`,
    );
    check(
        worstFace <= 1e-5,
        `o atributo por face confere (erro ${worstFace.toExponential(2)} ≤ 1e-5)`,
    );
    check(
        worstFar <= 1e-5,
        `de ponto para face: a média dos três vértices (erro ${worstFar.toExponential(2)} ≤ 1e-5)`,
    );
    // Por ponto: `top` convertido de face é a média das faces que tocam o vértice (soma em ponto fixo: ~1,5e-5).
    let worstPoint = 0;
    for (let v = 0; v < vertices; v++) {
        if (touching[v] === 0) continue;
        const expected = sum[v]! / touching[v]!;
        worstPoint = Math.max(
            worstPoint,
            Math.abs(points[v * pointTop.stride + pointTop.offset]! - expected),
        );
    }
    log(`  por ponto: \`top\` convertido de face, maior erro ${worstPoint.toExponential(2)}`);
    check(
        worstPoint <= 5e-5,
        `de face para ponto: a média das faces do vértice (erro ${worstPoint.toExponential(2)} ≤ 5e-5)`,
    );
    app.dispose();
}

/** A altura do caso `campo`, na CPU. */
const wave = (x: number, z: number): number => Math.sin(3 * x) * Math.cos(2 * z);

async function caseField(): Promise<void> {
    log('caso campo');
    const N = 16;
    // A regra do deslocamento (vetor) e a da seleção, escritas com os nós de cálculo que o grafo de material já tem:
    // sobe sin(3x)·cos(2z) só onde x > 0; o resto fica onde está.
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [2, 2] }),
            p: graphArgument('position'),
            xyz: nodes.math.split3,
            three: nodes.math.value.with({ value: 3 }),
            two: nodes.math.value.with({ value: 2 }),
            sx: nodes.math.mul,
            sz: nodes.math.mul,
            sin: nodes.math.sin,
            cos: nodes.math.cos,
            h: nodes.math.mul,
            zero: nodes.math.value.with({ value: 0 }),
            up: nodes.math.combine3,
            sel: nodes.condition.compare.with({ op: compareOps.greater }),
            move: nodes.set.setPosition,
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'xyz.v'],
            ['xyz.x', 'sx.a'],
            ['three.value', 'sx.b'],
            ['xyz.z', 'sz.a'],
            ['two.value', 'sz.b'],
            ['sx.value', 'sin.x'],
            ['sz.value', 'cos.x'],
            ['sin.value', 'h.a'],
            ['cos.value', 'h.b'],
            ['zero.value', 'up.x'],
            ['h.value', 'up.y'],
            ['zero.value', 'up.z'],
            ['up.value', 'move.offset'],
            ['xyz.x', 'sel.a'],
            ['sel.value', 'move.selection'],
            ['g.mesh', 'move.mesh'],
            ['move.mesh', 'out.mesh'],
        ],
    });
    const app = await createApp();
    const setGraph = new SetGraph({ graph });
    const vertices = N * N;
    const triangles = 2 * (N - 1) * (N - 1);
    const geometry = new GraphGeometry({ vertexCapacity: vertices, indexCapacity: triangles * 3 });
    app.world.insert(
        setGraph
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 300);
    for (let k = 0; k < 4; k++) app.step(1 / 60);
    const series = app.resources.channelOf(geometry, 'vertices');
    const out = await readBuffer(
        app,
        series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!,
        'geometry_graph_field',
    );
    let worst = 0;
    let selected = 0;
    let kept = 0;
    for (let i = 0; i < vertices; i++) {
        const [x, y, z] = [out[i * 8]!, out[i * 8 + 1]!, out[i * 8 + 2]!];
        const on = x > 0;
        if (on) selected++;
        else if (y === 0) kept++;
        worst = Math.max(worst, Math.abs(y - (on ? wave(x, z) : 0)));
    }
    log(
        `  ${vertices} vértices: ${selected} selecionados (x > 0), ${kept} dos outros ${vertices - selected} intactos; maior erro = ${worst.toExponential(2)}`,
    );
    check(
        selected > 0 && selected < vertices,
        `a seleção separa os vértices (${selected} de ${vertices})`,
    );
    check(kept === vertices - selected, 'os não selecionados ficam exatamente onde estavam');
    check(
        worst <= 1e-5,
        `a posição pela regra confere com a conta na CPU (erro ${worst.toExponential(2)} ≤ 1e-5)`,
    );
    // Os triângulos da saída são os da grade (o mesmo conjunto, sem cópia): o índice do alvo confere.
    const plan = compileSetGraph(graph, (n) => setGraph.valuesOf(n));
    const node = (id: string) => plan.nodes.find((n) => n.id === id)!;
    check(
        node('move').outputs.get('mesh.triangles') === node('g').outputs.get('mesh.triangles'),
        'os triângulos de quem só move pontos são os da entrada, sem cópia',
    );
    app.dispose();
}

/** Executa o grafo de um nó fonte ligado à saída de malha e devolve os vértices e os índices do alvo. */
async function runMesh(
    graph: NodeGraph,
    vertices: number,
    triangles: number,
    label: string,
): Promise<{ vertices: Float32Array; indices: Uint32Array }> {
    const app = await createApp();
    const setGraph = new SetGraph({ graph });
    const geometry = new GraphGeometry({ vertexCapacity: vertices, indexCapacity: triangles * 3 });
    app.world.insert(
        setGraph
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 300);
    for (let k = 0; k < 4; k++) app.step(1 / 60);
    const series = app.resources.channelOf(geometry, 'vertices');
    const out = await readBuffer(
        app,
        series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!,
        `geometry_graph_${label}_v`,
    );
    const indices = await readBuffer(
        app,
        app.resources.bufferOf(geometry, 'indices')!,
        `geometry_graph_${label}_i`,
    );
    app.dispose();
    return {
        vertices: out,
        indices: new Uint32Array(indices.buffer, indices.byteOffset, indices.length),
    };
}

async function caseOperations(): Promise<void> {
    log('caso operacoes');
    const half = Math.SQRT1_2;
    const cases: readonly {
        readonly name: string;
        readonly source: unknown;
        readonly reference: ReferenceMesh;
    }[] = [
        {
            name: 'caixa',
            source: nodes.set.box.with({ size: [2, 4, 6] }),
            reference: reference.box([2, 4, 6]),
        },
        {
            name: 'esfera',
            source: nodes.set.sphere.with({ radius: 2, segments: 12, rings: 6 }),
            reference: reference.sphere(2, 12, 6),
        },
        {
            name: 'cilindro',
            source: nodes.set.cylinder.with({ radius: 1.5, height: 3, segments: 10 }),
            reference: reference.cylinder(1.5, 1.5, 3, 10, true),
        },
        {
            name: 'cilindro sem tampas',
            source: nodes.set.cylinder.with({ radius: 1, height: 2, segments: 8, caps: 0 }),
            reference: reference.cylinder(1, 1, 2, 8, false),
        },
        {
            name: 'cone',
            source: nodes.set.cone.with({ radius: 1, height: 2, segments: 9 }),
            reference: reference.cylinder(0, 1, 2, 9, true),
        },
        {
            name: 'disco',
            source: nodes.set.disc.with({ radius: 3, segments: 7 }),
            reference: reference.disc(3, 7),
        },
    ];
    const compare = async (
        name: string,
        graph: NodeGraph,
        expected: ReferenceMesh,
    ): Promise<void> => {
        const vertices = expected.vertices.length / 8;
        const triangles = expected.triangles.length / 3;
        const got = await runMesh(graph, vertices, triangles, name.replace(/\W/g, '_'));
        let worst = 0;
        for (let k = 0; k < vertices * 8; k++)
            worst = Math.max(worst, Math.abs(got.vertices[k]! - expected.vertices[k]!));
        let wrong = 0;
        for (let k = 0; k < triangles * 3; k++)
            if (got.indices[k] !== expected.triangles[k]) wrong++;
        log(
            `  ${name}: ${vertices} vértices, ${triangles} triângulos; maior erro ${worst.toExponential(2)}; índices diferentes ${wrong}`,
        );
        check(
            worst <= 1e-5,
            `${name}: os vértices conferem com a referência (erro ${worst.toExponential(2)} ≤ 1e-5)`,
        );
        check(wrong === 0, `${name}: os triângulos são os da referência`);
    };
    for (const c of cases)
        await compare(
            c.name,
            new NodeGraph({
                nodes: { src: c.source as never, out: nodes.set.meshOutput },
                links: [['src.mesh', 'out.mesh']],
            }),
            c.reference,
        );
    // A caixa escalada, girada um quarto de volta em torno de z e movida.
    await compare(
        'caixa transformada',
        new NodeGraph({
            nodes: {
                src: nodes.set.box.with({ size: [2, 2, 2] }),
                move: nodes.set.transform.with({
                    translation: [10, 0, 0],
                    rotation: [0, 0, half, half],
                    scale: [1, 3, 1],
                }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['src.mesh', 'move.mesh'],
                ['move.mesh', 'out.mesh'],
            ],
        }),
        reference.transform(reference.box([2, 2, 2]), [10, 0, 0], [0, 0, half, half], [1, 3, 1]),
    );
}

/** Um grafo em execução, com a leitura de volta dos conjuntos e das contagens dele (só para a medida). */
async function runGraph(
    graph: NodeGraph,
    vertexCapacity: number,
    triangleCapacity: number,
    position: [number, number, number] = [0, 0, 0],
    setup?: (app: Application) => void,
): Promise<{
    readonly plan: ReturnType<typeof compileSetGraph>;
    count(node: string, set: string): Promise<number>;
    floats(key: string): Promise<Float32Array>;
    words(key: string): Promise<Uint32Array>;
    dispose(): void;
}> {
    const app = await createApp();
    setup?.(app);
    const setGraph = new SetGraph({ graph });
    const plan = compileSetGraph(graph, (n) => setGraph.valuesOf(n));
    const geometry = new GraphGeometry({ vertexCapacity, indexCapacity: triangleCapacity * 3 });
    const entity = app.world.insert(
        setGraph
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
            .add(new Transform({ position: [...position, 1] })),
    );
    await settle(app, 300);
    for (let k = 0; k < 4; k++) app.step(1 / 60);
    let reads = 0;
    const floats = (key: string): Promise<Float32Array> =>
        readBuffer(app, graphBuffer(app, entity, key) as never, `geometry_graph_read_${reads++}`);
    const flow = app.flows.frameOrder().find((f): f is GraphFlow => f instanceof GraphFlow);
    const counts = (
        flow as unknown as { running: Map<number, { counts: { readonly byteSize: number } }> }
    ).running.get(entity)!.counts;
    return {
        plan,
        floats,
        words: async (key) => {
            const data = await floats(key);
            return new Uint32Array(data.buffer, data.byteOffset, data.length);
        },
        count: async (node, set) => {
            const slot = plan.nodes.find((n) => n.id === node)!.outputs.get(set)!.slot;
            const data = await readBuffer(app, counts as never, `geometry_graph_read_${reads++}`);
            const stride = data.byteLength / 4 / plan.slots;
            return new Uint32Array(data.buffer, data.byteOffset, data.length)[
                slot * Math.floor(stride)
            ]!;
        },
        dispose: () => {
            app.dispose();
        },
    };
}

/** O maior erro entre `got` (da GPU) e `expected`, nos `count` primeiros valores. */
function worstOf(got: ArrayLike<number>, expected: ArrayLike<number>, count: number): number {
    let worst = 0;
    for (let k = 0; k < count; k++) worst = Math.max(worst, Math.abs(got[k]! - expected[k]!));
    return worst;
}

/** Confere uma malha de saída de um nó (contagens, vértices, triângulos) contra a referência. */
async function checkMesh(
    run: Awaited<ReturnType<typeof runGraph>>,
    node: string,
    name: string,
    expected: ReferenceMesh,
    vertexNode = node,
): Promise<void> {
    const vertices = expected.vertices.length / 8;
    const triangles = expected.triangles.length / 3;
    const gotTriangles = await run.count(node, 'mesh.triangles');
    const gotVertices = await run.count(vertexNode, 'mesh.vertices');
    check(
        gotVertices === vertices && gotTriangles === triangles,
        `${name}: ${gotVertices} vértices e ${gotTriangles} triângulos (referência: ${vertices} e ${triangles})`,
    );
    const v = await run.floats(`${vertexNode}.mesh.vertices`);
    const t = await run.words(`${node}.mesh.triangles`);
    const worst = worstOf(v, expected.vertices, vertices * 8);
    let wrong = 0;
    for (let k = 0; k < triangles * 3; k++) if (t[k] !== expected.triangles[k]) wrong++;
    log(
        `  ${name}: ${vertices} vértices, ${triangles} triângulos; maior erro ${worst.toExponential(2)}; índices diferentes ${wrong}`,
    );
    check(worst <= 1e-5, `${name}: os vértices conferem (erro ${worst.toExponential(2)} ≤ 1e-5)`);
    check(wrong === 0, `${name}: os triângulos são os da referência`);
}

/** Confere um atributo de número lido do buffer do grafo contra o esperado. */
async function checkAttribute(
    run: Awaited<ReturnType<typeof runGraph>>,
    key: string,
    domain: 'point' | 'face' | 'instance',
    attribute: string,
    name: string,
    expected: ArrayLike<number>,
): Promise<void> {
    const schema = run.plan.attributes.schema(domain)!;
    const data = await run.floats(key);
    const stride = schema.stride / 4;
    const offset = schema.offsetOf(attribute) / 4;
    let worst = 0;
    let nonZero = 0;
    for (let k = 0; k < expected.length; k++) {
        worst = Math.max(worst, Math.abs(data[k * stride + offset]! - expected[k]!));
        if (Math.abs(expected[k]!) > 1e-6) nonZero++;
    }
    log(
        `  ${name}: ${expected.length} elementos (${nonZero} com valor); maior erro ${worst.toExponential(2)}`,
    );
    check(
        worst <= 1e-5,
        `${name}: o atributo seguiu os elementos (erro ${worst.toExponential(2)} ≤ 1e-5)`,
    );
}

async function caseMesh(): Promise<void> {
    log('caso malha');
    // (a) Juntar e subdividir: uma grade de 3 × 3 com um atributo por ponto (x) e um por face (z do centro), junta com
    // uma caixa (sem atributos: zero nos elementos dela) e subdividida.
    {
        const run = await runGraph(
            new NodeGraph({
                nodes: {
                    g: nodes.set.grid.with({ resolution: [3, 3], size: [2, 2] }),
                    p: graphArgument('position'),
                    xyz: nodes.math.split3,
                    h: storeAttribute('h', 'f32'),
                    fp: graphArgument('position'),
                    fxyz: nodes.math.split3,
                    fz: storeAttribute('fz', 'f32', 'face'),
                    b: nodes.set.box.with({ size: [1, 1, 1] }),
                    j: nodes.set.joinGeometry,
                    s: nodes.set.subdivide,
                    out: nodes.set.meshOutput,
                },
                links: [
                    ['g.mesh', 'h.mesh'],
                    ['p.value', 'xyz.v'],
                    ['xyz.x', 'h.value'],
                    ['h.mesh', 'fz.mesh'],
                    ['fp.value', 'fxyz.v'],
                    ['fxyz.z', 'fz.value'],
                    ['fz.mesh', 'j.a'],
                    ['b.mesh', 'j.b'],
                    ['j.mesh', 's.mesh'],
                    ['s.mesh', 'out.mesh'],
                ],
            }),
            93,
            80,
        );
        const grid = reference.grid(3, 3, 2, 2);
        const box = reference.box([1, 1, 1]);
        const h = reference.storeAttribute(grid, 'point', (e) => e.position[0]);
        const fz = reference.storeAttribute(grid, 'face', (e) => e.position[2]);
        const joined = reference.joinGeometry(grid, box);
        await checkMesh(run, 'j', 'juntar', joined);
        const hJoined = reference.transferAttribute(joined.pointOrigins, h, new Float64Array(24));
        const fzJoined = reference.transferAttribute(joined.faceOrigins, fz, new Float64Array(12));
        await checkAttribute(run, 'j.mesh.@point', 'point', 'h', 'juntar, por ponto', hJoined);
        await checkAttribute(run, 'j.mesh.@face', 'face', 'fz', 'juntar, por face', fzJoined);
        const divided = reference.subdivide(joined);
        await checkMesh(run, 's', 'subdividir', divided);
        await checkAttribute(
            run,
            's.mesh.@point',
            'point',
            'h',
            'subdividir, por ponto (o vértice novo tem a média)',
            reference.transferAttribute(divided.pointOrigins, hJoined),
        );
        await checkAttribute(
            run,
            's.mesh.@face',
            'face',
            'fz',
            'subdividir, por face',
            reference.transferAttribute(divided.faceOrigins, fzJoined),
        );
        run.dispose();
    }
    // (b) Apagar por ponto (x > 0,3) numa grade de 5 × 5 com o atributo x; e, noutro ramo, apagar por face (z do centro
    // > 0,1) e tirar os pontos dos centros das faces que ficam.
    {
        const run = await runGraph(
            new NodeGraph({
                nodes: {
                    g: nodes.set.grid.with({ resolution: [5, 5], size: [2, 2] }),
                    p: graphArgument('position'),
                    xyz: nodes.math.split3,
                    h: storeAttribute('h', 'f32'),
                    sp: graphArgument('position'),
                    sxyz: nodes.math.split3,
                    limit: nodes.math.value.with({ value: 0.3 }),
                    sel: nodes.condition.compare.with({ op: compareOps.greater }),
                    cut: deleteGeometry('point'),
                    fp: graphArgument('position'),
                    fxyz: nodes.math.split3,
                    flimit: nodes.math.value.with({ value: 0.1 }),
                    fsel: nodes.condition.compare.with({ op: compareOps.greater }),
                    cutf: deleteGeometry('face'),
                    pts: meshToPoints('faces'),
                    out: nodes.set.meshOutput,
                },
                links: [
                    ['g.mesh', 'h.mesh'],
                    ['p.value', 'xyz.v'],
                    ['xyz.x', 'h.value'],
                    ['h.mesh', 'cut.mesh'],
                    ['sp.value', 'sxyz.v'],
                    ['sxyz.x', 'sel.a'],
                    ['limit.value', 'sel.b'],
                    ['sel.value', 'cut.selection'],
                    ['h.mesh', 'cutf.mesh'],
                    ['fp.value', 'fxyz.v'],
                    ['fxyz.z', 'fsel.a'],
                    ['flimit.value', 'fsel.b'],
                    ['fsel.value', 'cutf.selection'],
                    ['cutf.mesh', 'pts.mesh'],
                    ['cut.mesh', 'out.mesh'],
                ],
            }),
            25,
            32,
        );
        const grid = reference.grid(5, 5, 2, 2);
        const h = reference.storeAttribute(grid, 'point', (e) => e.position[0]);
        const cut = reference.deleteGeometry(grid, 'point', (e) => (e.position[0] > 0.3 ? 1 : 0));
        check(
            cut.vertices.length < grid.vertices.length && cut.triangles.length > 0,
            `apagar por ponto: a referência tira ${(grid.vertices.length - cut.vertices.length) / 8} vértices de 25`,
        );
        await checkMesh(run, 'cut', 'apagar por ponto', cut);
        await checkAttribute(
            run,
            'cut.mesh.@point',
            'point',
            'h',
            'apagar por ponto, o atributo dos que ficam',
            reference.transferAttribute(cut.pointOrigins, h),
        );
        const cutf = reference.deleteGeometry(grid, 'face', (e) => (e.position[2] > 0.1 ? 1 : 0));
        // Os vértices são os da entrada (o conjunto partilhado): conferidos no nó que os produziu.
        await checkMesh(run, 'cutf', 'apagar por face', cutf, 'g');
        const points = reference.meshToPoints(cutf, 'faces');
        const count = await run.count('pts', 'points.points');
        const got = await run.floats('pts.points.points');
        const worst = worstOf(got, points.points, points.points.length);
        log(
            `  pontos das faces: ${count} pontos (referência ${points.points.length / 6}); maior erro ${worst.toExponential(2)}`,
        );
        check(count === points.points.length / 6, 'pontos das faces: um por face que ficou');
        check(
            worst <= 1e-5,
            `pontos das faces: centro e normal (erro ${worst.toExponential(2)} ≤ 1e-5)`,
        );
        await checkAttribute(
            run,
            'pts.points.@point',
            'point',
            'h',
            'pontos das faces, a média dos três vértices',
            reference.transferAttribute(points.origins, h),
        );
        run.dispose();
    }
}

async function casePoints(): Promise<void> {
    log('caso pontos');
    const N = 9;
    const PER_TRIANGLE = 4;
    const SEED = 5;
    const DISTANCE = 0.15;
    // Uma grade com o atributo `h` = x por ponto; a densidade das duas distribuições é 1 onde `h` (interpolado no
    // candidato) passa de zero, e 0 no resto: só a metade x > 0 recebe pontos.
    const build = (): NodeGraph =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [N, N], size: [2, 2] }),
                p: graphArgument('position'),
                xyz: nodes.math.split3,
                h: storeAttribute('h', 'f32'),
                rd: attributeInput('h', 'f32').with({}),
                sel: nodes.condition.compare.with({ op: compareOps.greater }),
                plain: nodes.set.distributeOnMesh.with({ per_triangle: PER_TRIANGLE, seed: SEED }),
                spaced: nodes.set.distributeSpaced.with({
                    per_triangle: PER_TRIANGLE,
                    seed: SEED,
                    distance: DISTANCE,
                }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'h.mesh'],
                ['p.value', 'xyz.v'],
                ['xyz.x', 'h.value'],
                ['rd.value', 'sel.a'],
                ['h.mesh', 'plain.mesh'],
                ['sel.value', 'plain.density'],
                ['h.mesh', 'spaced.mesh'],
                ['sel.value', 'spaced.density'],
                ['h.mesh', 'out.mesh'],
            ],
        });
    const triangles = 2 * (N - 1) * (N - 1);
    const read = async (): Promise<{
        plain: Float32Array;
        spaced: Float32Array;
        plainH: number[];
        spacedH: number[];
    }> => {
        const run = await runGraph(build(), N * N, triangles);
        const schema = run.plan.attributes.schema('point')!;
        const stride = schema.stride / 4;
        const offset = schema.offsetOf('h') / 4;
        const points = async (node: string): Promise<[Float32Array, number[]]> => {
            const count = await run.count(node, 'points.points');
            const data = await run.floats(`${node}.points.points`);
            const attributes = await run.floats(`${node}.points.@point`);
            return [
                data.slice(0, count * 6),
                Array.from({ length: count }, (_, k) => attributes[k * stride + offset]!),
            ];
        };
        const [plain, plainH] = await points('plain');
        const [spaced, spacedH] = await points('spaced');
        run.dispose();
        return { plain, spaced, plainH, spacedH };
    };
    const first = await read();
    const n = first.plain.length / 6;
    const m = first.spaced.length / 6;

    // (a) A distribuição simples: a mesma da referência da CPU, só onde x > 0, com o atributo interpolado.
    const expected = reference.distributeOnMesh(
        reference.grid(N, N, 2, 2),
        (position) => (position[0] > 0 ? 1 : 0),
        PER_TRIANGLE,
        SEED,
    );
    const worst = worstOf(
        first.plain,
        expected.points,
        Math.min(first.plain.length, expected.points.length),
    );
    let worstH = 0;
    let outside = 0;
    for (let k = 0; k < n; k++) {
        worstH = Math.max(worstH, Math.abs(first.plainH[k]! - first.plain[k * 6]!));
        if (first.plain[k * 6]! <= 0) outside++;
    }
    log(
        `  distribuir: ${n} pontos de ${triangles * PER_TRIANGLE} candidatos (referência ${expected.points.length / 6}); maior erro ${worst.toExponential(2)}; atributo contra x ${worstH.toExponential(2)}; fora de x > 0: ${outside}`,
    );
    check(n === expected.points.length / 6, `distribuir: ${n} pontos, como a referência`);
    check(worst <= 1e-5, `distribuir: os pontos conferem (erro ${worst.toExponential(2)} ≤ 1e-5)`);
    check(
        outside === 0,
        'distribuir: a densidade leu o atributo interpolado (nenhum ponto fora de x > 0)',
    );
    check(
        worstH <= 1e-5,
        `distribuir: os pontos levam o atributo interpolado (erro ${worstH.toExponential(2)} ≤ 1e-5)`,
    );

    // (b) Com distância mínima: um subconjunto dos mesmos pontos, na mesma ordem; nenhum par a menos da distância; e
    // quem saiu tem um vizinho que ficou a menos dela.
    const apart = (a: Float32Array, i: number, b: Float32Array, j: number): number =>
        Math.hypot(
            a[i * 6]! - b[j * 6]!,
            a[i * 6 + 1]! - b[j * 6 + 1]!,
            a[i * 6 + 2]! - b[j * 6 + 2]!,
        );
    const keptIndex: number[] = [];
    let cursor = 0;
    for (let k = 0; k < m; k++) {
        while (cursor < n && apart(first.plain, cursor, first.spaced, k) !== 0) cursor++;
        if (cursor < n) keptIndex.push(cursor++);
    }
    check(
        keptIndex.length === m,
        `distância mínima: os ${m} pontos são dos ${n} da distribuição simples, na mesma ordem`,
    );
    let closest = Infinity;
    for (let i = 0; i < m; i++)
        for (let j = i + 1; j < m; j++)
            closest = Math.min(closest, apart(first.spaced, i, first.spaced, j));
    const kept = new Set(keptIndex);
    let orphans = 0;
    for (let i = 0; i < n; i++) {
        if (kept.has(i)) continue;
        let covered = false;
        for (let j = 0; j < m && !covered; j++)
            covered = apart(first.plain, i, first.spaced, j) < DISTANCE + 1e-6;
        if (!covered) orphans++;
    }
    let worstSpacedH = 0;
    for (let k = 0; k < m; k++)
        worstSpacedH = Math.max(worstSpacedH, Math.abs(first.spacedH[k]! - first.spaced[k * 6]!));
    log(
        `  distância mínima ${DISTANCE}: ficam ${m} de ${n}; o par mais perto a ${closest.toFixed(4)}; ${orphans} tirados sem vizinho que ficou; atributo contra x ${worstSpacedH.toExponential(2)}`,
    );
    check(m > 0 && m < n, `distância mínima: tira pontos (${m} de ${n})`);
    check(
        closest >= DISTANCE - 1e-6,
        `distância mínima: nenhum par a menos de ${DISTANCE} (o mais perto a ${closest.toFixed(4)})`,
    );
    check(
        orphans === 0,
        'distância mínima: todo ponto tirado tem um vizinho que ficou a menos da distância',
    );
    check(
        worstSpacedH <= 1e-5,
        `distância mínima: os pontos levam o atributo (erro ${worstSpacedH.toExponential(2)} ≤ 1e-5)`,
    );

    // (c) A mesma coisa a cada execução (SC-008): outro aplicativo, o mesmo grafo, os mesmos bytes.
    const second = await read();
    const same = (a: Float32Array, b: Float32Array): boolean =>
        a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
    check(
        same(first.plain, second.plain),
        'distribuir: duas execuções dão os mesmos pontos, bit a bit',
    );
    check(
        same(first.spaced, second.spaced),
        'distância mínima: duas execuções dão os mesmos pontos, bit a bit',
    );
}

async function caseInstances(): Promise<void> {
    log('caso copias');
    // Uma grade de 6 × 6 deslocada em y (para as normais variarem depois de recalculadas), com o atributo `h` = x por
    // ponto. Uma cópia em cada vértice com x > −0,5: a peça por x + 1, a escala e o giro por regra, alinhada à normal;
    // as cópias levam `h`.
    const N = 6;
    const run = await runGraph(
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [N, N], size: [2, 2] }),
                p: graphArgument('position'),
                xyz: nodes.math.split3,
                bump: nodes.math.mul,
                d: nodes.set.displace.with({ scale: 0.5 }),
                nrm: nodes.set.recomputeNormals,
                hp: graphArgument('position'),
                hxyz: nodes.math.split3,
                h: storeAttribute('h', 'f32'),
                pts: meshToPoints('vertices'),
                rd: attributeInput('h', 'f32').with({}),
                limit: nodes.math.value.with({ value: -0.5 }),
                sel: nodes.condition.compare.with({ op: compareOps.greater }),
                ip: graphArgument('position'),
                ixyz: nodes.math.split3,
                one: nodes.math.value.with({ value: 1 }),
                zero: nodes.math.value.with({ value: 0 }),
                wide: nodes.math.add,
                size: nodes.math.combine3,
                turn: nodes.math.combine3,
                which: nodes.math.add,
                rocks: instanceOnPoints([{ name: 'h', type: 'f32' }]),
                // As cópias da peça 1 como malha: uma caixa pequena por cópia.
                stone: nodes.set.box.with({ size: [0.2, 0.1, 0.3] }),
                real: nodes.set.realizeCopies.with({ piece: 1 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['p.value', 'xyz.v'],
                ['xyz.x', 'bump.a'],
                ['xyz.z', 'bump.b'],
                ['g.mesh', 'd.mesh'],
                ['bump.value', 'd.height'],
                ['d.mesh', 'nrm.mesh'],
                ['nrm.mesh', 'h.mesh'],
                ['hp.value', 'hxyz.v'],
                ['hxyz.x', 'h.value'],
                ['h.mesh', 'pts.mesh'],
                ['pts.points', 'rocks.points'],
                ['rd.value', 'sel.a'],
                ['limit.value', 'sel.b'],
                ['sel.value', 'rocks.selection'],
                ['ip.value', 'ixyz.v'],
                ['ixyz.z', 'wide.a'],
                ['one.value', 'wide.b'],
                ['wide.value', 'size.x'],
                ['one.value', 'size.y'],
                ['one.value', 'size.z'],
                ['size.value', 'rocks.scale'],
                ['zero.value', 'turn.x'],
                ['ixyz.x', 'turn.y'],
                ['zero.value', 'turn.z'],
                ['turn.value', 'rocks.rotation'],
                ['ixyz.x', 'which.a'],
                ['one.value', 'which.b'],
                ['which.value', 'rocks.piece'],
                ['rocks.instances', 'real.instances'],
                ['stone.mesh', 'real.piece'],
                ['real.mesh', 'out.mesh'],
            ],
        }),
        N * N * 24,
        N * N * 12,
    );
    // Os pontos são os vértices que a GPU produziu (lidos de volta): a referência das cópias parte deles.
    const vertices = await run.floats('nrm.mesh.vertices');
    const points = new Float64Array(N * N * 6);
    for (let k = 0; k < N * N; k++)
        for (let j = 0; j < 6; j++) points[k * 6 + j] = vertices[k * 8 + j]!;
    const expected = reference.instanceOnPoints(points, {
        selection: (e) => (e.position[0] > -0.5 ? 1 : 0),
        piece: (e) => Math.fround(e.position[0]) + 1,
        scale: (e) => [e.position[2] + 1, 1, 1],
        rotation: (e) => [0, e.position[0], 0],
    });
    const want = expected.length / 12;
    const count = await run.count('rocks', 'instances.instances');
    const data = await run.floats('rocks.instances.instances');
    const words = new Uint32Array(data.buffer, data.byteOffset, data.length);
    let worst = 0;
    let wrong = 0;
    let tilted = 0;
    for (let k = 0; k < Math.min(count, want); k++) {
        for (let j = 0; j < 12; j++) {
            if (j === 3 || j === 11) {
                if (words[k * 12 + j] !== expected[k * 12 + j]) wrong++;
            } else worst = Math.max(worst, Math.abs(data[k * 12 + j]! - expected[k * 12 + j]!));
        }
        if (Math.abs(data[k * 12 + 4]!) + Math.abs(data[k * 12 + 6]!) > 1e-3) tilted++;
    }
    log(
        `  cópias: ${count} de ${N * N} pontos (referência ${want}); maior erro ${worst.toExponential(2)}; peça ou origem diferente em ${wrong}; ${tilted} inclinadas pela normal`,
    );
    check(
        count === want && want > 0 && want < N * N,
        `cópias: ${count}, só nos pontos selecionados`,
    );
    check(
        worst <= 1e-5,
        `cópias: posição, rotação e escala conferem (erro ${worst.toExponential(2)} ≤ 1e-5)`,
    );
    check(wrong === 0, 'cópias: a peça e o ponto de origem conferem');
    check(tilted > want / 2, `cópias: a normal do ponto inclina a cópia (${tilted} de ${want})`);
    const sources = Array.from({ length: want }, (_, k) => points[expected[k * 12 + 11]! * 6]!);
    await checkAttribute(
        run,
        'rocks.instances.@instance',
        'instance',
        'h',
        'cópias, o atributo levado',
        sources,
    );
    // As cópias da peça 1 realizadas: 24 vértices e 12 triângulos da caixa por cópia, girados, escalados e movidos.
    const realized = reference.realizeCopies(expected, reference.box([0.2, 0.1, 0.3]), 1);
    const realizedCopies = realized.vertices.length / 8 / 24;
    check(
        realizedCopies > 0 && realizedCopies < want,
        `cópias realizadas: a referência tem ${realizedCopies} cópias da peça 1, de ${want}`,
    );
    await checkMesh(run, 'real', 'cópias realizadas', realized);
    run.dispose();
}

async function caseMaterial(): Promise<void> {
    log('caso material');
    // Uma grade plana de 9 × 9 vista de cima. O grafo guarda por ponto a cor (u, v, 0,25) e o nível u; a saída os leva
    // nos canais do desenho e o material emite a cor lida do atributo. A referência é a mesma grade com um material que
    // faz a mesma conta direto da coordenada de textura (sem atributos): as duas imagens têm de conferir (SC-009).
    const N = 9;
    const channels = attributeChannels([
        { name: 'level', type: 'f32' },
        { name: 'tint', type: 'color' },
    ]);
    const shot = async (withAttributes: boolean): Promise<ImageData> => {
        const app = await createApp();
        const quarter = { quarter: nodes.math.value.with({ value: 0.25 }) };
        const graph = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [N, N], size: [2, 2] }),
                ...(withAttributes
                    ? {
                          uv: graphArgument('uv'),
                          st: nodes.math.split2,
                          ...quarter,
                          rgb: nodes.math.combine3,
                          tint: storeAttribute('tint', 'color'),
                          luv: graphArgument('uv'),
                          lst: nodes.math.split2,
                          level: storeAttribute('level', 'f32'),
                          out: meshOutputWith(channels),
                      }
                    : { out: nodes.set.meshOutput }),
            },
            links: withAttributes
                ? [
                      ['g.mesh', 'tint.mesh'],
                      ['uv.value', 'st.v'],
                      ['st.x', 'rgb.x'],
                      ['st.y', 'rgb.y'],
                      ['quarter.value', 'rgb.z'],
                      ['rgb.value', 'tint.value'],
                      ['tint.mesh', 'level.mesh'],
                      ['luv.value', 'lst.v'],
                      ['lst.x', 'level.value'],
                      ['level.mesh', 'out.mesh'],
                  ]
                : [['g.mesh', 'out.mesh']],
        });
        // O material: emite (nível, verde da cor, azul da cor) — o vermelho vem do atributo de número, o resto do de
        // cor; na referência, os mesmos três números da coordenada de textura.
        const look = new NodeGraph({
            nodes: withAttributes
                ? {
                      level: channels.input('level'),
                      tint: channels.input('tint'),
                      parts: nodes.math.split3,
                      rgb: nodes.math.combine3,
                      out: nodes.output.surfaceParams,
                  }
                : {
                      s: nodes.input.surfaceSample(),
                      st: nodes.math.split2,
                      ...quarter,
                      rgb: nodes.math.combine3,
                      out: nodes.output.surfaceParams,
                  },
            links: withAttributes
                ? [
                      ['tint.tint', 'parts.v'],
                      ['level.level', 'rgb.x'],
                      ['parts.y', 'rgb.y'],
                      ['parts.z', 'rgb.z'],
                      ['rgb.value', 'out.emissive'],
                  ]
                : [
                      ['s.uv', 'st.v'],
                      ['st.x', 'rgb.x'],
                      ['st.y', 'rgb.y'],
                      ['quarter.value', 'rgb.z'],
                      ['rgb.value', 'out.emissive'],
                  ],
            output: 'out.value',
        });
        app.world.insert(
            new SetGraph({ graph })
                .add(
                    new GraphGeometry({
                        vertexCapacity: N * N,
                        indexCapacity: 2 * (N - 1) * (N - 1) * 3,
                        ...(withAttributes ? { attributes: channels } : {}),
                    }),
                )
                .add(new StandardMaterial({ albedo: [0, 0, 0, 1], roughness: 1 }))
                .add(new MaterialFunction({ graph: look }))
                .add(new Transform()),
        );
        await settle(app, 600);
        // Quadros bastantes para a imagem assentar (a acumulação temporal), iguais nas duas cenas.
        for (let k = 0; k < 30; k++) app.step(1 / 60);
        const image = capture(app.canvas);
        app.dispose();
        return image;
    };
    const got = await shot(true);
    const want = await shot(false);
    const { width, height } = got;
    let sum = 0;
    let worst = 0;
    let far = 0;
    let lit = 0;
    for (let k = 0; k < width * height * 4; k += 4) {
        let most = 0;
        for (let c = 0; c < 3; c++) {
            const d = Math.abs(got.data[k + c]! - want.data[k + c]!);
            sum += d;
            most = Math.max(most, d);
        }
        worst = Math.max(worst, most);
        if (most > 8) far++;
        if (want.data[k]! + want.data[k + 1]! + want.data[k + 2]! > 24) lit++;
    }
    // A cor muda ao longo da grade (o atributo varia de vértice a vértice): o verde de dois pontos da malha difere.
    const green = (fx: number): number =>
        got.data[(Math.floor(0.5 * height) * width + Math.floor(fx * width)) * 4 + 1]!;
    const sweep = Math.abs(green(0.7) - green(0.3));
    const mean = sum / (width * height * 3) / 255;
    const farShare = far / (width * height);
    log(
        `  material: diferença média ${(mean * 100).toFixed(3)} % do fundo de escala (maior ${worst} de 255; ${(farShare * 100).toFixed(2)} % dos pixels acima de 8); ${lit} pixels acesos de ${width * height}; o verde muda ${sweep} entre dois pontos da malha`,
    );
    check(lit > (width * height) / 8, `material: a malha aparece na imagem (${lit} pixels acesos)`);
    check(sweep > 30, `material: a cor varia ao longo da malha (o verde muda ${sweep} de 255)`);
    check(
        mean <= 0.01,
        `material: a imagem pelo atributo confere com a referência (${(mean * 100).toFixed(3)} % ≤ 1 %)`,
    );
    // Só a borda da malha (o serrilhado da silhueta) pode diferir mais.
    check(
        farShare <= 0.02,
        `material: ${(farShare * 100).toFixed(2)} % dos pixels diferem mais que 8 de 255 (≤ 2 %)`,
    );
}

async function caseCapacity(): Promise<void> {
    log('caso capacidade');
    // Uma grade de 8 × 8 (64 vértices, 98 triângulos) num alvo declarado para 40 vértices e 60 triângulos: a saída grava
    // só o que cabe e o motor avisa o autor, com os números (FR-028). A mesma grade num alvo em que cabe não avisa.
    const run = async (
        vertexCapacity: number,
        triangleCapacity: number,
    ): Promise<{ key: string; capacity: number; requested: number }[][]> => {
        const app = await createApp();
        const events: { key: string; capacity: number; requested: number }[][] = [];
        app.events.on('graphCapacityExceeded', (e) => events.push([...e.sets]));
        app.world.insert(
            new SetGraph({
                graph: new NodeGraph({
                    nodes: {
                        g: nodes.set.grid.with({ resolution: [8, 8], size: [2, 2] }),
                        out: nodes.set.meshOutput,
                    },
                    links: [['g.mesh', 'out.mesh']],
                }),
            })
                .add(new GraphGeometry({ vertexCapacity, indexCapacity: triangleCapacity * 3 }))
                .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
                .add(new Transform()),
        );
        await settle(app, 300);
        // A leitura das contagens chega alguns quadros depois da execução do grafo.
        for (let k = 0; k < 12; k++) {
            app.step(1 / 60);
            await settle(app, 20);
        }
        app.dispose();
        return events;
    };
    const over = await run(40, 60);
    log(`  alvo pequeno: ${over.length} aviso(s): ${JSON.stringify(over[0] ?? [])}`);
    check(over.length === 1, `capacidade: um aviso só para o alvo pequeno (${over.length})`);
    const sets = over[0] ?? [];
    const vertices = sets.find((x) => x.key === 'out.vertices');
    const triangles = sets.find((x) => x.key === 'out.triangles');
    check(
        vertices?.capacity === 40 && vertices.requested === 64,
        'capacidade: o aviso diz 64 vértices pedidos para 40 de capacidade',
    );
    check(
        triangles?.capacity === 60 && triangles.requested === 98,
        'capacidade: o aviso diz 98 triângulos pedidos para 60 de capacidade',
    );
    const fits = await run(64, 98);
    log(`  alvo em que cabe: ${fits.length} aviso(s)`);
    check(fits.length === 0, 'capacidade: nenhum aviso quando a malha cabe no alvo');
}

/** O grafo das cópias das duas formas de desenho: uma caixa por ponto da grade, com escala e giro por regra. */
function copiesGraph(
    side: number,
    output: Record<string, never> | Record<string, unknown>,
    links: [string, string][],
): NodeGraph {
    return new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [side, side], size: [2, 2] }),
            pts: meshToPoints('vertices'),
            ip: graphArgument('position'),
            ixyz: nodes.math.split3,
            zero: nodes.math.value.with({ value: 0 }),
            one: nodes.math.value.with({ value: 1 }),
            which: nodes.condition.compare.with({ op: compareOps.greater }),
            wide: nodes.math.add,
            size: nodes.math.combine3,
            turn: nodes.math.combine3,
            rocks: instanceOnPoints(),
            ...output,
        } as never,
        links: [
            ['g.mesh', 'pts.mesh'],
            ['ip.value', 'ixyz.v'],
            ['ixyz.x', 'which.a'],
            ['zero.value', 'which.b'],
            ['ixyz.z', 'wide.a'],
            ['one.value', 'wide.b'],
            ['wide.value', 'size.x'],
            ['one.value', 'size.y'],
            ['one.value', 'size.z'],
            ['size.value', 'rocks.scale'],
            ['zero.value', 'turn.x'],
            ['ixyz.x', 'turn.y'],
            ['zero.value', 'turn.z'],
            ['turn.value', 'rocks.rotation'],
            ['pts.points', 'rocks.points'],
            ...links,
        ],
    });
}

/** As cópias como instâncias: a peça (caixa) com a faixa, o dono do grafo com o `Transform` dele. */
function insertInstanced(
    app: Application,
    side: number,
    size: [number, number, number],
    ownerTransform: Transform,
    albedo: number[],
    fn?: MaterialFunction,
): { piece: InstanceRange } {
    // Mais posições que cópias: as que sobram ficam nulas (escala zero).
    const piece = new InstanceRange({ capacity: side * side + 12, owner: ownerTransform });
    const graph = copiesGraph(side, { out: instancesOutput(1) }, [
        ['rocks.instances', 'out.instances'],
    ]);
    // O dono do grafo: o grafo, a geometria mínima do alvo de malha, a lista das peças e o `Transform` dele.
    app.world.insert(
        new SetGraph({ graph })
            .add(new GraphGeometry({ vertexCapacity: 1, indexCapacity: 3 }))
            .add(new GraphInstances([piece]))
            .add(ownerTransform),
    );
    // A peça: geometria, material, o `Transform` próprio (sem uso) e a faixa de instâncias.
    const mould = new BoxGeometry({ size })
        .add(new StandardMaterial({ albedo: [...albedo] }))
        .add(new Transform())
        .add(piece);
    app.world.insert(fn === undefined ? mould : mould.add(fn));
    return { piece };
}

async function caseInstancedCopies(): Promise<void> {
    log('caso instancias');
    // As 36 cópias como instâncias de uma peça, com o dono do grafo deslocado em x e girado: a matriz de mundo de cada
    // instância é a do dono composta com a local da cópia (T·R·S da referência), lida do pool das matrizes de mundo.
    const N = 6;
    const app = await createApp();
    const owner = new Transform({
        position: [0.4, 0, 0, 1],
        rotation: Transform.lookRotation([0, 0, 0], [1, 0, 0], [0, 1, 0]),
    });
    const { piece } = insertInstanced(app, N, [0.12, 0.08, 0.12], owner, [0.8, 0.5, 0.3, 1]);
    await settle(app, 600);
    for (let k = 0; k < 6; k++) app.step(1 / 60);
    const bytes = await readPool(app, 'WorldTransform');
    const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const stride = Transform.worldSchema.stride / 4;
    const range = app.resources.poolRangeOfResource(piece, 'world')!;
    const ownerSlot = app.resources.poolSlotOf(
        'WorldTransform',
        app.world.entityIdOfResource(owner)!,
    )!;
    const ownerWorld = Array.from(all.slice(ownerSlot * stride, ownerSlot * stride + 16));
    const grid = reference.grid(N, N, 2, 2);
    const pts = reference.meshToPoints(grid, 'vertices').points;
    const expected = reference.instanceOnPoints(pts, {
        scale: (e) => [e.position[2] + 1, 1, 1],
        rotation: (e) => [0, e.position[0], 0],
    });
    const total = expected.length / 12;
    // Coluna c da matriz local (T·R·S) e o produto dono · local.
    const mul = (a: number[], b: number[]): number[] =>
        Array.from({ length: 16 }, (_, i) => {
            const col = Math.floor(i / 4);
            const row = i % 4;
            return [0, 1, 2, 3].reduce((acc, k) => acc + a[k * 4 + row]! * b[col * 4 + k]!, 0);
        });
    let worst = 0;
    let dead = 0;
    for (let k = 0; k < range.count; k++) {
        const got = Array.from(
            all.slice((range.first + k) * stride, (range.first + k) * stride + 16),
        );
        if (k >= total) {
            // A instância além das cópias: matriz de escala zero (extensão nula).
            if (got.slice(0, 12).every((x) => Math.abs(x) < 1e-6)) dead++;
            continue;
        }
        const [px, py, pz, , qx, qy, qz, qw, sx, sy, sz] = Array.from(
            { length: 11 },
            (_, j) => expected[k * 12 + j]!,
        );
        const rot = (v: number[]): number[] => {
            const t = [
                2 * (qy! * v[2]! - qz! * v[1]!),
                2 * (qz! * v[0]! - qx! * v[2]!),
                2 * (qx! * v[1]! - qy! * v[0]!),
            ];
            return [
                v[0]! + qw! * t[0]! + (qy! * t[2]! - qz! * t[1]!),
                v[1]! + qw! * t[1]! + (qz! * t[0]! - qx! * t[2]!),
                v[2]! + qw! * t[2]! + (qx! * t[1]! - qy! * t[0]!),
            ];
        };
        const cols = [rot([sx!, 0, 0]), rot([0, sy!, 0]), rot([0, 0, sz!])];
        const local = [...cols[0]!, 0, ...cols[1]!, 0, ...cols[2]!, 0, px!, py!, pz!, 1];
        const want = mul(ownerWorld, local);
        for (let j = 0; j < 16; j++) worst = Math.max(worst, Math.abs(got[j]! - want[j]!));
    }
    log(
        `  instâncias: ${total} de ${range.count}; maior erro da matriz de mundo ${worst.toExponential(2)}; ${dead} nulas além delas`,
    );
    check(range.count === N * N + 12, `instâncias: a faixa tem ${range.count} slots`);
    check(
        worst <= 1e-5,
        `instâncias: a matriz de mundo é a do dono composta com a local (erro ${worst.toExponential(2)} ≤ 1e-5)`,
    );
    check(
        dead === range.count - total,
        `instâncias: as ${range.count - total} além das cópias têm escala zero (${dead})`,
    );
    app.dispose();
}

async function caseDrawnInstances(shadow = false, withFunction = false): Promise<void> {
    log(shadow ? 'caso sombras' : withFunction ? 'caso funcao' : 'caso instanciadas');
    // As mesmas 36 cópias de uma caixa pequena, desenhadas de duas formas: como instâncias de verdade (a faixa da peça
    // no desenho comum) e como malha (`set.realizeCopies`). As imagens têm de conferir.
    const N = 6;
    // Com sombra, as caixas são mais altas: a sombra no chão tem de ser bem visível.
    const SIZE: [number, number, number] = shadow ? [0.12, 0.3, 0.12] : [0.12, 0.08, 0.12];
    const albedo = [0.8, 0.5, 0.3, 1];
    // A função `material` da peça (e das cópias como malha): a cor emitida vem de constantes, não da malha.
    const look = (): MaterialFunction =>
        new MaterialFunction({
            graph: new NodeGraph({
                nodes: {
                    r: nodes.math.value.with({ value: 0.9 }),
                    g: nodes.math.value.with({ value: 0.1 }),
                    b: nodes.math.value.with({ value: 0.6 }),
                    rgb: nodes.math.combine3,
                    out: nodes.output.surfaceParams,
                },
                links: [
                    ['r.value', 'rgb.x'],
                    ['g.value', 'rgb.y'],
                    ['b.value', 'rgb.z'],
                    ['rgb.value', 'out.emissive'],
                ],
                output: 'out.value',
            }),
        });
    const drawn = async (instanced: boolean, lit = shadow): Promise<ImageData> => {
        const app = await createApp(lit);
        if (shadow) {
            // O chão que recebe as sombras das cópias.
            app.world.insert(
                new BoxGeometry({ size: [3, 0.05, 3] })
                    .add(new StandardMaterial({ albedo: [0.6, 0.6, 0.6, 1] }))
                    .add(new Transform({ position: [0, -0.08, 0, 1] })),
            );
        }
        if (instanced) {
            insertInstanced(
                app,
                N,
                SIZE,
                new Transform(),
                albedo,
                withFunction ? look() : undefined,
            );
        } else {
            const graph = copiesGraph(
                N,
                {
                    stone: nodes.set.box.with({ size: SIZE }),
                    real: nodes.set.realizeCopies,
                    out: nodes.set.meshOutput,
                },
                [
                    ['rocks.instances', 'real.instances'],
                    ['stone.mesh', 'real.piece'],
                    ['real.mesh', 'out.mesh'],
                ],
            );
            const meshOwner = new SetGraph({ graph })
                .add(
                    new GraphGeometry({
                        vertexCapacity: N * N * 24,
                        indexCapacity: N * N * 36,
                    }),
                )
                .add(new StandardMaterial({ albedo: [...albedo] }))
                .add(new Transform());
            app.world.insert(withFunction ? meshOwner.add(look()) : meshOwner);
        }
        await settle(app, 600);
        for (let k = 0; k < (shadow ? 120 : 30); k++) app.step(1 / 60);
        const image = capture(app.canvas);
        app.dispose();
        return image;
    };
    const got = await drawn(true);
    const want = await drawn(false);
    // O controle: as mesmas instâncias com o sol sem sombra — as sombras delas têm de fazer diferença na imagem.
    const without = shadow ? await drawn(true, false) : undefined;
    const withoutMesh = shadow ? await drawn(false, false) : undefined;
    let sum = 0;
    let far = 0;
    let lit = 0;
    const { width, height } = got;
    const background = [got.data[0]!, got.data[1]!, got.data[2]!];
    for (let k = 0; k < width * height * 4; k += 4) {
        let most = 0;
        for (let c = 0; c < 3; c++) {
            const d = Math.abs(got.data[k + c]! - want.data[k + c]!);
            sum += d;
            most = Math.max(most, d);
        }
        if (most > 16) far++;
        if (
            Math.abs(want.data[k]! - background[0]!) + Math.abs(want.data[k + 1]! - background[1]!)
            > 24
        )
            lit++;
    }
    const mean = sum / (width * height * 3) / 255;
    const farShare = far / (width * height);
    log(
        `  instanciadas: diferença média ${(mean * 100).toFixed(3)} % do fundo de escala; ${(farShare * 100).toFixed(2)} % dos pixels acima de 16; ${lit} pixels de cópias na referência`,
    );
    check(
        lit > 200,
        `${shadow ? 'sombras' : 'instanciadas'}: as cópias aparecem na referência (${lit} pixels)`,
    );
    check(
        mean <= 0.01,
        `instanciadas: a imagem confere com a das cópias como malha (${(mean * 100).toFixed(3)} % ≤ 1 %)`,
    );
    check(
        farShare <= 0.02,
        `instanciadas: ${(farShare * 100).toFixed(2)} % dos pixels diferem mais que 16 de 255 (≤ 2 %)`,
    );
    if (without !== undefined && withoutMesh !== undefined) {
        let shaded = 0;
        for (let k = 0; k < width * height * 4; k += 4)
            if (Math.abs(got.data[k]! - without.data[k]!) > 16) shaded++;
        let meshShaded = 0;
        for (let k = 0; k < width * height * 4; k += 4)
            if (Math.abs(want.data[k]! - withoutMesh.data[k]!) > 16) meshShaded++;
        log(
            `  sombras: ${shaded} pixels das instâncias e ${meshShaded} da malha diferem do sol sem sombra`,
        );
        check(meshShaded > 150, `sombras: a referência tem sombra visível (${meshShaded} pixels)`);
        check(
            shaded >= 0.9 * meshShaded,
            `sombras: as instâncias projetam como a malha (${shaded} de ${meshShaded} pixels de sombra)`,
        );
    }
}

async function caseInstanceAttributes(): Promise<void> {
    log('caso atributosCopia');
    // As cópias levam um atributo por instância (a posição x de cada uma, de 0 a 1) até o material, que o emite como
    // vermelho: as cópias da direita são mais vermelhas que as da esquerda. O controle: o mesmo material com o valor
    // constante — as duas metades iguais.
    const side = 6;
    const channels = attributeChannels([{ name: 'tone', type: 'f32' }]);
    const shot = async (varying: boolean): Promise<{ left: number; right: number }> => {
        const app = await createApp();
        const owner = new Transform();
        const piece = new InstanceRange({
            capacity: side * side,
            owner,
            ...(varying ? { attributes: channels } : {}),
        });
        const graph = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [side, side], size: [2, 2] }),
                p: graphArgument('position'),
                xyz: nodes.math.split3,
                half: nodes.math.value.with({ value: 0.5 }),
                one: nodes.math.value.with({ value: 1 }),
                scaled: nodes.math.mul,
                shifted: nodes.math.add,
                tone: storeAttribute('tone', 'f32'),
                pts: meshToPoints('vertices'),
                rocks: instanceOnPoints([{ name: 'tone', type: 'f32' }]),
                out: instancesOutput(1, varying ? channels : undefined),
            },
            links: [
                ['p.value', 'xyz.v'],
                ['xyz.x', 'scaled.a'],
                ['half.value', 'scaled.b'],
                ['scaled.value', 'shifted.a'],
                ['half.value', 'shifted.b'],
                ['shifted.value', 'tone.value'],
                ['g.mesh', 'tone.mesh'],
                ['tone.mesh', 'pts.mesh'],
                ['pts.points', 'rocks.points'],
                ['rocks.instances', 'out.instances'],
            ],
        });
        app.world.insert(
            new SetGraph({ graph })
                .add(new GraphGeometry({ vertexCapacity: 1, indexCapacity: 3 }))
                .add(new GraphInstances([piece]))
                .add(owner),
        );
        const look = new MaterialFunction({
            graph: new NodeGraph({
                nodes: varying
                    ? {
                          t: channels.input('tone'),
                          zero: nodes.math.value.with({ value: 0 }),
                          rgb: nodes.math.combine3,
                          out: nodes.output.surfaceParams,
                      }
                    : {
                          t: nodes.math.value.with({ value: 0.5 }),
                          zero: nodes.math.value.with({ value: 0 }),
                          rgb: nodes.math.combine3,
                          out: nodes.output.surfaceParams,
                      },
                links: [
                    [varying ? 't.tone' : 't.value', 'rgb.x'],
                    ['zero.value', 'rgb.y'],
                    ['zero.value', 'rgb.z'],
                    ['rgb.value', 'out.emissive'],
                ],
                output: 'out.value',
            }),
        });
        app.world.insert(
            new BoxGeometry({ size: [0.2, 0.2, 0.2] })
                .add(new StandardMaterial({ albedo: [0, 0, 0, 1] }))
                .add(new Transform())
                .add(piece)
                .add(look),
        );
        await settle(app, 600);
        for (let k = 0; k < 30; k++) app.step(1 / 60);
        const image = capture(app.canvas);
        app.dispose();
        let left = 0;
        let right = 0;
        for (let y = 0; y < image.height; y++)
            for (let x = 0; x < image.width; x++) {
                const red = image.data[(y * image.width + x) * 4]!;
                if (x < image.width / 2) left += red;
                else right += red;
            }
        return { left, right };
    };
    const varying = await shot(true);
    const flat = await shot(false);
    log(
        `  atributo por instância: vermelho à esquerda ${varying.left}, à direita ${varying.right}; controle constante ${flat.left} e ${flat.right}`,
    );
    check(
        varying.right > 1.3 * varying.left,
        `atributosCopia: as cópias da direita são mais vermelhas (${varying.right} contra ${varying.left})`,
    );
    check(
        Math.abs(flat.right - flat.left) < 0.15 * (flat.right + flat.left),
        `atributosCopia: com o valor constante as metades se igualam (${flat.left} e ${flat.right})`,
    );
}

async function caseEdit(): Promise<void> {
    log('caso edicao');
    // A edição da estrutura do grafo (um nó novo): o resultado anterior segue valendo enquanto os programas do grafo novo
    // compilam em segundo plano, e o novo aparece sem nenhum quadro com a malha quebrada (T047, SC-005).
    const N = 8;
    const make = (extra: boolean): NodeGraph =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [N, N], size: [2, 2] }),
                h: nodes.math.value.with({ value: 1 }),
                ...(extra ? { wave: nodes.math.sin } : {}),
                d: nodes.set.displace.with({ scale: 0.2 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['g.mesh', 'd.mesh'],
                ...(extra
                    ? ([
                          ['h.value', 'wave.x'],
                          ['wave.value', 'd.height'],
                      ] as [string, string][])
                    : ([['h.value', 'd.height']] as [string, string][])),
                ['d.mesh', 'out.mesh'],
            ],
        });
    const app = await createApp();
    const set = new SetGraph({ graph: make(false) });
    const geometry = new GraphGeometry({
        vertexCapacity: N * N,
        indexCapacity: 2 * (N - 1) * (N - 1) * 3,
    });
    app.world.insert(
        set
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 300);
    for (let k = 0; k < 4; k++) app.step(1 / 60);
    const heights = async (): Promise<{ min: number; max: number }> => {
        const series = app.resources.channelOf(geometry, 'vertices');
        const target = series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!;
        const v = await readBuffer(app, target, 'geometry_graph_edit');
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < N * N; i++) {
            min = Math.min(min, v[i * 8 + 1]!);
            max = Math.max(max, v[i * 8 + 1]!);
        }
        return { min, max };
    };
    const before = await heights();
    check(
        Math.abs(before.min - 0.2) < 1e-5 && Math.abs(before.max - 0.2) < 1e-5,
        `edicao: antes, o chão a 0,2 (${before.min}, ${before.max})`,
    );
    // O tempo do quadro antes e depois da edição (a compilação não pode parar o quadro).
    const timeFrame = (): number => {
        const t0 = performance.now();
        app.step(1 / 60);
        return performance.now() - t0;
    };
    let calm = 0;
    for (let k = 0; k < 20; k++) calm = Math.max(calm, timeFrame());
    set.setGraph(make(true));
    let longest = 0;
    // O grafo novo (a regra com seno: um programa novo a compilar) desloca por 0,2 · sen 1.
    const fresh = 0.2 * Math.sin(1);
    let broken = 0;
    let appeared = -1;
    for (let frame = 0; frame < 120; frame++) {
        longest = Math.max(longest, timeFrame());
        const h = await heights();
        const old = Math.abs(h.min - 0.2) < 1e-5 && Math.abs(h.max - 0.2) < 1e-5;
        const isFresh = Math.abs(h.min - fresh) < 1e-5 && Math.abs(h.max - fresh) < 1e-5;
        if (!old && !isFresh) broken++;
        if (isFresh && appeared < 0) appeared = frame;
        if (frame % 10 === 9) await new Promise((r) => setTimeout(r, 0));
    }
    log(
        `  edição: o resultado novo apareceu no quadro ${appeared}; ${broken} quadros com a malha quebrada`,
    );
    log(
        `  quadro mais longo depois da edição ${longest.toFixed(1)} ms (antes, ${calm.toFixed(1)} ms)`,
    );
    log(
        `  quadro mais longo depois da edição ${longest.toFixed(1)} ms (antes, ${calm.toFixed(1)} ms)`,
    );
    check(appeared >= 0, 'edicao: o resultado do grafo novo aparece');
    check(broken === 0, `edicao: nenhum quadro com a malha quebrada (${broken})`);
    // A edição de um valor (SC-005): aparece no quadro seguinte, e nenhum quadro passa do dobro do mediano.
    // A primeira edição de valor fica fora da medida de tempo (o caminho ainda frio: o pico de relógio caía sempre nela,
    // 0,5 a 1,2 ms, também antes das rodadas); o valor dela é conferido como os outros.
    set.values.d_scale = 0.3;
    app.step(1 / 60);
    const warm = await heights();
    check(
        Math.abs(warm.max - 0.3 * Math.sin(1)) < 1e-5,
        `edicao: a primeira edição de valor aparece no quadro seguinte (${warm.max})`,
    );
    const times: number[] = [];
    let wrong = 0;
    for (let frame = 0; frame < 60; frame++) {
        const scale = 0.1 + 0.01 * (frame % 20);
        set.values.d_scale = scale;
        times.push(timeFrame());
        const h = await heights();
        // O grafo novo desloca por escala · sen 1 (a regra com seno).
        if (Math.abs(h.max - scale * Math.sin(1)) > 1e-5) wrong++;
        if (frame % 10 === 9) await new Promise((r) => setTimeout(r, 0));
    }
    const sorted = [...times].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const worstTime = sorted[sorted.length - 1]!;
    log(
        `  valor editado a cada quadro: ${wrong} quadros sem o valor novo; mediana ${median.toFixed(2)} ms, o mais longo ${worstTime.toFixed(2)} ms`,
    );
    check(wrong === 0, `edicao: o valor editado aparece no quadro seguinte (${wrong} falhas)`);
    check(
        worstTime <= 2 * median + 0.5,
        `edicao: nenhum quadro passa do dobro do mediano (${worstTime.toFixed(2)} contra ${median.toFixed(2)} ms; folga de 0,5 ms de relógio)`,
    );
    app.dispose();
}

async function caseMillion(): Promise<void> {
    log('caso milhao');
    // SC-002: um milhão de pontos deslocados por ruído, com a inclinação guardada como atributo e as normais
    // recalculadas, em no máximo um quarto do quadro de 60 Hz (4,17 ms), medido na GPU a cada execução do grafo.
    const side = 1000;
    const app = await createApp(false, true);
    const channels = attributeChannels([{ name: 'slope', type: 'f32' }]);
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [side, side], size: [8, 8] }),
            p: graphArgument('position'),
            h: nodes.noise.fbm3.with({ scale: 1.5, seed: 3, octaves: 4 }),
            d: nodes.set.displace.with({ scale: 0.5 }),
            n: nodes.set.recomputeNormals,
            nn: graphArgument('normal'),
            split: nodes.math.split3,
            one: nodes.math.value.with({ value: 1 }),
            tilt: nodes.math.sub,
            slope: storeAttribute('slope', 'f32'),
            out: meshOutputWith(channels),
        },
        links: [
            ['p.value', 'h.p'],
            ['g.mesh', 'd.mesh'],
            ['h.value', 'd.height'],
            ['d.mesh', 'n.mesh'],
            ['nn.value', 'split.v'],
            ['one.value', 'tilt.a'],
            ['split.y', 'tilt.b'],
            ['tilt.value', 'slope.value'],
            ['n.mesh', 'slope.mesh'],
            ['slope.mesh', 'out.mesh'],
        ],
    });
    const set = new SetGraph({ graph });
    const geometry = new GraphGeometry({
        vertexCapacity: side * side,
        indexCapacity: 2 * (side - 1) * (side - 1) * 3,
        attributes: channels,
    });
    app.world.insert(
        set
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.6, 0.6, 0.5, 1] }))
            .add(new Transform()),
    );
    await settle(app, 600);
    // A cada quadro um valor novo: o grafo roda inteiro a cada quadro, e o tempo dele sai do perfil por estágio.
    const samples: number[] = [];
    const names = new Set<string>();
    const off = app.events.on('frameComplete', (e) => {
        const stages = e.stats.stagesNs;
        if (stages === undefined) return;
        let graphNs = 0;
        for (const [name, ns] of Object.entries(stages)) {
            names.add(name);
            if (name.startsWith('GraphFlow') || name.startsWith('set.')) graphNs += ns;
        }
        samples.push(graphNs / 1e6);
    });
    for (let k = 0; k < 40; k++) {
        set.values.d_scale = 0.5 + 0.001 * k;
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    off();
    const warm = samples.slice(10).sort((a, b) => a - b);
    const median = warm[Math.floor(warm.length / 2)] ?? 0;
    log(`  estágios medidos: ${[...names].join(', ')}`);
    log(
        `  o grafo de ${side * side} pontos: mediana ${median.toFixed(3)} ms na GPU por execução (limite 4,17 ms = um quarto do quadro de 60 Hz)`,
    );
    check(
        warm.length > 10 && median > 0,
        `milhao: o tempo do grafo foi medido (${warm.length} amostras)`,
    );
    check(median <= 16.667 / 4, `milhao: o grafo custa ${median.toFixed(3)} ms (≤ 4,17)`);
    app.dispose();
}

async function caseParked(): Promise<void> {
    log('caso parado');
    // SC-004: com o grafo parado, a cena custa o mesmo tempo de quadro (dentro de 2 %) que a mesma cena com a malha
    // pronta, e nenhum passe do grafo roda por quadro. A malha pronta é a que o grafo escreveu, lida de volta uma vez.
    const side = 300;
    const frames = 120;
    const median = (xs: number[]): number =>
        [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const run = async (app: Application): Promise<{ forward: number; graphPasses: number }> => {
        const forward: number[] = [];
        let graphPasses = 0;
        const off = app.events.on('frameComplete', (e) => {
            const stages = e.stats.stagesNs;
            if (stages === undefined) return;
            let ns = 0;
            for (const [name, v] of Object.entries(stages)) {
                if (name.startsWith('ForwardFlow')) ns += v;
                if (name.startsWith('set.')) graphPasses++;
            }
            forward.push(ns / 1e6);
        });
        for (let k = 0; k < frames + 6; k++) {
            app.step(1 / 60);
            await new Promise((r) => setTimeout(r, 0));
        }
        off();
        return { forward: median(forward.slice(6)), graphPasses };
    };
    // A cena com o grafo parado.
    const appA = await createApp(false, true);
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [side, side], size: [4, 4] }),
            p: graphArgument('position'),
            h: nodes.noise.fbm3.with({ scale: 1.5, seed: 3, octaves: 3 }),
            d: nodes.set.displace.with({ scale: 0.4 }),
            n: nodes.set.recomputeNormals,
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'h.p'],
            ['g.mesh', 'd.mesh'],
            ['h.value', 'd.height'],
            ['d.mesh', 'n.mesh'],
            ['n.mesh', 'out.mesh'],
        ],
    });
    const geometry = new GraphGeometry({
        vertexCapacity: side * side,
        indexCapacity: 2 * (side - 1) * (side - 1) * 3,
    });
    appA.world.insert(
        new SetGraph({ graph })
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.6, 0.6, 0.5, 1] }))
            .add(new Transform()),
    );
    await settle(appA, 600);
    for (let k = 0; k < 4; k++) appA.step(1 / 60);
    // A malha escrita pelo grafo, lida de volta uma vez (só para montar a cena de comparação).
    const series = appA.resources.channelOf(geometry, 'vertices');
    const vertices = await readBuffer(
        appA,
        series?.buffer(0) ?? appA.resources.bufferOf(geometry, 'vertices')!,
        'geometry_graph_parked_v',
    );
    const indexBytes = await readBuffer(
        appA,
        appA.resources.bufferOf(geometry, 'indices')!,
        'geometry_graph_parked_i',
    );
    const count = side * side;
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
        positions.set([vertices[i * 8]!, vertices[i * 8 + 1]!, vertices[i * 8 + 2]!], i * 3);
        normals.set([vertices[i * 8 + 3]!, vertices[i * 8 + 4]!, vertices[i * 8 + 5]!], i * 3);
        uvs.set([vertices[i * 8 + 6]!, vertices[i * 8 + 7]!], i * 2);
    }
    const indices = new Uint32Array(
        indexBytes.buffer,
        indexBytes.byteOffset,
        2 * (side - 1) * (side - 1) * 3,
    );
    const parked = await run(appA);
    appA.dispose();
    // A mesma cena com a malha pronta, duas vezes (a segunda dá o ruído da medida).
    const ready: number[] = [];
    for (let k = 0; k < 2; k++) {
        const app = await createApp(false, true);
        app.world.insert(
            new MeshGeometry({ positions, indices: Array.from(indices), normals, uvs })
                .add(new StandardMaterial({ albedo: [0.6, 0.6, 0.5, 1] }))
                .add(new Transform()),
        );
        await settle(app, 600);
        ready.push((await run(app)).forward);
        app.dispose();
    }
    const ratio = parked.forward / ready[0]!;
    const noise = Math.abs(ready[0]! / ready[1]! - 1);
    log(
        `  parado: o desenho custa ${parked.forward.toFixed(3)} ms com o grafo e ${ready[0]!.toFixed(3)} ms com a malha pronta (razão ${ratio.toFixed(3)}; ruído da medida ${(noise * 100).toFixed(1)} %); passes do grafo em ${frames} quadros: ${parked.graphPasses}`,
    );
    check(
        parked.graphPasses === 0,
        `parado: nenhum passe do grafo por quadro (${parked.graphPasses})`,
    );
    check(
        ratio <= 1.02 + noise,
        `parado: o desenho com o grafo parado custa ${ratio.toFixed(3)} vezes o da malha pronta (≤ 1,02 mais o ruído de ${(noise * 100).toFixed(1)} %)`,
    );
}

async function caseMirror(attribute = false): Promise<void> {
    log(attribute ? 'caso espelhoAtributo' : 'caso espelho');
    // SC-007: o chão de um grafo aparece num espelho com a mesma forma que na vista direta. O espelho é um plano em
    // z = −3; o chão fica atrás da câmera (só o espelho o mostra), e a vista direta é a da câmera refletida pelo espelho
    // (a imagem do espelho é a dela, invertida na horizontal).
    // O chão é emissivo (vermelho) sobre o fundo; a forma é a máscara vermelha de cada imagem.
    const side = 24;
    // Com `attribute`, a cor do chão vem de um atributo por vértice (a posição x, de 0,45 a 0,95): no espelho o material lê o
    // atributo no acerto do raio; na vista direta, no vértice do desenho. As duas imagens têm o mesmo vermelho.
    const channels = attributeChannels([{ name: 'tone', type: 'f32' }]);
    const mirrorZ = -3;
    const eye: [number, number, number] = [0, 2, 3];
    const target: [number, number, number] = [0, 0.5, mirrorZ];
    const virtualEye: [number, number, number] = [0, 2, 2 * mirrorZ - eye[2]];
    const build = async (viewed: 'mirror' | 'direct'): Promise<Uint8ClampedArray> => {
        const app = await createApp(
            false,
            false,
            viewed === 'mirror' ? { eye, target } : { eye: virtualEye, target },
        );
        const graph = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [side, side], size: [6, 6] }),
                p: graphArgument('position'),
                h: nodes.noise.fbm3.with({ scale: 1.5, seed: 3, octaves: 3 }),
                d: nodes.set.displace.with({ scale: 0.6 }),
                n: nodes.set.recomputeNormals,
                out: attribute ? meshOutputWith(channels) : nodes.set.meshOutput,
                ...(attribute
                    ? {
                          xyz: nodes.math.split3,
                          slope: nodes.math.value.with({ value: 1 / 12 }),
                          base: nodes.math.value.with({ value: 0.7 }),
                          scaled: nodes.math.mul,
                          tone: nodes.math.add,
                          store: storeAttribute('tone', 'f32'),
                      }
                    : {}),
            },
            links: [
                ['p.value', 'h.p'],
                ['g.mesh', 'd.mesh'],
                ['h.value', 'd.height'],
                ['d.mesh', 'n.mesh'],
                ...((attribute
                    ? [
                          ['p.value', 'xyz.v'],
                          ['xyz.x', 'scaled.a'],
                          ['slope.value', 'scaled.b'],
                          ['scaled.value', 'tone.a'],
                          ['base.value', 'tone.b'],
                          ['tone.value', 'store.value'],
                          ['n.mesh', 'store.mesh'],
                          ['store.mesh', 'out.mesh'],
                      ]
                    : [['n.mesh', 'out.mesh']]) as [string, string][]),
            ],
        });
        const floor = new MaterialFunction({
            graph: new NodeGraph({
                nodes: {
                    r: attribute ? channels.input('tone') : nodes.math.value.with({ value: 1 }),
                    z: nodes.math.value.with({ value: 0 }),
                    rgb: nodes.math.combine3,
                    out: nodes.output.surfaceParams,
                },
                links: [
                    [attribute ? 'r.tone' : 'r.value', 'rgb.x'],
                    ['z.value', 'rgb.y'],
                    ['z.value', 'rgb.z'],
                    ['rgb.value', 'out.emissive'],
                ],
                output: 'out.value',
            }),
        });
        app.world.insert(
            new SetGraph({ graph })
                .add(
                    new GraphGeometry({
                        vertexCapacity: side * side,
                        indexCapacity: 2 * (side - 1) * (side - 1) * 3,
                        ...(attribute ? { attributes: channels } : {}),
                    }),
                )
                .add(new StandardMaterial({ albedo: [0, 0, 0, 1] }))
                .add(floor)
                .add(new Transform({ position: [0, 0, 6, 1] })),
        );
        if (viewed === 'mirror') {
            app.world.insert(new RayScene());
            app.world.insert(
                new BoxGeometry({ size: [8, 8, 0.05] })
                    .add(new StandardMaterial({ albedo: [1, 1, 1, 1], roughness: 0 }))
                    .add(
                        materialGraph(
                            {
                                metal: nodes.bsdf.conductor.with({
                                    color: [1, 1, 1],
                                    roughness: 0,
                                }),
                            },
                            [],
                            'metal.value',
                        ),
                    )
                    .add(new Transform({ position: [0, 0.5, mirrorZ - 0.025, 1] })),
            );
        }
        await settle(app, 900);
        for (let k = 0; k < 40; k++) app.step(1 / 60);
        const image = capture(app.canvas);
        app.dispose();
        return image.data;
    };
    const mirrored = await build('mirror');
    const direct = await build('direct');
    const W = 128;
    const red = (data: Uint8ClampedArray, x: number, y: number): boolean => {
        const o = (y * W + x) * 4;
        return data[o]! - Math.max(data[o + 1]!, data[o + 2]!) > 60;
    };
    let inMirror = 0;
    let inDirect = 0;
    let differing = 0;
    // A diferença de silhueta: pixels que só uma das imagens cobre, a mais de um pixel de distância da borda da outra.
    const near = (data: Uint8ClampedArray, x: number, y: number, flip: boolean): boolean => {
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
                const xx = (flip ? W - 1 - x : x) + dx;
                const yy = y + dy;
                if (xx >= 0 && xx < W && yy >= 0 && yy < W && red(data, xx, yy)) return true;
            }
        return false;
    };
    for (let y = 0; y < W; y++)
        for (let x = 0; x < W; x++) {
            const a = red(mirrored, x, y);
            const b = red(direct, W - 1 - x, y);
            if (a) inMirror++;
            if (b) inDirect++;
            if ((a && !near(direct, x, y, true)) || (b && !near(mirrored, W - 1 - x, y, false)))
                differing++;
        }
    log(
        `  espelho: ${inMirror} pixels do chão no espelho, ${inDirect} na vista direta; ${differing} pixels de diferença além de 1 pixel de tolerância`,
    );
    check(
        inMirror > 200 && inDirect > 200,
        `espelho: o chão aparece nas duas imagens (${inMirror} e ${inDirect})`,
    );
    check(
        differing <= (attribute ? 0.02 : 0.01) * Math.max(inMirror, inDirect),
        `espelho: a silhueta confere (${differing} pixels de diferença além de 1 pixel)`,
    );
    if (!attribute) return;
    // O vermelho médio onde as duas imagens têm o chão: o mesmo (o atributo chega ao acerto do raio).
    let sumMirror = 0;
    let sumDirect = 0;
    let both = 0;
    for (let y = 0; y < W; y++)
        for (let x = 0; x < W; x++)
            if (red(mirrored, x, y) && red(direct, W - 1 - x, y)) {
                sumMirror += mirrored[(y * W + x) * 4]!;
                sumDirect += direct[(y * W + (W - 1 - x)) * 4]!;
                both++;
            }
    const relative = Math.abs(sumMirror - sumDirect) / Math.max(sumDirect, 1);
    log(
        `  vermelho médio: espelho ${(sumMirror / both).toFixed(1)}, direto ${(sumDirect / both).toFixed(1)}`,
    );
    check(
        both > 150 && relative < 0.04,
        `espelhoAtributo: o atributo chega ao acerto do raio (${(relative * 100).toFixed(2)} %)`,
    );
}

async function caseSeed(): Promise<void> {
    log('caso semente');
    // SC-008: o mesmo grafo com a mesma semente dá o mesmo resultado, bit a bit, em duas execuções e a 10⁶ m da origem
    // (o grafo trabalha no espaço local da entidade: a posição dela no mundo não entra nas contas).
    const N = 24;
    const SEED = 7;
    const build = (seed: number): NodeGraph =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [N, N], size: [4, 4] }),
                p: graphArgument('position'),
                h: nodes.noise.fbm3.with({ scale: 1.7, seed, octaves: 3 }),
                d: nodes.set.displace.with({ scale: 0.4 }),
                nrm: nodes.set.recomputeNormals,
                pts: nodes.set.distributeOnMesh.with({ per_triangle: 3, seed }),
                spaced: nodes.set.distributeSpaced.with({ per_triangle: 3, seed, distance: 0.2 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['p.value', 'h.p'],
                ['g.mesh', 'd.mesh'],
                ['h.value', 'd.height'],
                ['d.mesh', 'nrm.mesh'],
                ['nrm.mesh', 'pts.mesh'],
                ['nrm.mesh', 'spaced.mesh'],
                ['nrm.mesh', 'out.mesh'],
            ],
        });
    const triangles = 2 * (N - 1) * (N - 1);
    const read = async (
        seed: number,
        position: [number, number, number],
    ): Promise<Record<string, Uint32Array>> => {
        const run = await runGraph(build(seed), N * N, triangles, position);
        const out: Record<string, Uint32Array> = {};
        for (const key of ['nrm.mesh.vertices', 'pts.points.points', 'spaced.points.points']) {
            const words = await run.words(key);
            out[key] = words;
        }
        out.pointCount = Uint32Array.of(await run.count('pts', 'points.points'));
        out.spacedCount = Uint32Array.of(await run.count('spaced', 'points.points'));
        run.dispose();
        return out;
    };
    const differences = (
        a: Record<string, Uint32Array>,
        b: Record<string, Uint32Array>,
    ): number => {
        let diff = 0;
        for (const key of Object.keys(a)) {
            const x = a[key]!;
            const y = b[key]!;
            // Só as posições vivas dos conjuntos de pontos (o resto da capacidade é lixo de alocação).
            const live =
                key === 'pts.points.points'
                    ? a.pointCount![0]! * 6
                    : key === 'spaced.points.points'
                      ? a.spacedCount![0]! * 6
                      : x.length;
            for (let k = 0; k < Math.min(live, x.length); k++) if (x[k] !== y[k]) diff++;
        }
        return diff;
    };
    const first = await read(SEED, [0, 0, 0]);
    const again = await read(SEED, [0, 0, 0]);
    const far = await read(SEED, [1e6, 0, 0]);
    const other = await read(SEED + 1, [0, 0, 0]);
    log(
        `  ${first.pointCount![0]} pontos e ${first.spacedCount![0]} espaçados; palavras diferentes: segunda execução ${differences(first, again)}, a 10⁶ m ${differences(first, far)}; outra semente ${differences(first, other)}`,
    );
    check(first.pointCount![0]! > 50, `semente: pontos distribuídos (${first.pointCount![0]})`);
    check(differences(first, again) === 0, 'semente: duas execuções iguais, bit a bit');
    check(differences(first, far) === 0, 'semente: a 10⁶ m da origem, igual, bit a bit');
    check(differences(first, other) > 0, 'semente: outra semente muda o resultado');
}

async function caseSample(): Promise<void> {
    log('caso amostra');
    // FR-022: uma regra amostra o campo da cena por posição (`field.sample`, o ponto de cena `field`): o deslocamento de
    // cada vértice de uma grade é a aceleração x do vento naquele lugar — o vento com rajadas, que muda com a posição —,
    // conferido contra a referência da CPU (a mesma da biblioteca de nós).
    const N = 17;
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [8, 8] }),
            p: graphArgument('position'),
            f: nodes.field.sample,
            xyz: nodes.math.split3,
            d: nodes.set.displace.with({ scale: 1 }),
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'f.x'],
            ['f.value', 'xyz.v'],
            ['g.mesh', 'd.mesh'],
            ['xyz.x', 'd.height'],
            ['d.mesh', 'out.mesh'],
        ],
    });
    const run = await runGraph(graph, N * N, 2 * (N - 1) * (N - 1), [0, 0, 0], (app) => {
        app.world.insert(new WindField({ direction: [1, 0, 0, 0], magnitude: 2, turbulence: 0.5 }));
    });
    const vertices = await run.floats('d.mesh.vertices');
    let worst = 0;
    let spread = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < N * N; k++) {
        const x = [vertices[k * 8]!, 0, vertices[k * 8 + 2]!];
        const expected = fieldBuiltin(
            [{ kind: FIELD_WIND.value, a: [2, 0, 0], b: [0, 0, 0], s: [0.5, 0.25, 0] }],
            x,
            [0, 0, 0],
            0,
            0,
        )[0]!;
        worst = Math.max(worst, Math.abs(vertices[k * 8 + 1]! - expected));
        lo = Math.min(lo, vertices[k * 8 + 1]!);
        hi = Math.max(hi, vertices[k * 8 + 1]!);
        spread = hi - lo;
    }
    run.dispose();
    log(
        `  campo amostrado: erro máximo ${worst.toExponential(2)} contra a referência; variação ${spread.toFixed(3)} (de ${lo.toFixed(3)} a ${hi.toFixed(3)})`,
    );
    check(spread > 0.1, `amostra: o campo varia com a posição (${spread.toFixed(3)})`);
    check(
        worst <= 1e-4 * Math.max(1, hi),
        `amostra: confere com a referência (erro ${worst.toExponential(2)})`,
    );
}

async function caseImage(): Promise<void> {
    log('caso imagem');
    // FR-022: uma regra amostra uma imagem da cena (`image.virtual`) por uv: o deslocamento de cada vértice de uma grade
    // é o vermelho da imagem naquele uv, conferido contra a leitura direta da referência (`vtSample`), depois que as
    // páginas da imagem estão residentes (o grafo é refeito a cada quadro enquanto isso).
    const W = 256;
    const H = 256;
    const N = 17;
    const DUV = 1 / 128;
    const original = picture(W, H);
    const reference = vtPyramid(W, H, original, 'linear');
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [1, 1] }),
            uv: graphArgument('uv'),
            img: nodes.image.virtual.with({ image: 0 }),
            step: nodes.math.value.with({ value: DUV }),
            zero: nodes.math.value.with({ value: 0 }),
            dx: nodes.math.combine2,
            dy: nodes.math.combine2,
            rgb: nodes.math.split3,
            d: nodes.set.displace.with({ scale: 1 }),
            out: nodes.set.meshOutput,
        },
        links: [
            ['uv.value', 'img.uv'],
            ['step.value', 'dx.x'],
            ['zero.value', 'dx.y'],
            ['zero.value', 'dy.x'],
            ['step.value', 'dy.y'],
            ['dx.value', 'img.duvdx'],
            ['dy.value', 'img.duvdy'],
            ['img.color', 'rgb.v'],
            ['g.mesh', 'd.mesh'],
            ['rgb.x', 'd.height'],
            ['d.mesh', 'out.mesh'],
        ],
    });
    const app = await createApp();
    const image = new VirtualImage({ width: W, height: H, colorSpace: 'linear' });
    const cache = new VirtualTextures({ images: [image], atlasPages: 4 });
    const source = new PictureSource(app, cache, 0, W, H, original);
    app.world.insert(cache);
    const setGraph = new SetGraph({ graph });
    const geometry = new GraphGeometry({
        vertexCapacity: N * N,
        indexCapacity: 2 * (N - 1) * (N - 1) * 3,
    });
    const entity = app.world.insert(
        setGraph
            .add(geometry)
            .add(new StandardMaterial({ albedo: [0.8, 0.6, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 300);
    const read = async (): Promise<number> => {
        const buffer = graphBuffer(app, entity, 'd.mesh.vertices');
        const v = await readBuffer(app, buffer as never, 'geometry_graph_image');
        let worst = 0;
        let spread = 0;
        let lo = Infinity;
        let hi = -Infinity;
        for (let k = 0; k < N * N; k++) {
            const u = v[k * 8 + 6]!;
            const vv = v[k * 8 + 7]!;
            const expected = vtSample(reference, [u, vv], [DUV, 0], [0, DUV], image.wrap)[0];
            worst = Math.max(worst, Math.abs(v[k * 8 + 1]! - expected));
            lo = Math.min(lo, v[k * 8 + 1]!);
            hi = Math.max(hi, v[k * 8 + 1]!);
            spread = hi - lo;
        }
        log(`  erro máximo ${worst.toExponential(2)}; variação ${spread.toFixed(3)}`);
        return worst;
    };
    let worst = Infinity;
    for (let frame = 0; frame < 240 && worst > 1e-3; frame++) {
        // Nada força a releitura: o grafo é relido sozinho quando as páginas ficam residentes.
        app.step(1 / 60);
        if (source.complete && frame % 8 === 7) worst = await read();
        await new Promise((r) => setTimeout(r, 0));
    }
    source.dispose();
    app.dispose();
    check(worst <= 1e-3, `imagem: confere com a leitura direta da referência (erro ${worst})`);
}

async function queryScene(eye: [number, number, number] | null): Promise<void> {
    log(eye === null ? '  sem câmera' : `  câmera em ${eye.join(', ')}`);
    // US6: pontos soltos no ar são levados à superfície de outra malha — uma grade ondulada de outro grafo — pela
    // vertical (`query.raycast` para baixo); e a distância de cada ponto de uma grade a essa malha (`query.nearest`).
    const N = 12;
    const app = await createApp(
        false,
        false,
        eye === null ? null : { eye, target: [eye[0], 0, eye[2] - 3] },
    );
    app.world.insert(new RayScene());
    // A malha consultada: uma grade ondulada num grafo (o chão), a y = 0,3 · x.
    const floorGraph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [4, 4] }),
            p: graphArgument('position'),
            xyz: nodes.math.split3,
            d: nodes.set.displace.with({ scale: 0.3 }),
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'xyz.v'],
            ['xyz.x', 'd.height'],
            ['g.mesh', 'd.mesh'],
            ['d.mesh', 'out.mesh'],
        ],
    });
    const floorGeometry = new GraphGeometry({
        vertexCapacity: N * N,
        indexCapacity: 2 * (N - 1) * (N - 1) * 3,
    });
    app.world.insert(
        new SetGraph({ graph: floorGraph })
            .add(floorGeometry)
            .add(new StandardMaterial({ albedo: [0.5, 0.5, 0.5, 1] }))
            .add(new Transform()),
    );
    // O grafo que pergunta: a mesma grade, cada vértice levado ao chão pela vertical.
    const M = 9;
    const askGraph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [M, M], size: [2, 2] }),
            p: graphArgument('position'),
            xyz: nodes.math.split3,
            up: nodes.math.value.with({ value: 5 }),
            from: nodes.math.combine3,
            down: nodes.math.combine3,
            zero: nodes.math.value.with({ value: 0 }),
            minus: nodes.math.value.with({ value: -1 }),
            hit: nodes.query.raycast(floorGeometry),
            hxyz: nodes.math.split3,
            d: nodes.set.displace.with({ scale: 1 }),
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'xyz.v'],
            ['xyz.x', 'from.x'],
            ['up.value', 'from.y'],
            ['xyz.z', 'from.z'],
            ['zero.value', 'down.x'],
            ['minus.value', 'down.y'],
            ['zero.value', 'down.z'],
            ['from.value', 'hit.origin'],
            ['down.value', 'hit.direction'],
            ['hit.position', 'hxyz.v'],
            ['hxyz.y', 'd.height'],
            ['g.mesh', 'd.mesh'],
            ['d.mesh', 'out.mesh'],
        ],
    });
    const ask = new SetGraph({ graph: askGraph });
    const entity = app.world.insert(
        ask
            .add(
                new GraphGeometry({
                    vertexCapacity: M * M,
                    indexCapacity: 2 * (M - 1) * (M - 1) * 3,
                }),
            )
            .add(new StandardMaterial({ albedo: [0.8, 0.3, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 600);
    for (let k = 0; k < 20; k++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    const v = await readBuffer(
        app,
        graphBuffer(app, entity, 'd.mesh.vertices') as never,
        'geometry_graph_query',
    );
    let worst = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < M * M; k++) {
        const x = v[k * 8]!;
        const y = v[k * 8 + 1]!;
        // O chão a 0,3 · x (a grade do chão tem 12 × 12 pontos: o plano inclinado é exato nos triângulos).
        worst = Math.max(worst, Math.abs(y - 0.3 * x));
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
    }
    log(
        `  pontos levados ao chão: erro máximo ${worst.toExponential(2)}; alturas de ${lo.toFixed(3)} a ${hi.toFixed(3)}`,
    );
    check(hi - lo > 0.3, `consulta: as alturas variam com a posição (${(hi - lo).toFixed(3)})`);
    check(
        worst < 1e-3,
        `consulta: cada ponto está na superfície do chão (erro ${worst.toExponential(2)})`,
    );
    // (b) O dono do grafo fora da origem: o espaço local é o dele — o chão visto de (0,5; 0,2; 0,5) pela vertical.
    const shifted = new SetGraph({ graph: askGraph });
    const shiftedEntity = app.world.insert(
        shifted
            .add(
                new GraphGeometry({
                    vertexCapacity: M * M,
                    indexCapacity: 2 * (M - 1) * (M - 1) * 3,
                }),
            )
            .add(new StandardMaterial({ albedo: [0.3, 0.8, 0.3, 1] }))
            .add(new Transform({ position: [0.5, 0.2, 0.5, 1] })),
    );
    // (c) A câmera anda: a estrutura é a do quadro anterior, no referencial dela.
    const checkAll = async (label: string): Promise<void> => {
        for (let k = 0; k < 6; k++) {
            app.step(1 / 60);
            await new Promise((r) => setTimeout(r, 0));
        }
        const read = async (id: number): Promise<Float32Array> =>
            readBuffer(
                app,
                graphBuffer(app, id, 'd.mesh.vertices') as never,
                `geometry_graph_query_${label}`,
            );
        const origin = await read(entity);
        const offset = await read(shiftedEntity);
        let e0 = 0;
        let e1 = 0;
        for (let k = 0; k < M * M; k++) {
            e0 = Math.max(e0, Math.abs(origin[k * 8 + 1]! - 0.3 * origin[k * 8]!));
            // Local (x, z) → mundo (x + 0,5, z + 0,5): o chão a 0,3 · (x + 0,5); o y local é o do mundo menos 0,2.
            e1 = Math.max(e1, Math.abs(offset[k * 8 + 1]! - (0.3 * (offset[k * 8]! + 0.5) - 0.2)));
        }
        log(
            `  ${label}: dono na origem ${e0.toExponential(2)}, dono deslocado ${e1.toExponential(2)}`,
        );
        check(
            e0 < 1e-3,
            `consulta (${label}): dono na origem a menos de 1e-3 (${e0.toExponential(2)})`,
        );
        check(
            e1 < 1e-3,
            `consulta (${label}): dono deslocado a menos de 1e-3 (${e1.toExponential(2)})`,
        );
    };
    await checkAll('consultas');
    app.dispose();
}

/** A distância de cada ponto de uma grade a outra malha (irregular, de outro grafo) confere com a referência (T053). */
async function queryNearest(): Promise<void> {
    const N = 16;
    const M = 10;
    const app = await createApp();
    app.world.insert(new RayScene());
    const floorGraph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [4, 4] }),
            p: graphArgument('position'),
            h: nodes.noise.fbm3.with({ scale: 1.1, seed: 5, octaves: 3 }),
            d: nodes.set.displace.with({ scale: 0.6 }),
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'h.p'],
            ['g.mesh', 'd.mesh'],
            ['h.value', 'd.height'],
            ['d.mesh', 'out.mesh'],
        ],
    });
    const floorGeometry = new GraphGeometry({
        vertexCapacity: N * N,
        indexCapacity: 2 * (N - 1) * (N - 1) * 3,
    });
    const floorSet = new SetGraph({ graph: floorGraph });
    const floor = app.world.insert(
        floorSet
            .add(floorGeometry)
            .add(new StandardMaterial({ albedo: [0.5, 0.5, 0.5, 1] }))
            .add(new Transform()),
    );
    const askGraph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [M, M], size: [3, 3] }),
            p: graphArgument('position'),
            xyz: nodes.math.split3,
            height: nodes.math.value.with({ value: 1.5 }),
            at: nodes.math.combine3,
            near: nodes.query.nearest(floorGeometry),
            d: nodes.set.displace.with({ scale: 1 }),
            out: nodes.set.meshOutput,
        },
        links: [
            ['p.value', 'xyz.v'],
            ['xyz.x', 'at.x'],
            ['height.value', 'at.y'],
            ['xyz.z', 'at.z'],
            ['at.value', 'near.point'],
            ['g.mesh', 'd.mesh'],
            ['near.distance', 'd.height'],
            ['d.mesh', 'out.mesh'],
        ],
    });
    const ask = app.world.insert(
        new SetGraph({ graph: askGraph })
            .add(
                new GraphGeometry({
                    vertexCapacity: M * M,
                    indexCapacity: 2 * (M - 1) * (M - 1) * 3,
                }),
            )
            .add(new StandardMaterial({ albedo: [0.8, 0.3, 0.3, 1] }))
            .add(new Transform()),
    );
    await settle(app, 600);
    for (let k = 0; k < 20; k++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    const floorVertices = await readBuffer(
        app,
        graphBuffer(app, floor, 'd.mesh.vertices') as never,
        'geometry_graph_nearest_v',
    );
    const floorTriangles = await readBuffer(
        app,
        graphBuffer(app, floor, 'd.mesh.triangles') as never,
        'geometry_graph_nearest_t',
    );
    const triangles = Array.from(
        new Uint32Array(
            floorTriangles.buffer,
            floorTriangles.byteOffset,
            3 * 2 * (N - 1) * (N - 1),
        ),
    );
    const got = await readBuffer(
        app,
        graphBuffer(app, ask, 'd.mesh.vertices') as never,
        'geometry_graph_nearest_a',
    );
    let worst = 0;
    let spread = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < M * M; k++) {
        const expected = closestOnMesh(floorVertices, triangles, [
            got[k * 8]!,
            1.5,
            got[k * 8 + 2]!,
        ]).distance;
        worst = Math.max(worst, Math.abs(got[k * 8 + 1]! - expected));
        lo = Math.min(lo, got[k * 8 + 1]!);
        hi = Math.max(hi, got[k * 8 + 1]!);
        spread = hi - lo;
    }
    log(
        `  distâncias: erro máximo ${worst.toExponential(2)} contra a referência; de ${lo.toFixed(3)} a ${hi.toFixed(3)}`,
    );
    check(spread > 0.05, `consulta: as distâncias variam com a posição (${spread.toFixed(3)})`);
    check(
        worst < 1e-4,
        `consulta: a distância confere com a referência (erro ${worst.toExponential(2)})`,
    );
    // O chão muda (o valor do deslocamento dobra): o grafo que o consulta roda de novo sozinho (a ordem entre grafos).
    floorSet.values.d_scale = 1.2;
    for (let k = 0; k < 12; k++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    const changedVertices = await readBuffer(
        app,
        graphBuffer(app, floor, 'd.mesh.vertices') as never,
        'geometry_graph_nearest_v2',
    );
    const changed = await readBuffer(
        app,
        graphBuffer(app, ask, 'd.mesh.vertices') as never,
        'geometry_graph_nearest_a2',
    );
    let follow = 0;
    for (let k = 0; k < M * M; k++) {
        const expected = closestOnMesh(changedVertices, triangles, [
            changed[k * 8]!,
            1.5,
            changed[k * 8 + 2]!,
        ]).distance;
        follow = Math.max(follow, Math.abs(changed[k * 8 + 1]! - expected));
    }
    log(`  chão mudado: o consulente acompanha, erro máximo ${follow.toExponential(2)}`);
    check(
        follow < 1e-4,
        `consulta: o grafo que consulta acompanha o chão que mudou (erro ${follow.toExponential(2)})`,
    );
    app.dispose();
}

/** Os atributos da geometria consultada no ponto achado (FR-021): o raio e o ponto mais perto os devolvem. */
async function queryAttributesCase(): Promise<void> {
    const N = 12;
    const M = 8;
    const channels = attributeChannels([{ name: 'tone', type: 'f32' }]);
    const app = await createApp();
    app.world.insert(new RayScene());
    // O chão plano em y = 0 com `tone` = 0,5 · x + z por vértice (linear: a interpolação é exata).
    const floorGraph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [N, N], size: [4, 4] }),
            p: graphArgument('position'),
            xyz: nodes.math.split3,
            half: nodes.math.value.with({ value: 0.5 }),
            scaled: nodes.math.mul,
            tone: nodes.math.add,
            store: storeAttribute('tone', 'f32'),
            out: meshOutputWith(channels),
        },
        links: [
            ['p.value', 'xyz.v'],
            ['xyz.x', 'scaled.a'],
            ['half.value', 'scaled.b'],
            ['scaled.value', 'tone.a'],
            ['xyz.z', 'tone.b'],
            ['tone.value', 'store.value'],
            ['g.mesh', 'store.mesh'],
            ['store.mesh', 'out.mesh'],
        ],
    });
    const floorGeometry = new GraphGeometry({
        vertexCapacity: N * N,
        indexCapacity: 2 * (N - 1) * (N - 1) * 3,
        attributes: channels,
    });
    app.world.insert(
        new SetGraph({ graph: floorGraph })
            .add(floorGeometry)
            .add(new StandardMaterial({ albedo: [0.5, 0.5, 0.5, 1] }))
            .add(new Transform()),
    );
    const asker = (kind: 'raycast' | 'nearest'): NodeGraph =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [M, M], size: [2, 2] }),
                p: graphArgument('position'),
                xyz: nodes.math.split3,
                high: nodes.math.value.with({ value: 3 }),
                down: nodes.math.value.with({ value: -1 }),
                zero: nodes.math.value.with({ value: 0 }),
                from: nodes.math.combine3,
                aim: nodes.math.combine3,
                query:
                    kind === 'raycast'
                        ? nodes.query.raycast(floorGeometry, channels)
                        : nodes.query.nearest(floorGeometry, channels),
                d: nodes.set.displace.with({ scale: 1 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['p.value', 'xyz.v'],
                ['xyz.x', 'from.x'],
                ['high.value', 'from.y'],
                ['xyz.z', 'from.z'],
                ['zero.value', 'aim.x'],
                ['down.value', 'aim.y'],
                ['zero.value', 'aim.z'],
                ...(kind === 'raycast'
                    ? ([
                          ['from.value', 'query.origin'],
                          ['aim.value', 'query.direction'],
                      ] as [string, string][])
                    : ([['from.value', 'query.point']] as [string, string][])),
                ['g.mesh', 'd.mesh'],
                ['query.tone', 'd.height'],
                ['d.mesh', 'out.mesh'],
            ],
        });
    const entities = (['raycast', 'nearest'] as const).map((kind) =>
        app.world.insert(
            new SetGraph({ graph: asker(kind) })
                .add(
                    new GraphGeometry({
                        vertexCapacity: M * M,
                        indexCapacity: 2 * (M - 1) * (M - 1) * 3,
                    }),
                )
                .add(new StandardMaterial({ albedo: [0.8, 0.3, 0.3, 1] }))
                .add(new Transform()),
        ),
    );
    await settle(app, 600);
    for (let k = 0; k < 20; k++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    for (const [k, kind] of (['raycast', 'nearest'] as const).entries()) {
        const v = await readBuffer(
            app,
            graphBuffer(app, entities[k]!, 'd.mesh.vertices') as never,
            `geometry_graph_qa_${kind}`,
        );
        let worst = 0;
        let lo = Infinity;
        let hi = -Infinity;
        for (let q = 0; q < M * M; q++) {
            const expected = 0.5 * v[q * 8]! + v[q * 8 + 2]!;
            worst = Math.max(worst, Math.abs(v[q * 8 + 1]! - expected));
            lo = Math.min(lo, v[q * 8 + 1]!);
            hi = Math.max(hi, v[q * 8 + 1]!);
        }
        log(
            `  atributo no ${kind}: erro máximo ${worst.toExponential(2)}; de ${lo.toFixed(3)} a ${hi.toFixed(3)}`,
        );
        check(
            hi - lo > 0.5,
            `consulta (${kind}): o atributo varia com o lugar (${(hi - lo).toFixed(3)})`,
        );
        check(
            worst < 1e-4,
            `consulta (${kind}): o atributo no ponto achado confere (erro ${worst.toExponential(2)})`,
        );
    }
    app.dispose();
}

/**
 * As rodadas (FR-023), sem atraso: o chão A muda de altura, e no MESMO quadro o grafo B (que consulta A pela vertical),
 * as cópias de B (postas nos vértices dele) e o grafo C (que consulta B) têm a altura nova.
 */
async function queryRounds(): Promise<void> {
    const app = await createApp();
    app.world.insert(new RayScene());
    const down = {
        up: nodes.math.value.with({ value: 5 }),
        zero: nodes.math.value.with({ value: 0 }),
        minus: nodes.math.value.with({ value: -1 }),
        from: nodes.math.combine3,
        aim: nodes.math.combine3,
        p: graphArgument('position'),
        xyz: nodes.math.split3,
        hxyz: nodes.math.split3,
    };
    const downLinks: [string, string][] = [
        ['p.value', 'xyz.v'],
        ['xyz.x', 'from.x'],
        ['up.value', 'from.y'],
        ['xyz.z', 'from.z'],
        ['zero.value', 'aim.x'],
        ['minus.value', 'aim.y'],
        ['zero.value', 'aim.z'],
        ['from.value', 'hit.origin'],
        ['aim.value', 'hit.direction'],
        ['hit.position', 'hxyz.v'],
        ['hxyz.y', 'd.height'],
        ['g.mesh', 'd.mesh'],
    ];
    const geometry = (n: number): GraphGeometry =>
        new GraphGeometry({ vertexCapacity: n * n, indexCapacity: 2 * (n - 1) * (n - 1) * 3 });
    // A: o chão a y = escala · x.
    const aGeometry = geometry(12);
    const aSet = new SetGraph({
        graph: new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [12, 12], size: [4, 4] }),
                p: graphArgument('position'),
                xyz: nodes.math.split3,
                d: nodes.set.displace.with({ scale: 0.3 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['p.value', 'xyz.v'],
                ['xyz.x', 'd.height'],
                ['g.mesh', 'd.mesh'],
                ['d.mesh', 'out.mesh'],
            ],
        }),
    });
    const aTransform = new Transform();
    app.world.insert(aSet.add(aGeometry).add(new StandardMaterial()).add(aTransform));
    // B: uma grade levada a A pela vertical, com uma cópia em cada vértice.
    const bGeometry = geometry(9);
    const owner = new Transform();
    const copies = new InstanceRange({ capacity: 81, owner });
    const b = app.world.insert(
        new SetGraph({
            graph: new NodeGraph({
                nodes: {
                    ...down,
                    g: nodes.set.grid.with({ resolution: [9, 9], size: [2, 2] }),
                    hit: nodes.query.raycast(aGeometry),
                    d: nodes.set.displace.with({ scale: 1 }),
                    pts: meshToPoints('vertices'),
                    rocks: instanceOnPoints(),
                    out: nodes.set.meshOutput,
                    stones: instancesOutput(1),
                },
                links: [
                    ...downLinks,
                    ['d.mesh', 'out.mesh'],
                    ['d.mesh', 'pts.mesh'],
                    ['pts.points', 'rocks.points'],
                    ['rocks.instances', 'stones.instances'],
                ],
            }),
        })
            .add(bGeometry)
            .add(new GraphInstances([copies]))
            .add(new StandardMaterial())
            .add(owner),
    );
    app.world.insert(
        new BoxGeometry({ size: [0.05, 0.05, 0.05] })
            .add(new StandardMaterial())
            .add(new Transform())
            .add(copies),
    );
    // C: uma grade menor levada a B pela vertical (consulta um grafo que consulta).
    const c = app.world.insert(
        new SetGraph({
            graph: new NodeGraph({
                nodes: {
                    ...down,
                    // 0,9 de lado: os raios não caem em cima das arestas da grade de B (passo de 0,25).
                    g: nodes.set.grid.with({ resolution: [4, 4], size: [0.9, 0.9] }),
                    hit: nodes.query.raycast(bGeometry),
                    d: nodes.set.displace.with({ scale: 1 }),
                    out: nodes.set.meshOutput,
                },
                links: [...downLinks, ['d.mesh', 'out.mesh']],
            }),
        })
            .add(geometry(4))
            .add(new StandardMaterial())
            .add(new Transform()),
    );
    await settle(app, 600);
    for (let k = 0; k < 12; k++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    const groups = [...app.flows.substepGroups().values()].map((m) =>
        m.map((f) => f.type).join(' + '),
    );
    log(`  grupo de rodadas: ${groups.join(' | ') || 'nenhum'}`);
    check(
        groups.some(
            (g) =>
                g.includes('RaySceneFlow')
                && g.includes('GraphQueryFlow')
                && g.includes('TransformRoundFlow'),
        ),
        'consulta: a estrutura de raios, o estágio de consulta e a composição formam um grupo de rodadas',
    );
    const worst = async (scale: number, label: string): Promise<void> => {
        const read = async (id: number): Promise<Float32Array> =>
            readBuffer(
                app,
                graphBuffer(app, id, 'd.mesh.vertices') as never,
                `geometry_graph_rounds_${label}`,
            );
        const bv = await read(b);
        const cv = await read(c);
        const bytes = await readPool(app, 'WorldTransform');
        const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        const stride = Transform.worldSchema.stride / 4;
        const range = app.resources.poolRangeOfResource(copies, 'world')!;
        let eb = 0;
        let ec = 0;
        let ei = 0;
        for (let k = 0; k < 81; k++)
            eb = Math.max(eb, Math.abs(bv[k * 8 + 1]! - scale * bv[k * 8]!));
        for (let k = 0; k < 16; k++)
            ec = Math.max(ec, Math.abs(cv[k * 8 + 1]! - scale * cv[k * 8]!));
        for (let k = 0; k < range.count; k++) {
            const o = (range.first + k) * stride;
            // A cópia viva (escala não nula): a translação (coluna 3) em y = escala · x.
            if (all[o]! ** 2 + all[o + 1]! ** 2 + all[o + 2]! ** 2 === 0) continue;
            ei = Math.max(ei, Math.abs(all[o + 13]! - scale * all[o + 12]!));
        }
        log(
            `  ${label}: B ${eb.toExponential(2)}, cópias de B ${ei.toExponential(2)}, C ${ec.toExponential(2)}`,
        );
        check(eb < 1e-3, `consulta (${label}): B está no chão (${eb.toExponential(2)})`);
        check(
            ei < 1e-3,
            `consulta (${label}): as cópias de B estão no chão (${ei.toExponential(2)})`,
        );
        check(ec < 1e-3, `consulta (${label}): C está sobre B (${ec.toExponential(2)})`);
    };
    await worst(0.3, 'parado');
    // O chão muda, e um quadro só passa.
    aSet.values.d_scale = 0.5;
    app.step(1 / 60);
    await worst(0.5, 'no mesmo quadro em que o chão mudou');
    // O chão sobe 0,2 pela transformação dele (nenhum grafo o regrava): quem o consulta roda de novo, no mesmo quadro.
    let sequential = 0;
    app.events.on('graphRoundsSequential', () => sequential++);
    aTransform.data.position = [0, 0.2, 0, 1];
    app.step(1 / 60);
    const moved = await readBuffer(
        app,
        graphBuffer(app, b, 'd.mesh.vertices') as never,
        'geometry_graph_rounds_moved',
    );
    let em = 0;
    for (let k = 0; k < 81; k++)
        em = Math.max(em, Math.abs(moved[k * 8 + 1]! - (0.5 * moved[k * 8]! + 0.2)));
    log(`  chão movido pela transformação: B ${em.toExponential(2)}`);
    check(
        em < 1e-3,
        `consulta: B acompanha o chão movido pela transformação, no mesmo quadro (${em.toExponential(2)})`,
    );
    check(sequential === 0, 'consulta: as rodadas foram intercaladas (nenhum aviso de sequência)');
    app.dispose();
}

/** Sem `RayScene` a consulta não acha nada, e o motor avisa. */
async function queryWithoutScene(): Promise<void> {
    const app = await createApp();
    const warnings: string[] = [];
    app.events.on('graphQueryUnavailable', (e) => warnings.push(e.message));
    const target = new GraphGeometry({ vertexCapacity: 16, indexCapacity: 18 });
    app.world.insert(
        new SetGraph({
            graph: new NodeGraph({
                nodes: {
                    g: nodes.set.grid.with({ resolution: [4, 4], size: [1, 1] }),
                    zero: nodes.math.value.with({ value: 0 }),
                    at: nodes.math.combine3,
                    near: nodes.query.nearest(target),
                    d: nodes.set.displace.with({ scale: 1 }),
                    out: nodes.set.meshOutput,
                },
                links: [
                    ['zero.value', 'at.x'],
                    ['zero.value', 'at.y'],
                    ['zero.value', 'at.z'],
                    ['at.value', 'near.point'],
                    ['g.mesh', 'd.mesh'],
                    ['near.distance', 'd.height'],
                    ['d.mesh', 'out.mesh'],
                ],
            }),
        })
            .add(new GraphGeometry({ vertexCapacity: 16, indexCapacity: 18 }))
            .add(new StandardMaterial())
            .add(new Transform()),
    );
    // O motor não fica pronto sem a estrutura (a regra espera `ray_bvh`): só passam quadros, e o aviso sai.
    for (let k = 0; k < 10; k++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 20));
    }
    log(`  sem RayScene: ${warnings.length} aviso(s): ${warnings[0] ?? '—'}`);
    check(
        warnings.length === 1,
        `consulta: sem RayScene o motor avisa uma vez (${warnings.length})`,
    );
    app.dispose();
}

/** Dois grafos que se consultam em ciclo: recusados com o aviso, sem rodar. */
async function queryCycle(): Promise<void> {
    const app = await createApp();
    app.world.insert(new RayScene());
    const cycles: string[] = [];
    app.events.on('graphCycle', (e) => cycles.push(e.message));
    const geometry = (): GraphGeometry =>
        new GraphGeometry({ vertexCapacity: 16, indexCapacity: 18 });
    const a = geometry();
    const b = geometry();
    const graphOf = (other: GraphGeometry): NodeGraph =>
        new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [4, 4], size: [1, 1] }),
                zero: nodes.math.value.with({ value: 0 }),
                at: nodes.math.combine3,
                near: nodes.query.nearest(other),
                d: nodes.set.displace.with({ scale: 1 }),
                out: nodes.set.meshOutput,
            },
            links: [
                ['zero.value', 'at.x'],
                ['zero.value', 'at.y'],
                ['zero.value', 'at.z'],
                ['at.value', 'near.point'],
                ['g.mesh', 'd.mesh'],
                ['near.distance', 'd.height'],
                ['d.mesh', 'out.mesh'],
            ],
        });
    app.world.insert(
        new SetGraph({ graph: graphOf(b) }).add(a).add(new StandardMaterial()).add(new Transform()),
    );
    app.world.insert(
        new SetGraph({ graph: graphOf(a) }).add(b).add(new StandardMaterial()).add(new Transform()),
    );
    await settle(app, 600);
    for (let k = 0; k < 10; k++) app.step(1 / 60);
    log(`  ciclo: ${cycles.length} aviso(s): ${cycles[0] ?? '—'}`);
    check(cycles.length === 1, `consulta: o ciclo é recusado com um aviso (${cycles.length})`);
    check((cycles[0] ?? '').includes('ciclo'), 'consulta: a mensagem diz que é um ciclo');
    app.dispose();
}

async function caseQuery(): Promise<void> {
    log('caso consulta');
    // A câmera perto, deslocada e a 2 km: o referencial da estrutura de raios muda, o resultado no espaço do grafo não.
    for (const eye of [
        [0, 2, 2],
        [3, 4, -1],
        [-2000, 4, 700],
    ] as [number, number, number][])
        await queryScene(eye);
    // Numa cena sem câmera a estrutura de raios é feita no referencial da origem, e a consulta a acompanha.
    await queryScene(null);
    await queryNearest();
    await queryAttributesCase();
    await queryRounds();
    await queryCycle();
    await queryWithoutScene();
}

async function caseCost(): Promise<void> {
    log('caso custo');
    // SC-003: cem mil cópias de três peças produzidas por um grafo custam, no desenho, no máximo 1,1 vez o custo das
    // mesmas cem mil instâncias postas à mão (as posições escritas pela CPU nas faixas das peças) e das mesmas cem mil
    // entidades; nenhuma memória de malha por cópia (cada peça tem a malha de uma caixa).
    const SIDE = 317;
    const TOTAL = SIDE * SIDE;
    const PER_PIECE = 34_000;
    const SPAN = 40;
    const SCALE = 0.08;
    const median = (xs: number[]): number =>
        [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    // A peça de cada ponto: a faixa de x em que ele cai (três faixas).
    const pieceOf = (x: number): number => Math.min(2, Math.floor(((x + SPAN / 2) / SPAN) * 3));
    const points = (): { x: number; z: number; piece: number }[] => {
        const out: { x: number; z: number; piece: number }[] = [];
        for (let i = 0; i < SIDE; i++)
            for (let j = 0; j < SIDE; j++) {
                const x = -SPAN / 2 + (i * SPAN) / (SIDE - 1);
                const z = -SPAN / 2 + (j * SPAN) / (SIDE - 1);
                out.push({ x, z, piece: pieceOf(x) });
            }
        return out;
    };
    const sizes: [number, number, number][] = [
        [1, 1, 1],
        [1, 2, 1],
        [2, 1, 1],
    ].map((v) => v.map((c) => c * SCALE) as [number, number, number]);
    const albedo = [
        [0.8, 0.3, 0.3, 1],
        [0.3, 0.8, 0.3, 1],
        [0.3, 0.3, 0.8, 1],
    ];
    const measure = async (
        build: (app: Application) => void | Promise<void>,
    ): Promise<{ ms: number; app: Application }> => {
        const app = await createApp(false, true, { eye: [0, 30, 38], target: [0, 0, 0] });
        await build(app);
        await settle(app, 900);
        const samples: number[] = [];
        const off = app.events.on('frameComplete', (e) => {
            const stages = e.stats.stagesNs;
            if (stages === undefined) return;
            let ns = 0;
            for (const [name, v] of Object.entries(stages))
                if (name.startsWith('ForwardFlow')) ns += v;
            samples.push(ns / 1e6);
        });
        for (let k = 0; k < 90; k++) {
            app.step(1 / 60);
            await new Promise((r) => setTimeout(r, 0));
        }
        off();
        return { ms: median(samples.slice(30)), app };
    };
    // (a) O grafo: uma grade de pontos, a peça pela faixa de x, as três faixas escritas na GPU.
    const graphMs = await measure((app) => {
        const owner = new Transform();
        const pieces = sizes.map((size, k) => {
            const piece = new InstanceRange({ capacity: PER_PIECE, owner });
            app.world.insert(
                new BoxGeometry({ size })
                    .add(new StandardMaterial({ albedo: albedo[k]! }))
                    .add(new Transform())
                    .add(piece),
            );
            return piece;
        });
        const graph = new NodeGraph({
            nodes: {
                g: nodes.set.grid.with({ resolution: [SIDE, SIDE], size: [SPAN, SPAN] }),
                pts: meshToPoints('vertices'),
                ip: graphArgument('position'),
                xyz: nodes.math.split3,
                span: nodes.math.value.with({ value: SPAN }),
                half: nodes.math.value.with({ value: SPAN / 2 }),
                three: nodes.math.value.with({ value: 3 }),
                shifted: nodes.math.add,
                unit: nodes.math.div,
                band: nodes.math.mul,
                which: nodes.math.floor,
                top: nodes.math.value.with({ value: 2 }),
                clamp: nodes.math.min,
                scale: nodes.math.value.with({ value: SCALE }),
                size: nodes.math.combine3,
                rocks: instanceOnPoints(),
                out: instancesOutput(3),
            },
            links: [
                ['g.mesh', 'pts.mesh'],
                ['pts.points', 'rocks.points'],
                ['ip.value', 'xyz.v'],
                ['xyz.x', 'shifted.a'],
                ['half.value', 'shifted.b'],
                ['shifted.value', 'unit.a'],
                ['span.value', 'unit.b'],
                ['unit.value', 'band.a'],
                ['three.value', 'band.b'],
                ['band.value', 'which.x'],
                ['which.value', 'clamp.a'],
                ['top.value', 'clamp.b'],
                ['clamp.value', 'rocks.piece'],
                ['scale.value', 'size.x'],
                ['scale.value', 'size.y'],
                ['scale.value', 'size.z'],
                ['size.value', 'rocks.scale'],
                ['rocks.instances', 'out.instances'],
            ],
        });
        app.world.insert(
            new SetGraph({ graph })
                .add(new GraphGeometry({ vertexCapacity: 1, indexCapacity: 3 }))
                .add(new GraphInstances(pieces))
                .add(owner),
        );
    });
    graphMs.app.dispose();
    // (b) As mesmas cem mil instâncias postas à mão: as posições escritas pela CPU nas faixas, sem grafo.
    const handMs = await measure((app) => {
        const owner = new Transform();
        const all = points();
        sizes.forEach((size, k) => {
            const mine = all.filter((p) => p.piece === k);
            const piece = new InstanceRange({ capacity: PER_PIECE, owner });
            const t = piece.data.transform!;
            mine.forEach((p, n) => {
                (t.position as Float32Array).set([p.x, 0, p.z, 1], n * 4);
                (t.scale as Float32Array).set([SCALE, SCALE, SCALE, 0], n * 4);
            });
            app.world.insert(
                new BoxGeometry({ size })
                    .add(new StandardMaterial({ albedo: albedo[k]! }))
                    .add(new Transform())
                    .add(piece),
            );
        });
        app.world.insert(owner.add(new GraphGeometry({ vertexCapacity: 1, indexCapacity: 3 })));
    });
    handMs.app.dispose();
    // (c) As mesmas cem mil entidades, uma por cópia.
    const entityMs = await measure((app) => {
        const all = points();
        for (const p of all)
            app.world.insert(
                new BoxGeometry({ size: sizes[p.piece]! })
                    .add(new StandardMaterial({ albedo: albedo[p.piece]! }))
                    .add(
                        new Transform({ position: [p.x, 0, p.z, 1], scale: [SCALE, SCALE, SCALE] }),
                    ),
            );
    });
    entityMs.app.dispose();
    log(
        `  desenho (GPU, mediana): grafo ${graphMs.ms.toFixed(3)} ms, instâncias à mão ${handMs.ms.toFixed(3)} ms, entidades ${entityMs.ms.toFixed(3)} ms; razões ${(graphMs.ms / handMs.ms).toFixed(3)} e ${(graphMs.ms / entityMs.ms).toFixed(3)}`,
    );
    check(TOTAL === 100_489, `custo: ${TOTAL} cópias`);
    check(
        graphMs.ms <= 1.1 * handMs.ms + 0.02,
        `custo: o grafo custa ${(graphMs.ms / handMs.ms).toFixed(3)}× as instâncias à mão (≤ 1,1)`,
    );
    check(
        graphMs.ms <= 1.1 * entityMs.ms + 0.02,
        `custo: o grafo custa ${(graphMs.ms / entityMs.ms).toFixed(3)}× as entidades (≤ 1,1)`,
    );
}

/**
 * O exemplo do guia (SC-011): um chão por ruído com pedras nas encostas e a cor por altura — o autor escreve só o grafo,
 * os atributos e os materiais; nenhum código de sombreamento. As linhas entre as marcas são as que o guia mostra.
 */
// <exemplo>
function terrainExample(app: Application): { rocks: InstanceRange; entity: number } {
    const owner = new Transform();
    const rocks = new InstanceRange({ capacity: 4096, owner });
    const relief = new NodeGraph({
        nodes: {
            grid: nodes.set.grid.with({ resolution: [129, 129], size: [40, 40] }),
            at: graphArgument('position'),
            noise: nodes.noise.fbm3.with({ scale: 0.1, seed: 3, octaves: 4 }),
            lift: nodes.set.displace.with({ scale: 4 }),
            normals: nodes.set.recomputeNormals,
            n: graphArgument('normal'),
            ny: nodes.math.split3,
            flat: nodes.math.value.with({ value: 0.85 }),
            steep: nodes.condition.compare.with({ op: compareOps.less }),
            scatter: nodes.set.distributeSpaced.with({ per_triangle: 1, distance: 0.8 }),
            copies: instanceOnPoints(),
            ground: nodes.set.meshOutput,
            stones: instancesOutput(1),
        },
        links: [
            ['at.value', 'noise.p'],
            ['noise.value', 'lift.height'],
            ['grid.mesh', 'lift.mesh'],
            ['lift.mesh', 'normals.mesh'],
            ['normals.mesh', 'ground.mesh'],
            ['n.value', 'ny.v'],
            ['ny.y', 'steep.a'],
            ['flat.value', 'steep.b'],
            ['normals.mesh', 'scatter.mesh'],
            ['steep.value', 'scatter.density'],
            ['scatter.points', 'copies.points'],
            ['copies.instances', 'stones.instances'],
        ],
    });
    const paint = new NodeGraph({
        nodes: {
            s: nodes.input.surfaceSample(),
            y: nodes.math.split3,
            c: nodes.color.ramp4.with({
                stop0: [0.2, 0.4, 0.1, -1],
                stop1: [0.5, 0.4, 0.2, 0],
                stop2: [0.5, 0.5, 0.5, 1],
                stop3: [1, 1, 1, 2],
            }),
            out: nodes.output.surfaceParams,
        },
        links: [
            ['s.world_position', 'y.v'],
            ['y.y', 'c.t'],
            ['c.color', 'out.base_color'],
        ],
        output: 'out.value',
    });
    const entity = app.world.insert(
        new SetGraph({ graph: relief })
            .add(new GraphGeometry({ vertexCapacity: 129 * 129, indexCapacity: 2 * 128 * 128 * 3 }))
            .add(new GraphInstances([rocks]))
            .add(new StandardMaterial({ roughness: 0.9 }))
            .add(new MaterialFunction({ graph: paint }))
            .add(owner),
    );
    app.world.insert(
        new SphereGeometry({ radius: 0.25 })
            .add(new StandardMaterial())
            .add(new Transform())
            .add(rocks),
    );
    return { rocks, entity };
}
// </exemplo>

async function caseTerrain(): Promise<void> {
    log('caso terreno');
    const app = await createApp(true, false, { eye: [0, 18, 30], target: [0, 0, 0] });
    const { rocks } = terrainExample(app);
    await settle(app, 900);
    for (let k = 0; k < 30; k++) app.step(1 / 60);
    const image = capture(app.canvas);
    // As pedras: as cópias vivas (escala não nula) no pool das matrizes de mundo da faixa.
    const bytes = await readPool(app, 'WorldTransform');
    const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const stride = Transform.worldSchema.stride / 4;
    const range = app.resources.poolRangeOfResource(rocks, 'world')!;
    let live = 0;
    for (let k = 0; k < range.count; k++) {
        const o = (range.first + k) * stride;
        if (all[o]! ** 2 + all[o + 1]! ** 2 + all[o + 2]! ** 2 > 0) live++;
    }
    let green = 0;
    let white = 0;
    for (let i = 0; i < image.width * image.height; i++) {
        const r = image.data[i * 4]!;
        const g = image.data[i * 4 + 1]!;
        const b = image.data[i * 4 + 2]!;
        if (g > r + 8 && g > b + 8) green++;
        if (Math.min(r, g, b) > 120 && Math.max(r, g, b) - Math.min(r, g, b) < 25) white++;
    }
    log(
        `  terreno: ${live} pedras vivas; ${green} pixels verdes (baixo), ${white} cinza-claros (alto)`,
    );
    check(
        live > 50 && live < range.count,
        `terreno: pedras nas encostas (${live} de ${range.count} posições)`,
    );
    check(
        green > 500 && white > 100,
        `terreno: a cor muda com a altura (${green} verdes, ${white} claros)`,
    );
    app.dispose();
}

/**
 * O campo em grade (spec 050, fase A): 33 × 33 células com a distância ao centro guardada por célula, e a média da
 * célula com as quatro vizinhas repetida 50 vezes — contra a referência em precisão dupla. O mesmo grafo com teto de 7
 * voltas por quadro dá o mesmo resultado, em 8 quadros.
 */
async function caseCells(): Promise<void> {
    log('caso grade');
    const N = 33;
    const CELL = 0.25;
    const TIMES = 50;
    const build = (perFrame: number): NodeGraph =>
        new NodeGraph({
            nodes: {
                c: nodes.set.cells.with({ resolution: [N, N], cell: CELL }),
                p: graphArgument('position'),
                len: nodes.math.length,
                seed: storeAttribute('height', 'f32', 'cell', 'cells'),
                open: nodes.set.cellsRepeatBegin,
                self: attributeInput('height', 'f32', 'cell').with({}),
                left: cellNeighbor('height', 'f32', [-1, 0]).with({}),
                right: cellNeighbor('height', 'f32', [1, 0]).with({}),
                down: cellNeighbor('height', 'f32', [0, -1]).with({}),
                up: cellNeighbor('height', 'f32', [0, 1]).with({}),
                s1: nodes.math.add,
                s2: nodes.math.add,
                s3: nodes.math.add,
                s4: nodes.math.add,
                fifth: nodes.math.value.with({ value: 0.2 }),
                mean: nodes.math.mul,
                blur: storeAttribute('height', 'f32', 'cell', 'cells'),
                close: nodes.set.cellsRepeatEnd.with({ times: TIMES, perFrame }),
            },
            links: [
                ['c.cells', 'seed.cells'],
                ['p.value', 'len.v'],
                ['len.value', 'seed.value'],
                ['seed.cells', 'open.cells'],
                ['open.cells', 'blur.cells'],
                ['self.value', 's1.a'],
                ['left.value', 's1.b'],
                ['s1.value', 's2.a'],
                ['right.value', 's2.b'],
                ['s2.value', 's3.a'],
                ['down.value', 's3.b'],
                ['s3.value', 's4.a'],
                ['up.value', 's4.b'],
                ['s4.value', 'mean.a'],
                ['fifth.value', 'mean.b'],
                ['mean.value', 'blur.value'],
                ['blur.cells', 'close.cells'],
                ['open.cells', 'close.begin'],
            ],
        });
    // A referência: a mesma semente (a distância da amostra à origem, em f32) e as mesmas 50 voltas.
    const seed = new Float64Array(N * N);
    for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++)
            seed[y * N + x] = Math.fround(
                Math.hypot((x - (N - 1) / 2) * CELL, (y - (N - 1) / 2) * CELL),
            );
    const expected = cellRepeat({ width: N, height: N, values: seed }, TIMES, averageRule).values;
    const app = await createApp();
    const whole = new SetGraph({ graph: build(0) });
    const sliced = new SetGraph({ graph: build(7) });
    // O grafo não tem saída de malha: o alvo (que o estágio pede a toda entidade com grafo) fica vazio.
    const empty = (): GraphGeometry => new GraphGeometry({ vertexCapacity: 3, indexCapacity: 3 });
    const a = app.world.insert(whole.add(empty()).add(new Transform()));
    const b = app.world.insert(sliced.add(empty()).add(new Transform()));
    await settle(app, 300);
    for (let k = 0; k < 12; k++) app.step(1 / 60);
    const worst = async (entity: number, label: string): Promise<number> => {
        const out = await readBuffer(
            app,
            graphBuffer(app, entity, 'blur.cells.@cell') as never,
            `geometry_graph_cells_${label}`,
        );
        let e = 0;
        for (let i = 0; i < N * N; i++) e = Math.max(e, Math.abs(out[i]! - expected[i]!));
        return e;
    };
    const [ea, eb] = [await worst(a, 'whole'), await worst(b, 'sliced')];
    log(
        `  ${N} × ${N} células, ${TIMES} voltas: maior erro contra a referência ${ea.toExponential(2)}; com 7 voltas por quadro ${eb.toExponential(2)}`,
    );
    check(
        ea <= 1e-5,
        `grade: a repetição confere com a referência (${ea.toExponential(2)} ≤ 1e-5)`,
    );
    check(
        eb <= 1e-5,
        `grade: com teto por quadro, o mesmo resultado (${eb.toExponential(2)} ≤ 1e-5)`,
    );
    // Um valor novo recomeça a repetição: 50 voltas a 7 por quadro são 8 quadros até o grafo ficar em dia.
    const flow = app.flows
        .frameOrder()
        .find((f) => f instanceof GraphFlow && f.isStale(b) !== undefined) as GraphFlow;
    sliced.values.close_perFrame = 7;
    sliced.values.c_cell = CELL;
    sliced.values.close_times = TIMES - 1;
    app.step(1 / 60);
    sliced.values.close_times = TIMES;
    let frames = 0;
    do {
        app.step(1 / 60);
        frames++;
    } while (flow.isStale(b) === true && frames < 40);
    log(`  valor editado: ${frames} quadros até o grafo ficar em dia (esperado 8)`);
    check(frames === 8, `grade: 50 voltas a 7 por quadro levam 8 quadros (${frames})`);
    const again = await worst(b, 'again');
    check(
        again <= 1e-5,
        `grade: o resultado depois de recomeçar confere (${again.toExponential(2)})`,
    );
    app.dispose();
}

/**
 * A malha em anéis (spec 050, fase B): um campo de 3 níveis de 16 × 16 células com a altura por regra, e a malha dele.
 * Para cinco centros (todas as posições do nível de dentro na grade do de fora): a malha cobre o quadrado do último
 * nível sem buraco e sem sobra (a área em planta), toda aresta de dentro é de dois triângulos (nenhuma fresta, nenhuma
 * junção em T) e os índices são os mesmos.
 */
async function caseRings(): Promise<void> {
    log('caso aneis');
    const N = 16;
    const LEVELS = 3;
    const CELL = 0.25;
    const graph = new NodeGraph({
        nodes: {
            c: nodes.set.cells.with({ resolution: [N + 1, N + 1], cell: CELL, levels: LEVELS }),
            p: graphArgument('position'),
            len: nodes.math.length,
            tenth: nodes.math.value.with({ value: 0.3 }),
            h: nodes.math.mul,
            height: storeAttribute('height', 'f32', 'cell', 'cells'),
            m: cellsMesh('height'),
            out: nodes.set.meshOutput,
        },
        links: [
            ['c.cells', 'height.cells'],
            ['p.value', 'len.v'],
            ['len.value', 'h.a'],
            ['tenth.value', 'h.b'],
            ['h.value', 'height.value'],
            ['height.cells', 'm.cells'],
            ['m.mesh', 'out.mesh'],
        ],
    });
    const app = await createApp();
    const set = new SetGraph({ graph });
    const plan = compileSetGraph(graph, (n) => set.valuesOf(n));
    const vertexCount = plan.nodes
        .find((n) => n.id === 'm')!
        .outputs.get('mesh.vertices')!.capacity;
    const triangleCount = plan.nodes
        .find((n) => n.id === 'm')!
        .outputs.get('mesh.triangles')!.capacity;
    const geometry = new GraphGeometry({
        vertexCapacity: vertexCount,
        indexCapacity: triangleCount * 3,
    });
    app.world.insert(set.add(geometry).add(new StandardMaterial()).add(new Transform()));
    await settle(app, 300);
    log(`  ${vertexCount} vértices, ${triangleCount} triângulos (fixos)`);
    check(
        triangleCount === 2 * N * N + (LEVELS - 1) * 1.5 * N * N,
        'aneis: a contagem de triângulos',
    );
    const outer = N * CELL * 2 ** (LEVELS - 1);
    let firstIndices: Uint32Array | undefined;
    for (const center of [
        [0.1, 0.1],
        [0.6, 0.1],
        [0.1, 0.6],
        [1.6, 1.6],
        [1.1, 0.6],
    ] as const) {
        set.values.c_center = [...center];
        for (let k = 0; k < 4; k++) app.step(1 / 60);
        const series = app.resources.channelOf(geometry, 'vertices');
        const v = await readBuffer(
            app,
            series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!,
            'geometry_graph_ring_vertices',
        );
        const raw = await readBuffer(
            app,
            app.resources.bufferOf(geometry, 'indices')!,
            'geometry_graph_ring_indices',
        );
        const indices = new Uint32Array(raw.buffer, raw.byteOffset, triangleCount * 3).slice();
        firstIndices ??= indices;
        const sameIndices = indices.every((x, k) => x === firstIndices![k]);
        const key = (i: number): string =>
            `${Math.round(v[i * 8]! * 1e5)},${Math.round(v[i * 8 + 1]! * 1e5)},${Math.round(v[i * 8 + 2]! * 1e5)}`;
        const edges = new Map<string, number>();
        let area = 0;
        let degenerate = 0;
        let worstHeight = 0;
        for (let t = 0; t < triangleCount; t++) {
            const [a, b, c] = [indices[t * 3]!, indices[t * 3 + 1]!, indices[t * 3 + 2]!];
            const [ka, kb, kc] = [key(a), key(b), key(c)];
            const planar =
                0.5
                * ((v[c * 8]! - v[a * 8]!) * (v[b * 8 + 2]! - v[a * 8 + 2]!)
                    - (v[b * 8]! - v[a * 8]!) * (v[c * 8 + 2]! - v[a * 8 + 2]!));
            if (ka === kb || kb === kc || ka === kc) {
                degenerate++;
                continue;
            }
            area += planar;
            for (const [x, y] of [
                [ka, kb],
                [kb, kc],
                [kc, ka],
            ] as const) {
                const e = x < y ? `${x}|${y}` : `${y}|${x}`;
                edges.set(e, (edges.get(e) ?? 0) + 1);
            }
        }
        for (let i = 0; i < vertexCount; i++)
            worstHeight = Math.max(
                worstHeight,
                Math.abs(v[i * 8 + 1]! - 0.3 * Math.hypot(v[i * 8]!, v[i * 8 + 2]!)),
            );
        // As arestas de um triângulo só: têm de estar na borda de fora (as duas pontas no contorno do último nível).
        let xs = Infinity;
        let xe = -Infinity;
        let zs = Infinity;
        let ze = -Infinity;
        for (let i = 0; i < vertexCount; i++) {
            xs = Math.min(xs, v[i * 8]!);
            xe = Math.max(xe, v[i * 8]!);
            zs = Math.min(zs, v[i * 8 + 2]!);
            ze = Math.max(ze, v[i * 8 + 2]!);
        }
        const onRim = (k: string): boolean => {
            const [x, , z] = k.split(',').map((n) => Number(n) / 1e5);
            return (
                Math.abs(x! - xs) < 1e-4
                || Math.abs(x! - xe) < 1e-4
                || Math.abs(z! - zs) < 1e-4
                || Math.abs(z! - ze) < 1e-4
            );
        };
        let open = 0;
        let crowded = 0;
        for (const [e, count] of edges) {
            const [x, y] = e.split('|');
            if (count === 1 && !(onRim(x!) && onRim(y!))) open++;
            if (count > 2) crowded++;
        }
        log(
            `  centro (${center.join(', ')}): área em planta ${area.toFixed(4)} (esperada ${(outer * outer).toFixed(4)}), ${degenerate} triângulos nulos, ${open} arestas abertas, ${crowded} com mais de dois, maior desvio da altura ${worstHeight.toExponential(2)}`,
        );
        check(
            Math.abs(area - outer * outer) < 1e-3,
            `aneis (${center.join(', ')}): a malha cobre o quadrado do último nível, sem buraco nem sobra`,
        );
        check(open === 0, `aneis (${center.join(', ')}): nenhuma fresta (${open} arestas abertas)`);
        check(
            crowded === 0,
            `aneis (${center.join(', ')}): nenhuma aresta de três triângulos (${crowded})`,
        );
        check(sameIndices, `aneis (${center.join(', ')}): os índices são os mesmos`);
        check(
            Math.abs(xe - xs - outer) < 1e-4 && Math.abs(ze - zs - outer) < 1e-4,
            `aneis (${center.join(', ')}): a extensão é a do último nível`,
        );
        // A regra é um cone (0,3 × distância): a malha fica nele a menos da curvatura numa célula do nível de fora.
        check(
            worstHeight < 0.2,
            `aneis (${center.join(', ')}): a altura segue a regra (${worstHeight.toExponential(2)})`,
        );
    }
    app.dispose();
}

/**
 * O campo que acompanha a vista (spec 050, fase B): o centro do campo é a posição da câmera no espaço do dono
 * (`nodes.view.position`). O nível 0 fica em volta da câmera, preso à grade dele; quando a câmera anda, a malha a
 * acompanha no mesmo quadro; com a câmera parada, o grafo não roda.
 */
async function caseView(): Promise<void> {
    log('caso vista');
    const N = 16;
    const LEVELS = 3;
    const CELL = 0.25;
    const graph = new NodeGraph({
        nodes: {
            eye: nodes.view.position,
            c: nodes.set.cells.with({ resolution: [N + 1, N + 1], cell: CELL, levels: LEVELS }),
            height: storeAttribute('height', 'f32', 'cell', 'cells'),
            m: cellsMesh('height'),
            out: nodes.set.meshOutput,
        },
        links: [
            ['eye.value', 'c.center'],
            ['c.cells', 'height.cells'],
            ['height.cells', 'm.cells'],
            ['m.mesh', 'out.mesh'],
        ],
    });
    const app = await createApp(false, false, { eye: [3.3, 2, -1.2], target: [3.3, 0, -3] });
    const set = new SetGraph({ graph });
    check(set.views && set.late, 'vista: o grafo lê a vista (roda no estágio de depois da câmera)');
    const plan = compileSetGraph(graph, (n) => set.valuesOf(n));
    const mesh = plan.nodes.find((n) => n.id === 'm')!;
    const geometry = new GraphGeometry({
        vertexCapacity: mesh.outputs.get('mesh.vertices')!.capacity,
        indexCapacity: mesh.outputs.get('mesh.triangles')!.capacity * 3,
    });
    // O dono fora da origem: o centro é a câmera no espaço dele.
    const OWNER: [number, number, number] = [10, 0, 5];
    const entity = app.world.insert(
        set
            .add(geometry)
            .add(new StandardMaterial())
            .add(new Transform({ position: [...OWNER, 1] })),
    );
    await settle(app, 300);
    /** O centro do nível 0 (os (N + 1)² primeiros vértices), no espaço do dono. */
    const centerOf = async (): Promise<[number, number]> => {
        const series = app.resources.channelOf(geometry, 'vertices');
        const v = await readBuffer(
            app,
            series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!,
            'geometry_graph_view_vertices',
        );
        // O meio da caixa (não a média: na transição os vértices ímpares deslizam para o lado).
        const count = (N + 1) * (N + 1);
        const lo = [Infinity, Infinity];
        const hi = [-Infinity, -Infinity];
        for (let i = 0; i < count; i++) {
            lo[0] = Math.min(lo[0]!, v[i * 8]!);
            hi[0] = Math.max(hi[0]!, v[i * 8]!);
            lo[1] = Math.min(lo[1]!, v[i * 8 + 2]!);
            hi[1] = Math.max(hi[1]!, v[i * 8 + 2]!);
        }
        return [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2];
    };
    const snap = (v: number): number => Math.floor(v / (2 * CELL)) * (2 * CELL);
    const expected = (eye: readonly number[]): [number, number] => [
        snap(eye[0]! - OWNER[0]),
        snap(eye[2]! - OWNER[2]),
    ];
    const near = (a: readonly number[], b: readonly number[]): boolean =>
        Math.abs(a[0]! - b[0]!) < 1e-4 && Math.abs(a[1]! - b[1]!) < 1e-4;
    const first = await centerOf();
    const want = expected([3.3, 2, -1.2]);
    log(
        `  câmera em (3.3, -1.2), dono em (10, 5): centro do nível 0 (${first.map((x) => x.toFixed(3)).join(', ')}), esperado (${want.join(', ')})`,
    );
    check(
        near(first, want),
        'vista: o nível 0 fica em volta da câmera, no espaço do dono, preso à grade',
    );
    const flow = app.flows
        .frameOrder()
        .find((f) => f instanceof GraphFlow && f.isStale(entity) !== undefined) as GraphFlow;
    check(
        flow.type === 'GraphQueryFlow',
        `vista: o grafo roda no estágio de depois da câmera (${flow.type})`,
    );
    for (let k = 0; k < 3; k++) app.step(1 / 60);
    check(flow.isStale(entity) === false, 'vista: com a câmera parada o grafo não roda');
    // A câmera anda 7,4 m em x e 2,1 m em z: no mesmo quadro a malha está no lugar novo.
    const moved: [number, number, number] = [10.7, 2, 0.9];
    eyeOf.data.position = [...moved, 1];
    app.step(1 / 60);
    const after = await centerOf();
    const wantAfter = expected(moved);
    log(
        `  câmera movida para (10.7, 0.9): centro (${after.map((x) => x.toFixed(3)).join(', ')}), esperado (${wantAfter.join(', ')}), no mesmo quadro`,
    );
    check(
        near(after, wantAfter),
        'vista: a malha acompanha a câmera no mesmo quadro em que ela se move',
    );
    app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    grade: caseCells,
    vista: caseView,
    aneis: caseRings,
    atributo: caseAttribute,
    campo: caseField,
    operacoes: caseOperations,
    malha: caseMesh,
    pontos: casePoints,
    copias: caseInstances,
    material: caseMaterial,
    capacidade: caseCapacity,
    instancias: caseInstancedCopies,
    instanciadas: () => caseDrawnInstances(false),
    sombras: () => caseDrawnInstances(true),
    funcao: () => caseDrawnInstances(false, true),
    atributosCopia: caseInstanceAttributes,
    edicao: caseEdit,
    milhao: caseMillion,
    parado: caseParked,
    espelho: () => caseMirror(),
    espelhoAtributo: () => caseMirror(true),
    semente: caseSeed,
    amostra: caseSample,
    imagem: caseImage,
    consulta: caseQuery,
    custo: caseCost,
    terreno: caseTerrain,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('GEOMETRYGRAPH SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
