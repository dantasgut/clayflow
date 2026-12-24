// Transformada rápida de Fourier em duas dimensões (spec 050): a inversa, sem normalização — saída[n] = Σ entrada[k]
// e^(+2πi k n / N) — de `fields` campos complexos de N × N (N potência de 2, até 256) guardados em sequência em
// `fft_data` (campo, linha, coluna). Um grupo de trabalho por linha (ou coluna): a linha entra na memória do grupo em
// ordem de bits invertidos, as borboletas de raiz 2 andam nela estágio a estágio — cada invocação faz uma, em pares
// que não se cruzam — e o resultado volta ao buffer. Primeiro as linhas (`fft_rows_main`), depois as colunas
// (`fft_columns_main`): um grupo por linha de cada campo (N · campos grupos, em despacho linear).
// Requer: SCAN_GROUP (256), constants (TAU), fft_params, fft_data.

const FFT_MAX_STAGES: u32 = 8u;

var<workgroup> fft_line: array<vec2f, SCAN_GROUP>;

// As borboletas de um estágio; `lid` faz a de índice `lid` (há N/2 por estágio).
fn fft_stage(lid: u32, stage: u32, n: u32) {
    if (lid >= n / 2u) { return; }
    let half = 1u << stage;
    let m = half * 2u;
    let j = lid % half;
    let a = (lid / half) * m + j;
    let b = a + half;
    let angle = TAU * f32(j) / f32(m);
    let w = vec2f(cos(angle), sin(angle));
    let xb = fft_line[b];
    let t = vec2f(w.x * xb.x - w.y * xb.y, w.x * xb.y + w.y * xb.x);
    let xa = fft_line[a];
    fft_line[a] = xa + t;
    fft_line[b] = xa - t;
}

// A linha na memória do grupo: carrega de `base + lid · stride` em ordem de bits invertidos, transforma e devolve.
// `live`: o grupo é de uma linha que existe (o despacho linear arredonda para cima).
fn fft_line_run(lid: u32, base: u32, stride: u32, live: bool) {
    let n = fft_params.size;
    let bits = fft_params.bits;
    if (live && lid < n) { fft_line[reverseBits(lid) >> (32u - bits)] = fft_data[base + lid * stride]; }
    workgroupBarrier();
    for (var stage = 0u; stage < FFT_MAX_STAGES; stage++) {
        if (stage < bits) { fft_stage(lid, stage, n); }
        workgroupBarrier();
    }
    if (live && lid < n) { fft_data[base + lid * stride] = fft_line[lid]; }
}

@compute @workgroup_size(SCAN_GROUP)
fn fft_rows_main(
    @builtin(local_invocation_index) lid: u32,
    @builtin(workgroup_id) wid: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let n = fft_params.size;
    // A linha de índice `line` de todos os campos em sequência: (campo, linha).
    let line = wid.x + wid.y * nwg.x;
    fft_line_run(lid, line * n, 1u, line < n * fft_params.fields);
}

@compute @workgroup_size(SCAN_GROUP)
fn fft_columns_main(
    @builtin(local_invocation_index) lid: u32,
    @builtin(workgroup_id) wid: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let n = fft_params.size;
    let line = wid.x + wid.y * nwg.x;
    fft_line_run(lid, (line / n) * n * n + line % n, n, line < n * fft_params.fields);
}
