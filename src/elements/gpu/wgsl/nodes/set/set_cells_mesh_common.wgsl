// Nó `set.cellsMesh` (spec 050): a malha em anéis de um campo em grade de vários níveis — o nível 0 inteiro e, de cada
// nível seguinte, o anel em volta do nível anterior. A contagem de vértices e de triângulos e os índices são fixos (não
// dependem de onde o centro está): quem lê a malha a cada quadro só a reajusta.
//
// O nível l tem n × n células (n + 1 amostras por lado; n múltiplo de 8). O nível anterior ocupa n/2 × n/2 células
// dele, a partir da coluna n/4 + dx e da linha n/4 + dy, com dx e dy 0 ou 1 conforme o centro caiu na grade de cada um.
// O anel é feito de seis retângulos de células: quatro fixos, que deixam um buraco de (n/2 + 1)² células, e duas faixas
// de uma célula de largura que preenchem a coluna e a linha do buraco que o nível anterior não cobre.
//
// Sem fresta entre níveis: na faixa de `n/8` células junto à borda de fora de um nível, o vértice de coluna ou linha
// ímpar desliza para o vizinho par (um ponto da grade do nível seguinte) e a altura vai para a do nível seguinte nesse
// ponto — na borda, o nível tem exatamente os vértices e as alturas do nível seguinte.

// O retângulo `piece` do anel: (coluna, linha, colunas, linhas), em células do nível.
fn ring_piece(piece: u32, n: u32, d: vec2u) -> vec4u {
    let q = n / 4u;
    let h = n / 2u;
    switch piece {
        case 0u { return vec4u(0u, 0u, n, q); }
        case 1u { return vec4u(0u, 3u * q + 1u, n, q - 1u); }
        case 2u { return vec4u(0u, q, q, h + 1u); }
        case 3u { return vec4u(3u * q + 1u, q, q - 1u, h + 1u); }
        case 4u { return vec4u(select(3u * q, q, d.x == 1u), q, 1u, h + 1u); }
        default { return vec4u(q + d.x, select(3u * q, q, d.y == 1u), h, 1u); }
    }
}

// Os vértices de um anel e os do nível 0.
fn ring_vertices(n: u32) -> u32 {
    let q = n / 4u;
    let h = n / 2u;
    return (n + 1u) * (q + 1u) + (n + 1u) * q + (q + 1u) * (h + 2u) + q * (h + 2u) + 2u * (h + 2u) + 2u * (h + 1u);
}

// O primeiro vértice do nível `level`.
fn ring_first_vertex(level: u32, n: u32) -> u32 {
    if (level == 0u) { return 0u; }
    return (n + 1u) * (n + 1u) + (level - 1u) * ring_vertices(n);
}
