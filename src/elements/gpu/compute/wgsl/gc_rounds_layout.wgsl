// O formato do modo só na GPU da coloração de arestas (`GraphColorRounds`): as faixas do estado das cores e as entradas
// dos argumentos do despacho indireto. Quem usa o resultado lê o estado (`gcr_state_read`) e a lista por cor
// (`gcr_order_read`) com estas constantes.

// Entradas de cada parte do estado (as contagens em `[c]`, os cursores em `[GC_SLOTS + c]`, os começos em
// `[2 · GC_SLOTS + c]`); as cores vão de 0 a `max_colors − 1`, e a de sobra é `max_colors` (< GC_SLOTS).
const GC_SLOTS: u32 = 32u;
// A entrada dos argumentos que percorre todas as arestas.
const GC_ARGS_ALL: u32 = GC_SLOTS;
// A aresta ainda sem cor.
const GC_UNSET: u32 = 0xFFFFFFFEu;
