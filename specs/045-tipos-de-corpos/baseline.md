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
