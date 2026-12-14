// Os pedaços dos corpos que partem (spec 045, T091), um grupo de trabalho por faixa de corpo, a cada quadro (o
// estágio troca os {{…}}: as partículas, as faixas, o filtro do solver; as ligações vêm de `pieces_bond_*`, do solver).
// O grupo conta as ligações rompidas do corpo; igual ao que já viu, termina. Senão refaz os pedaços: o rótulo de cada
// partícula pelo componente conexo das ligações inteiras (a conta comum, `pc_label_*`: a mesma das ilhas da 046), em
// rodadas até nenhum rótulo baixar (com teto); os componentes numerados pela ordem da primeira partícula deles; e cada
// partícula passa a apontar o registro do pedaço dela (o do corpo + o número). O componente da primeira partícula é o
// pedaço 0 (o registro do corpo inteiro). Partido em mais pedaços que os registros reservados, o resto fica no último, e
// o contador de estouro guarda o maior número de pedaços visto.

const PC_THREADS: u32 = 256u;
/** Teto das rodadas da rotulagem e dos trechos de 256 por passe (orçamento dos laços). */
const PC_ROUNDS: u32 = 1024u;
const PC_CHUNKS: u32 = 16384u;
/** Teto das partículas numeradas pela invocação 0 (orçamento do laço). */
const PC_RANK_BUDGET: u32 = 4194304u;

var<workgroup> pc_go: u32;
var<workgroup> pc_first: u32;
var<workgroup> pc_count: u32;
var<workgroup> pc_bonds: u32;
var<workgroup> pc_pieces: u32;
var<workgroup> pc_base: i32;
var<workgroup> pc_broken: atomic<u32>;
var<workgroup> pc_changed: atomic<u32>;
var<workgroup> pc_flag: u32;

@compute @workgroup_size(256)
fn {{ENTRY}}(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
    @builtin(local_invocation_index) lid: u32,
) {
    // Índice linear (Dispatcher.invocations: os grupos em x/y); o grupo é a faixa do corpo.
    let body = (gid3.x + gid3.y * nwg.x * 256u) / PC_THREADS;
    if (lid == 0u) {
        var go = 0u;
        atomicStore(&pc_broken, 0u);
        if (body < arrayLength(&{{RANGES}})) {
            let r = {{RANGES}}[body];
            if ({{FILTER}} && r.pieces > 1u && r.count > 0u) {
                go = 1u;
                pc_first = r.first;
                pc_count = r.count;
                pc_bonds = pieces_bond_count(r);
                pc_pieces = r.pieces;
                pc_base = {{PARTICLES}}[r.first].block.w;
            }
        }
        pc_go = go;
    }
    if (workgroupUniformLoad(&pc_go) == 0u) { return; }
    let r = {{RANGES}}[body];
    let first = workgroupUniformLoad(&pc_first);
    let count = workgroupUniformLoad(&pc_count);
    let bonds = workgroupUniformLoad(&pc_bonds);
    // As ligações rompidas do corpo, contra as que a última numeração já viu.
    for (var t = 0u; t < PC_CHUNKS; t++) {
        let k = lid + t * PC_THREADS;
        if (k >= bonds) { break; }
        if (pieces_bond_broken(r, k)) { atomicAdd(&pc_broken, 1u); }
    }
    workgroupBarrier();
    if (lid == 0u) { pc_flag = select(0u, 1u, atomicLoad(&pc_broken) != pc_seen[body]); }
    if (workgroupUniformLoad(&pc_flag) == 0u) { return; }
    // O rótulo pelo componente conexo das ligações inteiras.
    for (var t = 0u; t < PC_CHUNKS; t++) {
        let k = lid + t * PC_THREADS;
        if (k >= count) { break; }
        pc_label_begin(first + k);
    }
    storageBarrier();
    workgroupBarrier();
    for (var round = 0u; round < PC_ROUNDS; round++) {
        if (lid == 0u) { atomicStore(&pc_changed, 0u); }
        for (var t = 0u; t < PC_CHUNKS; t++) {
            let k = lid + t * PC_THREADS;
            if (k >= count) { break; }
            pc_label_copy(first + k);
        }
        storageBarrier();
        workgroupBarrier();
        for (var t = 0u; t < PC_CHUNKS; t++) {
            let k = lid + t * PC_THREADS;
            if (k >= bonds) { break; }
            if (pieces_bond_link(r, k)) { atomicStore(&pc_changed, 1u); }
        }
        storageBarrier();
        workgroupBarrier();
        for (var t = 0u; t < PC_CHUNKS; t++) {
            let k = lid + t * PC_THREADS;
            if (k >= count) { break; }
            pc_label_copy(first + k);
        }
        storageBarrier();
        workgroupBarrier();
        for (var t = 0u; t < PC_CHUNKS; t++) {
            let k = lid + t * PC_THREADS;
            if (k >= count) { break; }
            if (pc_label_jump(first + k)) { atomicStore(&pc_changed, 1u); }
        }
        storageBarrier();
        workgroupBarrier();
        if (lid == 0u) { pc_flag = atomicLoad(&pc_changed); }
        if (workgroupUniformLoad(&pc_flag) == 0u) { break; }
    }
    // Os componentes numerados pela ordem da primeira partícula (a raiz é a partícula cujo rótulo é ela mesma); o número
    // na cópia, no slot da raiz.
    if (lid == 0u) {
        var n = 0u;
        for (var k = 0u; k < PC_RANK_BUDGET; k++) {
            if (k >= count) { break; }
            let p = first + k;
            if (atomicLoad(&pc_labels[p]) == p) {
                pc_before[p] = n;
                n++;
            }
        }
        if (n > pc_pieces) { atomicMax(&pc_overflow.pieces, n); }
        pc_seen[body] = atomicLoad(&pc_broken);
    }
    storageBarrier();
    workgroupBarrier();
    let pieces = workgroupUniformLoad(&pc_pieces);
    let base = workgroupUniformLoad(&pc_base);
    for (var t = 0u; t < PC_CHUNKS; t++) {
        let k = lid + t * PC_THREADS;
        if (k >= count) { break; }
        let p = first + k;
        let piece = min(pc_before[atomicLoad(&pc_labels[p])], pieces - 1u);
        {{PARTICLES}}[p].block.w = base + i32(piece);
    }
}
