// Spec 049 — Smoke do Grafo de Geometria. Casos pequenos, um por vez (`--query case=<caso>`):
//   - atributo: uma grade de 8 × 8 guarda por ponto a distância à origem (`storeAttribute`), e o nó seguinte desloca
//     cada vértice por esse atributo lido numa regra (`attributeInput`); os vértices do alvo, lidos de volta só para a
//     medida, conferem com a conta feita na CPU (≤ 1e-5). Um segundo atributo, por face (a altura do centro), é
//     guardado; os dois são levados de um domínio ao outro (`convertDomain`) e lidos de volta dos buffers do grafo.
//   - campo: `set.setPosition` com o deslocamento por uma regra de vetor e a seleção por outra (x > 0), numa grade de
//     16 × 16: os selecionados conferem com a conta na CPU (≤ 1e-5) e os outros ficam exatamente onde estavam.
//   - operacoes: as primitivas (caixa, esfera, cilindro com e sem tampas, cone, disco) e a caixa transformada, contra a
//     referência da CPU (`nodes/reference/set.ts`): vértices ≤ 1e-5 e os mesmos triângulos.
// Para rodar: `npm run smoke -- geometryGraph --headless [--query case=atributo]`.
// Resultado: `GEOMETRYGRAPH SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    attributeInput,
    Camera,
    convertDomain,
    compareOps,
    compileSetGraph,
    createScene,
    DirectionalLight,
    GraphFlow,
    GraphGeometry,
    graphArgument,
    NodeGraph,
    nodes,
    SetGraph,
    StandardMaterial,
    storeAttribute,
    Transform,
} from 'clayflow/web';
import * as reference from '../elements/nodes/reference/set';
import type { ReferenceMesh } from '../elements/nodes/reference/set';
import { readBuffer, settle } from './support/extensionScenes';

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

async function createApp(): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    app.world.insert(
        new Camera({ fov: Math.PI / 3, near: 0.05, far: 50 }).add(
            new Transform({
                position: [0, 2, 2, 1],
                rotation: Transform.lookRotation([0, 2, 2], [0, 0, 0], [0, 1, 0]),
            }),
        ),
    );
    app.world.insert(new DirectionalLight({ direction: [-0.3, -1, -0.4, 0], intensity: 1 }));
    return app;
}

/** Os buffers do trabalho do grafo, pela chave do conjunto (só no smoke: a leitura de volta é da medida). */
function graphBuffer(app: Application, entity: number, key: string): { readonly byteSize: number } {
    const flow = app.flows.frameOrder().find((f): f is GraphFlow => f instanceof GraphFlow);
    const running = (
        flow as unknown as {
            running: Map<number, { sets: Map<string, { readonly byteSize: number }> }>;
        }
    ).running.get(entity);
    const buffer = running?.sets.get(key);
    if (buffer === undefined) throw new Error(`buffer do grafo '${key}' não encontrado`);
    return buffer;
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

const CASES: Record<string, () => Promise<void>> = {
    atributo: caseAttribute,
    campo: caseField,
    operacoes: caseOperations,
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
