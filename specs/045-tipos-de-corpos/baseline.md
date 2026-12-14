# Medidas da 045

## T017 — o custo da leitura do material por corpo (2026-12-11)

**Método**: a árvore de partida (`aef5f1f2`: com o registro por corpo, antes de os solvers lerem o material) numa cópia
com `npm ci` próprio, contra a atual; o mesmo smoke de rascunho nas duas (uma represa de 64 000 partículas, espaçamento
de 5 cm, um material só; 300 quadros medidos depois de 60 de aquecimento; o tempo de GPU do estágio do solver pelo
perfil por passe, mediana); rodadas alternadas partida/atual. Apple M4, Chrome sem cabeça. A cópia e o rascunho foram
removidos depois da medida.

| Estágio | Partida (ms)        | Primeira versão (ms) | Com o atalho do material único (ms) |
| ------- | ------------------- | -------------------- | ----------------------------------- |
| SPH     | 3,740; 3,745; 3,758 | 4,455; 4,480 (+19 %) | 3,822; 3,863 (+2,6 %)               |
| PBF     | 4,193; 4,361; 4,384 | 4,498; 4,511 (+3 %)  | 4,344; 4,383 (na variação)          |

**Leitura**

- Primeira versão: cada vizinho lia o bloco dele e a linha do corpo dele na tabela. No SPH, que lê o vizinho na
  densidade e nas forças, custou 19 %.
- Critério da tarefa: passou do ruído → reduzir a leitura no laço interno. O estágio escreve nos parâmetros, por
  evento, se os corpos dele têm mais de um material (`mixed_materials`). Com um só, o laço dos vizinhos não lê nada do
  material do vizinho; com mais de um, lê.
- O que resta no SPH (+2,6 %) é a leitura da linha do próprio corpo, uma por partícula em cada programa.
- A cena com dois materiais paga a leitura por vizinho (não medida à parte: a primeira versão é o teto dela, +19 % no
  SPH).

O MPM não entra na medida: a partícula só lê o próprio material, uma vez, na transferência para a grade.

## Fase F: o custo das restrições novas do XPBD (T077, 2026-12-14)

Smoke `mechanics`, caso `custo`: o tempo de GPU do quadro inteiro (sem marcas por passe), a mediana de 80 quadros
estáveis, a cena com a restrição contra a mesma sem ela. Apple M4, Chrome sem cabeça, 8 subpassos e 4 iterações por
subpasso.

| Restrição                                                   | Custo de GPU | Fração do quadro de 60 Hz |
| ----------------------------------------------------------- | ------------ | ------------------------- |
| Flexão: tecido de 32 × 32 (3008 dobradiças, 17 cores)       | −0,03 ms     | abaixo do ruído           |
| Volume: cubo de 6³ células (1296 tetraedros, ~27 cores)     | 0,31 ms      | 1,8 %                     |
| Haste de Cosserat: 64 pontos, solver direto (uma invocação) | 0,05 ms      | 0,3 %                     |

**Leitura**

- A flexão roda no mesmo despacho das arestas, no grupo de trabalho do corpo: as cores dela somam barreiras, mas o
  tecido pequeno cabe nas 256 invocações do grupo e a diferença fica abaixo da variação da frequência da GPU com carga
  leve (±0,05 ms entre rodadas).
- O volume custa mais: cada tetraedro lê e escreve quatro nós, e as ~27 cores são ~27 barreiras por iteração.
- A haste é uma invocação por haste, sequencial na cadeia (blocos 6 × 6); com 64 pontos, 0,05 ms. Cresce linear com o
  comprimento; cabelo (milhares de hastes curtas) roda em paralelo, uma invocação por haste.
- A coloração (T074) roda uma vez, na entrada do corpo, fora da medida por quadro.
